import { readFileSync } from 'node:fs'

import type { CollectionOverride } from '@payloadcms/plugin-ecommerce/types'
import type { Config, Field } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { isOwnerFieldAccess, ownerOrStaffOnTopicCourseFieldAccess } from '../access'
import {
  FREE_COURSE_GUARD_MESSAGE,
  MIN_PRICE_HUF,
  OWNER_ONLY_CHANGE_MESSAGE,
  PRICE_MESSAGE,
  PRODUCT_CONFIRMATIONS_KEY,
  PROMO_END_REQUIRED_MESSAGE,
  formatHufInput,
  isFreeCourseGuardMessage,
  isPriceDrop,
  isPriceDropMessage,
  isPriceDropMessageFor,
  parseHufInput,
  priceDropMessage,
  readProductConfirmations,
} from '../components/admin/huf-price'
import { formatPriceHuf } from '../lib/format-price'

/**
 * r2-termekor (PR-A, termékvédelem): a kurzus ár-mezőinek szerver-oldali őrei
 * (src/plugins/ecommerce.ts) és a forintos bevitel szabályai
 * (src/components/admin/huf-price.ts). DB és hálózat nélkül: a Payload
 * `req.payload.findByID` (a fő tábla sora), `find` (a műveletnapló, a
 * legutóbb közzétett állapot) és `count` (a rendelések) stub; ha egy ágon
 * olvasás nem várható, a stub hangosan dob, és a teszt ellenőrzi, hogy nem
 * hívódott (CLAUDE.md, 15. üzemeltetési tanulság).
 *
 * A mért élő állapot (GET /api/products, 2026-09-24): az 1. és a 4. kurzus
 * fizetős, 79 500 Ft; a 4.-en közzétett, vég nélküli akció 39 500 Ft-tal.
 */

const runtime = vi.hoisted(() => ({ override: undefined as CollectionOverride | undefined }))
vi.mock('@payloadcms/plugin-ecommerce', () => ({
  ecommercePlugin: (options: { products: { productsCollectionOverride: CollectionOverride } }) => {
    runtime.override = options.products.productsCollectionOverride
    return (config: Config) => config
  },
}))
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }))

const {
  ecommerce,
  PROMO_PRICE_MESSAGE,
  restoreVersionByNonOwnerStaysDraft,
  validatePriceInHUF,
  validatePriceInHUFEnabled,
  validatePromoEnd,
  validatePromoPriceHuf,
  unknownPriceReferenceMessage,
} = await import('../plugins/ecommerce')

beforeAll(async () => {
  await ecommerce({ collections: [] } as unknown as Config)
})

type Role = 'owner' | 'staff'

type AuditEntry = { before?: unknown; after?: unknown }

/**
 * A fő sor beszúrása és a létrehozás naplóbejegyzése (a napló afterChange-ben,
 * a beszúrás után ír). A fixtúra fő sora alapból a beszúrás óta nem íródott
 * újra (`updatedAt` a beszúrás ideje); a közzététel, a visszavonás vagy a lomtár
 * írását a fixtúra `updatedAt: WRITTEN_LATER`-rel jelzi.
 */
const ROW_INSERTED_AT = '2026-09-01T08:00:00.000Z'
const CREATE_LOGGED_AT = '2026-09-01T08:00:00.004Z'
const WRITTEN_LATER = '2026-09-02T10:30:00.000Z'

/** A fő sor egy későbbi, naplózott írás (közzététel, visszavonás, lomtár) után. */
const rewritten = (row: Record<string, unknown>) => ({ ...row, updatedAt: WRITTEN_LATER })

/**
 * A napló bejegyzései (a legújabbal kezdve) hiánytalan láncként, ahogy a
 * valódi mentések hagyják (src/plugins/audit.ts: a fő sor írás előtti és
 * utáni állapota): a legújabb „after” oldala a fő sor írási ideje
 * (WRITTEN_LATER, lásd rewritten), minden régebbi bejegyzés „after” oldala a
 * nála újabb „before” oldalának ideje. A létrehozásnál (`before` nélkül) a
 * lánc véget ér.
 */
function loggedHistory(entries: AuditEntry[]): AuditEntry[] {
  let writtenAt = Date.parse(WRITTEN_LATER)
  return entries.map(({ before, after }) => {
    const afterAt = new Date(writtenAt).toISOString()
    writtenAt -= 60_000
    const beforeAt = new Date(writtenAt).toISOString()
    return {
      after: { ...(after as Record<string, unknown>), updatedAt: afterAt },
      before:
        before === undefined
          ? undefined
          : { ...(before as Record<string, unknown>), updatedAt: beforeAt },
    }
  })
}

/** A közzétett (fő táblás) sor, ahogy a findByID adja; `undefined`: olvasás nem várható. */
function fakeReq(
  options: {
    role?: Role
    published?: Record<string, unknown> | 'hiba'
    orders?: number | 'hiba'
    /** A műveletnapló bejegyzései a legújabbal kezdve (src/plugins/audit.ts), egy lapon. */
    audit?: AuditEntry[] | 'hiba'
    /** Több lap: a find `page` paramétere szerint (1-től), a Payload lapozásának alakjában. */
    auditPages?: AuditEntry[][]
    /**
     * A kurzus létrehozásának naplóbejegyzése (CREATE_LOGGED_AT) megvan-e (a
     * „soha nem közzétett” egyik bizonyítéka); 'hiba': a lekérdezés elbukik.
     * Megadás nélkül a lekérdezés hangosan dob, vagyis a közzétett múlt
     * ismeretlen.
     */
    created?: boolean | 'hiba'
    /** Van-e közzétett verzió a verziótáblában; 'hiba': a lekérdezés elbukik. */
    publishedVersion?: boolean | 'hiba'
    context?: Record<string, unknown>
  } = {},
) {
  const {
    role = 'owner',
    published,
    orders,
    audit,
    auditPages,
    created,
    publishedVersion = false,
    context = {},
  } = options
  const findByID = vi.fn(async () => {
    if (published === undefined) throw new Error('Ebben az esetben nem kellene olvasni.')
    if (published === 'hiba') throw new Error('DB-hiba')
    return { id: 1, updatedAt: ROW_INSERTED_AT, ...published }
  })
  const pages = auditPages ?? (audit === undefined || audit === 'hiba' ? undefined : [audit])
  const find = vi.fn(async (args: { page?: number; where?: unknown }) => {
    if (JSON.stringify(args.where).includes('"action":{"equals":"create"}')) {
      if (created === undefined) throw new Error('Ebben az esetben nem kellene naplót olvasni.')
      if (created === 'hiba') throw new Error('DB-hiba')
      return {
        docs: created ? [{ id: 90, createdAt: CREATE_LOGGED_AT }] : [],
        hasNextPage: false,
      }
    }
    if (audit === 'hiba') throw new Error('DB-hiba')
    if (pages === undefined) throw new Error('Ebben az esetben nem kellene naplót olvasni.')
    const index = typeof args.page === 'number' ? args.page - 1 : 0
    return { docs: pages[index] ?? [], hasNextPage: index + 1 < pages.length }
  })
  const findVersions = vi.fn(async () => {
    if (publishedVersion === 'hiba') throw new Error('DB-hiba')
    return { docs: publishedVersion ? [{ id: 91 }] : [], hasNextPage: false }
  })
  const count = vi.fn(async () => {
    if (orders === undefined) throw new Error('Ebben az esetben nem kellene rendelést számolni.')
    if (orders === 'hiba') throw new Error('DB-hiba')
    return { totalDocs: orders }
  })
  return {
    req: { user: { id: 7, role }, payload: { findByID, find, findVersions, count }, context },
    findByID,
    find,
    count,
  }
}

const PAID_PUBLISHED = {
  _status: 'published',
  priceInHUFEnabled: true,
  priceInHUF: 79_500,
  promoEnabled: false,
  promoEnd: null,
  promoPriceHuf: null,
}

type NumberOpts = Parameters<typeof validatePriceInHUF>[1]
type CheckboxOpts = Parameters<typeof validatePriceInHUFEnabled>[1]
type DateOpts = Parameters<typeof validatePromoEnd>[1]

function numberOpts(extra: Record<string, unknown>): NumberOpts {
  const sibling = { priceInHUFEnabled: true, priceInHUF: 79_500 }
  return {
    data: sibling,
    siblingData: sibling,
    operation: 'update',
    id: 1,
    previousValue: null,
    ...extra,
  } as unknown as NumberOpts
}

describe('forintos bevitel: a pont és a szóköz ezres tagoló (a-cms-2)', () => {
  it('a mért hiba esetei: „79.500” 79 500 Ft (a gyári mező 80 Ft-ot mentett), „39.500”, „4.990”, „1.000”', () => {
    for (const [text, value] of [
      ['79.500', 79_500],
      ['39.500', 39_500],
      ['4.990', 4_990],
      ['1.000', 1_000],
      ['79 500', 79_500],
      ['79500', 79_500],
      ['79 500 Ft', 79_500],
      ['79\u00a0500', 79_500],
      ['79 500,- Ft', 79_500],
      ['79 500 forint', 79_500],
    ] as const) {
      expect(parseHufInput(text), text).toEqual({ kind: 'ertek', value, unusualGrouping: false })
    }
  })

  it('a szabálytalan tagolás számmá válik, de jelzést kap; üres: nincs ár', () => {
    expect(parseHufInput('79.50')).toEqual({ kind: 'ertek', value: 7_950, unusualGrouping: true })
    expect(parseHufInput('')).toEqual({ kind: 'ures' })
    expect(parseHufInput('   ')).toEqual({ kind: 'ures' })
  })

  it('tizedesvessző, betű, előjel és túl nagy szám: hiba, nem csendes átírás', () => {
    expect(parseHufInput('79,5')).toMatchObject({ kind: 'hiba', message: /nincs fillér/ })
    expect(parseHufInput('12,500')).toMatchObject({ kind: 'hiba', message: /nincs fillér/ })
    expect(parseHufInput('abc')).toMatchObject({ kind: 'hiba', message: /Csak számjegyet/ })
    expect(parseHufInput('-5')).toMatchObject({ kind: 'hiba', message: /Csak számjegyet/ })
    expect(parseHufInput('9999999999999999')).toMatchObject({ kind: 'hiba', message: /túl nagy/ })
  })

  it('a mezőben a vásárlói formázó tagolása áll, „Ft” nélkül', () => {
    expect(formatHufInput(79_500)).toBe('79\u00a0500')
    expect(`${formatHufInput(79_500)}\u00a0Ft`).toBe(formatPriceHuf(79_500))
  })
})

describe('validatePriceInHUF: egész forint, legalább 10 Ft, megerősítés a felénél nagyobb csökkenésnél', () => {
  it('a „79.500” → 80 Ft elírás közzététele hibát ad, pontosan kimondva a két árat', async () => {
    const { req } = fakeReq({ published: PAID_PUBLISHED })
    const message = await validatePriceInHUF(80, numberOpts({ req }))
    expect(message).toBe(priceDropMessage('rendes', 80, 79_500))
    expect(message).toBe(
      'Az új ár (80\u00a0Ft) kevesebb, mint a közzétett ár (79\u00a0500\u00a0Ft) fele. Ha elírás, javítsd. Ha szándékos, jelöld be a mező alatti megerősítést.',
    )
    expect(isPriceDropMessage(message)).toBe(true)
  })

  it('a megerősítés az adott összegre szól: a mentés adataiból vagy a req.context-ből', async () => {
    const fromForm = fakeReq({ published: PAID_PUBLISHED })
    const data = { [PRODUCT_CONFIRMATIONS_KEY]: { priceInHUF: 29_900 } }
    expect(await validatePriceInHUF(29_900, numberOpts({ req: fromForm.req, data }))).toBe(true)
    // Más összegre adott megerősítés nem enged át egy másik árat.
    expect(await validatePriceInHUF(2_990, numberOpts({ req: fromForm.req, data }))).toBe(
      priceDropMessage('rendes', 2_990, 79_500),
    )
    const fromScript = fakeReq({
      published: PAID_PUBLISHED,
      context: { [PRODUCT_CONFIRMATIONS_KEY]: { priceInHUF: 29_900 } },
    })
    expect(await validatePriceInHUF(29_900, numberOpts({ req: fromScript.req }))).toBe(true)
  })

  it('a határ: a közzétett ár fele még nem kér megerősítést, alatta igen; emelésnél sosem', async () => {
    const { req } = fakeReq({ published: PAID_PUBLISHED })
    expect(await validatePriceInHUF(39_750, numberOpts({ req }))).toBe(true)
    expect(await validatePriceInHUF(39_749, numberOpts({ req }))).toBe(
      priceDropMessage('rendes', 39_749, 79_500),
    )
    expect(await validatePriceInHUF(99_000, numberOpts({ req }))).toBe(true)
    expect(isPriceDrop(39_750, 79_500)).toBe(false)
    expect(isPriceDrop(39_749, 79_500)).toBe(true)
  })

  it('a 10 Ft-os alsó határ és az egész forint (a Barion kártyás alsó határa)', async () => {
    const { req } = fakeReq({ published: { _status: 'draft' }, audit: [], created: true })
    expect(MIN_PRICE_HUF).toBe(10)
    for (const value of [0, 1, 5, 9, -79_500, 79_500.5, Number.NaN]) {
      expect(await validatePriceInHUF(value, numberOpts({ req })), String(value)).toBe(
        PRICE_MESSAGE,
      )
    }
    expect(await validatePriceInHUF(10, numberOpts({ req }))).toBe(true)
    expect(PRICE_MESSAGE).toContain('legalább 10 Ft')
  })

  it('üres ár: nem vásárolható, de nem is ingyenes, ezért megengedett; DB-t nem olvas', async () => {
    const { req, findByID } = fakeReq()
    expect(await validatePriceInHUF(null, numberOpts({ req }))).toBe(true)
    expect(await validatePriceInHUF(undefined, numberOpts({ req }))).toBe(true)
    expect(findByID).not.toHaveBeenCalled()
  })

  it('új kurzus (create) és ár nélkül mentett, soha nem közzétett kurzus: nincs mihez mérni', async () => {
    const created = fakeReq()
    expect(
      await validatePriceInHUF(
        80,
        numberOpts({ req: created.req, operation: 'create', id: undefined }),
      ),
    ).toBe(true)
    expect(created.findByID).not.toHaveBeenCalled()
    const draft = fakeReq({
      published: { _status: 'draft', priceInHUF: null },
      audit: [],
      created: true,
    })
    expect(await validatePriceInHUF(80, numberOpts({ req: draft.req }))).toBe(true)
  })

  it('H3: közzétételi állapot nélküli piszkozat-sornál (másolat) az eddig mentett árhoz mér', async () => {
    // Csak megerősítést kérhet, átengedni semmit nem enged; a mondat nem
    // állítja, hogy ez az ár közzé volt téve.
    const copy = fakeReq({
      published: { ...PAID_PUBLISHED, _status: 'draft' },
      audit: [],
      created: true,
    })
    expect(await validatePriceInHUF(7_950, numberOpts({ req: copy.req }))).toBe(
      priceDropMessage('rendes', 7_950, 79_500, 'rendes', 'eddigi'),
    )
    expect(priceDropMessage('rendes', 7_950, 79_500, 'rendes', 'eddigi')).toContain(
      'mint az eddigi ár (79 500 Ft) fele',
    )
  })

  it('soha nem közzétett kurzus, a fő sor írási ideje a létrehozás bejegyzésével azonos ezredmásodperc: még bizonyítottan soha nem közzétett', async () => {
    // A fő sor `updatedAt`-jét a beszúrás előtt, a bejegyzés idejét utána
    // állítja a Payload, így a kettő ugyanarra az ezredmásodpercre eshet. Az
    // egyenlőség nem írás: `>=` mellett az új kurzus néha ismeretlen múltúnak
    // számítana, és a tulajdonostól is megerősítést kérne.
    const copy = fakeReq({
      published: { ...PAID_PUBLISHED, _status: 'draft', updatedAt: CREATE_LOGGED_AT },
      audit: [],
      created: true,
    })
    expect(await validatePriceInHUF(69_500, numberOpts({ req: copy.req }))).toBe(true)
    expect(await validatePriceInHUF(7_950, numberOpts({ req: copy.req }))).toBe(
      priceDropMessage('rendes', 7_950, 79_500, 'rendes', 'eddigi'),
    )
  })

  it('rev2 (BRK305-3): közzétett múlt nélküli kurzus (másolat) áras közzététele a tulajdonosé, az akciós árnál is', async () => {
    // A másolat fő sorában a forrás piszkozatának ára áll; önmagához mérve
    // egyik ár sem csökken, a munkatárs mégsem teheti közzé.
    const copyRow = {
      ...PAID_PUBLISHED,
      _status: 'draft',
      promoEnabled: true,
      promoPriceHuf: 29_500,
    }
    const staff = fakeReq({ role: 'staff', published: copyRow, audit: [], created: true })
    expect(
      await validatePriceInHUF(79_500, numberOpts({ req: staff.req, previousValue: 79_500 })),
    ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
    expect(
      await validatePromoPriceHuf(29_500, numberOpts({ req: staff.req, previousValue: 29_500 })),
    ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
    // A tulajdonos útja változatlan.
    const owner = fakeReq({ published: copyRow, audit: [], created: true })
    expect(
      await validatePriceInHUF(79_500, numberOpts({ req: owner.req, previousValue: 79_500 })),
    ).toBe(true)
    expect(
      await validatePromoPriceHuf(29_500, numberOpts({ req: owner.req, previousValue: 29_500 })),
    ).toBe(true)
  })

  it('H3: a közzététel visszavonása után a napló szerinti utolsó közzétett árhoz mér', async () => {
    // A visszavonás a fő sorba a piszkozatot írta (benne már az elütött 7 950),
    // a napló „before” oldala a visszavonás előtti közzétett sor.
    const unpublished = rewritten({ ...PAID_PUBLISHED, _status: 'draft', priceInHUF: 7_950 })
    const history = loggedHistory([{ before: PAID_PUBLISHED, after: unpublished }])
    const { req, find } = fakeReq({ published: unpublished, audit: history })
    expect(await validatePriceInHUF(7_950, numberOpts({ req, previousValue: 7_950 }))).toBe(
      priceDropMessage('rendes', 7_950, 79_500),
    )
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'audit-logs',
        where: {
          and: [{ entityType: { equals: 'products' } }, { entityId: { equals: '1' } }],
        },
        sort: ['-createdAt', '-id'],
        page: 1,
        overrideAccess: true,
      }),
    )
    const confirmed = fakeReq({ published: unpublished, audit: history })
    const data = { [PRODUCT_CONFIRMATIONS_KEY]: { priceInHUF: 7_950 } }
    expect(await validatePriceInHUF(7_950, numberOpts({ req: confirmed.req, data }))).toBe(true)
  })

  it('H3: a legfrissebb közzétett pillanatkép számít, a régebbi nem', async () => {
    const draftRow = { ...PAID_PUBLISHED, _status: 'draft' }
    const { req } = fakeReq({
      published: rewritten({ ...draftRow, deletedAt: '2026-09-24T10:00:00.000Z' }),
      audit: loggedHistory([
        { before: draftRow, after: { ...draftRow, deletedAt: '2026-09-24T10:00:00.000Z' } },
        { before: { ...PAID_PUBLISHED, priceInHUF: 99_000 }, after: draftRow },
        { before: undefined, after: PAID_PUBLISHED },
      ]),
    })
    expect(await validatePriceInHUF(45_000, numberOpts({ req }))).toBe(
      priceDropMessage('rendes', 45_000, 99_000),
    )
  })

  it('H3: visszavonás után a visszavonás előtti ár (49 000) a mérce; a régebbi bejegyzés ugyanakkor írt élő oldala nem teszi bizonytalanná', async () => {
    // Közzétett árváltás 99 000-ről 49 000-re, utána visszavonás: a mérce a
    // visszavonás „before” oldala (49 000). A régebbi bejegyzés élő „after”
    // oldala ugyanaz a sor-írás (azonos `updatedAt`), tehát a pillanatkép
    // nem elavult (vö. a B1 versenyhelyzettel, ahol későbbi). Hogy egy
    // bejegyzésen belül az „after” az újabb állapot, hiánytalan láncnál nem
    // figyelhető meg (lásd findLastPublishedSnapshot).
    const unpublished = { ...PAID_PUBLISHED, _status: 'draft', priceInHUF: 24_000 }
    const { req } = fakeReq({
      published: rewritten(unpublished),
      audit: loggedHistory([
        { before: { ...PAID_PUBLISHED, priceInHUF: 49_000 }, after: unpublished },
        {
          before: { ...PAID_PUBLISHED, priceInHUF: 99_000 },
          after: { ...PAID_PUBLISHED, priceInHUF: 49_000 },
        },
      ]),
    })
    expect(await validatePriceInHUF(24_000, numberOpts({ req, previousValue: 24_000 }))).toBe(
      priceDropMessage('rendes', 24_000, 49_000),
    )
  })

  it('rev1: lomtárban álló sor és naplóoldal sosem mérce, akkor sem, ha közzétett státuszú', async () => {
    // A lomtár írását a Payload nem validálja: a kézzel összerakott
    // `{ deletedAt, _status: 'published' }` után a fő sorban és a bejegyzés
    // „after” oldalán a tulajdonos meg nem erősített 5 Ft-os piszkozata állt.
    const poisoned = { ...PAID_PUBLISHED, priceInHUF: 5, deletedAt: '2026-09-24T10:00:00.000Z' }
    const rows = [
      ['közzétett státuszú lomtár-sor', poisoned],
      ['piszkozat lomtár-sor, mérgezett naplóoldallal', { ...poisoned, _status: 'draft' }],
    ] as const
    for (const [label, trashedRow] of rows) {
      const row = rewritten(trashedRow)
      const trashEntry = loggedHistory([{ before: PAID_PUBLISHED, after: poisoned }])[0]
      const staff = fakeReq({ role: 'staff', published: row, audit: [trashEntry] })
      expect(
        await validatePriceInHUF(5, numberOpts({ req: staff.req, previousValue: 5 })),
        label,
      ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
      const owner = fakeReq({ published: row, audit: [trashEntry] })
      expect(
        await validatePriceInHUF(5, numberOpts({ req: owner.req, previousValue: 5 })),
        label,
      ).toBe(PRICE_MESSAGE)
    }
  })

  it('H3 (rev1): a napló lapozva keresi a legutóbbi élő közzétett állapotot, nem rögzített ablakban', async () => {
    // Az első lap (20 bejegyzés) nem tartalmaz élő közzétett oldalt. A szűrő
    // (közzétett oldalú bejegyzés) csak olyat enged át, amelynek közzétett
    // oldala lomtárban áll: a rev1 előtti, `_status: 'published'`-del küldött
    // lomtár-írások alakja (lomtárba helyezés, majd lomtárban álló sor mentése).
    const draftRow = { ...PAID_PUBLISHED, _status: 'draft', priceInHUF: 7_950 }
    const trashedPublished = { ...PAID_PUBLISHED, priceInHUF: 7_950, deletedAt: '2026-09-24' }
    const history = loggedHistory([
      ...Array.from({ length: 20 }, (_, index) =>
        index % 2 === 0
          ? { before: draftRow, after: trashedPublished }
          : { before: trashedPublished, after: trashedPublished },
      ),
      { before: PAID_PUBLISHED, after: draftRow },
    ])
    const { req } = fakeReq({
      published: rewritten(trashedPublished),
      auditPages: [history.slice(0, 20), history.slice(20)],
    })
    expect(await validatePriceInHUF(7_950, numberOpts({ req, previousValue: 7_950 }))).toBe(
      priceDropMessage('rendes', 7_950, 79_500),
    )
  })

  it('H2: a munkatárs közzététele nem viheti élesbe a tulajdonos meg nem erősített ár-piszkozatát', async () => {
    // A munkatárs értékét a Payload a legutóbbi verzióval (a tulajdonos
    // autosave-es piszkozatával) cseréli: value === previousValue.
    for (const value of [80, 5]) {
      const { req } = fakeReq({ role: 'staff', published: PAID_PUBLISHED })
      expect(
        await validatePriceInHUF(value, numberOpts({ req, previousValue: value })),
        String(value),
      ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
    }
    // A munkatárs által beküldött megerősítés nem számít.
    const forged = fakeReq({ role: 'staff', published: PAID_PUBLISHED })
    const data = { [PRODUCT_CONFIRMATIONS_KEY]: { priceInHUF: 80 } }
    expect(
      await validatePriceInHUF(80, numberOpts({ req: forged.req, data, previousValue: 80 })),
    ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
  })

  it('zárás elleni védelem: a munkatárs a változatlan, közzétett (akár régi, hibás) árral is közzétehet', async () => {
    const legacy = fakeReq({ role: 'staff', published: { ...PAID_PUBLISHED, priceInHUF: 5 } })
    expect(await validatePriceInHUF(5, numberOpts({ req: legacy.req, previousValue: 5 }))).toBe(
      true,
    )
    const clean = fakeReq({ role: 'staff', published: PAID_PUBLISHED })
    expect(
      await validatePriceInHUF(79_500, numberOpts({ req: clean.req, previousValue: 79_500 })),
    ).toBe(true)
  })

  it('régi, változatlan és közzétett érvénytelen ár nem zárja ki más mező mentését', async () => {
    const { req } = fakeReq({ published: { ...PAID_PUBLISHED, priceInHUF: 5 } })
    expect(await validatePriceInHUF(5, numberOpts({ req, previousValue: 5 }))).toBe(true)
    // Az autosave-csapda: a csak piszkozatban álló hibás ár nem „változatlan”.
    const trap = fakeReq({ published: PAID_PUBLISHED })
    expect(await validatePriceInHUF(5, numberOpts({ req: trap.req, previousValue: 5 }))).toBe(
      PRICE_MESSAGE,
    )
  })

  it('a csak piszkozat-sorban álló hibás ár (másolat, soha nem közzétett kurzus) nem „régi közzétett”', async () => {
    // A duplikálás és a lomtár validálás nélkül ír a fő sorba, _status: 'draft'-tal.
    const { req } = fakeReq({ published: { ...PAID_PUBLISHED, _status: 'draft', priceInHUF: 5 } })
    expect(await validatePriceInHUF(5, numberOpts({ req, previousValue: 5 }))).toBe(PRICE_MESSAGE)
  })

  it('a közzétett sort draft:false, overrideAccess és trash:true mellett olvassa', async () => {
    const { req, findByID } = fakeReq({ published: PAID_PUBLISHED })
    await validatePriceInHUF(80, numberOpts({ req }))
    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'products',
        id: 1,
        draft: false,
        overrideAccess: true,
        trash: true,
        select: expect.objectContaining({ _status: true, deletedAt: true }),
      }),
    )
  })

  describe('PR #305 (Codex P1): ismeretlen közzétett múlt mellett a piszkozat-sor nem mérce', () => {
    // A közzététel visszavonása a fő sorba a piszkozatot írta, benne az épp
    // elütött 7 950 Ft-tal; a közzétett 79 500 Ft-ról nincs olvasható adat.
    const mistyped = { ...PAID_PUBLISHED, _status: 'draft', priceInHUF: 7_950 }
    const cases: Array<[string, Parameters<typeof fakeReq>[0]]> = [
      ['régi kurzus, létrehozási naplóbejegyzés nélkül', { audit: [], created: false }],
      ['a napló olvasása elbukik', { audit: 'hiba' }],
      ['a létrehozási bejegyzés keresése elbukik', { audit: [], created: 'hiba' }],
      [
        'van létrehozási bejegyzés, de a fő sort azóta írták (közzététel és visszavonás, elveszett naplóírással)',
        { audit: [], created: true, published: { ...mistyped, updatedAt: WRITTEN_LATER } },
      ],
      [
        'van létrehozási bejegyzés, de a fő sor írási ideje nem olvasható',
        { audit: [], created: true, published: { ...mistyped, updatedAt: null } },
      ],
      [
        'van létrehozási bejegyzés, a fő sort azóta nem írták, de a verziótábla közzétett verziót őriz',
        { audit: [], created: true, publishedVersion: true },
      ],
      ['a verziótábla olvasása elbukik', { audit: [], created: true, publishedVersion: 'hiba' }],
      // PR #305 rev2 (breaker, BRK305-2): a pillanatkép után a fő sort
      // naplózatlanul írták (elveszett közzétételi és visszavonási bejegyzés).
      [
        '12 900 Ft-on közzétettként létrehozott kurzus: a létrehozás pillanatképe után a fő sort naplózatlanul írták',
        {
          published: rewritten(mistyped),
          audit: [{ after: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT } }],
        },
      ],
      [
        'a pillanatkép után egy bejegyzés hiányzik, a későbbi írás naplózott',
        {
          published: rewritten(mistyped),
          audit: [
            ...loggedHistory([{ before: mistyped, after: mistyped }]),
            { after: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT } },
          ],
        },
      ],
      // PR #305 rev1-b (breaker, B1): a visszavonás „before” oldala a
      // párhuzamos, közzétett áremelés előtti, elavult olvasás (12 900); az
      // emelés bejegyzése (79 500) a nála régebbi, de később írt sor.
      [
        'a pillanatkép elavult: a régebbi bejegyzés közzétett írása későbbi nála',
        {
          published: rewritten(mistyped),
          audit: [
            {
              before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
              after: rewritten(mistyped),
            },
            {
              before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
              after: { ...PAID_PUBLISHED, updatedAt: CREATE_LOGGED_AT },
            },
          ],
        },
      ],
      // PR #305 rev2-b (breaker X3): a pillanatkép a lap utolsó bejegyzésén áll,
      // az elavultságát eldöntő régebbi bejegyzés a következő lap első eleme.
      [
        'a pillanatkép elavult, és a régebbi bejegyzés a következő lapon áll',
        {
          published: rewritten(mistyped),
          auditPages: [
            [
              {
                before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
                after: rewritten(mistyped),
              },
            ],
            [
              {
                before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
                after: { ...PAID_PUBLISHED, updatedAt: CREATE_LOGGED_AT },
              },
            ],
          ],
        },
      ],
      // PR #305 rev2-b: az elavultság nem dönthető el, ha a pillanatkép vagy a
      // régebbi bejegyzés írási ideje nem olvasható (a lánc szabálya szerint).
      [
        'a pillanatkép mögötti régebbi bejegyzés írási ideje nem olvasható',
        {
          published: rewritten(mistyped),
          audit: [
            {
              before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
              after: rewritten(mistyped),
            },
            {
              before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
              after: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: 'nem dátum' },
            },
          ],
        },
      ],
      [
        'a pillanatkép írási ideje nem olvasható',
        {
          published: rewritten(mistyped),
          audit: [
            {
              before: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: null },
              after: rewritten(mistyped),
            },
            {
              before: undefined,
              after: { ...PAID_PUBLISHED, priceInHUF: 12_900, updatedAt: ROW_INSERTED_AT },
            },
          ],
        },
      ],
      [
        'a bejegyzés írási ideje nem olvasható',
        {
          published: rewritten(mistyped),
          audit: [{ before: { ...PAID_PUBLISHED, priceInHUF: 12_900 }, after: mistyped }],
        },
      ],
    ]

    it.each(cases)('%s: a tulajdonosnak meg kell erősítenie az árat', async (_label, setup) => {
      const { req } = fakeReq({ published: mistyped, ...setup })
      const message = await validatePriceInHUF(7_950, numberOpts({ req, previousValue: 7_950 }))
      expect(message).toBe(unknownPriceReferenceMessage('rendes', 7_950))
      // Az admin ár-mezője erről az alakról tudja, hogy a megerősítő pipát mutassa.
      expect(isPriceDropMessageFor('rendes', 7_950, message)).toBe(true)
      // Emelésnél sem mérhető, hogy mihez képest: ugyanúgy megerősítés kell.
      expect(await validatePriceInHUF(99_000, numberOpts({ req }))).toBe(
        unknownPriceReferenceMessage('rendes', 99_000),
      )
      const data = { [PRODUCT_CONFIRMATIONS_KEY]: { priceInHUF: 7_950 } }
      expect(await validatePriceInHUF(7_950, numberOpts({ req, data, previousValue: 7_950 }))).toBe(
        true,
      )
    })

    it.each(cases)('%s: a munkatárs nem teheti közzé', async (_label, setup) => {
      const { req } = fakeReq({ role: 'staff', published: mistyped, ...setup })
      expect(await validatePriceInHUF(7_950, numberOpts({ req, previousValue: 7_950 }))).toBe(
        OWNER_ONLY_CHANGE_MESSAGE,
      )
    })

    it('az üzenet szövege', () => {
      expect(unknownPriceReferenceMessage('rendes', 19_900)).toBe(
        'Az új ár (19\u00a0900\u00a0Ft) nem vethető össze a legutóbb közzétett árral, mert az nem olvasható ki. Így nem látszik, kevesebb-e, mint annak a fele. Ha elírás, javítsd. Ha szándékos, jelöld be a mező alatti megerősítést.',
      )
      expect(
        isPriceDropMessageFor('akcios', 3_950, unknownPriceReferenceMessage('akcios', 3_950)),
      ).toBe(true)
    })

    it('az akciós ár sem mér a piszkozat-sorhoz', async () => {
      const promoDraft = {
        ...PAID_PUBLISHED,
        _status: 'draft',
        promoEnabled: true,
        promoPriceHuf: 3_950,
      }
      const promo = fakeReq({ published: promoDraft, audit: [], created: false })
      expect(
        await validatePromoPriceHuf(3_950, numberOpts({ req: promo.req, previousValue: 3_950 })),
      ).toBe(unknownPriceReferenceMessage('akcios', 3_950))
      const confirmedPromo = { [PRODUCT_CONFIRMATIONS_KEY]: { promoPriceHuf: 3_950 } }
      expect(
        await validatePromoPriceHuf(3_950, numberOpts({ req: promo.req, data: confirmedPromo })),
      ).toBe(true)
    })

    it('a „Fizetős kurzus” pipa kivétele sem mér a piszkozat-sorhoz', async () => {
      // A visszavonáskor odaírt piszkozatban a pipa és az ár is üres, rendelés nincs.
      const freeDraft = {
        ...PAID_PUBLISHED,
        _status: 'draft',
        priceInHUFEnabled: false,
        priceInHUF: null,
      }
      const noPrice = { priceInHUFEnabled: false, priceInHUF: null }
      const opts = (req: unknown, extra: Record<string, unknown> = {}) =>
        ({
          data: noPrice,
          siblingData: noPrice,
          operation: 'update',
          id: 1,
          req,
          ...extra,
        }) as unknown as CheckboxOpts
      const free = fakeReq({ published: freeDraft, audit: [], created: false, orders: 0 })
      expect(await validatePriceInHUFEnabled(false, opts(free.req))).toBe(FREE_COURSE_GUARD_MESSAGE)
      const confirmedFree = { ...noPrice, [PRODUCT_CONFIRMATIONS_KEY]: { freeCourse: true } }
      expect(await validatePriceInHUFEnabled(false, opts(free.req, { data: confirmedFree }))).toBe(
        true,
      )
    })
  })

  it('olvashatatlan közzétett ár: a csökkenés nem mérhető, az egész forint és az alsó határ él', async () => {
    const { req } = fakeReq({ published: 'hiba' })
    expect(await validatePriceInHUF(80, numberOpts({ req }))).toBe(true)
    expect(await validatePriceInHUF(5, numberOpts({ req, previousValue: 5 }))).toBe(PRICE_MESSAGE)
  })
})

describe('validatePromoPriceHuf: 10 Ft-os alsó határ és megerősítés (a-cms-2)', () => {
  const promoOpts = (extra: Record<string, unknown>) => numberOpts(extra)

  it('1 és 9 Ft között eddig átment, most hiba', async () => {
    const { req } = fakeReq({ published: PAID_PUBLISHED })
    for (const value of [1, 5, 9]) {
      expect(await validatePromoPriceHuf(value, promoOpts({ req })), String(value)).toBe(
        PROMO_PRICE_MESSAGE,
      )
    }
    expect(PROMO_PRICE_MESSAGE).toMatch(/pozitív egész/)
    expect(PROMO_PRICE_MESSAGE).toContain('legalább 10 Ft')
  })

  it('új akció a közzétett rendes ár felénél kisebb áron: megerősítést kér, a rendes árat megnevezve', async () => {
    const { req } = fakeReq({ published: PAID_PUBLISHED })
    expect(await validatePromoPriceHuf(19_900, promoOpts({ req }))).toBe(
      'Az új akciós ár (19\u00a0900\u00a0Ft) kevesebb, mint a közzétett ár (79\u00a0500\u00a0Ft) fele. Ha elírás, javítsd. Ha szándékos, jelöld be a mező alatti megerősítést.',
    )
    const data = {
      priceInHUFEnabled: true,
      priceInHUF: 79_500,
      [PRODUCT_CONFIRMATIONS_KEY]: { promoPriceHuf: 19_900 },
    }
    expect(await validatePromoPriceHuf(19_900, promoOpts({ req, data }))).toBe(true)
    expect(await validatePromoPriceHuf(49_900, promoOpts({ req }))).toBe(true)
  })

  it('közzétett akciós árhoz mér: 39 500 → 3 950 (lemaradt nulla) megerősítést kér', async () => {
    const published = { ...PAID_PUBLISHED, promoEnabled: true, promoPriceHuf: 39_500 }
    const { req } = fakeReq({ published })
    expect(await validatePromoPriceHuf(3_950, promoOpts({ req }))).toBe(
      priceDropMessage('akcios', 3_950, 39_500, 'akcios'),
    )
    expect(await validatePromoPriceHuf(3_950, promoOpts({ req }))).toContain(
      'mint a közzétett akciós ár (39\u00a0500\u00a0Ft) fele',
    )
    expect(await validatePromoPriceHuf(29_900, promoOpts({ req }))).toBe(true)
  })

  it('az élő 4. kurzus változatlan akciós ára (39 500 Ft) más mező mentésekor is átmegy', async () => {
    const published = { ...PAID_PUBLISHED, promoEnabled: true, promoPriceHuf: 39_500 }
    const { req } = fakeReq({ published })
    expect(await validatePromoPriceHuf(39_500, promoOpts({ req, previousValue: 39_500 }))).toBe(
      true,
    )
  })

  it('a csak piszkozat-sorban álló hibás akciós ár nem „régi közzétett”', async () => {
    const draftRow = { ...PAID_PUBLISHED, _status: 'draft', promoEnabled: true, promoPriceHuf: 5 }
    const { req } = fakeReq({ published: draftRow })
    expect(await validatePromoPriceHuf(5, promoOpts({ req, previousValue: 5 }))).toBe(
      PROMO_PRICE_MESSAGE,
    )
    const published = fakeReq({ published: { ...draftRow, _status: 'published' } })
    expect(
      await validatePromoPriceHuf(5, promoOpts({ req: published.req, previousValue: 5 })),
    ).toBe(true)
  })
})

describe('validatePriceInHUFEnabled: a „Fizetős kurzus” pipa kivétele ingyenessé tesz (a-cms-1)', () => {
  function checkboxOpts(extra: Record<string, unknown>): CheckboxOpts {
    const sibling = { priceInHUFEnabled: false, priceInHUF: 79_500 }
    return {
      data: sibling,
      siblingData: sibling,
      operation: 'update',
      id: 1,
      ...extra,
    } as unknown as CheckboxOpts
  }

  it('a 79 500 Ft-os kurzus „szüneteltetése” a pipa kivételével: rövid hiba, amely a pipa alatti megerősítéshez vezet', async () => {
    const { req, count } = fakeReq({ published: PAID_PUBLISHED, orders: 0 })
    const message = await validatePriceInHUFEnabled(false, checkboxOpts({ req }))
    expect(message).toBe(FREE_COURSE_GUARD_MESSAGE)
    expect(isFreeCourseGuardMessage(message)).toBe(true)
    // H8: a buborék egy sor marad (1280 px-en az 547 karakteres változat a
    // teljes fülsort takarta); a részletek a Figyelem dobozban és a súgóban.
    expect(FREE_COURSE_GUARD_MESSAGE.length).toBeLessThanOrEqual(100)
    expect(count).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'orders',
        overrideAccess: true,
        where: {
          and: [{ 'items.product': { equals: 1 } }, { status: { in: ['paid', 'refunded'] } }],
        },
      }),
    )
  })

  it('fizetett vagy visszatérített rendelésnél ár nélkül is hiba', async () => {
    const { req } = fakeReq({ published: { ...PAID_PUBLISHED, priceInHUF: null }, orders: 3 })
    const opts = checkboxOpts({ req, siblingData: { priceInHUFEnabled: false, priceInHUF: null } })
    expect(await validatePriceInHUFEnabled(false, opts)).toBe(FREE_COURSE_GUARD_MESSAGE)
  })

  it('kifejezett megerősítéssel átmegy, és ekkor semmit nem olvas', async () => {
    const { req, findByID, count } = fakeReq()
    const data = { [PRODUCT_CONFIRMATIONS_KEY]: { freeCourse: true } }
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req, data }))).toBe(true)
    expect(findByID).not.toHaveBeenCalled()
    expect(count).not.toHaveBeenCalled()
  })

  it('a már ingyenes kurzus (SOS) és a bekapcsolt pipa szabadon menthető', async () => {
    const free = fakeReq({ published: { ...PAID_PUBLISHED, priceInHUFEnabled: false } })
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req: free.req }))).toBe(true)
    expect(free.count).not.toHaveBeenCalled()
    const on = fakeReq()
    expect(await validatePriceInHUFEnabled(true, checkboxOpts({ req: on.req }))).toBe(true)
    expect(await validatePriceInHUFEnabled(null, checkboxOpts({ req: on.req }))).toBe(true)
    expect(on.findByID).not.toHaveBeenCalled()
  })

  it('a piszkozat- vagy lomtár-sorban kivett pipa nem „már ingyenes” (visszaállítás közzétettként, másolat)', async () => {
    const trashedAt = '2026-09-24T10:00:00.000Z'
    // A lomtárba helyezés validálás nélkül a legutóbbi autosave-es piszkozatot
    // írja a fő sorba (_status: 'draft'); a visszaállítás közzétettként validál.
    const trashedDraft = fakeReq({
      published: {
        ...PAID_PUBLISHED,
        _status: 'draft',
        priceInHUFEnabled: false,
        deletedAt: trashedAt,
      },
      audit: [],
      orders: 0,
    })
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req: trashedDraft.req }))).toBe(
      FREE_COURSE_GUARD_MESSAGE,
    )
    const trashedPublished = fakeReq({
      published: { ...PAID_PUBLISHED, priceInHUFEnabled: false, deletedAt: trashedAt },
      audit: [],
      orders: 0,
    })
    expect(
      await validatePriceInHUFEnabled(false, checkboxOpts({ req: trashedPublished.req })),
    ).toBe(FREE_COURSE_GUARD_MESSAGE)
    const neverPublished = fakeReq({
      published: { ...PAID_PUBLISHED, _status: 'draft', priceInHUFEnabled: false },
      audit: [],
      orders: 0,
    })
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req: neverPublished.req }))).toBe(
      FREE_COURSE_GUARD_MESSAGE,
    )
    // Ár és vásárló nélkül a lomtárból visszaállított ingyenes kurzus közzétehető.
    const freeNoPrice = fakeReq({
      published: {
        ...PAID_PUBLISHED,
        priceInHUFEnabled: false,
        priceInHUF: null,
        deletedAt: trashedAt,
      },
      audit: [],
      created: true,
      orders: 0,
    })
    const noPriceOpts = checkboxOpts({
      req: freeNoPrice.req,
      siblingData: { priceInHUFEnabled: false, priceInHUF: null },
    })
    expect(await validatePriceInHUFEnabled(false, noPriceOpts)).toBe(true)
  })

  it('ár és vásárló nélküli kurzus ingyenessé tehető; új kurzuson nem kérdez', async () => {
    const { req } = fakeReq({ published: { ...PAID_PUBLISHED, priceInHUF: null }, orders: 0 })
    const opts = checkboxOpts({ req, siblingData: { priceInHUFEnabled: false, priceInHUF: null } })
    expect(await validatePriceInHUFEnabled(false, opts)).toBe(true)
    const created = fakeReq()
    expect(
      await validatePriceInHUFEnabled(
        false,
        checkboxOpts({ req: created.req, operation: 'create', id: undefined }),
      ),
    ).toBe(true)
  })

  it('a munkatárs új (create) kurzusa nem indulhat kivett „Fizetős kurzus” pipával', async () => {
    // Payload 3.88-on a munkatárs duplikálása így hozta a tulajdonos kivett
    // pipáját (BRK-D1); 3.90.2-től a mező-jogosultság már a duplikálásnál
    // kiszűri, ez az őr a saját határunkon marad a második védvonal.
    const staffCreate = fakeReq({ role: 'staff' })
    expect(
      await validatePriceInHUFEnabled(
        false,
        checkboxOpts({ req: staffCreate.req, operation: 'create', id: undefined }),
      ),
    ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
  })

  it('H2: a munkatárs közzététele nem teheti ingyenessé a tulajdonos piszkozatban kivett pipájával', async () => {
    // A munkatárs értéke a legutóbbi verzió, vagyis a tulajdonos autosave-es,
    // meg nem erősített piszkozata (priceInHUFEnabled: false).
    const { req } = fakeReq({ role: 'staff', published: PAID_PUBLISHED, orders: 3 })
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req }))).toBe(
      OWNER_ONLY_CHANGE_MESSAGE,
    )
    // A munkatárs által beküldött megerősítés nem számít.
    const forged = fakeReq({ role: 'staff', published: PAID_PUBLISHED, orders: 3 })
    const data = { [PRODUCT_CONFIRMATIONS_KEY]: { freeCourse: true } }
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req: forged.req, data }))).toBe(
      OWNER_ONLY_CHANGE_MESSAGE,
    )
  })

  it('zárás elleni védelem: a munkatárs a már közzétett ingyenes kurzust szabadon közzéteheti', async () => {
    const { req } = fakeReq({
      role: 'staff',
      published: { ...PAID_PUBLISHED, priceInHUFEnabled: false },
    })
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req }))).toBe(true)
  })

  it('rev2: a munkatárs a kivett pipát csak akkor teheti közzé, ha a legutóbb közzétett állapot is ingyenes volt', async () => {
    // A közzététel visszavonása után a fő sor piszkozat; a mérce a napló
    // visszavonás előtti (élő) oldala.
    const free = { ...PAID_PUBLISHED, priceInHUFEnabled: false, priceInHUF: null }
    const unpublishedFree = { ...free, _status: 'draft' }
    const wasFree = fakeReq({
      role: 'staff',
      published: rewritten(unpublishedFree),
      audit: loggedHistory([{ before: free, after: unpublishedFree }]),
      orders: 0,
    })
    const noPrice = { priceInHUFEnabled: false, priceInHUF: null }
    const opts = (req: unknown) => checkboxOpts({ req, siblingData: noPrice, data: noPrice })
    expect(await validatePriceInHUFEnabled(false, opts(wasFree.req))).toBe(true)
    // Soha nem közzétett, ár és rendelés nélküli sor (az admin piszkozat-
    // másolata): a tulajdonos kiveheti a pipát, a munkatárs nem teheti közzé.
    const neverPublished = { ...unpublishedFree }
    const staff = fakeReq({ role: 'staff', published: neverPublished, audit: [], orders: 0 })
    expect(await validatePriceInHUFEnabled(false, opts(staff.req))).toBe(OWNER_ONLY_CHANGE_MESSAGE)
    const owner = fakeReq({ published: neverPublished, audit: [], created: true, orders: 0 })
    expect(await validatePriceInHUFEnabled(false, opts(owner.req))).toBe(true)
  })

  it('„már ingyenes” a tulajdonosnál csak a közzétett fő sor lehet, a napló pillanatképe nem', async () => {
    // Egy téves „már ingyenes” visszavonhatatlan hozzáféréseket adna, ezért a
    // napló (akár régi, ingyenes állapotú) bejegyzése itt nem kivétel.
    const unpublished = { ...PAID_PUBLISHED, _status: 'draft', priceInHUFEnabled: false }
    const { req } = fakeReq({
      published: rewritten(unpublished),
      audit: loggedHistory([
        { before: { ...PAID_PUBLISHED, priceInHUFEnabled: false }, after: unpublished },
      ]),
      orders: 0,
    })
    expect(await validatePriceInHUFEnabled(false, checkboxOpts({ req }))).toBe(
      FREE_COURSE_GUARD_MESSAGE,
    )
  })

  it('fail-closed: olvashatatlan közzétett sor vagy rendelésszám mellett megerősítést kér', async () => {
    const unreadable = fakeReq({ published: 'hiba', orders: 0 })
    expect(
      await validatePriceInHUFEnabled(
        false,
        checkboxOpts({ req: unreadable.req, siblingData: { priceInHUFEnabled: false } }),
      ),
    ).toBe(FREE_COURSE_GUARD_MESSAGE)
    const noCount = fakeReq({ published: { ...PAID_PUBLISHED, priceInHUF: null }, orders: 'hiba' })
    expect(
      await validatePriceInHUFEnabled(
        false,
        checkboxOpts({ req: noCount.req, siblingData: { priceInHUFEnabled: false } }),
      ),
    ).toBe(FREE_COURSE_GUARD_MESSAGE)
  })
})

describe('restoreVersionByNonOwnerStaysDraft: a munkatárs verzió-visszaállítása', () => {
  it('rev3: kérés-tranzakció nélkül (a fő sor nem zárolható) élő kurzuson is piszkozat marad', async () => {
    // A zár nélküli olvasás egy párhuzamos visszavonás mellett elavult élő
    // sort láthat (BRK-RACE, a DB-teszt méri); tranzakció nélkül a zár nem
    // tartana a mentésig, ezért a döntés fail-closed.
    // Az adapter futtatna SQL-t, és van nyitott tranzakciója is, de a kérés
    // nem az övé (nincs `transactionID`): a zár nem a mentés tranzakciójában
    // futna, ezért nem is futhat.
    const { req } = fakeReq({ role: 'staff', published: PAID_PUBLISHED })
    const execute = vi.fn(async () => ({ rows: [] }))
    const db = { execute, sessions: { '1': { db: {} } } }
    const hook = restoreVersionByNonOwnerStaysDraft as unknown as (args: unknown) => unknown
    const result = await hook({
      data: { _status: 'published', shortDescription: 'Régi leírás.' },
      operation: 'update',
      originalDoc: { id: 1 },
      req: { ...req, payload: { ...req.payload, db }, context: { isRestoringVersion: true } },
    })
    expect(execute).not.toHaveBeenCalled()
    expect(result).toEqual({ _status: 'draft', shortDescription: 'Régi leírás.' })
  })
})

describe('validatePromoEnd: új akciót csak záró nappal (a-cms-9)', () => {
  function dateOpts(extra: Record<string, unknown>, sibling: Record<string, unknown>): DateOpts {
    return {
      data: sibling,
      siblingData: sibling,
      operation: 'update',
      id: 4,
      ...extra,
    } as unknown as DateOpts
  }

  it('új kurzuson bekapcsolt akció vég nélkül: hiba', async () => {
    const { req } = fakeReq()
    expect(
      await validatePromoEnd(
        null,
        dateOpts({ req, operation: 'create', id: undefined }, { promoEnabled: true }),
      ),
    ).toBe(PROMO_END_REQUIRED_MESSAGE)
  })

  it('eddig kikapcsolt vagy véggel közzétett akció vég nélkül: hiba', async () => {
    const off = fakeReq({ published: PAID_PUBLISHED })
    expect(await validatePromoEnd(null, dateOpts({ req: off.req }, { promoEnabled: true }))).toBe(
      PROMO_END_REQUIRED_MESSAGE,
    )
    const ended = fakeReq({
      published: { ...PAID_PUBLISHED, promoEnabled: true, promoEnd: '2026-10-31T12:00:00.000Z' },
    })
    expect(await validatePromoEnd(null, dateOpts({ req: ended.req }, { promoEnabled: true }))).toBe(
      PROMO_END_REQUIRED_MESSAGE,
    )
  })

  it('egy élő, vég nélküli akciós kurzus másolata (piszkozat-sor) közzétételkor véget kér', async () => {
    // A Payload duplikálása a fő sorba ír, _status: 'draft'-tal, validálás nélkül.
    const bare = fakeReq({ published: { _status: 'draft', promoEnabled: true, promoEnd: null } })
    expect(await validatePromoEnd(null, dateOpts({ req: bare.req }, { promoEnabled: true }))).toBe(
      PROMO_END_REQUIRED_MESSAGE,
    )
    const copyRow = {
      ...PAID_PUBLISHED,
      _status: 'draft',
      promoEnabled: true,
      promoEnd: null,
      promoPriceHuf: 39_500,
    }
    // A másolatnak csak a létrehozás naplóbejegyzése van, közzétett állapot nélkül.
    const copyOfProduct4 = fakeReq({ published: copyRow, audit: [{ after: copyRow }] })
    expect(
      await validatePromoEnd(null, dateOpts({ req: copyOfProduct4.req }, { promoEnabled: true })),
    ).toBe(PROMO_END_REQUIRED_MESSAGE)
  })

  it('a már közzétett, vég nélküli akció (az élő 4. kurzus) más mező mentésekor átmegy', async () => {
    const { req } = fakeReq({
      published: { ...PAID_PUBLISHED, promoEnabled: true, promoEnd: null, promoPriceHuf: 39_500 },
    })
    expect(await validatePromoEnd(null, dateOpts({ req }, { promoEnabled: true }))).toBe(true)
  })

  it('megadott vég és kikapcsolt akció: nincs hiba és nincs olvasás', async () => {
    const { req, findByID } = fakeReq()
    expect(
      validatePromoEnd(
        new Date('2026-12-31T12:00:00.000Z'),
        dateOpts({ req }, { promoEnabled: true }),
      ),
    ).toBe(true)
    expect(validatePromoEnd(null, dateOpts({ req }, { promoEnabled: false }))).toBe(true)
    expect(findByID).not.toHaveBeenCalled()
  })

  it('H2: a munkatárs a tulajdonos vég nélküli akció-piszkozatát nem teheti közzé, a meglévőt igen', async () => {
    const draftOnly = fakeReq({ role: 'staff', published: PAID_PUBLISHED })
    expect(
      await validatePromoEnd(null, dateOpts({ req: draftOnly.req }, { promoEnabled: true })),
    ).toBe(OWNER_ONLY_CHANGE_MESSAGE)
    const live = fakeReq({
      role: 'staff',
      published: { ...PAID_PUBLISHED, promoEnabled: true, promoEnd: null, promoPriceHuf: 39_500 },
    })
    expect(await validatePromoEnd(null, dateOpts({ req: live.req }, { promoEnabled: true }))).toBe(
      true,
    )
  })

  it('H3: a közzététel visszavonása után a meglévő, vég nélküli akció újra közzétehető', async () => {
    const product4 = {
      ...PAID_PUBLISHED,
      promoEnabled: true,
      promoEnd: null,
      promoPriceHuf: 39_500,
    }
    const unpublished = { ...product4, _status: 'draft' }
    const { req } = fakeReq({
      published: rewritten(unpublished),
      audit: loggedHistory([{ before: product4, after: unpublished }]),
    })
    expect(await validatePromoEnd(null, dateOpts({ req }, { promoEnabled: true }))).toBe(true)
    // Ha az utolsó közzétett állapotban nem volt vég nélküli akció, ez új akció.
    const added = fakeReq({
      published: rewritten(unpublished),
      audit: loggedHistory([{ before: PAID_PUBLISHED, after: unpublished }]),
    })
    expect(await validatePromoEnd(null, dateOpts({ req: added.req }, { promoEnabled: true }))).toBe(
      PROMO_END_REQUIRED_MESSAGE,
    )
  })

  it('olvasási hiba: fail-closed, hibát ad', async () => {
    const { req } = fakeReq({ published: 'hiba' })
    expect(await validatePromoEnd(null, dateOpts({ req }, { promoEnabled: true }))).toBe(
      PROMO_END_REQUIRED_MESSAGE,
    )
  })
})

describe('readProductConfirmations: csak a várt alakú megerősítés számít', () => {
  it('ismeretlen alak és kulcs eldobva', () => {
    expect(readProductConfirmations(null)).toEqual({})
    expect(readProductConfirmations([1])).toEqual({})
    expect(
      readProductConfirmations({
        priceInHUF: '29900',
        promoPriceHuf: 19.5,
        freeCourse: 'igen',
        egyeb: true,
      }),
    ).toEqual({})
    expect(
      readProductConfirmations({ priceInHUF: 29_900, promoPriceHuf: 19_900, freeCourse: true }),
    ).toEqual({ priceInHUF: 29_900, promoPriceHuf: 19_900, freeCourse: true })
  })
})

describe('products collection: a plugin ár-mezőinek bekötése', () => {
  async function build() {
    return runtime.override!({
      defaultCollection: {
        slug: 'products',
        fields: [
          {
            type: 'group',
            fields: [
              {
                type: 'row',
                fields: [
                  {
                    type: 'checkbox',
                    name: 'priceInHUFEnabled',
                    admin: { style: { flex: '0 0 auto' } },
                  },
                  {
                    type: 'number',
                    name: 'priceInHUF',
                    admin: {
                      readOnly: true,
                      components: {
                        Cell: '@payloadcms/plugin-ecommerce/client#PriceCell',
                        Field: '@payloadcms/plugin-ecommerce/rsc#PriceInput',
                      },
                    },
                  },
                ],
              },
            ],
          },
        ],
        versions: { drafts: { autosave: true } },
      },
    })
  }

  function flatten(fields: Field[]): Map<string, Field> {
    const out = new Map<string, Field>()
    for (const field of fields) {
      if ('name' in field && typeof field.name === 'string') out.set(field.name, field)
      if ('fields' in field) for (const [k, v] of flatten(field.fields)) out.set(k, v)
      if (field.type === 'tabs')
        for (const tab of field.tabs) for (const [k, v] of flatten(tab.fields)) out.set(k, v)
    }
    return out
  }

  const descriptionOf = (field: Field | undefined): string =>
    String((field?.admin as { description?: unknown } | undefined)?.description ?? '')

  it('Ár (Ft): saját validátor és forintos beviteli mező, a cella, a readOnly és az access marad', async () => {
    const price = flatten((await build()).fields).get('priceInHUF')
    expect(price?.type).toBe('number')
    expect(price && 'validate' in price ? price.validate : undefined).toBe(validatePriceInHUF)
    expect(price?.admin?.components?.Field).toEqual({
      path: '/components/admin/HufPriceField#HufPriceField',
      clientProps: { kind: 'rendes' },
    })
    expect(price?.admin?.components?.Cell).toBe('@payloadcms/plugin-ecommerce/client#PriceCell')
    expect((price?.admin as { readOnly?: boolean }).readOnly).toBe(true)
    // Témakurzuson a munkatárs is (tulajdonosi döntés, 2026-11-28).
    expect(price && 'access' in price ? price.access?.update : undefined).toBe(
      ownerOrStaffOnTopicCourseFieldAccess,
    )
    expect(price && 'access' in price ? price.access?.create : undefined).toBe(isOwnerFieldAccess)
    expect(descriptionOf(price)).toContain('legalább 10 Ft')
  })

  it('Fizetős kurzus: új felirat, a súgó kimondja az ingyenességet és az Archivált utat', async () => {
    const enabled = flatten((await build()).fields).get('priceInHUFEnabled')
    expect(enabled).toMatchObject({ label: 'Fizetős kurzus' })
    expect(enabled && 'validate' in enabled ? enabled.validate : undefined).toBe(
      validatePriceInHUFEnabled,
    )
    expect(enabled?.admin?.components?.Field).toEqual({
      path: '/components/admin/HufPriceField#PaidCourseField',
    })
    expect((enabled?.admin as { style?: unknown }).style).toEqual({ flex: '0 0 auto' })
    expect(enabled && 'access' in enabled ? enabled.access?.update : undefined).toBe(
      ownerOrStaffOnTopicCourseFieldAccess,
    )
    const description = descriptionOf(enabled)
    expect(description).toContain('Pipa nélkül a kurzus ingyenes')
    expect(description).toContain('bárki megkapja')
    expect(description).toContain('„Archivált”')
    expect(description).toContain('„Piszkozat”')
    expect(description).not.toContain('nem vásárolható meg')
  })

  it('Akciós ár: ugyanaz a beviteli mező, akciós változatban; a Hozzáférés hossza figyelmeztet', async () => {
    const fields = flatten((await build()).fields)
    const promo = fields.get('promoPriceHuf')
    expect(promo?.admin?.components?.Field).toEqual({
      path: '/components/admin/HufPriceField#HufPriceField',
      clientProps: { kind: 'akcios' },
    })
    expect(descriptionOf(promo)).toContain('legalább 10 Ft')
    const duration = descriptionOf(fields.get('accessDurationDays'))
    expect(duration).toContain('a módosítás a korábbi vásárlókra is érvényes')
    expect(duration).toContain('365 napra')
    expect(descriptionOf(fields.get('promoEnd'))).toContain('Bekapcsolt akciónál kötelező')
  })

  it('a felületi szövegekben nincs gondolatjel, ASCII idézőjel vagy verzál szó', () => {
    for (const text of [
      PRICE_MESSAGE,
      PROMO_PRICE_MESSAGE,
      PROMO_END_REQUIRED_MESSAGE,
      FREE_COURSE_GUARD_MESSAGE,
      OWNER_ONLY_CHANGE_MESSAGE,
      priceDropMessage('akcios', 3_950, 39_500),
      priceDropMessage('rendes', 7_950, 79_500, 'rendes', 'eddigi'),
      unknownPriceReferenceMessage('akcios', 3_950),
    ]) {
      expect(text).not.toMatch(/[–—"]/)
      expect(text).not.toMatch(/(?<![\p{L}])[A-ZÁÉÍÓÖŐÚÜŰ]{2,}(?![\p{L}])/u)
      expect(text).not.toContain('vevő')
    }
  })
})

/**
 * A két új admin-komponens a generált importMap-ben (payload generate:importmap).
 * Hiányzó bejegyzésnél a Payload a mezőt nem tudja kirajzolni, és az Ár (Ft)
 * mező eltűnne a szerkesztőből; ez az őr ezt a lépést kéri számon.
 */
describe('generált importMap: az új ár-komponensek be vannak kötve', () => {
  const source = readFileSync(
    new URL('../app/(payload)/admin/importMap.js', import.meta.url),
    'utf8',
  )

  it.each(['HufPriceField', 'PaidCourseField'])('%s', (name) => {
    const entry = new RegExp(`"/components/admin/HufPriceField#${name}": (\\w+),`).exec(source)
    expect(entry, name).not.toBeNull()
    expect(source).toContain(
      `import { ${name} as ${entry?.[1]} } from '../../../components/admin/HufPriceField'`,
    )
  })
})
