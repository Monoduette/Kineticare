import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { FIRST_USER_BOOTSTRAP_HEADER, FIRST_USER_BOOTSTRAP_TOKEN_ENV } from '../collections/Users'
import { SlidingWindowRateLimiter } from '../lib/security/rate-limit'
import { createTemakurzusHandler, createTemakurzusLeckekHandler } from '../lib/temakurzus/route'
import { temakurzusLegkisebbArUzenet } from '../lib/temakurzus/legkisebb-ar'
import { RESZ_LEHET_CSAK } from '../lib/temakurzus/terv'
import { OWNER_ONLY_CHANGE_MESSAGE } from '../components/admin/huf-price'
import { TOPIC_PUBLISH_NEEDS_PRICE_MESSAGE } from '../lib/course-family-guard'
import type { Product } from '../payload-types'
import configPromise from '../payload.config'
import { isDatabaseAvailable } from './helpers/db-available'

/**
 * A szerkesztői témakurzus-végpontok valódi Payload + Postgres úton
 * (src/lib/temakurzus/route.ts): a munkatárs által létrehozott kurzus
 * piszkozat, rejtett, a felső kurzushoz kötött, ár nélküli, a látogató nem
 * látja, az audit rögzíti, és a valódi mentés-őr (course-family-guard.ts)
 * átengedi. Témakurzus alá a végponton át sem készül újabb kurzus; a leckék
 * hozzáadása a legutóbbi piszkozatba ír, a közzétett fő sorhoz nem nyúl.
 *
 * A szerkezeti szabályok (egy szint, leckék egyezése) és a pénztár-kapu
 * tesztgazdája a temakurzus-db.test.ts.
 *
 * A munkatárs a valódi `users` sor; csak a `payload.auth` válasza van rögzítve
 * (a bejelentkezés útját a temakurzus-route.test.ts méri).
 *
 * DB-függő: csak elérhető, migrált Postgres mellett fut (CI verify job).
 */
const hasDb = await isDatabaseAvailable()

const SKU_PREFIX = 'Végpont-teszt'

describe.skipIf(!hasDb)('témakurzus-végpontok valódi adatbázison (DB)', () => {
  /** Üres adatbázisnál az első felhasználóhoz kell (Users.ts); jelölt, nem titok. */
  const bootstrapToken = 'DUMMY-temakurzus-letrehozas-bootstrap-token'
  let payload: Payload
  let asStaff: Payload
  let categoryId: number
  let programId: number
  let staffId: number
  let ownerId: number | undefined
  let staffUser: Record<string, unknown> & { id: number; collection: 'users' }
  const stamp = Date.now()
  const productIds: number[] = []

  function request(body: unknown, path = ''): Request {
    return new Request(`http://localhost:3000/api/admin/temakurzus${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async function createTopic(
    szuloId: number,
    cim: string,
    leckeIdk: string[],
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const handler = createTemakurzusHandler({
      getPayload: async () => asStaff,
      rateLimit: { limiter: new SlidingWindowRateLimiter() },
    })
    const response = await handler(request({ szuloId, cim, leckeIdk }))
    const body = (await response.json()) as Record<string, unknown>
    if (typeof body.id === 'number') productIds.push(body.id)
    return { status: response.status, body }
  }

  async function mainRow(id: number): Promise<Product> {
    return payload.findByID({ collection: 'products', id, depth: 0, overrideAccess: true })
  }

  /** A munkatárs saját mentése (mezőszintű jogosultsággal); 'OK' vagy a mezőhibák. */
  async function staffUpdate(id: number, data: Record<string, unknown>): Promise<'OK' | string[]> {
    try {
      await payload.update({
        collection: 'products',
        id,
        data,
        depth: 0,
        user: staffUser,
        overrideAccess: false,
      })
      return 'OK'
    } catch (error) {
      const errors = (error as { data?: { errors?: Array<{ path?: string; message?: string }> } })
        .data?.errors
      if (!Array.isArray(errors)) throw error
      return errors.map((entry) => `${entry.path}: ${entry.message}`)
    }
  }

  function sales(row: Product) {
    return {
      status: row.status,
      _status: row._status,
      unlisted: row.unlisted ?? null,
      priceInHUFEnabled: row.priceInHUFEnabled ?? null,
      priceInHUF: row.priceInHUF ?? null,
    }
  }

  function lessonIds(product: Product): string[] {
    return (product.modules ?? []).flatMap((modul) =>
      (modul.lessons ?? []).map((lecke) => String(lecke.id)),
    )
  }

  beforeAll(async () => {
    vi.stubEnv(FIRST_USER_BOOTSTRAP_TOKEN_ENV, bootstrapToken)
    vi.stubGlobal('fetch', () => {
      throw new Error('A tesztből SOSEM mehet ki valódi hálózati hívás.')
    })
    payload = await getPayload({ config: configPromise })
    // A kurzusnevek a futás időbélyegét viselik, tehát egy korábbi futás
    // maradéka nem ütközik; de jelzi a félbeszakadt takarítást, ezért hangosan
    // megállunk, és kézi törlést kérünk.
    const leftover = await payload.find({
      collection: 'products',
      where: { sku: { like: SKU_PREFIX } },
      draft: true,
      trash: true,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    })
    if (leftover.docs.length > 0) {
      throw new Error(
        `A tesztadatbázisban maradt végpont-teszt kurzus (id: ${leftover.docs
          .map((doc) => doc.id)
          .join(', ')}); egy korábbi futás maradéka, kézzel törlendő.`,
      )
    }
    const category = await payload.create({
      collection: 'categories',
      data: { title: `${SKU_PREFIX} ${stamp}`, slug: `vegpont-teszt-${stamp}`, type: 'product' },
      overrideAccess: true,
    })
    categoryId = category.id
    const program = await payload.create({
      collection: 'products',
      data: {
        sku: `${SKU_PREFIX} program ${stamp}`,
        category: categoryId,
        status: 'published',
        _status: 'published',
        priceInHUFEnabled: true,
        priceInHUF: 79_500,
        modules: [
          {
            title: 'Alapok',
            summary: 'Az alapok.',
            lessons: ['Első', 'Második', 'Harmadik'].map((title) => ({ title, kind: 'szoveg' })),
          },
          {
            title: 'Gyakorlatok',
            lessons: ['Negyedik', 'Ötödik'].map((title) => ({ title, kind: 'szoveg' })),
          },
        ],
      },
      overrideAccess: true,
    })
    programId = program.id
    productIds.push(programId)

    // Üres adatbázisban az első felhasználó tulajdonos lesz (Users.ts
    // promoteFirstUserToOwner), ezért a munkatárs elé egy tulajdonos kerül;
    // különben a „munkatárs” valójában tulajdonosként mentene.
    const owner = await payload.create({
      collection: 'users',
      data: {
        email: `vegpont-owner-${stamp}@example.test`,
        password: `DUMMY-Tulaj-${stamp}-Nem-valodi-Jelszo`,
        name: 'Végpont Tulajdonos',
        role: 'owner',
      },
      overrideAccess: true,
      req: { headers: new Headers({ [FIRST_USER_BOOTSTRAP_HEADER]: bootstrapToken }) },
    })
    ownerId = owner.id
    const staff = await payload.create({
      collection: 'users',
      data: {
        email: `vegpont-staff-${stamp}@example.test`,
        password: `DUMMY-vegpont-${stamp}-Nem-valodi-Jelszo`,
        name: 'Végpont Munkatárs',
        role: 'staff',
      },
      overrideAccess: true,
    })
    staffId = staff.id
    if (staff.role !== 'staff') {
      throw new Error(`A teszt munkatársa nem munkatárs, hanem „${staff.role}” szerepkörű.`)
    }
    staffUser = { ...staff, collection: 'users' as const }
    asStaff = new Proxy(payload, {
      get(target, property) {
        if (property === 'auth') return async () => ({ user: staffUser })
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }, 240_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    if (payload === undefined) return
    // A témakurzusok mennek elöl: a programot a törlés-őr addig nem engedi
    // törölni, amíg témakurzus a része (course-family-guard.ts).
    for (const id of [...productIds].reverse()) {
      await payload.delete({ collection: 'products', id, overrideAccess: true, trash: true })
    }
    for (const id of [staffId, ownerId]) {
      if (id !== undefined) await payload.delete({ collection: 'users', id, overrideAccess: true })
    }
    if (categoryId !== undefined) {
      await payload.delete({ collection: 'categories', id: categoryId, overrideAccess: true })
    }
    await payload.db?.destroy?.()
  })

  it('a munkatárs rejtett, ár nélküli piszkozatot hoz létre a programhoz kötve, a szövegvázzal; a látogató nem látja, az audit rögzíti', async () => {
    const program = await mainRow(programId)
    const [first, , third] = lessonIds(program)
    const { status, body } = await createTopic(programId, `${SKU_PREFIX} csukló ${stamp}`, [
      first,
      third,
    ])
    expect([status, body.leckeSzam]).toEqual([201, 2])
    const id = Number(body.id)

    const row = await mainRow(id)
    expect({
      status: row.status,
      _status: row._status,
      unlisted: row.unlisted,
      parentCourses: row.parentCourses,
      priceInHUF: row.priceInHUF ?? null,
      leckek: (row.modules ?? []).flatMap((m) => (m.lessons ?? []).map((l) => l.title)),
    }).toEqual({
      status: 'draft',
      _status: 'draft',
      unlisted: true,
      parentCourses: [programId],
      priceInHUF: null,
      leckek: ['Első', 'Harmadik'],
    })
    // A szövegváz is eltárolódik (a mezők és a richText a valódi sémán).
    expect({
      rovid: row.shortDescription?.endsWith(
        ' válogatott része: könnyen követhető, otthon is biztonságosan alkalmazható gyakorlatok gyógytornászoktól, a saját tempódban.',
      ),
      reszletes: (row.longDescription?.root.children ?? []).length,
      kinekVal: (row.fitFor ?? []).length,
      nemJavasolt: (row.notFitFor ?? []).length,
      garancia: row.guaranteeTitle,
      gyik: (row.faq ?? []).map((sor) => sor.question),
    }).toEqual({
      rovid: true,
      reszletes: 2,
      kinekVal: 2,
      nemJavasolt: 6,
      garancia: '30 napos kipróbálási garancia',
      gyik: [
        'Miben különbözik a teljes programtól?',
        'Beszámít az ára, ha később a teljes programot is megveszem?',
        'Mennyi ideig férek hozzá a videókhoz?',
        'Mi van, ha nem válik be?',
      ],
    })

    const visitor = await payload.find({
      collection: 'products',
      where: { id: { equals: id } },
      depth: 0,
      overrideAccess: false,
    })
    expect(visitor.docs).toEqual([])

    const audit = await payload.find({
      collection: 'audit-logs',
      where: {
        and: [
          { entityType: { equals: 'products' } },
          { entityId: { equals: String(id) } },
          { action: { equals: 'create' } },
        ],
      },
      depth: 0,
      overrideAccess: true,
    })
    expect(audit.docs.map((entry) => entry.actor)).toEqual([staffId])
  })

  it('témakurzus alá a végponton át sem készül újabb kurzus', async () => {
    const program = await mainRow(programId)
    const topic = await createTopic(
      programId,
      `${SKU_PREFIX} témakurzus ${stamp}`,
      lessonIds(program).slice(0, 3),
    )
    expect(topic.status).toBe(201)
    const topicRow = await mainRow(Number(topic.body.id))

    const under = await createTopic(topicRow.id, `${SKU_PREFIX} alatta ${stamp}`, [
      lessonIds(topicRow)[0],
    ])
    expect([under.status, under.body.mezo, under.body.id]).toEqual([400, 'szuloId', undefined])
  })

  it('a leckék hozzáadása a legutóbbi piszkozatba ír, a fő sorhoz nem nyúl', async () => {
    const program = await mainRow(programId)
    const ids = lessonIds(program)
    const created = await createTopic(programId, `${SKU_PREFIX} bővülő ${stamp}`, [ids[0]])
    const id = Number(created.body.id)

    const handler = createTemakurzusLeckekHandler({
      getPayload: async () => asStaff,
      rateLimit: { limiter: new SlidingWindowRateLimiter() },
    })
    const response = await handler(request({ leckeIdk: [ids[0], ids[3]] }, `/${id}/leckek`), {
      params: Promise.resolve({ id: String(id) }),
    })
    expect([response.status, await response.json()]).toEqual([200, { hozzaadva: 1, marBenne: 1 }])

    const draft = await payload.findByID({
      collection: 'products',
      id,
      depth: 0,
      draft: true,
      overrideAccess: true,
    })
    expect(
      (draft.modules ?? []).map((m) => [m.title, (m.lessons ?? []).map((l) => l.title)]),
    ).toEqual([
      ['Alapok', ['Első']],
      ['Gyakorlatok', ['Negyedik']],
    ])
    expect(
      (await mainRow(id)).modules?.flatMap((m) => (m.lessons ?? []).map((l) => l.title)),
    ).toEqual(['Első'])
  })

  it('bővítéssel sem kerülhet a témakurzusba a program minden leckéje', async () => {
    const program = await mainRow(programId)
    const ids = lessonIds(program)
    const created = await createTopic(programId, `${SKU_PREFIX} teljesre bővülő ${stamp}`, [ids[0]])
    const id = Number(created.body.id)

    const handler = createTemakurzusLeckekHandler({
      getPayload: async () => asStaff,
      rateLimit: { limiter: new SlidingWindowRateLimiter() },
    })
    const response = await handler(request({ leckeIdk: ids.slice(1) }, `/${id}/leckek`), {
      params: Promise.resolve({ id: String(id) }),
    })
    expect([response.status, await response.json()]).toEqual([
      400,
      { hiba: RESZ_LEHET_CSAK, mezo: 'leckeIdk' },
    ])
    const draft = await payload.findByID({
      collection: 'products',
      id,
      depth: 0,
      draft: true,
      overrideAccess: true,
    })
    expect((draft.modules ?? []).flatMap((m) => m.lessons ?? []).length).toBe(1)
  })

  describe('a munkatárs jogai a témakurzus árán, rejtésén és megjelenésén (tulajdonosi döntés, 2026-11-28)', () => {
    it('a témakurzusnak árat ad, kiveszi a rejtettből és közzéteszi; ingyenessé és fél ár alá nem teheti', async () => {
      const program = await mainRow(programId)
      const created = await createTopic(programId, `${SKU_PREFIX} munkatárs közzéteszi ${stamp}`, [
        lessonIds(program)[0],
      ])
      const id = Number(created.body.id)

      expect(
        await staffUpdate(id, {
          priceInHUFEnabled: true,
          priceInHUF: 40_000,
          unlisted: false,
          status: 'published',
          _status: 'published',
        }),
      ).toBe('OK')
      const published = {
        status: 'published',
        _status: 'published',
        unlisted: false,
        priceInHUFEnabled: true,
        priceInHUF: 40_000,
      }
      expect(sales(await mainRow(id))).toEqual(published)

      const free = await staffUpdate(id, { priceInHUFEnabled: false, _status: 'published' })
      expect(free).toEqual([`priceInHUFEnabled: ${OWNER_ONLY_CHANGE_MESSAGE}`])
      expect(sales(await mainRow(id))).toEqual(published)

      // Ellenpróba: a közzétett ár felénél nem kisebb új árat a munkatárs is
      // közzéteheti, tehát a lenti elutasítás a csökkenés mértékéből jön.
      // A 12 000 Ft a program 15%-os küszöbe (11 925 Ft) fölött van, így a
      // lenti elutasítást a felezési szabály adja, nem a küszöb.
      expect(await staffUpdate(id, { priceInHUF: 25_000, _status: 'published' })).toBe('OK')
      const halved = await staffUpdate(id, { priceInHUF: 12_000, _status: 'published' })
      expect(halved).toEqual([`priceInHUF: ${OWNER_ONLY_CHANGE_MESSAGE}`])
      expect(sales(await mainRow(id))).toEqual({ ...published, priceInHUF: 25_000 })
    })

    it('a még soha közzé nem tett témakurzusnak sem adhat a program árának 15%-ánál kisebb árat', async () => {
      const program = await mainRow(programId)
      const created = await createTopic(programId, `${SKU_PREFIX} munkatárs olcsón ${stamp}`, [
        lessonIds(program)[2],
      ])
      const id = Number(created.body.id)
      const publish = (priceInHUF: number) =>
        staffUpdate(id, {
          priceInHUFEnabled: true,
          priceInHUF,
          unlisted: false,
          status: 'published',
          _status: 'published',
        })

      // A program 79 500 Ft, a küszöb ennek 15%-a felfelé kerekítve: 11 925 Ft.
      expect(await publish(11_924)).toEqual([`priceInHUF: ${temakurzusLegkisebbArUzenet(11_925)}`])
      expect(sales(await mainRow(id))).toEqual({
        status: 'draft',
        _status: 'draft',
        unlisted: true,
        priceInHUFEnabled: null,
        priceInHUF: null,
      })
      expect(await publish(11_925)).toBe('OK')
      expect(sales(await mainRow(id))).toMatchObject({ _status: 'published', priceInHUF: 11_925 })
    })

    it('ár nélkül nem teheti közzé a témakurzust', async () => {
      const program = await mainRow(programId)
      const created = await createTopic(programId, `${SKU_PREFIX} munkatárs ár nélkül ${stamp}`, [
        lessonIds(program)[1],
      ])
      const id = Number(created.body.id)

      expect(
        await staffUpdate(id, { unlisted: false, status: 'published', _status: 'published' }),
      ).toEqual([`priceInHUF: ${TOPIC_PUBLISH_NEEDS_PRICE_MESSAGE}`])
      expect(sales(await mainRow(id))).toEqual({
        status: 'draft',
        _status: 'draft',
        unlisted: true,
        priceInHUFEnabled: null,
        priceInHUF: null,
      })
    })

    it('a teljes program árához, rejtéséhez és megjelenéséhez nem nyúlhat', async () => {
      const before = sales(await mainRow(programId))
      expect(
        await staffUpdate(programId, {
          priceInHUF: 99_000,
          unlisted: true,
          status: 'archived',
          _status: 'published',
        }),
      ).toBe('OK')
      expect(sales(await mainRow(programId))).toEqual(before)
    })

    it('saját létrehozással nem készít témakurzust, és nem tesz közzé árat', async () => {
      const created = await payload.create({
        collection: 'products',
        data: {
          sku: `${SKU_PREFIX} munkatárs létrehozza ${stamp}`,
          category: categoryId,
          parentCourses: [programId],
          priceInHUFEnabled: true,
          priceInHUF: 9_900,
          unlisted: false,
          status: 'published',
          _status: 'draft',
        },
        depth: 0,
        user: staffUser,
        overrideAccess: false,
      })
      productIds.push(created.id)
      const row = await mainRow(created.id)
      expect({ parentCourses: row.parentCourses ?? [], ...sales(row) }).toMatchObject({
        parentCourses: [],
        status: 'draft',
        priceInHUF: null,
      })
    })
  })
})
