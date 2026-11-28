import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { courseEditorialChecklist } from '../components/admin/course-editorial-checklist'
import { findTopicCoursesOf } from '../lib/course-family-topics'
import { OTTHONI_COURSE_SKU, planForSku } from '../lib/curriculum/bunny-keszlet'
import type { Logger } from '../lib/logger'
import {
  CSUKLO_MINTA_AR_HUF,
  CSUKLO_MINTA_LECKEK,
  CSUKLO_MINTA_SKU,
  CSUKLO_MINTA_SLUG,
} from '../lib/temakurzus-minta'
import { futtatCsukloMinta } from '../lib/temakurzus-minta-futtatas'
import { importTemakurzusSegedanyagok } from '../lib/temakurzus/segedanyag-import'
import { PROGRAM_SZERKEZET, TEMAK } from '../lib/temakurzus/testreszek'
import { futtatTestreszek } from '../lib/temakurzus/testreszek-futtatas'
import { temakurzusAzonositoi } from '../lib/temakurzus/terv'
import type { Product } from '../payload-types'
import configPromise from '../payload.config'
import { isDatabaseAvailable } from './helpers/db-available'

/**
 * A csukló-minta szkriptje (npm run temakurzus:minta) valódi Payload +
 * Postgres úton: a próbafutás nem ír; az éles futás a mintát piszkozatként,
 * rejtettként, a programhoz kötve hozza létre, amit a látogató nem lát; a
 * második futás semmit nem ír (egy átírt mintát sosem ír felül).
 *
 * Ugyanitt (mert a program Belső azonosítója rögzített, és a fájlok
 * párhuzamosan futnak) a testrész-szkript (npm run temakurzus:testreszek):
 * a próbafutás nem ír, függő piszkozatnál megáll, az éles futás a leckék
 * azonosítóját megtartva rendezi át a programot (a minta érvényes marad), és
 * hat rejtett, ár nélküli piszkozatot hoz létre; a második futás nem ír.
 *
 * DB-függő: csak elérhető, migrált Postgres mellett fut (CI verify job).
 */
const hasDb = await isDatabaseAvailable()

const silentLog: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLog,
}

describe.skipIf(!hasDb)('csukló-minta szkript valódi adatbázison (DB)', () => {
  let payload: Payload
  let categoryId: number
  let programId: number
  const stamp = Date.now()
  const productIds: number[] = []
  const temaSkuk = TEMAK.map((tema) => temakurzusAzonositoi(tema.cim).sku)

  async function temaSorok(): Promise<Product[]> {
    const talalat = await payload.find({
      collection: 'products',
      where: { sku: { in: temaSkuk } },
      draft: true,
      depth: 0,
      overrideAccess: true,
      pagination: false,
      sort: 'id',
    })
    return talalat.docs
  }

  async function programSor(): Promise<Product> {
    const talalat = await payload.find({
      collection: 'products',
      where: { id: { equals: programId } },
      draft: true,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    })
    return talalat.docs[0]
  }

  async function temaFajlok() {
    const talalat = await payload.find({
      collection: 'course-files',
      where: { transferKey: { like: 'temakurzus-segedanyag:' } },
      depth: 0,
      overrideAccess: true,
      pagination: false,
      sort: 'id',
    })
    return talalat.docs
  }

  const leckeIdk = (program: Pick<Product, 'modules'>) =>
    (program.modules ?? []).flatMap((modul) => (modul.lessons ?? []).map((lecke) => lecke.id))

  async function mintaSorok(): Promise<Product[]> {
    const talalat = await payload.find({
      collection: 'products',
      where: {
        or: [{ sku: { equals: CSUKLO_MINTA_SKU } }, { slug: { equals: CSUKLO_MINTA_SLUG } }],
      },
      draft: true,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    })
    return talalat.docs
  }

  beforeAll(async () => {
    vi.stubGlobal('fetch', () => {
      throw new Error('A tesztből SOSEM mehet ki valódi hálózati hívás.')
    })
    payload = await getPayload({ config: configPromise })
    // A minta és a program Belső azonosítója rögzített, ezért egy korábbi,
    // félbeszakadt futás maradéka hamis eredményt adna. Törölni nem törlünk
    // vaktában: hangosan megállunk.
    const marad = await payload.find({
      collection: 'products',
      where: {
        or: [
          { sku: { equals: CSUKLO_MINTA_SKU } },
          { slug: { equals: CSUKLO_MINTA_SLUG } },
          { sku: { equals: OTTHONI_COURSE_SKU } },
          ...temaSkuk.map((sku) => ({ sku: { equals: sku } })),
        ],
      },
      draft: true,
      depth: 0,
      overrideAccess: true,
      pagination: false,
    })
    if (marad.docs.length > 0) {
      throw new Error(
        `A tesztadatbázisban már van csukló-minta vagy program (id: ${marad.docs
          .map((doc) => doc.id)
          .join(', ')}); egy korábbi futás maradéka, kézzel törlendő.`,
      )
    }
    const category = await payload.create({
      collection: 'categories',
      data: { title: `Csukló-minta ${stamp}`, slug: `csuklo-minta-${stamp}`, type: 'product' },
      overrideAccess: true,
    })
    categoryId = category.id
    const plan = planForSku(OTTHONI_COURSE_SKU)
    if (plan === null) throw new Error('hiányzik a program importterve')
    const programDoc = await payload.create({
      collection: 'products',
      data: {
        sku: OTTHONI_COURSE_SKU,
        slug: `otthoni-program-minta-teszt-${stamp}`,
        category: categoryId,
        status: 'published',
        _status: 'published',
        priceInHUFEnabled: true,
        priceInHUF: 79_500,
        modules: plan.modules,
      },
      overrideAccess: true,
    })
    programId = programDoc.id
    productIds.push(programId)
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    if (payload === undefined) return
    for (const sor of [...(await mintaSorok()), ...(await temaSorok())]) productIds.unshift(sor.id)
    // A témák PDF-másolatai előbb mennek (a fájl a kurzusra hivatkozik).
    for (const fajl of await temaFajlok()) {
      await payload.delete({ collection: 'course-files', id: fajl.id, overrideAccess: true })
    }
    // A minta előbb megy, hogy a program törlését ne tartsa vissza a hivatkozás.
    for (const id of productIds) {
      await payload.delete({ collection: 'products', id, overrideAccess: true, trash: true })
    }
    if (categoryId !== undefined) {
      await payload.delete({ collection: 'categories', id: categoryId, overrideAccess: true })
    }
    await payload.db?.destroy?.()
  })

  it('próbafutás: tervez, de nem ír', async () => {
    const { terv, letrehozottId } = await futtatCsukloMinta({
      payload,
      dryRun: true,
      log: silentLog,
    })
    expect([terv.allapot, letrehozottId]).toEqual(['LETREHOZANDO', null])
    expect(await mintaSorok()).toEqual([])
  })

  it('éles futás: rejtett piszkozat a programhoz kötve, amit a látogató nem lát', async () => {
    const { terv, letrehozottId } = await futtatCsukloMinta({
      payload,
      dryRun: false,
      log: silentLog,
    })
    expect(terv.allapot).toBe('LETREHOZANDO')
    expect(letrehozottId).not.toBeNull()

    const sorok = await mintaSorok()
    expect(sorok.map((sor) => sor.id)).toEqual([letrehozottId])
    const minta = sorok[0]
    expect({
      _status: minta._status,
      status: minta.status,
      unlisted: minta.unlisted,
      pageLayout: minta.pageLayout,
      parentCourses: minta.parentCourses,
      priceInHUF: minta.priceInHUF,
      leckek: (minta.modules ?? []).flatMap((m) => (m.lessons ?? []).map((l) => l.streamAssetId)),
    }).toEqual({
      _status: 'draft',
      status: 'draft',
      unlisted: true,
      pageLayout: 'landing',
      parentCourses: [programId],
      priceInHUF: CSUKLO_MINTA_AR_HUF,
      leckek: [...CSUKLO_MINTA_LECKEK],
    })

    // A látogató felől: nyilvános olvasással nincs ilyen kurzus, és a program
    // oldalának témakurzus-rácsa sem mutatja.
    const nyilvanos = await payload.find({
      collection: 'products',
      where: { slug: { equals: CSUKLO_MINTA_SLUG } },
      depth: 0,
      overrideAccess: false,
    })
    expect(nyilvanos.docs).toEqual([])
    expect(await findTopicCoursesOf({ payload, programId, logger: silentLog })).toEqual([])

    // Az admin ellenőrzőlistája a mentett mintán: témakurzusnak ismeri fel,
    // kategória és ár rendben, a szövegben nincs kézzel írt ár.
    const kesz = courseEditorialChecklist(minta)
      .items.filter((sor) => ['category', 'price', 'topic-course'].includes(sor.key))
      .map((sor) => [sor.key, sor.ready])
    expect(kesz).toEqual([
      ['category', true],
      ['price', true],
      ['topic-course', true],
    ])
  })

  it('második futás: a meglévő (akár átírt) mintához nem nyúl', async () => {
    const [elotte] = await mintaSorok()
    await payload.update({
      collection: 'products',
      id: elotte.id,
      data: { shortDescription: 'A szerkesztő átírta.' },
      draft: true,
      overrideAccess: true,
    })

    const { terv, letrehozottId } = await futtatCsukloMinta({
      payload,
      dryRun: false,
      log: silentLog,
    })
    expect([terv.allapot, letrehozottId]).toEqual(['MAR_LETEZIK', null])
    const utana = await mintaSorok()
    expect(utana.map((sor) => [sor.id, sor.shortDescription])).toEqual([
      [elotte.id, 'A szerkesztő átírta.'],
    ])
  })

  it('testrész-szkript, próbafutás: hat témát tervez, de semmit nem ír', async () => {
    const elotte = await programSor()
    const eredmeny = await futtatTestreszek({ payload, dryRun: true, log: silentLog })
    expect(eredmeny.hiba).toBe(false)
    expect(eredmeny.program.allapot).toBe('ATRENDEZENDO')
    expect(eredmeny.temak.map((tema) => tema.allapot)).toEqual(TEMAK.map(() => 'LETREHOZANDO'))
    const utana = await programSor()
    expect([utana.updatedAt, leckeIdk(utana)]).toEqual([elotte.updatedAt, leckeIdk(elotte)])
    expect(await temaSorok()).toEqual([])
  })

  it('testrész-szkript: a program közzé nem tett piszkozatánál megáll', async () => {
    const kozzetett = await programSor()
    await payload.update({
      collection: 'products',
      id: programId,
      data: { shortDescription: 'Félkész szerkesztői munka.' },
      draft: true,
      overrideAccess: true,
    })
    const eredmeny = await futtatTestreszek({ payload, dryRun: false, log: silentLog })
    expect([eredmeny.hiba, eredmeny.program.allapot, eredmeny.temak]).toEqual([
      true,
      'PISZKOZAT',
      [],
    ])
    expect(await temaSorok()).toEqual([])
    // A szerkesztő közzéteszi a munkáját; a szerkezet még a régi.
    await payload.update({
      collection: 'products',
      id: programId,
      data: { shortDescription: kozzetett.shortDescription ?? null, _status: 'published' },
      overrideAccess: true,
    })
    expect(leckeIdk(await programSor())).toEqual(leckeIdk(kozzetett))
  })

  it('testrész-szkript, éles futás: átrendezett program a régi lecke-azonosítókkal, hat rejtett piszkozat', async () => {
    const elotte = await programSor()
    const eredmeny = await futtatTestreszek({ payload, dryRun: false, log: silentLog })
    expect(eredmeny.hiba).toBe(false)
    expect(eredmeny.temak.map((tema) => tema.allapot)).toEqual(TEMAK.map(() => 'LETREHOZVA'))

    const program = await programSor()
    expect(program._status).toBe('published')
    expect((program.modules ?? []).map((modul) => modul.title)).toEqual(
      PROGRAM_SZERKEZET.map((terv) => terv.title),
    )
    // Minden régi sor-azonosító megmaradt (a vevők haladása ehhez kötött),
    // és pontosan egy új sor jött: a DREAM TEAM lecke.
    const regi = new Set(leckeIdk(elotte))
    const uj = leckeIdk(program).filter((id) => !regi.has(id))
    expect(
      leckeIdk(program)
        .filter((id) => regi.has(id))
        .sort(),
    ).toEqual([...regi].sort())
    expect(uj).toHaveLength(1)

    const temak = await temaSorok()
    expect(
      temak
        .map((tema) => ({
          sku: tema.sku,
          _status: tema._status,
          unlisted: tema.unlisted,
          parentCourses: tema.parentCourses,
          fizetos: tema.priceInHUFEnabled === true,
        }))
        .sort((a, b) => String(a.sku).localeCompare(String(b.sku))),
    ).toEqual(
      [...temaSkuk].sort().map((sku) => ({
        sku,
        _status: 'draft',
        unlisted: true,
        parentCourses: [programId],
        fizetos: false,
      })),
    )
    // A témák leckéi a program sorai közül valók, és egyik sem a teljes program.
    const programLeckek = new Set(leckeIdk(program))
    for (const tema of temak) {
      const leckek = (tema.modules ?? []).flatMap((modul) => modul.lessons ?? [])
      expect(leckek.length).toBeGreaterThan(0)
      expect(leckek.length).toBeLessThan(programLeckek.size)
    }

    // A látogató felől semmi nem látszik: se nyilvános olvasással, se a
    // program oldalának témakurzus-rácsában.
    const nyilvanos = await payload.find({
      collection: 'products',
      where: { sku: { in: temaSkuk } },
      depth: 0,
      overrideAccess: false,
    })
    expect(nyilvanos.docs).toEqual([])
    expect(await findTopicCoursesOf({ payload, programId, logger: silentLog })).toEqual([])

    // A korábbi csukló-minta érvényes maradt: piszkozatként menthető.
    const [minta] = await mintaSorok()
    await expect(
      payload.update({
        collection: 'products',
        id: minta.id,
        data: { shortDescription: 'Újramentés az átrendezés után.' },
        draft: true,
        overrideAccess: true,
      }),
    ).resolves.toMatchObject({ id: minta.id })
  })

  it('a PDF-ek betöltése: minden téma a saját másolatát kapja, a piszkozat piszkozat marad', async () => {
    await importTemakurzusSegedanyagok(payload, { gate: 'igen' })
    const temak = await temaSorok()
    const fajlok = await temaFajlok()
    const temaIdk = new Set(temak.map((tema) => tema.id))
    // Minden fájl egy témához kötött (a program fájlja a téma vevőjének nem
    // tölthető le), és minden téma kapott fájlt.
    expect(fajlok.every((fajl) => temaIdk.has(fajl.course as number))).toBe(true)
    expect(new Set(fajlok.map((fajl) => fajl.course)).size).toBe(temak.length)
    expect(temak.map((tema) => tema._status)).toEqual(temak.map(() => 'draft'))

    // A csuklós téma a saját gyakorlatfüzetét kapja, a könyökösét nem, és a
    // csatolás a téma saját fájljára mutat.
    const cts = TEMAK.find((tema) => tema.lap === 'ÚJ_CTS')
    const ctsSor = temak.find((tema) => tema.sku === temakurzusAzonositoi(cts?.cim ?? '').sku)
    if (ctsSor === undefined) throw new Error('hiányzik a CTS téma')
    const ctsFajlok = fajlok.filter((fajl) => fajl.course === ctsSor.id)
    const nevek = ctsFajlok.map((fajl) => String(fajl.transferKey).split(':').at(-1))
    expect(nevek).toContain('csuklofajdalom-gyakorlatok.pdf')
    expect(nevek).not.toContain('konyokfajdalom-gyakorlatok.pdf')
    const csatolt = (ctsSor.modules ?? [])
      .flatMap((modul) => modul.lessons ?? [])
      .flatMap((lecke) => lecke.attachments ?? [])
      .map((melleklet) => melleklet.protectedFile)
    const sajat = new Set(ctsFajlok.map((fajl) => fajl.id))
    expect(csatolt.length).toBeGreaterThan(0)
    expect(csatolt.every((id) => sajat.has(id as number))).toBe(true)

    // Az ismételt indulás nem tölt fel újra.
    await importTemakurzusSegedanyagok(payload, { gate: 'igen' })
    expect((await temaFajlok()).map((fajl) => fajl.id)).toEqual(fajlok.map((fajl) => fajl.id))
  })

  it('testrész-szkript, második futás: semmit nem ír', async () => {
    const elotte = await programSor()
    const temakElotte = (await temaSorok()).map((tema) => [tema.id, tema.updatedAt])
    const eredmeny = await futtatTestreszek({ payload, dryRun: false, log: silentLog })
    expect([eredmeny.hiba, eredmeny.program.allapot]).toEqual([false, 'KESZ'])
    expect(eredmeny.temak.map((tema) => tema.allapot)).toEqual(TEMAK.map(() => 'MAR_LETEZIK'))
    expect((await programSor()).updatedAt).toBe(elotte.updatedAt)
    expect((await temaSorok()).map((tema) => [tema.id, tema.updatedAt])).toEqual(temakElotte)
  })
})
