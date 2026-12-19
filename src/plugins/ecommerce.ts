import { sql, type SQL } from '@payloadcms/db-postgres/drizzle'
import { ecommercePlugin } from '@payloadcms/plugin-ecommerce'
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import type { CollectionOverride, Currency } from '@payloadcms/plugin-ecommerce/types'
import type { JSONSchema4 } from 'json-schema'
import { APIError, appendVersionToQueryKey, getLatestCollectionVersion, NotFound } from 'payload'
import type {
  CheckboxFieldValidation,
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
  Config,
  DateFieldValidation,
  Field,
  FieldAccess,
  NumberFieldSingleValidation,
  PayloadRequest,
  SanitizedCollectionConfig,
  Where,
} from 'payload'

import {
  adminOrPublishedStatus,
  applyCollectionAccessPolicies,
  isAdmin,
  isAdminFieldAccess,
  isDocumentOwner,
  isOwnerFieldAccess,
  ownerOrStaffOnTopicCourseFieldAccess,
  staffMayEditTopicCourse,
  denyFieldWrite,
  streamAssetReadAccess,
} from '../access'
import { revalidateMenusCache } from '../collections/Menus'
import { indexNowAfterChange } from '../lib/indexnow'
import { coursePackage } from '../blocks/CoursePackage'
import { KEP_CSERE_SUGO } from '../blocks/kep-csere'
import {
  FREE_COURSE_GUARD_MESSAGE,
  MIN_PRICE_HUF,
  OWNER_ONLY_CHANGE_MESSAGE,
  PRICE_MESSAGE,
  PRODUCT_CONFIRMATIONS_KEY,
  PROMO_END_REQUIRED_MESSAGE,
  isPriceDrop,
  positivePriceOrNull,
  priceDropMessage,
  readProductConfirmations,
  type PriceFieldKind,
  type PriceReferenceSource,
  type ProductChangeConfirmations,
} from '../components/admin/huf-price'
import { preventCourseDeletionWithFiles } from '../access/courseFileDelete'
import { courseMaterialsField } from '../fields/course-materials'
import { courseModulesField } from '../fields/course-modules'
import { seoKeywordsField } from '../fields/seo-keywords'
import { deleteCourseProgressOnParentDelete } from '../lib/course-progress/cleanup'
import { courseSlugField } from '../fields/course-slug'
import { pageLayoutField, parentCoursesField } from '../fields/course-family'
import { hasOwnerRole } from '../access/roles'
import {
  courseFamilyGuard,
  courseWithTopicsIsNotDeleted,
  courseWithTopicsStaysOutOfTrash,
  topicPublishNeedsPrice,
} from '../lib/course-family-guard'
import {
  DUPLICATE_SKU_PUBLISH_MESSAGE,
  hasDuplicateSkuSuffix,
  isTopicCourse,
  parentCourseIdsOf,
} from '../lib/course-family'
import {
  TEMAKURZUS_SZULO_AR_ISMERETLEN_UZENET,
  temakurzusLegkisebbAra,
  temakurzusLegkisebbArUzenet,
} from '../lib/temakurzus/legkisebb-ar'
import { forceDraftVersionOnDuplicate } from '../lib/duplicate'
import { budapestDateString } from '../lib/date/budapest'
import { formatPriceHuf } from '../lib/format-price'
import { logger } from '../lib/logger'
import { orderIntegrityBeforeChange } from '../lib/order-integrity'
import { withoutPluginPaymentEndpoints } from '../lib/payments/barion-adapter'
import { buildAdminPreviewUrl } from '../lib/preview/preview-target'
import { KURZUS_KARTYA } from '../lib/admin/kurzus-kartyak'

/**
 * Az „Akciós megjelenés” csoport mezői (WP58). Lapos nevek (collapsible, nem
 * group), hogy a tárolt útvonal és a `resolveCoursePromo` bemenete egy legyen.
 */
export const coursePromoFieldNames = [
  'promoEnabled',
  'promoStart',
  'promoEnd',
  'promoPriceHuf',
  'promoOriginalPriceHuf',
  'promoStatusPanel',
] as const

const coursePromoFieldNameSet: ReadonlySet<string> = new Set(coursePromoFieldNames)

/** A collapsible-nek nincs neve: a benne lévő promo-mezők alapján ismerjük fel. */
const isCoursePromoCollapsible = (field: Field): boolean =>
  field.type === 'collapsible' &&
  field.fields.some((inner) => 'name' in inner && coursePromoFieldNameSet.has(inner.name))

/**
 * A kurzusszerkesztő bal hasábja egymás alatti, névtelen csukható dobozokból
 * áll (a tulajdonos 2026-12-19-i döntése, „B” terv). A névtelen collapsible,
 * mint korábban a névtelen fül, csak elrendezés: a tárolt útvonal, a séma és a
 * mezőobjektumok (az access-függvényekkel együtt) változatlanok. A ritkán kellő
 * belső mezők és a haladás egy alapból csukott dobozba kerülnek, a tananyag
 * doboza a fejlécében összegez (NN/g, Progressive Disclosure:
 * https://www.nngroup.com/articles/progressive-disclosure/; Polaris, Layout:
 * https://polaris.shopify.com/components/layout-and-structure/layout).
 * Az oldalsáv mezői és a lap tetejének tájékoztatója dobozon kívül maradnak.
 * A kötelező Kategória az Alapadatokban áll, a „Kinek szól” mellett: a csukott
 * „Ritkán kell” dobozban a hibája rejtve maradt volna. A „Rejtett kurzus” az
 * „Ár és hozzáférés” dobozba tartozik (a „B” terv szerint).
 */
function courseEditorCards(fields: Field[]): Field[] {
  const root: Field[] = []
  const cards = [
    { label: KURZUS_KARTYA.alapadatok, fields: [] as Field[] },
    { label: KURZUS_KARTYA.ar, fields: [] as Field[] },
    { label: KURZUS_KARTYA.kurzusoldal, fields: [] as Field[] },
    { label: KURZUS_KARTYA.tananyag, fields: [] as Field[] },
    { label: KURZUS_KARTYA.ritkan, fields: [] as Field[] },
  ]
  for (const field of fields) {
    const name = 'name' in field ? field.name : undefined
    if (field.admin?.position === 'sidebar' || name === 'courseEditorNotices') {
      root.push(field)
      continue
    }
    const card = ['sku', 'courseProgressPanel'].includes(name ?? '')
      ? 4
      : ['temakurzusLeckek', 'modules', 'materials', 'videos'].includes(name ?? '')
        ? 3
        : name === 'accessDurationDays' ||
            name === 'unlisted' ||
            name === 'parentCourses' ||
            name === 'topicCoursesPanel' ||
            (name !== undefined && coursePromoFieldNameSet.has(name)) ||
            isCoursePromoCollapsible(field) ||
            !name
          ? 1
          : ['displayTitle', 'slug', 'audience', 'category'].includes(name)
            ? 0
            : 2
    cards[card].fields.push(field)
  }
  return [
    ...root,
    ...cards
      .filter((card) => card.fields.length > 0)
      .map((card): Field => ({
        type: 'collapsible',
        label: card.label,
        fields: card.fields,
        admin: {
          className: 'kc-kartya',
          initCollapsed:
            card.label === KURZUS_KARTYA.tananyag || card.label === KURZUS_KARTYA.ritkan,
          components: {
            Label:
              card.label === KURZUS_KARTYA.tananyag
                ? '/components/admin/kurzusszerkeszto/KartyaCim#TananyagKartyaCim'
                : '/components/admin/kurzusszerkeszto/KartyaCim#KartyaCim',
          },
        },
      })),
  ]
}

/**
 * HUF deviza — a forintban nincs tizedesjegy (decimals: 0).
 */
export const HUF: Currency = {
  code: 'HUF',
  decimals: 0,
  label: 'Magyar forint',
  symbol: 'Ft',
}

/**
 * Az access-függvények az src/access/ központi modulból jönnek (T-011).
 * A plugin kötelező bekötése:
 * - isAdmin = staff+owner (a rendszer "admin" szintje)
 * - adminOnlyFieldAccess: a plugin pénzügyi default mezői (pl. amount,
 *   transactions) csak staff+owner-nek látszanak
 * - adminOrPublishedStatus: products read — staff/owner draftot is lát,
 *   mások csak a published draft-verziót (`_status` mező!)
 * - isDocumentOwner: customer csak a saját orders/carts dokumentumait
 */
const adminOnlyFieldAccess = isAdminFieldAccess

/**
 * Az akció időablakának mezői (pipa, kezdet, vég): mivel ezek döntik el a
 * fizetendő árat, az Ár mezővel azonos owner-only írás védi őket (T-011).
 * Olvasásuk nyitott, mert a kurzusoldal és a kártya ebből számol.
 */
const promoWindowFieldAccess = {
  create: isOwnerFieldAccess,
  update: isOwnerFieldAccess,
}

export const validateAccessDurationDays: NumberFieldSingleValidation = (
  value,
  { operation, previousValue },
) => {
  if (value === null || value === undefined || (Number.isSafeInteger(value) && value > 0)) {
    return true
  }
  // Régi 0/negatív sor más mezőjének mentése nem törhet el. Új create,
  // illetve az érték tényleges módosítása viszont mindig fail-closed.
  if (operation === 'update' && value === previousValue) {
    return true
  }
  return 'A hozzáférés hossza csak pozitív egész nap lehet, vagy hagyd üresen.'
}

const toValidDate = (value: unknown): Date | null => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value !== 'string' || value.length === 0) {
    return null
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export const PROMO_END_BEFORE_START_MESSAGE =
  'Az akció vége nem lehet a kezdete előtt. Adj meg a kezdettel azonos vagy későbbi napot.'

/** A validátorok közös bemenete (a Payload validate-opcióinak az itt olvasott része). */
interface GuardOptions {
  data?: unknown
  siblingData?: unknown
  id?: number | string
  operation?: string
  overrideAccess?: boolean
  previousValue?: unknown
  req?: PayloadRequest
}

/**
 * Ki adhat megerősítést: a tulajdonos, aki a kurzus ár-, ingyenesség- és
 * akció-mezőit írhatja (T-011). Rendszerfolyamat (overrideAccess) és req
 * nélküli hívás tulajdonosként számít.
 *
 * r2-termekor (H2): ez NEM zárja ki a munkatársat az őrökből. A Payload a
 * munkatárs által nem írható mező beküldött értékét eldobja, és a tárolt
 * értéket teszi a helyére (payload/dist/fields/hooks/beforeValidate/
 * promise.js, access → getFallbackValue). A tárolt érték viszont a LEGUTÓBBI
 * VERZIÓ, autosave mellett tehát a tulajdonos piszkozata is lehet
 * (payload/dist/collections/operations/utilities/update.js: originalDoc =
 * getLatestCollectionVersion). Amikor az őrök a munkatársnál feltétel nélkül
 * átengedtek, a munkatárs Közzététel gombja a tulajdonos meg nem erősített,
 * piszkozatban hagyott ingyenes-, ár- vagy akció-módosítását vitte élesbe
 * (mérve valódi Payload + Postgres mellett). Ezért az őrök mindenkinél
 * ugyanúgy futnak; a zárás elleni védelmet a változatlan, már közzétett érték
 * kivételei adják (a munkatársnál a tárolt érték mindig a változatlan).
 * Megerősítést viszont csak a tulajdonos adhat: a beküldött adatban bárki
 * küldhetne `kcMegerositesek`-et.
 */
async function ownerMayWrite(options: GuardOptions): Promise<boolean> {
  const { overrideAccess, req, data, siblingData, id } = options
  if (overrideAccess === true || req === undefined) return true
  return Boolean(
    await isOwnerFieldAccess({
      req,
      data: data as Record<string, unknown> | undefined,
      siblingData: siblingData as Record<string, unknown> | undefined,
      id,
    }),
  )
}

/**
 * A munkatárs témakurzuson az árat is beállíthatja (tulajdonosi döntés,
 * 2026-11-28). Megerősítést (ingyenessé tétel, árcsökkentés) továbbra is
 * csak a tulajdonos adhat (`ownerMayWrite`). A `data` a validálásnál már a
 * tárolt sorral összefésült adat, és a `parentCourses` mezőt a munkatárs nem
 * írhatja, így itt a tárolt érték áll.
 */
function staffMayEditTopicCourseIn(options: GuardOptions): boolean {
  if (options.operation !== 'update') return false
  return staffMayEditTopicCourse(options.req?.user, options.data)
}

/**
 * Az őr elutasító üzenete. A tulajdonos a teendőt kapja (javítsa vagy
 * erősítse meg); a munkatárs azt, hogy ezt csak a tulajdonos teheti közzé,
 * mert ő a mezőt nem írhatja át, és megerősítést sem adhat.
 */
async function refusalFor(options: GuardOptions, ownerMessage: string): Promise<string> {
  return (await ownerMayWrite(options)) ? ownerMessage : OWNER_ONLY_CHANGE_MESSAGE
}

type PublishedProduct = Record<string, unknown>

/**
 * A fő táblában álló kurzus-sor ár- és akció-mezői, bármilyen `_status`
 * mellett. A products autosave-es piszkozatot használ, ezért a Payload
 * `previousValue`-ja a legutóbbi PISZKOZAT értéke (payload/dist/collections/
 * operations/utilities/update.js: originalDoc = getLatestCollectionVersion).
 * Ha a tulajdonos beír egy hibás árat, az autosave validálás nélkül elmenti a
 * piszkozatba, és közzétételkor a `previousValue` már ezt a hibás árat mutatná
 * „változatlannak”. A közzétett érték dönti el, mi a régi ár.
 *
 * Visszatérés: `undefined`, ha nem olvasható (fail-closed: a hívó ilyenkor
 * nem tekinti az értéket réginek). A `trash: true` a lomtárból visszaállított
 * kurzust is megtalálja.
 */
async function readProductRow(
  req: PayloadRequest | undefined,
  id: number | string | undefined,
): Promise<PublishedProduct | undefined> {
  if (id === undefined || typeof req?.payload?.findByID !== 'function') return undefined
  try {
    const row = await req.payload.findByID({
      collection: 'products',
      id,
      depth: 0,
      draft: false,
      overrideAccess: true,
      req,
      trash: true,
      select: {
        _status: true,
        deletedAt: true,
        priceInHUF: true,
        priceInHUFEnabled: true,
        promoEnabled: true,
        promoEnd: true,
        promoPriceHuf: true,
        updatedAt: true,
      },
    })
    return row as unknown as PublishedProduct
  } catch {
    return undefined
  }
}

/**
 * A fő tábla sora csak `_status === 'published'` mellett közzétett érték. A
 * fő táblába validálás nélkül is kerül adat, `_status: 'draft'`-tal: a
 * duplikálás (a Payload duplicate végpontja alapból draft=true, a
 * createOperation a másolatot a fő táblába írja, create.js), a lomtárba
 * helyezés (a PATCH a legutóbbi autosave-es piszkozatot írja a fő sorba,
 * update.js skipValidation) és a közzététel visszavonása. Az ilyen sor értékét
 * egyik őr sem tekintheti a vásárló által látott, már elfogadott állapotnak.
 * Hogy a validálás nélküli írás `_status: 'published'`-et se hagyhasson a fő
 * sorban, azt a unpublishAndRestoreWritesStayDraft és a trashWritesStayDraft
 * hook biztosítja (lásd ott).
 */
function isPublishedRow(
  published: PublishedProduct | null | undefined,
): published is PublishedProduct {
  return published?._status === 'published'
}

/** A sor a lomtárban van (a Payload trash `deletedAt` mezője ki van töltve). */
function isTrashedRow(published: PublishedProduct): boolean {
  return published.deletedAt !== null && published.deletedAt !== undefined
}

/**
 * Élő, a vásárló által látott (vagy a visszavonás előtt látott) állapot:
 * közzétett és nem lomtárban lévő sor. A lomtárba tett sor soha nem
 * viszonyítási alap, akkor sem, ha `_status`-a 'published': a lomtár írását
 * a Payload nem validálja, így abban a sorban (és a naplóbejegyzés „after”
 * oldalán) meg nem erősített piszkozat-érték is állhat (mérve: a kézzel
 * összerakott `{ deletedAt, _status: 'published' }` után a visszaállítás a
 * piszkozat 5 Ft-os árát „változatlan, közzétett” értéknek vette).
 */
function isLivePublishedRow(
  published: PublishedProduct | null | undefined,
): published is PublishedProduct {
  return isPublishedRow(published) && !isTrashedRow(published)
}

/** A pillanatkép-keresés lapmérete (a napló kurzus-bejegyzéseit lapozza, a legújabbal kezdve). */
const LAST_PUBLISHED_PAGE_SIZE = 20

const asRecord = (value: unknown): PublishedProduct | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as PublishedProduct)
    : null

/** Két időpont ugyanaz a pillanat-e; olvashatatlan érték sosem egyezik. */
function sameInstant(left: unknown, right: unknown): boolean {
  const a = toValidDate(left)
  const b = toValidDate(right)
  return a !== null && b !== null && a.getTime() === b.getTime()
}

/**
 * A napló szerinti legutóbb közzétett állapot keresésének eredménye:
 * - `snapshot`: megvan, és a fő sort azóta csak naplózott írás érte;
 * - `none`: a naplóban nincs élő, közzétett oldal;
 * - `unverified`: van pillanatkép, de nem bizonyos, hogy ez a legutóbb
 *   közzétett állapot: utána a fő sort legalább egyszer naplózatlanul írták
 *   (elveszett bejegyzés), vagy a pillanatkép egy párhuzamos írás előtti,
 *   elavult olvasás.
 */
type SnapshotLookup =
  { kind: 'snapshot'; snapshot: PublishedProduct } | { kind: 'none' } | { kind: 'unverified' }

/**
 * A kurzus LEGUTÓBB KÖZZÉTETT állapota, ha a fő sor most nem közzétett
 * (r2-termekor, H3). A közzététel visszavonása (az admin UnpublishButton-ja:
 * PATCH `?unpublishAllLocales=true`, `_status: 'draft'`) a fő sort validálás
 * nélkül piszkozatra írja, a lomtárba helyezés pedig a piszkozatot írja oda.
 * A verziótábla nem megbízható forrás: a visszavonás a legutóbbi verziót
 * helyben felülírja (payload/dist/versions/saveVersion.js → updateLatestVersion),
 * és ha ez a közzétett volt, a `_products_v`-ben nem marad közzétett változat
 * (mérve: az egyetlen közzétett verzió `_status`-a draftra váltott).
 *
 * A műveletnapló igen: a létrehozást, a közzétételt, a visszavonást, a
 * lomtárat és a visszaállítást a fő sor előtte/utána állapotával naplózzuk
 * (src/plugins/audit.ts, a-cms-12), a bejegyzést csak a rendszer írhatja
 * (src/collections/AuditLogs.ts). A legfrissebb bejegyzés, amelynek egyik
 * oldala élő (közzétett, nem lomtárban lévő) sor, a legutóbb közzétett
 * állapot: az utolsó közzététel utáni sor („after”, a bejegyzésen belül ez az
 * újabb), vagy a visszavonás, lomtárba helyezés előtti („before”). Olvasási
 * hiba: kivétel (a hívó ilyenkor ismeretlen mércét ad, lásd productReference).
 *
 * PR #305 rev2 (breaker, BRK305-1/2): a pillanatkép csak akkor mérce, ha a fő
 * sort utána egyetlen naplózatlan írás sem érte. Közzétettként létrehozott
 * kurzusnál (restore-legacy-content, seed, szkriptek) a létrehozás
 * bejegyzésének „after” oldala is élő sor; ha a későbbi közzététel és
 * visszavonás bejegyzése elvész, ez az elavult ár (vagy „ingyenes”) lett
 * volna a mérce. A Payload a fő sor minden írásánál az `updatedAt`-et a
 * pillanatnyi időre állítja (update.js, restoreVersion.js), a bejegyzés két
 * oldala pedig a fő sor írás előtti és utáni állapota. A lánc tehát
 * hiánytalan, ha a legújabb bejegyzés „after” `updatedAt`-je a fő soré, és
 * minden bejegyzés „after” `updatedAt`-je a nála újabb bejegyzés „before”
 * `updatedAt`-je, egészen a pillanatképet adó bejegyzésig. Bármely hézag
 * (elveszett bejegyzés, olvashatatlan idő, a régi, verzió-alakú bejegyzés):
 * `unverified`. Egy naplózatlan írás (például egy szkript nem piszkozat-mentése
 * a visszavont kurzuson) így egyszer tulajdonosi megerősítést kér: ez a
 * biztonságos irány.
 *
 * Hiánytalan lánc mellett a pillanatkép mindig egy bejegyzés „before” oldala:
 * a nem élő fő sorhoz láncolt legújabb bejegyzés „after” oldala maga is a
 * nem élő sor, és minden régebbi „after” ugyanaz a sor-írás, mint az újabb
 * bejegyzés (nem élő) „before” oldala. Az „after” oldal tehát csak hézagos
 * láncban lehet élő (ekkor `unverified`); hogy egy bejegyzésen belül az
 * „after” az újabb állapot, az hiánytalan láncnál nem figyelhető meg.
 *
 * PR #305 rev1-b (breaker, B1): a „before” oldalt a napló a mentés előtt
 * olvassa (src/plugins/audit.ts auditProductBeforeChange); sorzár nélkül ez
 * párhuzamos mentésnél elavult lehet. Ha a tulajdonos közzétett áremelése és a
 * munkatárs visszavonása egyszerre fut, a visszavonás a sorzárra vár, a
 * „before” oldala viszont még az emelés előtti ár; az emelés bejegyzése a
 * nála régebbi. Ezért a „before” pillanatkép csak akkor mérce, ha a következő
 * (régebbi) bejegyzés „after” oldala nem későbbi írás nála; ha későbbi, a
 * pillanatkép elavult: `unverified`. Olvashatatlan idő (bármelyik oldalon)
 * a lánc szabálya szerint szintén `unverified`. Azonos időt nem várunk el:
 * egy élő kurzus naplózatlan mentése (például csak a cím változik) a két
 * bejegyzés között szabályos, és a visszavonás „before” oldala ekkor is a
 * friss sor.
 *
 * PR #305 rev2-b (breaker X1): ez az utólagos felismerés csak a NAPLÓZOTT
 * párhuzamos írást látja. A naplózatlan írás (a tulajdonos élő kurzuson futó
 * verzió-visszaállítása) után a régebbi bejegyzés „after” oldala nem későbbi,
 * így az elavult „before” mérce lett volna. Ezért a „before” olvasása ma
 * sorzár mögött fut (productUpdateLocksRow), és nem lehet elavult; ez az
 * ellenőrzés a zár nélküli (kérés-tranzakció nélküli) mentésekre marad.
 *
 * A lekérdezés a kurzus minden bejegyzését lapozza (a lánchoz a közzétett oldal
 * nélküli lomtár- és visszaállítás-bejegyzések is kellenek), amíg élő oldalt
 * nem talál. Rögzített ablak nem jó: minden lomtár + „visszaállítás
 * piszkozatként” kör két bejegyzést ír, és néhány ilyen kör kitolná az
 * ablakból a közzétett állapotot.
 */
async function findLastPublishedSnapshot(
  req: PayloadRequest | undefined,
  id: number | string,
  row: PublishedProduct,
): Promise<SnapshotLookup> {
  if (typeof req?.payload?.find !== 'function') {
    throw new Error('a műveletnapló nem olvasható')
  }
  // A lánc következő elvárt pontja: a fő sor, majd mindig az előző (újabb)
  // bejegyzés „before” oldalának írási ideje.
  let expectedWrittenAt: unknown = row.updatedAt
  let intact = true
  // A hiánytalan láncon talált „before” pillanatkép; a következő (régebbi)
  // bejegyzés dönti el, hogy nem elavult-e.
  let found: PublishedProduct | null = null
  for (let page = 1; ; page += 1) {
    const result = await req.payload.find({
      collection: 'audit-logs',
      where: {
        and: [{ entityType: { equals: 'products' } }, { entityId: { equals: String(id) } }],
      },
      sort: ['-createdAt', '-id'],
      limit: LAST_PUBLISHED_PAGE_SIZE,
      page,
      depth: 0,
      overrideAccess: true,
      req,
      select: { before: true, after: true },
    })
    for (const entry of result.docs) {
      const after = asRecord(entry.after)
      const before = asRecord(entry.before)
      if (found !== null) {
        const olderWrittenAt = toValidDate(after?.updatedAt)
        const foundWrittenAt = toValidDate(found.updatedAt)
        return olderWrittenAt === null ||
          foundWrittenAt === null ||
          olderWrittenAt.getTime() > foundWrittenAt.getTime()
          ? { kind: 'unverified' }
          : { kind: 'snapshot', snapshot: found }
      }
      intact = intact && sameInstant(after?.updatedAt, expectedWrittenAt)
      if (isLivePublishedRow(after)) {
        return intact ? { kind: 'snapshot', snapshot: after } : { kind: 'unverified' }
      }
      expectedWrittenAt = before?.updatedAt
      if (isLivePublishedRow(before)) {
        if (!intact) return { kind: 'unverified' }
        found = before
      }
    }
    if (result.hasNextPage !== true) {
      return found === null ? { kind: 'none' } : { kind: 'snapshot', snapshot: found }
    }
  }
}

/**
 * Bizonyítottan soha nem közzétett-e a kurzus (PR #305, Codex P1). Közzétett
 * pillanatkép hiányában a fő sor NEM tekinthető múltnak: a közzététel
 * visszavonása vagy a lomtár után abban már a piszkozat, akár az épp elütött
 * ár áll, amely önmagához mérve „nem csökkent”. A pillanatkép két okból
 * hiányozhat:
 * - a kurzus valóban soha nem volt közzétéve (új kurzus, admin-másolat);
 * - a napló hiányos: a kurzus a napló kurzus-bejegyzései előtt készült, vagy
 *   azelőtt vonták vissza, vagy a best-effort naplóírás (src/lib/audit.ts
 *   writeAuditLog) elbukott.
 *
 * A „soha” bizonyítéka a létrehozás naplóbejegyzése ÉS az, hogy a fő sort
 * azóta nem írták. A fő sort csak a nem piszkozat-mentés írja (a
 * közzététel, a visszavonás, a lomtár, a visszaállítás és a rendszer
 * mentései), és a Payload minden ilyen írásnál az `updatedAt`-et a
 * pillanatnyi időre állítja (payload/dist/collections/operations/utilities/
 * update.js: „Ensure updatedAt date is always updated”); a piszkozat- és az
 * autosave-mentés csak a verziótáblát írja. A létrehozás bejegyzését a napló
 * a fő sor beszúrása után írja (afterChange), így a soha újra nem írt sor
 * `updatedAt`-je legfeljebb a bejegyzés `createdAt`-je; a közzététel ezt
 * biztosan túllépi. Ezt a visszavonás nem tünteti el, a beküldött
 * `updatedAt`-et a mentés felülírja, a bejegyzés idejét pedig a napló adja.
 * A soha nem közzétett, de lomtárba tett és visszaállított kurzus így egyszer
 * megerősítést kér: ez a biztonságos irány.
 *
 * A verziótábla ehhez csak további, szigorító jel: a visszavonás a
 * legutóbbi közzétett verziót helyben piszkozatra írja (lásd
 * findLastPublishedSnapshot), így a közzétett verzió HIÁNYA nem bizonyít
 * semmit; ha viszont van közzétett verzió (például egy lomtár előtti
 * régebbi), a kurzus közzé volt téve. Bármelyik olvasás hibája kivétel: a
 * hívó ilyenkor sem bízik a fő sorban.
 */
async function provenNeverPublished(
  req: PayloadRequest | undefined,
  id: number | string,
  row: PublishedProduct,
): Promise<boolean> {
  if (typeof req?.payload?.find !== 'function' || typeof req.payload.findVersions !== 'function') {
    throw new Error('a műveletnapló vagy a verziótábla nem olvasható')
  }
  const created = await req.payload.find({
    collection: 'audit-logs',
    where: {
      and: [
        { entityType: { equals: 'products' } },
        { entityId: { equals: String(id) } },
        { action: { equals: 'create' } },
      ],
    },
    // A legkorábbi létrehozási bejegyzés: ha (például mentésből visszatöltés
    // után) több is lenne, a későbbi ideje megengedőbb bizonyíték volna.
    sort: 'createdAt',
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
    select: { createdAt: true },
  })
  const createdAt = toValidDate(created.docs[0]?.createdAt)
  const rowWrittenAt = toValidDate(row.updatedAt)
  if (createdAt === null || rowWrittenAt === null) return false
  if (rowWrittenAt.getTime() > createdAt.getTime()) return false
  const published = await req.payload.findVersions({
    collection: 'products',
    where: {
      and: [{ parent: { equals: id } }, { 'version._status': { equals: 'published' } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  return published.docs.length === 0
}

/**
 * A mentés viszonyítási alapja frissítésnél (új kurzusnál, create: null, ott
 * nincs vásárló és nincs mihez mérni).
 * - `row`: a fő sor, ahogy most áll; `undefined`, ha nem olvasható.
 * - `lastPublished`: a legutóbb közzétett állapot: a fő sor, ha az most is
 *   élő (közzétett és nem lomtárban lévő), különben a napló pillanatképe;
 *   null, ha nincs.
 * - `unknown`: a nem élő kurzus legutóbb közzétett állapota nem állapítható
 *   meg (a napló nem olvasható; a pillanatkép után a fő sort naplózatlanul
 *   írták; vagy nincs pillanatkép, és a kurzus nem bizonyítottan soha nem
 *   közzétett). Ilyenkor egyik őr sem mér a fő sor
 *   piszkozatához: az ár és az ingyenesség csak a tulajdonos megerősítésével,
 *   a vég nélküli akció csak véggel tehető közzé (fail-closed).
 */
interface ProductReference {
  row: PublishedProduct | undefined
  lastPublished: PublishedProduct | null
  unknown: boolean
}

async function productReference(options: GuardOptions): Promise<ProductReference | null> {
  if (options.operation !== 'update' || options.id === undefined) return null
  const { req, id } = options
  const row = await readProductRow(req, id)
  // Olvashatatlan fő sornál a mentés ugyanabban a tranzakcióban úgyis az
  // adatbázisra vár; ilyenkor az ár-őrök a korábbi döntés szerint csak az
  // alakot (egész forint, alsó határ) nézik (a munkatársra vonatkozó „első
  // áras közzététel” szabály sem él, lásd priceChangeVerdict), az
  // ingyenesség-őr pedig a `row === undefined` miatt amúgy is megerősítést kér.
  if (row === undefined) return { row, lastPublished: null, unknown: false }
  if (isLivePublishedRow(row)) return { row, lastPublished: row, unknown: false }
  try {
    const lookup = await findLastPublishedSnapshot(req, id, row)
    if (lookup.kind === 'snapshot') return { row, lastPublished: lookup.snapshot, unknown: false }
    if (lookup.kind === 'unverified') {
      logger.warn('kurzus ár-őr: a közzétett pillanatkép nem igazolható a napló láncán', {
        productId: String(id),
      })
      return { row, lastPublished: null, unknown: true }
    }
    return { row, lastPublished: null, unknown: !(await provenNeverPublished(req, id, row)) }
  } catch (error) {
    logger.warn('kurzus ár-őr: a legutóbb közzétett állapot nem olvasható', {
      productId: String(id),
      error: error instanceof Error ? error.message : String(error),
    })
    return { row, lastPublished: null, unknown: true }
  }
}

/**
 * A tulajdonos megerősítései ehhez a mentéshez. Két forrásból: az admin
 * űrlap a mentés adataiban küldi (a HufPriceField jelölőnégyzete, kulcs:
 * PRODUCT_CONFIRMATIONS_KEY), a Local API-t hívó szkript a `req.context`-ben.
 * A kulcs nem séma-mező, a Payload nem tárolja (src/components/admin/huf-price.ts).
 * Más szerepkör (munkatárs) beküldött megerősítése nem számít (H2).
 */
async function ownerConfirmations(options: GuardOptions): Promise<ProductChangeConfirmations> {
  if (!(await ownerMayWrite(options))) return {}
  const fromContext = readProductConfirmations(options.req?.context?.[PRODUCT_CONFIRMATIONS_KEY])
  const data = options.data
  const fromData =
    typeof data === 'object' && data !== null
      ? readProductConfirmations((data as Record<string, unknown>)[PRODUCT_CONFIRMATIONS_KEY])
      : {}
  return { ...fromData, ...fromContext }
}

/**
 * WP58: az akció vége ne előzze meg a kezdetét. A dayOnly választó a napot
 * 12:00 UTC-ként menti, a REST API-n pedig éjfél is jöhet, ezért nem a
 * pillanatokat, hanem a Budapest szerinti NAPOKAT hasonlítjuk (azonos nap
 * megengedett: egynapos akció). A `value` futásidőben string vagy Date.
 *
 * r2-termekor (a-cms-9): bekapcsolt akcióhoz a vége is kötelező. Vég nélküli
 * akciónál a kurzusoldal visszavonásig érvényes akciót mutat, az áthúzott ár
 * pedig időkorlát nélkül áll. A már közzétett, vég nélküli akció nem zárja ki
 * a kurzus többi mezőjének mentését: az ilyen akció addig marad, amíg a
 * tulajdonos meg nem adja a végét. Csak ez az ág olvas adatbázist, ezért a
 * többi eset szinkron marad.
 *
 * A kivétel a legutóbb KÖZZÉTETT állapotra él (productReference): a
 * közzététel visszavonása vagy a lomtár után újra közzétett kurzus meglévő,
 * vég nélküli akciója nem „új” (H3). Egy élő kurzus másolata (a 4. kurzus is
 * így készült, docs/akcios-kurzus-2026-09-20.md) a vég nélküli akciót
 * piszkozat-sorként örökli, közzétett állapota viszont nincs; ha a kivétel ezt
 * is elfogadná, a másolat első közzétételével egy új termék menne élesbe vég
 * nélküli akcióval.
 */
export const validatePromoEnd: DateFieldValidation = (value, options) => {
  const sibling = options.siblingData as
    { promoStart?: unknown; promoEnabled?: unknown } | undefined
  const end = toValidDate(value)
  const start = toValidDate(sibling?.promoStart)
  if (end !== null && start !== null && budapestDateString(end) < budapestDateString(start)) {
    return PROMO_END_BEFORE_START_MESSAGE
  }
  if (end !== null || sibling?.promoEnabled !== true) {
    return true
  }
  return validatePromoEndRequired(options)
}

async function validatePromoEndRequired(options: GuardOptions): Promise<string | true> {
  const lastPublished = (await productReference(options))?.lastPublished ?? null
  if (
    lastPublished !== null &&
    lastPublished.promoEnabled === true &&
    (lastPublished.promoEnd === null || lastPublished.promoEnd === undefined)
  ) {
    return true
  }
  return refusalFor(options, PROMO_END_REQUIRED_MESSAGE)
}

export const PROMO_PRICE_MESSAGE = `Az akciós ár csak pozitív egész forintösszeg lehet, legalább ${MIN_PRICE_HUF} Ft, vagy hagyd üresen.`

/**
 * K21: a rendes árnál nem kisebb akciós ár üzenete. A kurzus-szerkesztő
 * állapotdoboza (src/components/admin/CoursePromoStatus.tsx) ugyanezt a
 * helyzetet a vásárló szemszögéből írja le, a két szöveg párban áll.
 *
 * Az üzenet megmondja, mi a baj és hogyan javítható (NN/g, Error-Message
 * Guidelines: „Offer constructive advice”,
 * https://www.nngroup.com/articles/error-message-guidelines/; GOV.UK Design
 * System, Error message: „tell someone what has happened and how to fix it”,
 * https://design-system.service.gov.uk/components/error-message/; WCAG 2.2
 * SC 3.3.3 Error Suggestion). Az ár a vásárlói felület formázójával áll
 * („79 500 Ft”), hogy a szerkesztő ugyanazt a számot lássa, mint a vásárló.
 */
export function promoPriceNotBelowRegularMessage(regularPriceHuf: number): string {
  return `Az akciós ár legyen kisebb a rendes árnál (${formatPriceHuf(regularPriceHuf)}). Írj be kisebb összeget, vagy hagyd üresen.`
}

/**
 * A rendes ár a `resolveCoursePromo` szabálya szerint (src/lib/course-promo.ts):
 * csak bekapcsolt „Fizetős kurzus” mellett, pozitív összegként létezik. Ha
 * nincs rendes ár, az akciós árnak nincs mihez képest kisebbnek lennie.
 */
export function regularPriceHufFrom(source: unknown): number | null {
  if (typeof source !== 'object' || source === null) return null
  const record = source as { priceInHUF?: unknown; priceInHUFEnabled?: unknown }
  if (record.priceInHUFEnabled !== true) return null
  const price = record.priceInHUF
  return typeof price === 'number' && Number.isFinite(price) && price > 0 ? Math.round(price) : null
}

/** Az árcsökkenés viszonyítási ára, a megnevezéséhez szükséges fajtával és forrással. */
interface DropReference {
  price: number
  kind: PriceFieldKind
  source: PriceReferenceSource
}

/**
 * Mihez mérjük az új ár csökkenését. Elsőként a legutóbb KÖZZÉTETT állapothoz
 * (a vásárló ezt látja most, vagy a közzététel visszavonása előtt ezt látta).
 * A bizonyítottan soha nem közzétett kurzusnál (új kurzus, admin-másolat) a fő
 * sorban eddig mentett árhoz: ez csak megerősítést kérhet, átengedni semmit
 * nem enged (és csak a tulajdonosnál: a munkatárs ilyen kurzust árral nem
 * tehet közzé, lásd priceChangeVerdict). Ismeretlen közzétett állapotnál
 * (unknown) a hívó (priceChangeVerdict) ide el sem jut: ott a fő sor a már
 * elütött piszkozat-ár
 * lehet, amely önmagához mérve nem csökken (PR #305, Codex P1). Akciós árnál
 * az akciós ár, ha van, különben a rendes ár (egy új, a rendes ár felénél
 * kisebb akció is szokatlan).
 */
function dropReference(
  reference: ProductReference | null,
  kind: PriceFieldKind,
): DropReference | null {
  const source = reference?.lastPublished ?? reference?.row ?? null
  if (source === null) return null
  const origin: PriceReferenceSource = reference?.lastPublished ? 'kozzetett' : 'eddigi'
  if (kind === 'akcios') {
    const promo = positivePriceOrNull(source.promoPriceHuf)
    if (promo !== null) return { price: promo, kind: 'akcios', source: origin }
  }
  const regular = regularPriceHufFrom(source)
  return regular === null ? null : { price: regular, kind: 'rendes', source: origin }
}

/**
 * Változatlan, már közzétett érték: régi sor más mezőjének mentése nem bukhat
 * el rajta. Csak a legutóbb közzétett állapotra: a másolat vagy a soha nem
 * közzétett kurzus piszkozat-sorában álló hibás ár nem „régi”.
 */
function unchangedPublishedValue(
  options: GuardOptions,
  value: unknown,
  reference: ProductReference | null,
  field: 'priceInHUF' | 'promoPriceHuf',
): boolean {
  return (
    options.operation === 'update' &&
    value === options.previousValue &&
    reference?.lastPublished !== null &&
    reference?.lastPublished !== undefined &&
    reference.lastPublished[field] === value
  )
}

const UNKNOWN_REFERENCE_LEAD: Record<PriceFieldKind, string> = {
  rendes: 'Az új ár (',
  akcios: 'Az új akciós ár (',
}

/**
 * PR #305 (Codex P1): az ár közzétételének hibaüzenete, ha a kurzus legutóbb
 * közzétett ára nem állapítható meg (ProductReference.unknown). A csökkenés
 * nem mérhető, ezért a tulajdonos kifejezett, erre az összegre szóló
 * megerősítése kell (WCAG 2.2 SC 3.3.4, Error Prevention: Legal, Financial,
 * Data). A mondat megmondja, mi a baj és mi a teendő (NN/g, Error-Message
 * Guidelines: „Offer constructive advice”,
 * https://www.nngroup.com/articles/error-message-guidelines/; GOV.UK Design
 * System, Error message: „tell someone what has happened and how to fix it”,
 * https://design-system.service.gov.uk/components/error-message/).
 *
 * Az alak szándékosan az árcsökkenés-üzenetéé (nyitó rész és a „fele. Ha
 * elírás” fordulat): az admin ár-mezője erről ismeri fel, hogy a mező alatt
 * a megerősítő jelölőnégyzetet kell mutatnia (huf-price.ts
 * isPriceDropMessageFor); más alakú üzenetnél a tulajdonos a felületen nem
 * tudna megerősíteni.
 */
export function unknownPriceReferenceMessage(kind: PriceFieldKind, value: number): string {
  return `${UNKNOWN_REFERENCE_LEAD[kind]}${formatPriceHuf(value)}) nem vethető össze a legutóbb közzétett árral, mert az nem olvasható ki. Így nem látszik, kevesebb-e, mint annak a fele. Ha elírás, javítsd. Ha szándékos, jelöld be a mező alatti megerősítést.`
}

/**
 * Nincs-e a kurzusnak közzétett múltja: új kurzus (create, a mentés
 * viszonyítási alapja null), vagy olvasható fő sor, amelynek sem most, sem a
 * napló szerint nincs közzétett állapota (a productReference ilyenkor a
 * bizonyítottan soha nem közzétett kurzust adja; az ismeretlen múltat az
 * `unknown` jelzi, azt a hívó előbb kezeli).
 */
function hasNoPublishedHistory(reference: ProductReference | null): boolean {
  return reference === null || (reference.row !== undefined && reference.lastPublished === null)
}

/**
 * Az érvényes alakú új ár döntése: ismeretlen közzétett állapotnál mindig
 * megerősítés kell; különben csak a hivatkozási ár felénél kisebb árnál. A
 * munkatárs megerősítést nem adhat, ő a tulajdonosi üzenetet kapja (H2).
 *
 * PR #305 rev2 (breaker, BRK305-3): közzétett múlt nélküli kurzus áras
 * közzététele a tulajdonosé, ugyanúgy, mint az első ingyenes közzététel
 * (validatePriceInHUFEnabled, rev2). A munkatárs nem írhatja az ár-mezőket,
 * nála az érték mindig egy tárolt, nem validált verzióból jön: az admin
 * Másolás gombja a másolat árát a forrás legutóbbi, akár autosave-es
 * piszkozatából tölti, így a tulajdonos elütött, meg nem erősített ára
 * (79 500 helyett 7 950 Ft) a másolat saját fő sorában áll, és ahhoz mérve
 * nem „csökken”. A mért út: piszkozat-másolat, majd a munkatárs
 * közzététele; vagy `?draft=false` másolat azonnal közzétéve. Új kurzusnál
 * nincs mihez mérni, ezért ott az elütést csak a tulajdonos szeme foghatja
 * meg; a tulajdonos útja változatlan.
 */
async function priceChangeVerdict(
  options: GuardOptions,
  value: number,
  reference: ProductReference | null,
  kind: PriceFieldKind,
): Promise<string | true> {
  const confirmationKey = kind === 'rendes' ? 'priceInHUF' : 'promoPriceHuf'
  let message: string
  if (reference?.unknown === true) {
    message = unknownPriceReferenceMessage(kind, value)
  } else if (
    hasNoPublishedHistory(reference) &&
    !(await ownerMayWrite(options)) &&
    !staffMayEditTopicCourseIn(options)
  ) {
    return OWNER_ONLY_CHANGE_MESSAGE
  } else {
    const drop = dropReference(reference, kind)
    if (drop === null || !isPriceDrop(value, drop.price)) {
      return true
    }
    message = priceDropMessage(kind, value, drop.price, drop.kind, drop.source)
  }
  if ((await ownerConfirmations(options))[confirmationKey] === value) {
    return true
  }
  return refusalFor(options, message)
}

/**
 * A felsőbb kurzusok (teljes programok) fő sorának érvényes ára. A sort a
 * munkatárs nem írhatja (a program ár-mezői tulajdonosiak), ezért a küszöb
 * nem mozdítható el a munkatárs mentésével. Bármely hiba, ár nélküli vagy
 * ingyenes felsőbb kurzus: `null`, és a hívó elutasít (fail-closed).
 */
async function szuloProgramArak(options: GuardOptions): Promise<number[] | null> {
  const req = options.req
  if (req === undefined) return null
  const ids = parentCourseIdsOf(options.data as { parentCourses?: unknown } | undefined)
  if (ids.length === 0) return null
  try {
    const arak: number[] = []
    for (const id of ids) {
      const szulo = await req.payload.findByID({
        collection: 'products',
        id,
        depth: 0,
        draft: false,
        overrideAccess: true,
        req,
      })
      const ar = (szulo as { priceInHUF?: unknown }).priceInHUF
      if (
        (szulo as { priceInHUFEnabled?: unknown }).priceInHUFEnabled !== true ||
        typeof ar !== 'number'
      ) {
        return null
      }
      arak.push(ar)
    }
    return arak
  } catch (error) {
    logger.warn('temakurzus-legkisebb-ar: a felsőbb kurzus ára nem olvasható', {
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

/**
 * A munkatárs témakurzus-árának alsó határa (src/lib/temakurzus/legkisebb-ar.ts).
 * A tulajdonosra nem vonatkozik, és a változatlan, már közzétett ár átmegy,
 * hogy a tulajdonos korábbi, kisebb ára ne zárja ki a munkatárs más mentéseit.
 */
async function temakurzusArKuszobDontes(
  options: GuardOptions,
  value: number,
  reference: ProductReference | null,
): Promise<string | true> {
  if (await ownerMayWrite(options)) return true
  if (!staffMayEditTopicCourseIn(options)) return true
  if (unchangedPublishedValue(options, value, reference, 'priceInHUF')) return true
  const arak = await szuloProgramArak(options)
  const kuszob = arak === null ? null : temakurzusLegkisebbAra(arak)
  if (kuszob === null) return TEMAKURZUS_SZULO_AR_ISMERETLEN_UZENET
  return value >= kuszob ? true : temakurzusLegkisebbArUzenet(kuszob)
}

/**
 * r2-termekor (a-cms-2): a rendes ár (a plugin gyári `priceInHUF` mezője)
 * eddig semmilyen szerver-oldali ellenőrzést nem kapott. Mért hiba: a plugin
 * beviteli mezője a „79.500”-at 80 Ft-ként mentette, és a pénztár minden
 * pozitív árat elfogadott, így 80 Ft-os számla ment volna a NAV-hoz.
 *
 * A szabály: egész forint, legalább MIN_PRICE_HUF (a Barion kártyás alsó
 * határa); a legutóbb közzétett ár felénél kisebb új ár pedig csak a
 * tulajdonos kifejezett, erre az összegre szóló megerősítésével menthető
 * (WCAG 2.2 SC 3.3.4, Error Prevention: Legal, Financial, Data). Üres ár: a
 * kurzus nem vásárolható (a pénztár elutasítja), de nem is ingyenes, ezért
 * megengedett. A Payload ezt a validátort csak bekapcsolt „Fizetős kurzus”
 * mellett futtatja (a plugin mező-feltétele), és piszkozat mentésekor
 * egyáltalán nem. Ha a nem élő kurzus legutóbb közzétett ára nem állapítható
 * meg (a napló nem olvasható, a pillanatkép után a fő sort naplózatlanul
 * írták, vagy a pillanatkép hiányzik egy nem bizonyítottan soha nem közzétett
 * kurzusnál), a csökkenés nem mérhető: ilyenkor minden ár csak a tulajdonos
 * megerősítésével tehető közzé (PR #305, Codex P1). A közzétett múlt nélküli
 * kurzus áras közzététele a tulajdonosé (PR #305 rev2, lásd
 * priceChangeVerdict). Ha a fő
 * sor nem olvasható, a csökkenés nem mérhető: ilyenkor az egész forint és a
 * 10 Ft-os alsó határ él (a mentés ugyanabban a tranzakcióban úgyis az
 * adatbázisra vár).
 */
export const validatePriceInHUF: NumberFieldSingleValidation = async (value, options) => {
  if (value === null || value === undefined) {
    return true
  }
  const reference = await productReference(options)
  if (!(Number.isSafeInteger(value) && value >= MIN_PRICE_HUF)) {
    return unchangedPublishedValue(options, value, reference, 'priceInHUF')
      ? true
      : refusalFor(options, PRICE_MESSAGE)
  }
  const kuszobDontes = await temakurzusArKuszobDontes(options, value, reference)
  if (kuszobDontes !== true) return kuszobDontes
  return priceChangeVerdict(options, value, reference, 'rendes')
}

/**
 * WP63 + K21: az akciós ár egész forint (a HUF-nak nincs tizedese), és kisebb
 * a rendes árnál (a resolveCoursePromo az egyenlő vagy nagyobb árat úgyis
 * figyelmen kívül hagyja, de korábban erre „Sikeresen frissítve.” jött).
 * r2-termekor: legalább MIN_PRICE_HUF (a Barion alsó határa; korábban 1 Ft is
 * átment), és a hivatkozási ár felénél kisebb új akciós ár megerősítést kér.
 *
 * A változatlan, már közzétett érték átmegy (previousValue ÉS a legutóbb
 * közzétett érték egyezik); a frissen beírt vagy csak piszkozatban álló hibás
 * érték viszont hibát ad. Így a rendes ár későbbi csökkentése sem zárja ki a
 * mentést; ezt a helyzetet az állapotdoboz jelzi.
 */
export const validatePromoPriceHuf: NumberFieldSingleValidation = async (value, options) => {
  if (value === null || value === undefined) {
    return true
  }
  const { data, siblingData } = options
  const regular = regularPriceHufFrom(siblingData) ?? regularPriceHufFrom(data)
  const message = !(Number.isSafeInteger(value) && value >= MIN_PRICE_HUF)
    ? PROMO_PRICE_MESSAGE
    : regular !== null && value >= regular
      ? promoPriceNotBelowRegularMessage(regular)
      : null
  const reference = await productReference(options)
  if (message !== null) {
    return unchangedPublishedValue(options, value, reference, 'promoPriceHuf')
      ? true
      : refusalFor(options, message)
  }
  return priceChangeVerdict(options, value, reference, 'akcios')
}

/**
 * A kurzus fizetett vagy visszatérített rendeléseinek száma; hiba esetén null
 * (a hívó ilyenkor fail-closed dönt).
 */
async function countPaidOrRefundedOrders(
  req: PayloadRequest | undefined,
  id: number | string,
): Promise<number | null> {
  if (typeof req?.payload?.count !== 'function') return null
  try {
    const { totalDocs } = await req.payload.count({
      collection: 'orders',
      overrideAccess: true,
      req,
      where: {
        and: [{ 'items.product': { equals: id } }, { status: { in: ['paid', 'refunded'] } }],
      },
    })
    return totalDocs
  } catch {
    return null
  }
}

/**
 * r2-termekor (a-cms-1): a „Fizetős kurzus” pipa kivétele INGYENESSÉ teszi a
 * kurzust (src/lib/courses.ts isFreeCourse), nem az eladást állítja le. A
 * régi felirat („Megvásárolható”, „Kikapcsolva a kurzus nem vásárolható
 * meg.”) az ellenkezőjét mondta: a 79 500 Ft-os program „szüneteltetése”
 * bárkinek ingyen, visszavonhatatlanul odaadta volna.
 *
 * Közzétételkor hibát ad, ha egy eddig fizetős kurzus ingyenes lenne, és van
 * ára vagy fizetett, visszatérített rendelése, kivéve, ha a tulajdonos a pipa
 * alatti jelölőnégyzettel kifejezetten megerősítette (WCAG 2.2 SC 3.3.4). A
 * már ingyenes kurzus (a közzétett érték is kikapcsolt) szabadon menthető. Új
 * kurzuson (create) nincs vásárló, ott nem kérdez. Ha a közzétett állapot vagy
 * a rendelések nem olvashatók, fail-closed: megerősítést kér.
 *
 * „Már ingyenes” csak a valóban közzétett, lomtáron kívüli fő sor lehet (a
 * napló pillanatképe itt csak a munkatársat engedi tovább, a tulajdonost nem
 * mentesíti az „ára van / rendelése van” kérdés alól: egy téves „már ingyenes”
 * visszavonhatatlan hozzáféréseket adna). Az aszimmetria szándékos: a
 * munkatárs nem tud megerősíteni, a pillanatkép nélkül a visszavont ingyenes
 * kurzust sem tehetné újra közzé; a tulajdonosnak a kérdés egy jelölőnégyzet,
 * és az ár-maradékot (pl. 79 500 Ft kivett pipa mellett) ő látja és dönti el.
 * A lomtárba helyezés, a lomtárból
 * `_status: 'published'` nélküli visszaállítás és a közzététel visszavonása
 * validálás nélkül a legutóbbi (akár autosave-es) piszkozatot írja a fő sorba
 * (update.js: skipValidation), így ott a kivett pipa ez az őr nélkül is a fő sorba
 * kerülhet. Ezek az írások ezért mindig piszkozat-sort hagynak, a kérés
 * `_status`-ától függetlenül (unpublishAndRestoreWritesStayDraft,
 * trashWritesStayDraft), az ingyenes kurzust kiadó utak
 * (src/lib/free-course/request-access.ts, src/lib/free-course-grant.ts) pedig
 * a piszkozat-sort nem tekintik élőnek (H4). Élő sor csak validált mentésből
 * lesz: a közzététel és a „visszaállítás közzétettként” ezen az őrön megy át,
 * a munkatárs verzió-visszaállítása pedig, amely a tulajdonosi mezőket nem
 * validálja, nem élő fő sornál piszkozat marad (restoreVersionByNonOwnerStaysDraft).
 *
 * Új kurzuson (create) nincs vásárló, ott a tulajdonostól nem kérdez. Munkatárs
 * viszont a pipát maga nem állíthatja (T-011), így a create-nél kivett pipa csak
 * egy másik kurzus legutóbbi verziójából jöhet (a duplikálás a mezőt a forrás
 * autosave-es piszkozatából tölti: payload/dist/duplicateDocument, fallback);
 * ha ez közzétett másolat lenne, a tulajdonos meg nem erősített „ingyenes”
 * döntése egy új, élő kurzuson jelenne meg a fizetős kurzus tartalmával.
 *
 * rev2: a munkatárs a kivett pipát csak akkor teheti közzé, ha a kurzus
 * legutóbb közzétett állapota is ingyenes volt (élő ingyenes sor, vagy a
 * visszavonás előtti pillanatkép a naplóban). A munkatárs értéke mindig a
 * legutóbbi verzióé, és az „ár nélkül, rendelés nélkül” kivétel nála a
 * tulajdonos meg nem erősített piszkozatát engedte élesbe: az admin Másolás
 * gombja (piszkozat-másolat, saját közzétett múlt és rendelés nélkül) és egy
 * közzététel ingyenes, élő másolatot adott a fizetős kurzus tartalmával, ha a
 * tulajdonos piszkozatában a pipa és az ár is üres volt (mérve valódi Payload +
 * Postgres mellett). Soha nem közzétett kurzus első ingyenes közzététele ezért
 * a tulajdonosé.
 *
 * Az „ára van” a legutóbb közzétett árat is nézi: a közzététel visszavonása a
 * piszkozatot írja a fő sorba, így ott az ár már üres lehet, és a még rendelés
 * nélküli, 79 500 Ft-os kurzus megerősítés nélkül lett volna ingyenes.
 *
 * PR #305 (Codex P1): ha a legutóbb közzétett állapot nem állapítható meg
 * (ProductReference.unknown), az „ár nélkül, rendelés nélkül” kivétel sem él:
 * a fő sorban ilyenkor a visszavonáskor odaírt piszkozat állhat (üres ár,
 * kivett pipa), a régi, 79 500 Ft-os közzétett állapotról pedig nincs adat.
 */
export const validatePriceInHUFEnabled: CheckboxFieldValidation = async (value, options) => {
  if (value !== false) {
    return true
  }
  if (options.operation === 'create') {
    return (await ownerMayWrite(options)) ? true : OWNER_ONLY_CHANGE_MESSAGE
  }
  if (options.operation !== 'update' || options.id === undefined) {
    return true
  }
  if ((await ownerConfirmations(options)).freeCourse === true) {
    return true
  }
  const reference = await productReference(options)
  const row = reference?.row
  if (isLivePublishedRow(row) && row.priceInHUFEnabled === false) {
    return true
  }
  if (!(await ownerMayWrite(options))) {
    return reference?.lastPublished?.priceInHUFEnabled === false ? true : OWNER_ONLY_CHANGE_MESSAGE
  }
  if (reference?.unknown === true) {
    return FREE_COURSE_GUARD_MESSAGE
  }
  const sibling = options.siblingData as { priceInHUF?: unknown } | undefined
  const hasPrice =
    positivePriceOrNull(sibling?.priceInHUF) !== null ||
    positivePriceOrNull(row?.priceInHUF) !== null ||
    positivePriceOrNull(reference?.lastPublished?.priceInHUF) !== null
  const orders = await countPaidOrRefundedOrders(options.req, options.id)
  if (!hasPrice && orders === 0 && row !== undefined) {
    return true
  }
  return FREE_COURSE_GUARD_MESSAGE
}

/**
 * Rekurzív mezőfa-bejárás: a plugin gyári mezői group/row/tabs-struktúrába
 * ágyazottak (pl. a products ár-mezői egy group → row alatt, az orders items
 * egy tabs alatt), ezért a mezőszintű access- és snapshot-bekötés így éri el őket.
 */
const mapFieldsDeep = (fields: Field[], visit: (field: Field) => Field): Field[] =>
  fields.map((field) => {
    const visited = visit(field)
    if ('fields' in visited && Array.isArray(visited.fields)) {
      return { ...visited, fields: mapFieldsDeep(visited.fields as Field[], visit) } as Field
    }
    if (visited.type === 'tabs' && Array.isArray(visited.tabs)) {
      return {
        ...visited,
        tabs: visited.tabs.map((tab) => ({
          ...tab,
          fields: mapFieldsDeep(tab.fields as Field[], visit),
        })),
      } as Field
    }
    return visited
  })

interface FieldAccessShape {
  create?: FieldAccess
  read?: FieldAccess
  update?: FieldAccess
  delete?: FieldAccess
}

type NamedField = Field & { name: string; access?: FieldAccessShape }

const namedField = (field: Field): NamedField | null =>
  'name' in field && typeof field.name === 'string' && field.type !== 'ui'
    ? (field as NamedField)
    : null

/**
 * T-011: a products ár-mezői (priceInHUF, priceInHUFEnabled) create/update
 * kizárólag ownernek — a staff így nem módosíthat árat.
 */
// WP63: az akciós ár (`promoPriceHuf`) is fizetendő ár, de saját mező, nem
// a plugin gyári mezője: az owner-only kapuja a mezőn közvetlenül áll.
const ownerOnlyProductFieldNames = new Set(['priceInHUF', 'priceInHUFEnabled'])

const withOwnerOnlyPriceAccess = (field: Field): Field => {
  const named = namedField(field)
  if (!named || !ownerOnlyProductFieldNames.has(named.name)) {
    return field
  }
  return {
    ...named,
    access: {
      ...named.access,
      create: isOwnerFieldAccess,
      // Témakurzuson a munkatárs is (tulajdonosi döntés, 2026-11-28).
      update: ownerOrStaffOnTopicCourseFieldAccess,
    },
  } as Field
}

/**
 * A plugin GYÁRI mezőleírásainak emberi nyelvre írása a kurzus-szerkesztőlapon.
 *
 * Az admin UX-audit két konkrét zavart mért:
 *  - Az „Ár (HUF)" alatt a plugin gyári, magyarra fordított szövege állt, amely
 *    SZÓ SZERINT az ellenkezőjét állítja a valóságnak: „ez az ár nem lesz
 *    felhasználva a fizetésnél" (a Kineticare-ben nincsenek változatok, ez a
 *    fizetendő ár). A mező a lap harmadik eleme, tehát azonnal szembejön.
 *  - A lap LEGELSŐ mezője a „Készlet" volt, 0 értékkel, magyarázat nélkül. Az
 *    `inventory` a kódban SEHOL nem használt; egy digitális kurzusnál a
 *    „Készlet: 0" azt sugallja, hogy elfogyott, és nem eladható.
 *
 * A mezőket nem távolítjuk el (a plugin sémájához tartoznak) — csak az
 * ADMIN-megjelenítésüket javítjuk, ami sem adatra, sem sémára nincs hatással.
 */
/*
 * K34: a plugin gyári feliratai („Ár (HUF)”, „HUF ár engedélyezése”) a lap
 * többi „(Ft)” feliratával keveredtek; a szerkesztő a forintot „Ft”-nak hívja
 * (NN/g, Match Between the System and the Real World,
 * https://www.nngroup.com/articles/match-system-real-world/; WCAG 2.2 SC 3.2.4:
 * egy fogalom, egy név).
 */
const courseFieldAdminOverrides: Record<
  string,
  { description?: string; hidden?: boolean; label?: string }
> = {
  inventory: { hidden: true },
  priceInHUF: {
    label: 'Ár (Ft)',
    description: `A kurzus rendes, bruttó ára egész forintban, legalább ${MIN_PRICE_HUF} Ft. Ennyit fizet a vásárló a pénztárnál, ha nincs élő akció. Ezres tagolónak szóközt vagy pontot is írhatsz (79 500 vagy 79.500), a mező alatt látod, hogyan jelenik meg. Témakurzusnál a munkatárs is beállíthatja, legalább a teljes program árának 15%-ára; ennél kisebb árat és a közzétett ár felénél kisebbet a tulajdonos állít be. Minden más kurzusnál csak a tulajdonos állíthatja.`,
  },
  /*
   * r2-termekor (a-cms-1): a felirat azt mondja, amit a kód csinál. A régi
   * „Megvásárolható” / „Kikapcsolva a kurzus nem vásárolható meg.” szerint a
   * pipa kivétele az eladást állítja le, valójában a kurzust ingyenessé teszi
   * (src/lib/courses.ts isFreeCourse). NN/g, Match Between the System and the
   * Real World (https://www.nngroup.com/articles/match-system-real-world/);
   * GOV.UK Design System, hint text: „how their information will be used”
   * (https://design-system.service.gov.uk/components/text-input/).
   */
  priceInHUFEnabled: {
    label: 'Fizetős kurzus',
    description:
      'Bepipálva a vásárló az Ár (Ft) mezőben megadott összeget fizeti. Pipa nélkül a kurzus ingyenes: bárki megkapja, aki megadja a nevét és az e-mail-címét, és a hozzáférése akkor is megmarad, ha a pipát később visszateszed. Az eladás leállítása nem ez, hanem a „Megjelenés a weboldalon” mező „Archivált” értéke (a „Piszkozat” a vásárlóktól is elveszi a videókat). Témakurzusnál a munkatárs is bekapcsolhatja, de ingyenessé csak a tulajdonos teheti. Minden más kurzusnál csak a tulajdonos állíthatja.',
  },
}

/**
 * r2-termekor: a plugin két ár-mezőjének szerver-oldali validátora és admin
 * beviteli komponense. Csak a `validate` és az `admin.components.Field` kerül
 * a mezőre; az access (T-011, withOwnerOnlyPriceAccess), a feltétel, a lista
 * cellája és a többi admin-beállítás változatlan.
 * - Ár (Ft): a gyári PriceInput a pontot tizedesjelnek vette („79.500” → 80 Ft);
 *   a HufPriceField ezres tagolónak veszi, és megmutatja a mentendő összeget.
 * - Fizetős kurzus: a gyári pipa, alatta a kikapcsolás következményével és a
 *   megerősítő jelölőnégyzettel (PaidCourseField).
 */
const HUF_PRICE_FIELD_COMPONENT = '/components/admin/HufPriceField#HufPriceField'
const PAID_COURSE_FIELD_COMPONENT = '/components/admin/HufPriceField#PaidCourseField'

const pluginPriceFieldGuards: Record<
  string,
  {
    validate: NumberFieldSingleValidation | CheckboxFieldValidation
    Field: { path: string; clientProps?: Record<string, unknown> }
  }
> = {
  priceInHUF: {
    validate: validatePriceInHUF,
    Field: { path: HUF_PRICE_FIELD_COMPONENT, clientProps: { kind: 'rendes' } },
  },
  priceInHUFEnabled: {
    validate: validatePriceInHUFEnabled,
    Field: { path: PAID_COURSE_FIELD_COMPONENT },
  },
}

const withPluginPriceGuards = (field: Field): Field => {
  const named = namedField(field)
  const guard = named === null ? undefined : pluginPriceFieldGuards[named.name]
  if (named === null || guard === undefined) {
    return field
  }
  const admin = (named as { admin?: { components?: Record<string, unknown> } }).admin
  return {
    ...named,
    validate: guard.validate,
    admin: {
      ...admin,
      components: { ...admin?.components, Field: guard.Field },
    },
  } as Field
}

const withCourseFriendlyAdmin = (field: Field): Field => {
  const named = namedField(field)
  const override = named === null ? undefined : courseFieldAdminOverrides[named.name]
  if (named === null || override === undefined) {
    return field
  }
  return {
    ...named,
    ...(override.label === undefined ? {} : { label: override.label }),
    admin: {
      ...(named as { admin?: Record<string, unknown> }).admin,
      ...(override.hidden === undefined ? {} : { hidden: override.hidden }),
      ...(override.description === undefined ? {} : { description: override.description }),
    },
  } as Field
}

/** Van-e a mezőfában (névtelen konténereken át is) ilyen nevű mező. */
const containsFieldNamed = (fields: readonly Field[], name: string): boolean =>
  fields.some(
    (field) =>
      ('name' in field && field.name === name) ||
      ('fields' in field &&
        Array.isArray(field.fields) &&
        containsFieldNamed(field.fields as Field[], name)),
  )

/**
 * r2-termekor (H6): a plugin ár-csoportja (pricesField: NÉVTELEN group → row →
 * „Fizetős kurzus” + „Ár (Ft)”) címke nélkül érkezik. A Payload a mentés
 * hibaüzenetének mezőútvonalában a névtelen csoport helyére a mező TÍPUSÁT
 * írja (payload/dist/fields/hooks/beforeChange/promise.js: `fallbackLabel =
 * field?.label || (isNamedGroup ? field.name : field?.type)`), így az ár-őrök
 * elutasításakor a toast így szólt: „Javítsd ezt a mezőt: Ár és hozzáférés →
 * Group → Ár (Ft)”. A `label: false` kihagyja a csoportot az útvonalból
 * (ugyanott: `field?.label === false`), a felületen pedig nem változtat: a
 * Payload GroupField csak igaz értékű címkét rajzol ki.
 *
 * A csoport gyári, angol súgója („Prices for this product in different
 * currencies.”) a fül tetején állt; a két mező saját magyar súgója mindent
 * elmond, ezért elhagyjuk (a felületi szöveg magyar, CLAUDE.md).
 */
const withUnlabelledPriceGroup = (field: Field): Field => {
  if (
    field.type !== 'group' ||
    ('name' in field && typeof field.name === 'string' && field.name.length > 0) ||
    !containsFieldNamed(field.fields, 'priceInHUF')
  ) {
    return field
  }
  const admin = { ...field.admin }
  delete admin.description
  return { ...field, label: false, admin } as Field
}

/**
 * H13: a Kurzusok tömbjeinek beszédes sorcímkéje. Összecsukott állapotban a
 * Payload „Kérdés 01”, „Sor 03” feliratot adna, és a sor tartalma csak
 * kinyitva derülne ki; a közös ArrayRowLabel az első kitöltött cím-mezőt
 * mutatja („1. Mennyi idő naponta?”), üres sornál „3. kérdés (még üres)”,
 * képes sornál a kép leírását vagy fájlnevét (src/lib/section-row-label.ts,
 * a Pages.ts `faq` mezőjének mintája).
 *
 * Források: WCAG 2.2 SC 2.4.6 Headings and Labels („Headings and labels
 * describe topic or purpose”, https://www.w3.org/WAI/WCAG22/Understanding/headings-and-labels);
 * NN/g, Accordions on Desktop: „Ensure that the heading accurately reflects
 * the content within the panel.”
 * (https://www.nngroup.com/articles/accordions-on-desktop/).
 */
const KURZUS_TOMB_SORCIMKE = '/components/admin/SectionRowLabel#ArrayRowLabel'

const kurzusTombSorcimke = (
  singular: string,
  titleFields: readonly string[],
  imageField?: string,
) => ({
  RowLabel: {
    path: KURZUS_TOMB_SORCIMKE,
    clientProps: {
      singular,
      titleFields: [...titleFields],
      ...(imageField === undefined ? {} : { imageField }),
    },
  },
})

/**
 * H24: a Részletes leírás kulcsszavas címsorainak hatása, a leírás alatt.
 *
 * A kurzusoldal a leírás egyes szakaszait kiemeli a folyószövegből
 * (src/components/courses/sales-content.ts: classifyHeading, segmentDocument,
 * buildCourseSalesContent). A szerkesztő erről eddig semmit nem látott: egy
 * alcím átírása szakaszt tüntetett el vagy helyezett át. A mondat minden
 * állítása a kódból van mérve:
 *  - a címsor-minták: classifyHeading (részszó-egyezés, a tagadó ág dönt előbb);
 *  - a szakasz a következő azonos vagy magasabb szintű címsorig tart;
 *  - a kitöltött mező nyer, és a leírás kinyert szakasza ekkor sem kerül
 *    vissza a szövegbe (a `derived` jelzőt a mező kitöltöttsége nem érinti);
 *  - tartalom nélküli szakasz a helyén marad;
 *  - ingyenes kurzuson a garancia-szakasz sehol nem jelenik meg (`facts.free`);
 *  - üres Fő előnyöknél a törzs első felsorolásának első három sora lesz
 *    pipás sor, és a törzsben is megmarad.
 * A src/__tests__/kurzus-admin-sugok.test.ts minden idézett példacímsort a
 * classifyHeading-hez köt, és minden idézett mezőnevet a mező címkéjéhez.
 *
 * Források: W3C ATAG 2.0 A.4.2.2 Document All Features, (b) Described in the
 * Interface: „Use of the feature is explained in the authoring tool user
 * interface” (https://www.w3.org/TR/ATAG20/#sc_a422); NN/g, 10 Usability Heuristics,
 * #1 Visibility of System Status és #10 Help and Documentation
 * (https://www.nngroup.com/articles/ten-usability-heuristics/). A Payload saját
 * FieldDescription-komponense rajzolja (a src/blocks/film-hero.ts mintája),
 * így a többi mezőleírással azonos betűt és kontrasztot kap.
 */
export const RESZLETES_LEIRAS_CIMSORAI_SUGO =
  'Kulcsszavas címsorok a Részletes leírásban. A „Kinek nem való” vagy „Nem javasoljuk” típusú címsor alatti felsorolás a Kinek nem való listába kerül. A „Garancia” címsor és az alatta álló bekezdés a garancia-sávba kerül. A „Gyakori kérdések” vagy „GYIK” címsor alatt az alcímek a kérdések, az alattuk álló szöveg a válasz, és ezek a GYIK-be kerülnek. A „Kinek való”, „neked való” vagy „tökéletes számodra, ha” típusú címsor alatti felsorolás a Kinek való listába kerül. Elég, ha a címsor tartalmazza a kifejezést, például „30 napos kipróbálási garancia”. A szakasz a következő, vele azonos vagy magasabb szintű címsorig tart. Ha a megfelelő mező ki van töltve („Kinek nem való”, „Kinek való (pipás lista)”, „Gyakori kérdések (GYIK)”, a garanciánál a „Garancia címe” és a „Garancia szövege” együtt), a mező tartalma látszik, a leírás szakasza pedig sehol. Ha a szakaszból nem lesz tartalom (például nincs alatta felsorolás), a szöveg a helyén marad. Ingyenes kurzusnál a garancia-szakasz sehol nem jelenik meg. Ha a „Fő előnyök (pipás sorok)” mező üres, a leírásban maradó szöveg első felsorolásának első három sora pipás előny lesz, és a leírásban is megmarad. Egy ilyen címsor átírása ezért a szakaszt visszateheti a szövegbe, vagy kiveheti a sávból.'

const reszletesLeirasCimsorai: Field = {
  name: 'reszletesLeirasCimsorai',
  type: 'ui',
  admin: {
    components: {
      Field: {
        path: '@payloadcms/ui#FieldDescription',
        clientProps: {
          description: RESZLETES_LEIRAS_CIMSORAI_SUGO,
          marginPlacement: 'bottom',
        },
      },
    },
  },
}

/**
 * T-017: item-szintű snapshot-mezők az orders items tömbjébe. A hook tölti őket
 * szerver-oldalon, create-kor; a kliens által küldött érték sosem forrás
 * (create/update access zárt, a hook amúgy is felülír).
 */
const orderItemSnapshotFields: Field[] = [
  {
    name: 'titleSnapshot',
    type: 'text',
    label: 'A kurzus belső azonosítója a vásárláskor',
    access: {
      create: () => false,
      update: () => false,
    },
    admin: {
      readOnly: true,
      description:
        'A kurzus belső azonosítója a vásárlás pillanatában. Nem változik, ha a kurzus címét később átírják.',
    },
  },
  {
    name: 'priceHufSnapshot',
    type: 'number',
    label: 'Ár a vásárláskor (Ft)',
    access: {
      create: () => false,
      update: () => false,
    },
    admin: {
      readOnly: true,
      description: 'A kurzus ára a vásárlás pillanatában, forintban. Élő akciónál ez az akciós ár.',
    },
  },
]

const withOrderItemSnapshots = (field: Field): Field => {
  const named = namedField(field)
  if (!named || named.name !== 'items' || named.type !== 'array') {
    return field
  }
  return {
    ...named,
    fields: [...(named.fields as Field[]), ...orderItemSnapshotFields],
  } as Field
}

/**
 * A Rendelések lista „Tételek" oszlopának cella-komponense (a megrendelő
 * „ki mit vett és mikor" igénye): a tételsorok (sku × db — tételár) az
 * OrderItemsCell-ben jelennek meg. A withOrderItemSnapshots ÁLTAL HOZZÁADOTT
 * MEZŐK ÉS A PLUGIN GYÁRI ADMIN-BEÁLLÍTÁSAI megmaradnak — csak a Cell kerül
 * be (a spread-sorrend miatt a snapshot-mezők itt már a named részei).
 */
const withOrderItemsCell = (field: Field): Field => {
  const named = namedField(field)
  if (!named || named.name !== 'items' || named.type !== 'array') {
    return field
  }
  return {
    ...named,
    admin: {
      ...named.admin,
      components: {
        ...named.admin?.components,
        Cell: '/components/admin/OrderItemsCell#OrderItemsCell',
      },
    },
  } as Field
}

/**
 * Az orders.refunds json-mező ERŐS típusa a generált payload-types.ts-hez.
 *
 * A `json` mezőkből a típusgenerátor alapból `unknown`-t (bármit) csinál — a
 * refunds-t viszont pénzügyi kód olvassa (src/lib/refund/*), ezért itt kézzel
 * megadjuk a séma-alakot. Így a `npm run generate:types` újrafuttatása után is
 * a bejegyzés-szintű mezők (transactionId, amountHuf, status, refundedAt, type,
 * reason) típusosak maradnak, és a fordító elkapja az elgépeléseket.
 *
 * A séma a refund-szolgáltatás által írt alakot tükrözi — ha ott új mező kerül
 * a bejegyzésbe, ezt is bővíteni kell.
 */
const refundsTypescriptSchema: JSONSchema4 = {
  type: ['array', 'null'],
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['transactionId', 'amountHuf', 'status', 'refundedAt', 'type'],
    properties: {
      transactionId: { type: 'string' },
      amountHuf: { type: 'number' },
      status: { type: 'string' },
      refundedAt: { type: 'string' },
      type: { type: 'string', enum: ['full', 'partial'] },
      reason: { type: ['string', 'null'] },
    },
  },
}

/**
 * T-021/T-063: az orders `status` mező üzleti állapotgépe.
 *
 * A plugin gyári állapotait (processing/completed/cancelled/refunded) a
 * pénzügyi főlánc állapotgépe váltja:
 *   created → payment_pending → paid | payment_failed (+ cancelled/refunded).
 * A `paid` átmenet KIZÁRÓLAG a Barion-callback-útvonal (T-022) joga — sem a
 * plugin confirmOrder-je (ismert beta-hiba: nem ellenőrzi a fizetés tényleges
 * státuszát), sem a checkout-start nem állíthat paid-re.
 *
 * DB-megjegyzés: az enum-értékcsere migrációt igényel (az enum_orders_status
 * újraépül); a régi processing/completed értékek kódoldalon megszűnnek.
 */
const orderStatusStateMachineOptions = [
  { label: 'Létrehozva', value: 'created' },
  { label: 'Fizetésre vár', value: 'payment_pending' },
  { label: 'Fizetve', value: 'paid' },
  { label: 'Sikertelen fizetés', value: 'payment_failed' },
  { label: 'Lemondva', value: 'cancelled' },
  { label: 'Visszatérítve', value: 'refunded' },
]

const withOrderStatusStateMachine = (field: Field): Field => {
  const named = namedField(field)
  if (!named || named.name !== 'status' || named.type !== 'select') {
    return field
  }
  return {
    ...named,
    defaultValue: 'created',
    options: orderStatusStateMachineOptions,
  } as Field
}

/**
 * A rendelés ezen plugin-mezőit kizárólag a szerveroldali checkout- és
 * fizetési folyamat írhatja. A local API `overrideAccess: true` útja megmarad.
 */
const systemOwnedOrderFieldNames = new Set([
  'items',
  'customer',
  'customerEmail',
  'transactions',
  'status',
  'amount',
  'currency',
])

const withSystemOwnedOrderWriteAccess = (field: Field): Field => {
  const named = namedField(field)
  if (!named || !systemOwnedOrderFieldNames.has(named.name)) {
    return field
  }
  return {
    ...named,
    access: {
      ...named.access,
      create: denyFieldWrite,
      update: denyFieldWrite,
    },
  } as Field
}

/*
 * K34 + K44 (admin-szótár: vásárló, nem „ügyfél”): a plugin gyári mezőinek
 * felirata. R1 #8: a `transactions` kapcsolat mindig üres (a paymentMethods
 * üres, a plugin tranzakciót nem hoz létre), és a Tranzakciók gyűjtemény
 * rejtett, ezért a mező sem látszik. Csak megjelenítés: a mező a sémában és a
 * form-állapotban megmarad (Payload admin.hidden: „Its value will still
 * submit … but the field itself will not be visible”,
 * https://payloadcms.com/docs/fields/overview).
 */
const orderPluginFieldAdmin: Record<string, { label?: string; hidden?: boolean }> = {
  customer: { label: 'Vásárló' },
  customerEmail: { label: 'Vásárló e-mail-címe' },
  transactions: { hidden: true },
}

const withOrderFriendlyAdmin = (field: Field): Field => {
  const named = namedField(field)
  const override = named === null ? undefined : orderPluginFieldAdmin[named.name]
  if (named === null || override === undefined) {
    return field
  }
  return {
    ...named,
    ...(override.label === undefined ? {} : { label: override.label }),
    admin: {
      ...(named as { admin?: Record<string, unknown> }).admin,
      ...(override.hidden === undefined ? {} : { hidden: override.hidden }),
    },
  } as Field
}

/**
 * K34: a számlázás, a stornó- és a helyesbítő számla 16 rendszermezője
 * (mérve: a rendelés fő hasábjában 18 rendszermező állt nyitva, a két
 * Barion-azonosítóval együtt) egy alapból csukott, név nélküli csoportba
 * kerül. A csoport NÉV NÉLKÜLI collapsible, ezért a tárolt útvonal és a séma
 * nem változik (a G2 őr, schema-config-sync.test.ts igazolja).
 *
 * Progresszív feltárás: a ritkán kellő adat egy kattintásnyira van, a
 * gyakori (rendelésszám, végösszeg, állapot, tételek) elöl marad (NN/g,
 * Progressive Disclosure: „disclose everything that users frequently need up
 * front”, https://www.nngroup.com/articles/progressive-disclosure/; GOV.UK
 * Design System, Details: „information that only some users will need”,
 * https://design-system.service.gov.uk/components/details/).
 *
 * A mezők definíciója a helyén marad (access, hook, típus érintetlen); ez a
 * függvény csak a sorrendet rendezi: a csoport az első számlázási mező helyére
 * kerül.
 */
export const ORDER_BILLING_SYSTEM_LABEL = 'Számlázás és visszatérítés: rendszeradatok'

const orderBillingSystemFieldNames: ReadonlySet<string> = new Set([
  'invoiceNumber',
  'invoicePdfUrl',
  'invoiceStatus',
  'invoiceAttempts',
  'invoiceLastError',
  'invoiceCompletionDate',
  'stornoStatus',
  'stornoNumber',
  'stornoAttempts',
  'stornoLastError',
  'correctiveInvoiceStatus',
  'correctiveInvoiceNumber',
  'correctiveInvoiceSeq',
  'correctiveInvoiceAttempts',
  'correctiveInvoiceLastError',
  'correctiveInvoiceAttemptsSeq',
])

const isOrderBillingSystemField = (field: Field): boolean => {
  const named = namedField(field)
  return named !== null && orderBillingSystemFieldNames.has(named.name)
}

export function withOrderBillingCollapsible(fields: Field[]): Field[] {
  const billing = fields.filter(isOrderBillingSystemField)
  if (billing.length === 0) {
    return fields
  }
  const group: Field = {
    type: 'collapsible',
    label: ORDER_BILLING_SYSTEM_LABEL,
    admin: {
      initCollapsed: true,
      description:
        'A számla, a stornószámla és a helyesbítő számla adatai. A rendszer tölti ki őket, kézzel nem módosíthatók. Hibakereséshez nyisd le.',
    },
    fields: billing,
  }
  const result: Field[] = []
  for (const field of fields) {
    if (!isOrderBillingSystemField(field)) {
      result.push(field)
    } else if (field === billing[0]) {
      result.push(group)
    }
  }
  return result
}

const visitOrderFields = (field: Field): Field =>
  withSystemOwnedOrderWriteAccess(
    withOrderStatusStateMachine(withOrderItemsCell(withOrderItemSnapshots(field))),
  )

/**
 * Admin-csoport a webshop-collectionöknek: a plugin gyári collectionjei
 * egységesen a „Webshop" fül alá kerülnek, magyar megnevezéssel — így a
 * szerkesztő az oldalsávban elkülönítve látja a tartalmat és a webshopot.
 */
const WEBSHOP_GROUP = 'Webshop'

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * r2-termekor (rev1): a validálás nélküli írás nem hagyhat élő fő sort.
 *
 * A Payload 3.88 a kurzus fő sorát három írás-alaknál validálás NÉLKÜL írja
 * (payload/dist/collections/operations/utilities/update.js, `skipValidation`):
 * - a közzététel visszavonásánál (`unpublishAllLocales`);
 * - a lomtárból visszaállításnál, ha a KÉRÉS `_status`-a nem 'published'
 *   (`isRestoringDraftFromTrash`, a kérés nyers adatából számolva);
 * - ha a mentendő adatban `deletedAt` áll: a lomtárba helyezésnél, és a
 *   lomtárban álló sor minden olyan mentésénél, amely a `deletedAt`-et nem
 *   törli (a mező-szintű beforeValidate a hiányzó mezőt a legutóbbi verzióból
 *   tölti, és a Payload ezt az összefésült adatot nézi).
 * A `_status`-t ilyenkor a kérés adataiból, ennek híján a legutóbbi verzióból
 * írja. Egy kézzel összerakott kérés (visszavonás `_status: 'published'`-del,
 * lomtár `{ deletedAt, _status: 'published' }`-del, majd `_status` nélküli
 * visszaállítás) így az ár-őrök megkerülésével élesítette a tulajdonos
 * autosave-es, meg nem erősített piszkozatát: ingyenes 79 500 Ft-os kurzus,
 * 5 Ft-os ár, vég nélküli akció (mérve valódi Payload + Postgres mellett,
 * munkatársi fiókkal).
 *
 * Ezért ezek az írások mindig piszkozat-sort hagynak, bárki végzi; élő sor
 * csak validált mentésből lesz, ott pedig az ár-őrök döntenek. Az admin
 * kérései érdemben nem változnak: a visszavonás és a „visszaállítás
 * piszkozatként” eddig is 'draft'-ot küldött, a lomtárba tett sor láthatatlan,
 * a „visszaállítás közzétettként” pedig validál, és a legutóbb közzétett
 * állapothoz mér (findLastPublishedSnapshot: a lomtár előtti sor).
 *
 * Két helyen kell beavatkozni, mert a Payload a két feltételt különböző
 * adatból számolja:
 * - a visszavonás jelzője és a visszaállítás a nyers kérésből derül ki, ezért a
 *   művelet elején (beforeOperation) állítjuk a kérés `_status`-át 'draft'-ra.
 *   A Payload a lomtár-szűrőt a LEGUTÓBBI VERZIÓ `deletedAt`-jére alkalmazza,
 *   nem a fő soréra (getLatestCollectionVersion): lomtárban álló sort, amelynek
 *   legutóbbi verziója is lomtárban van, csak `trash: true` mellett lehet
 *   menteni, így a `trash: true`, 'published' nélküli mentés lefedi a
 *   visszaállítást. Ha a legutóbbi verzió már nincs lomtárban (például egy
 *   `?draft=true&trash=true` mentés csak verziót írt), a Payload a sort nem
 *   tekinti lomtárban lévőnek, és `trash` nélkül is menti: ilyenkor viszont a
 *   `isRestoringDraftFromTrash` is ugyanebből a verzióból számol, tehát a
 *   mentés vagy validál, vagy piszkozat (mérve). Élő sornál a `trash: true`,
 *   'published' nélküli kérés közzététel-visszavonás lesz, ami biztonságos
 *   irány. A Payload a visszavonás jelzőjét szövegként is elfogadja (REST:
 *   `?unpublishAllLocales=true`), csak a 'true' számít.
 * - a `deletedAt` az összefésült adatból derül ki, ezért a kollekció
 *   beforeChange hookjában (az a validálás kihagyásakor is lefut, és a fő sor
 *   meg a verzió írása előtt).
 */
export const unpublishAndRestoreWritesStayDraft: CollectionBeforeOperationHook = ({
  args,
  operation,
}) => {
  if (operation !== 'update' || !isPlainRecord(args)) {
    return args
  }
  const rawData: unknown = args.data
  const data: Record<string, unknown> = isPlainRecord(rawData) ? rawData : {}
  const flag = args.unpublishAllLocales
  const unpublishing = typeof flag === 'string' ? flag === 'true' : Boolean(flag)
  const restoringWithoutPublish = args.trash === true && data._status !== 'published'
  if (!unpublishing && !restoringWithoutPublish) {
    return args
  }
  return { ...args, data: { ...data, _status: 'draft' } }
}

/** A Payload postgres-adapterének a kérés-tranzakcióhoz szükséges felülete. */
interface RequestTransactionAdapter {
  execute: (args: { db: unknown; sql: SQL }) => Promise<unknown>
  sessions?: Record<string, { db?: unknown } | undefined>
}

function isRequestTransactionAdapter(value: unknown): value is RequestTransactionAdapter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { execute?: unknown }).execute === 'function'
  )
}

/**
 * rev3: a kurzus fő sorának zárolása (`SELECT … FOR NO KEY UPDATE`) a kérés
 * saját tranzakciójában; a zár a tranzakció végéig, tehát a mentés
 * `db.updateOne`-jáig és commitjáig tart. A kapcsolat `statement_timeout`-ja
 * (payload.config.ts) korlátozza a várakozást: egy beragadt tranzakció mögött
 * a mentés hibával leáll, és nem ír (CLAUDE.md 6. tanulság).
 *
 * PR #305 rev3 (breaker BRK-L1, BRK-L3): a zár erőssége `NO KEY UPDATE`, nem
 * `FOR UPDATE`. Két író így is kizárja egymást (a `NO KEY UPDATE` önmagával,
 * a sima UPDATE-tel, a DELETE-tel és a Payload nem piszkozat mentésének
 * `INSERT … ON CONFLICT (id) DO UPDATE SET "id" = …` upsertjével is ütközik),
 * de nem ütközik a `FOR KEY SHARE` zárral, amelyet a Postgres a kurzusra
 * hivatkozó sor beszúrásakor (idegen kulcs) vesz: vásárlás (users_rels),
 * kosár- és rendelés-tétel, haladás, menü, a „Kapcsolódó kurzusok” verziósorai.
 * `FOR UPDATE` mellett egy ilyen nyitott tranzakció megállította a kurzus
 * autosave-jét (és fordítva), két egymásra „Kapcsolódó kurzus”-ként hivatkozó
 * kurzus egyidejű autosave-je pedig holtpontba került (mérve valódi Payload +
 * Postgres mellett).
 * https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS
 *
 * Visszatérés: `false`, ha nincs kérés-tranzakció vagy az adapter nem futtat
 * SQL-t (a hívó dönti el, mi legyen ilyenkor). Az SQL-hiba nem nyelhető el: a
 * megszakadt tranzakcióban a mentés úgysem folytatható, hibával áll le. A
 * várakozás alatt véglegesen törölt sort a zároló `SELECT` kihagyja (READ
 * COMMITTED); ezt a zár utáni olvasás ismeri fel (productUpdateLocksRow).
 */
async function lockProductRow(req: PayloadRequest, id: number | string): Promise<boolean> {
  const transactionID = await req.transactionID
  const rawAdapter: unknown = req.payload?.db
  const adapter = isRequestTransactionAdapter(rawAdapter) ? rawAdapter : undefined
  const transaction =
    adapter === undefined || transactionID === undefined || transactionID === null
      ? undefined
      : adapter.sessions?.[String(transactionID)]?.db
  if (adapter === undefined || transaction === undefined || transaction === null) {
    return false
  }
  await adapter.execute({
    db: transaction,
    sql: sql`SELECT id FROM "products" WHERE id = ${id} FOR NO KEY UPDATE`,
  })
  return true
}

/** A nem objektum adatú kurzus-mentés elutasítása (productUpdateLocksRow, 400). */
const PRODUCT_DATA_NOT_OBJECT_MESSAGE =
  'A kurzus nem menthető: a kérés adatai nem objektumként érkeztek. A mezőket egy JSON-objektumban küldd.'

/**
 * PR #305 rev2-b (breaker X1): a kurzus minden mentése a kérés tranzakciójában
 * zárolja a fő sort (lockProductRow), MIELŐTT a napló a „before” pillanatképet
 * (src/plugins/audit.ts auditProductBeforeChange) és az ár-őrök a mércét
 * olvassák. Az audit plugin a saját hookját a kollekció beforeChange listájának
 * VÉGÉRE fűzi (az ecommerce plugin után fut, payload.config.ts), a mezők
 * validálása pedig a kollekció-hookok után jön (payload/dist/collections/
 * operations/utilities/update.js és restoreVersion.js), így ez a hook
 * mindkettő előtt fut.
 *
 * Zár nélkül a „before” oldal egy párhuzamos, még nem commitolt írás előtti,
 * elavult sor lehetett. A naplózott párhuzamos írást a findLastPublishedSnapshot
 * utólag felismeri (a régebbi bejegyzés későbbi „after” oldala), a naplózatlant
 * viszont nem: a tulajdonos élő kurzuson futó verzió-visszaállítása
 * (79 500 Ft) és a munkatárs egyidejű visszavonása után a visszavonás „before”
 * oldala még a visszaállítás előtti 10 000 Ft volt, és a 7 950 Ft-os elütést a
 * munkatárs megerősítés nélkül tehette közzé (mérve valódi Payload + Postgres
 * mellett). A zárral a párhuzamos írás előbb commitol, és ez a mentés a friss
 * sort olvassa; READ COMMITTED mellett minden utasítás a zár megszerzése utáni
 * állapotot látja.
 *
 * Minden `update`-et zárol, a piszkozat-mentést is: az a fő sort nem írja, de
 * a zár ára egy rövid várakozás, és így nincs olyan ág, amelyről bizonyítani
 * kellene, hogy nem olvas mércét. A nem piszkozat mentés `db.updateOne`-ja
 * (upsert, `FOR UPDATE` erősségű sorzár) ugyanezt a sort eddig is zárolta,
 * csak később; a korábbi, gyengébb zár a mentők sorrendjét nem változtatja.
 * A piszkozat-mentés eddig a fő sort nem zárolta; most a verziósorok előtt a
 * fő sort is zárolja, de `NO KEY UPDATE`-tel, így a más kurzusokra hivatkozó
 * verziósorok beszúrása (`FOR KEY SHARE`) nem akad meg rajta (lásd
 * lockProductRow). A kurzus törlése fordítva halad (verziók, majd a fő sor),
 * ezért egy egyidejű törlés és autosave holtpontba kerülhet. Ezt a Postgres
 * felismeri, és az egyik műveletet hibával leállítja; a közzététel és a
 * törlés között ez eddig is így volt.
 * Kérés-tranzakció nélkül a zár nem tartana a mentésig: ilyenkor a mentés zár
 * nélkül megy tovább (a korábbi viselkedés), a napló-lánc ellenőrzése a
 * naplózott párhuzamos írást így is felismeri.
 *
 * PR #305 (fix-pr305-codex4 rev1, breaker): a zár a mércét teszi frissé, az
 * írt értéket nem. A Payload a mentés alapját (originalDoc) a hookok előtt,
 * zár nélkül olvassa, és a mező-szintű beforeValidate a kérésből hiányzó,
 * valamint a munkatárs által nem írható mezőket ebből tölti (payload/dist/
 * fields/hooks/beforeValidate/promise.js, getFallbackValue). Ha közben egy
 * párhuzamos mentés commitol, a zár mögött várakozó kérés ezt az elavult
 * értéket írja vissza. Mérve valódi Payload + Postgres mellett: a munkatárs
 * elírás-javítása a tulajdonos 150 000 Ft-os áremelését 79 500 Ft-ra, az
 * archiválását közzétettre, a kikapcsolt akcióját bekapcsoltra, az
 * ingyenessé tételét fizetősre fordította vissza; a munkatárs autosave-je és
 * visszavonása, a tulajdonos másik lapon futó Visszavonás gombja és a
 * tömeges közzététel ugyanígy. Az ár-őr ebből csak a felénél nagyobb
 * csökkenést látja, a többi mezőt semmi nem védi.
 *
 * Ezért a zár megszerzése után a tulajdonosi mezők (ownerOnlyFields) közül
 * azokat, amelyeket a Payload a zár előtti alapból töltött, a commitolt
 * értékre cseréljük: az eredmény ugyanaz, mintha a két mentés egymás után
 * futott volna. Az alapból töltött érték a kérésből hiányzó mezőé, és a
 * kérésben küldött, de a kérés által nem írható mezőé (a mező-szintű access
 * elveti, a Payload az alapból pótolja). A kérés által írható, kifejezetten
 * küldött érték a kérés döntése, akkor is, ha a zár előtti alappal egyezik
 * (codex4 rev2, breaker T4): különben a tulajdonos kifejezetten küldött
 * 79 500 Ft-ja helyett a másik lapján közben mentett autosave-piszkozat
 * 45 000 Ft-ja élesedett, megerősítés nélkül. A tulajdonos elavult, teljes
 * űrlapja így az utolsó író, ahogy soros futtatásnál is; a mérce ott is az
 * ár-őr. A friss értéket ugyanonnan, ugyanazzal a lomtár-szűrővel és
 * ugyanabban a tranzakcióban olvassuk, ahonnan a Payload az alapot vette
 * (productUpdateRemembersSource); READ COMMITTED mellett ez a zárat tartó
 * mentés commitja utáni állapot.
 *
 * Ha a kurzus közben eltűnt vagy lomtárba került (codex4 rev2, breaker BRK-R,
 * BRK-T), a zár utáni olvasás üres, és a mentés NotFound-dal áll le, ahogy
 * soros futtatásnál is. Enélkül a zár előtti alap `deletedAt: null`-ja a
 * lomtárba tett kurzust élőként hozta vissza, a véglegesen törölt kurzust
 * pedig a Payload fő sor-írása (upsert, `INSERT … ON CONFLICT (id) DO UPDATE`)
 * közzétett, megvásárolható állapotban szúrta vissza; a piszkozat-mentés
 * verzió-beszúrása nyers idegenkulcs-hibával állt le (mérve valódi Payload +
 * Postgres mellett). A `trash: true`-s kérés a lomtárban álló sort is alapnak
 * veszi; ott az dönt, hogy a kérés maga küldött-e `deletedAt`-et (lomtárba
 * tétel vagy visszaállítás).
 *
 * A mentés adata csak objektum lehet (codex4 rev3, breaker X1). A Payload a
 * JSON-tömb törzset (`PATCH /api/products/:id`, törzs: `[]`) változatlanul
 * adja a mentésnek; a mező-szintű beforeValidate a tömbre írja a zár előtti
 * alap értékeit, a mezők beforeChange-e (`{ ...data }`) pedig teljes
 * objektummá teszi. Amíg a hook a tömböt a zár után ellenőrzés nélkül
 * engedte tovább, a zár mögött várakozó `[]` mentés a véglegesen törölt
 * kurzust közzétettként visszaszúrta, a lomtárba tettet élőként hozta vissza,
 * a tulajdonos áremelését visszaírta (mérve valódi Payload + Postgres mellett,
 * munkatársi JWT-vel a REST-en is). Ezért a nem objektum adatú mentés a zár
 * előtt, a kérés-tranzakciótól függetlenül 400-zal áll le; az admin és a
 * szkriptek mindig objektumot küldenek. Más út nem hoz ide tömböt (mérve): a
 * tömeges mentés objektummá másolja, a `trash`- vagy visszavonás-jelzős
 * kérésből az unpublishAndRestoreWritesStayDraft piszkozat-objektumot csinál,
 * a null és a skaláris törzs pedig már a mező-szintű beforeValidate-en
 * TypeError-ral elbukik.
 *
 * A verzió-visszaállítás kimarad a frissítésből: ott a visszaállított verzió
 * értéke a kérés szándéka, a munkatársnál pedig a Payload a tulajdonosi
 * mezőket nem is írja (lásd restoreVersionByNonOwnerStaysDraft). A közben
 * törölt vagy lomtárba tett kurzus verzióját viszont nem állítja vissza: a
 * Payload a lomtárban álló kurzusét eleve elutasítja (restoreVersion.js), a
 * várakozó visszaállítás pedig a verzió `deletedAt: null`-jával élőként hozná
 * vissza.
 *
 * A `_status`-t a tulajdonosi mezőkhöz hasonlóan a commitolt értékre
 * cseréljük, ha a kérés nem küldte, és a Payload az alapból töltötte (codex4
 * rev3, breaker X2). A tartalom-job (src/scripts/apply-owner-content.ts)
 * `_status` nélkül, nem piszkozatként ment; a zár mögött várakozva a
 * tulajdonos közben közzétett kurzusát levette az oldalról (az alap a függő
 * autosave-piszkozat volt), a közben visszavont kurzust pedig újra élesítette
 * (mérve valódi Payload + Postgres mellett). Kimarad a piszkozat-mentés: ott
 * a Payload a `_status`-t eleve piszkozatra állítja, és csak verziót ír, a
 * frissítés pedig közzétettnek jelölt, nem validált verziót hagyna. Kimarad a
 * kifejezetten küldött `_status` (például a Visszavonás: a kérés döntése) és
 * a lomtár-alakú írás is (a trashWritesStayDraft piszkozata).
 *
 * A többi mező elavult visszaírása megtörténhet. A tartalmi mezőké (például a
 * leírás) nem ár- vagy láthatósági döntés, és az admin felületen két
 * felhasználó között a Payload dokumentum-zárja a legtöbb átfedést kizárja. A
 * `deletedAt`-et a fenti NotFound kezeli; egy `deletedAt` nélküli,
 * `trash: true`-s mentés a közben visszaállított kurzust legfeljebb újra a
 * lomtárba teszi, piszkozatként, ez a biztonságos irány.
 */
export const productUpdateLocksRow: CollectionBeforeChangeHook = async ({
  collection,
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (operation !== 'update') return data
  if (!isPlainRecord(data)) throw new APIError(PRODUCT_DATA_NOT_OBJECT_MESSAGE, 400)
  if (!isPlainRecord(originalDoc)) return data
  const id = originalDoc.id
  if (typeof id !== 'number' && typeof id !== 'string') return data
  if (!(await lockProductRow(req, id))) {
    logger.warn('kurzus mentése: a fő sor nem zárolható (nincs kérés-tranzakció)', {
      productId: String(id),
    })
    return data
  }
  if (req.context?.isRestoringVersion === true) {
    const row: unknown = await req.payload.db.findOne({
      collection: collection.slug,
      req,
      where: { id: { equals: id } },
    })
    if (!isPlainRecord(row) || isTrashedRow(row)) throw new NotFound(req.t)
    return data
  }
  const args = productUpdateArgs.get(req)
  const committed = await readCommittedUpdateSource(req, collection, id, args)
  if (committed === undefined) throw new NotFound(req.t)
  const sent = args?.sentFields ?? new Set<string>()
  if (isTrashedRow(committed) && !isTrashedRow(originalDoc) && !sent.has('deletedAt')) {
    throw new NotFound(req.t)
  }
  const refreshed: string[] = []
  let result = data
  for (const field of ownerOnlyFields(collection)) {
    const name = field.name
    if (!(name in committed)) continue
    if (
      sent.has(name) &&
      (args?.overrideAccess === true ||
        (await field.update({ id, data, doc: originalDoc, req, siblingData: data })))
    ) {
      continue
    }
    // Csak az alapból töltött, azóta érintetlen érték cserélődik: amit egy
    // korábbi hook számolt ki, az marad.
    const requested = JSON.stringify(data[name])
    if (
      requested !== JSON.stringify(originalDoc[name]) ||
      requested === JSON.stringify(committed[name])
    ) {
      continue
    }
    if (result === data) result = { ...data }
    result[name] = committed[name]
    refreshed.push(name)
  }
  // A `_status` a kérésből hiányzó, alapból töltött értéknél ugyanígy cserélődik;
  // a piszkozat-mentés, a kifejezetten küldött érték és a lomtár-alakú írás kimarad.
  const status = JSON.stringify(result._status)
  if (
    args?.draft === false &&
    !sent.has('_status') &&
    !result.deletedAt &&
    '_status' in committed &&
    status === JSON.stringify(originalDoc._status) &&
    status !== JSON.stringify(committed._status)
  ) {
    if (result === data) result = { ...data }
    result._status = committed._status
    refreshed.push('_status')
  }
  if (refreshed.length > 0) {
    logger.info('kurzus mentése: a közben commitolt értékek maradnak', {
      productId: String(id),
      fields: refreshed,
    })
  }
  return result
}

/**
 * Honnan olvasta a Payload a mentés alapját (originalDoc), a Payload 3.88
 * updateByID.js és update.js szerint:
 * - `byID`: az azonosítós mentés, getLatestCollectionVersion (a legutóbbi
 *   verzió, ennek híján a fő sor);
 * - `drafts`: a piszkozat- vagy lomtár-alakú tömeges mentés (`draft`, illetve
 *   kitöltött `deletedAt`), queryDrafts (csak a legutóbbi verzió), például az
 *   admin tömeges Közzététele (`?draft=true`) és tömeges lomtára;
 * - `mainRow`: a többi tömeges mentés, db.find (a fő sor), például az admin
 *   tömeges Visszavonása.
 */
type ProductUpdateSource = 'byID' | 'drafts' | 'mainRow'

/** A kurzus-mentés végleges argumentumaiból az, amire a productUpdateLocksRow épít. */
interface ProductUpdateArgs {
  source: ProductUpdateSource
  /**
   * Piszkozat-mentés (`draft`, a Payload igazságértéke szerint): a `_status`-t a
   * Payload piszkozatra állítja, és csak verziót ír, ezért az nem frissül.
   */
  draft: boolean
  /** `trash: true`: a Payload a lomtárban álló sort is alapnak veszi (appendNonTrashedFilter). */
  trash: boolean
  /** `overrideAccess: true`: a mező-szintű access egyetlen értéket sem vet el. */
  overrideAccess: boolean
  /** A kérésben kifejezetten (nem `undefined`-ként) küldött mezők. */
  sentFields: ReadonlySet<string>
}

const productUpdateArgs = new WeakMap<object, ProductUpdateArgs>()

/**
 * A productUpdateLocksRow a friss értéket ugyanonnan és ugyanazzal a
 * lomtár-szűrővel olvassa, ahonnan a Payload az alapot vette, és tudnia kell,
 * mely mezőket küldte a kérés, és hogy piszkozat-mentés-e. Más forrásból a
 * tömeges mentés verseny nélkül is a tulajdonos függő piszkozatának
 * tulajdonosi mezőit keverné a fő sor többi értéke mellé; szűrő nélkül a
 * lomtárban álló legutóbbi verzióból olvasna, miközben a Payload a lomtáron
 * kívüli fő sort vette alapnak (codex4 rev2, breaker T3). A beforeChange hook
 * a művelet argumentumait nem kapja meg, ezért a művelet elején a kéréshez
 * kötjük őket. Egy kérés egyszerre egy kurzus-műveletet futtat; a tömeges
 * mentés minden dokumentuma ugyanazokat az argumentumokat használja.
 */
export const productUpdateRemembersSource: CollectionBeforeOperationHook = ({
  args,
  operation,
  req,
}) => {
  const operationArgs: unknown = args
  if (operation !== 'update' || !isPlainRecord(operationArgs)) {
    return args
  }
  const byID = operationArgs.id !== undefined && operationArgs.id !== null
  const rawData: unknown = operationArgs.data
  const data: Record<string, unknown> = isPlainRecord(rawData) ? rawData : {}
  const trashing = data.deletedAt !== undefined && data.deletedAt !== null
  const draft = Boolean(operationArgs.draft)
  productUpdateArgs.set(req, {
    source: byID ? 'byID' : draft || trashing ? 'drafts' : 'mainRow',
    draft,
    trash: Boolean(operationArgs.trash),
    overrideAccess: operationArgs.overrideAccess === true,
    sentFields: new Set(Object.keys(data).filter((name) => data[name] !== undefined)),
  })
  return args
}

/**
 * A mentés alapjának commitolt állapota a kérés tranzakciójában, a sorzár
 * mögött (lásd productUpdateRemembersSource). `undefined`, ha a kurzus közben
 * eltűnt vagy lomtárba került (a `trash: true` nélküli kérésnél). Az olvasási
 * hiba nem nyelhető el: a megszakadt tranzakcióban a mentés úgysem
 * folytatható, és elavult értéket sem írhat.
 */
async function readCommittedUpdateSource(
  req: PayloadRequest,
  collection: SanitizedCollectionConfig,
  id: number | string,
  args: ProductUpdateArgs | undefined,
): Promise<Record<string, unknown> | undefined> {
  const byId: Where = { id: { equals: id } }
  const where: Where =
    collection.trash && args?.trash !== true
      ? { and: [byId, { deletedAt: { exists: false } }] }
      : byId
  let doc: unknown
  if (args?.source === 'mainRow') {
    doc = await req.payload.db.findOne({ collection: collection.slug, req, where })
  } else if (args?.source === 'drafts') {
    const { docs } = await req.payload.db.queryDrafts({
      collection: collection.slug,
      limit: 1,
      pagination: false,
      req,
      where: appendVersionToQueryKey(where),
    })
    doc = docs[0]
  } else {
    doc = await getLatestCollectionVersion({
      id,
      config: collection,
      payload: req.payload,
      query: { collection: collection.slug, req, where },
      req,
    })
  }
  return isPlainRecord(doc) ? doc : undefined
}

/** Egy legfelső szintű, mező-szintű írási korláttal védett mező. */
interface OwnerOnlyField {
  name: string
  update: FieldAccess
}

const ownerOnlyFieldsByCollection = new WeakMap<object, readonly OwnerOnlyField[]>()

/**
 * A kurzus tulajdonosi mezői: a mentés adatának legfelső szintjén álló mezők,
 * amelyeknek az írását mező-szintű `access.update` korlátozza (T-011: ár,
 * „Fizetős kurzus”, akció, hozzáférés hossza, rejtett kurzus, megjelenés a
 * weboldalon). A Payload lapított mezőlistájából számoljuk (flattenedFields: a
 * név nélküli csoport, sor, összecsukható rész és fül nem nyit új szintet), a
 * hozzáférési függvény azonosságától függetlenül: egy új vagy becsomagolt
 * hozzáférésű mező sem maradhat ki (codex4 rev2, breaker M-A). Hogy a kérés
 * írhatja-e, azt ugyanaz a függvény dönti el, amellyel a Payload a nem írható
 * értéket elveti (payload/dist/fields/hooks/beforeValidate/promise.js). A
 * halmazt a product-guards-db „elavult visszaírás” táblázata mezőnként méri.
 */
function ownerOnlyFields(collection: SanitizedCollectionConfig): readonly OwnerOnlyField[] {
  const cached = ownerOnlyFieldsByCollection.get(collection)
  if (cached !== undefined) return cached
  const fields: OwnerOnlyField[] = []
  for (const field of collection.flattenedFields) {
    const update = 'access' in field ? field.access?.update : undefined
    if (typeof update === 'function') fields.push({ name: field.name, update })
  }
  ownerOnlyFieldsByCollection.set(collection, fields)
  return fields
}

/**
 * r2-termekor (rev2): a munkatárs verzió-visszaállítása nem élesítheti a
 * tulajdonos piszkozatát.
 *
 * A Payload verzió-visszaállítása (restoreVersionOperation, az admin
 * „Visszaállítás” gombja alapból `?draft=false`) a `req.context.isRestoringVersion`
 * jelzőt állítja, és a mező-szintű beforeValidate ilyenkor a munkatárs által
 * nem írható mezőket (ár, „Fizetős kurzus”, akció) törli, de NEM tölti vissza
 * (payload/dist/fields/hooks/beforeValidate/promise.js). Az ár-őrök így
 * `undefined`-ot kapnak és átengednek, a `db.updateOne` pedig a hiányzó
 * oszlopokat nem írja: a fő sorban marad, ami ott állt, a visszaállított
 * verzió viszont `_status: 'published'`-et ír. Élő fő sornál ez rendben van
 * (ott validált, közzétett értékek állnak); közzététel-visszavonás vagy
 * lomtár után viszont a fő sorban a tulajdonos meg nem erősített piszkozata
 * áll, és az élesedett volna (mérve valódi Payload + Postgres mellett:
 * ingyenes 79 500 Ft-os kurzus, 5 Ft-os ár).
 *
 * Ezért a nem tulajdonos közzétett visszaállítása nem élő fő sornál piszkozat
 * marad; a kurzust utána a szokásos Közzététel gomb viszi ki, amely az ár-őrökön
 * megy át. Csak a `_status`-t normalizálja, a jogosultságot nem érinti. A
 * tulajdonos visszaállítása validál (minden mezőt ír), azt nem érinti.
 * Felhasználó nélküli (rendszer-)visszaállításnál sem tudjuk, ki a szereplő:
 * ott is a fő sor dönt (fail-closed). Olvasási hiba: piszkozat.
 *
 * rev3 (BRK-RACE): a fő sort a kérés tranzakciójában zároljuk, MIELŐTT
 * elolvassuk (lockProductRow). READ COMMITTED mellett a zár nélküli
 * olvasás még az élő sort láthatta, miközben egy párhuzamos visszavonás vagy
 * lomtár már a tulajdonos piszkozatát írta a fő sorba; a visszaállítás
 * `_status: 'published'`-je aztán erre került (mérve: élő, ingyenes,
 * 79 500 Ft-os kurzus). A zárral a párhuzamos írás vagy előbb commitol (akkor
 * a friss olvasás már piszkozatot lát), vagy megvárja ezt a tranzakciót.
 * Tranzakció nélkül a zár nem tartana a mentésig: ilyenkor piszkozat marad.
 */
export const restoreVersionByNonOwnerStaysDraft: CollectionBeforeChangeHook = async ({
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (
    operation !== 'update' ||
    req.context?.isRestoringVersion !== true ||
    !isPlainRecord(data) ||
    data._status !== 'published'
  ) {
    return data
  }
  const id = isPlainRecord(originalDoc) ? originalDoc.id : undefined
  if (typeof id !== 'number' && typeof id !== 'string') {
    return { ...data, _status: 'draft' }
  }
  if (await ownerMayWrite({ req, data, id })) {
    return data
  }
  if (!(await lockProductRow(req, id))) {
    logger.warn(
      'A munkatárs verzió-visszaállítása piszkozat marad: a kurzus sora nem zárolható (nincs kérés-tranzakció)',
      { productId: id },
    )
    return { ...data, _status: 'draft' }
  }
  const row = await readProductRow(req, id)
  return isLivePublishedRow(row) ? data : { ...data, _status: 'draft' }
}

/** A lomtárba helyezés és a lomtárban álló sor mentése (lásd fent). */
export const trashWritesStayDraft: CollectionBeforeChangeHook = ({ data, operation }) => {
  if (operation !== 'update' || !isPlainRecord(data) || !data.deletedAt) {
    return data
  }
  return { ...data, _status: 'draft' }
}

/**
 * Products override: a plugin gyári mezői (inventory, priceInHUF…) megmaradnak,
 * a kurzus-specifikus mezők mögéjük kerülnek.
 *
 * `useAsTitle: 'sku'` marad a `displayTitle` bevezetése után is: a displayTitle
 * a régi sorokon üres, és a useAsTitle-t rá állítva az admin listája ezeknél
 * csak az azonosítót mutatná.
 */
/** Duplikáláskor üresre álló mező (a másolat nem örököl SEO-szöveget, akciót). */
const nullOnDuplicate = (): null => null

const productsCollectionOverride: CollectionOverride = ({ defaultCollection }) => ({
  ...defaultCollection,
  labels: {
    singular: 'Kurzus',
    plural: 'Kurzusok',
  },
  /**
   * A VERZIÓ-VÉGPONTOK lezárása (S2/d).
   *
   * A plugin a products collectionre `versions: { drafts: { autosave: true } }`-t
   * kapcsol (@payloadcms/plugin-ecommerce/dist/collections/products/
   * createProductsCollection.js), de `readVersions` szabályt NEM ad meg — csak
   * create/read/update/delete-et. Hiányzó access-függvénynél a Payload
   * `executeAccess`-e (payload/dist/auth/executeAccess.js) így dönt:
   *   if (access) { … }
   *   if (req.user) { return true }
   * vagyis BÁRMELY bejelentkezett felhasználó — a `customer` szerepkör is —
   * lekérdezhette a `GET /api/products/versions` és
   * `GET /api/products/versions/:id` végpontot (a `:id` a VERZIÓ azonosítója)
   * (payload/dist/collections/operations/findVersions.js és findVersionByID.js:
   * `collectionConfig.access.readVersions`).
   *
   * Ez MEGKERÜLTE a `read` szabályt: az `adminOrPublishedStatus` szándékosan
   * csak a published kurzusokat engedi ki a nem-adminoknak, a verzió-végpont
   * viszont a NEM PUBLIKÁLT (draft) állapotok TELJES tartalmát adta vissza —
   * árazással, videó-sorokkal, még meg nem hirdetett kurzusokkal együtt.
   *
   * `isAdmin` = staff+owner (src/access/isAdmin.ts), ugyanaz a szint, amivel a
   * plugin a create/update/delete-et is védi. Az admin verzió-nézete (a
   * dokumentum „Verziók" füle) staff/owner-ként fut, tehát változatlanul
   * működik.
   */
  access: {
    ...defaultCollection.access,
    readVersions: isAdmin,
  },
  hooks: {
    ...defaultCollection.hooks,
    // r2-termekor (rev1): validálás nélküli írás nem hagyhat élő fő sort (a
    // közzétett sort csak validált mentés írhatja, ott döntenek az ár-őrök).
    beforeOperation: [
      ...(defaultCollection.hooks?.beforeOperation ?? []),
      unpublishAndRestoreWritesStayDraft,
      // A végén: a mentés végleges argumentumaiból dönt (productUpdateLocksRow).
      productUpdateRemembersSource,
    ],
    beforeChange: [
      trashWritesStayDraft,
      restoreVersionByNonOwnerStaysDraft,
      ...(defaultCollection.hooks?.beforeChange ?? []),
      // A lista végén, közvetlenül az audit plugin hozzáfűzött hookja előtt.
      productUpdateLocksRow,
      // Témakurzus-szerkezet: a saját sor zárja után, a validálás előtt.
      courseWithTopicsStaysOutOfTrash,
      courseFamilyGuard,
      topicPublishNeedsPrice,
    ],
    // Duplikáláskor a másolat szerkesztői változata is piszkozat (a REST
    // alapból draft:true-val hív, a local API nem), mint a pages/posts-on.
    beforeValidate: [
      ...(defaultCollection.hooks?.beforeValidate ?? []),
      forceDraftVersionOnDuplicate,
    ],
    // A menü szövege az ártól és a publikációtól is függ; mentés és törlés után újraépítendő.
    afterChange: [
      ...(defaultCollection.hooks?.afterChange ?? []),
      ({ doc }) => {
        revalidateMenusCache()
        return doc
      },
      // Közzétételkor jelzés a Bingnek (IndexNow), src/lib/indexnow.ts.
      indexNowAfterChange,
    ],
    afterDelete: [
      ...(defaultCollection.hooks?.afterDelete ?? []),
      ({ doc }) => {
        revalidateMenusCache()
        return doc
      },
    ],
    // A kurzus törlésekor a haladás-sorok takarítása. Ugyanaz a séma-ellentmondás,
    // mint a felhasználónál: course_progress.product_id NOT NULL, az idegen kulcs
    // viszont ON DELETE SET NULL — takarítás nélkül a törlés Postgres-hibával áll
    // le. Indoklás: src/lib/course-progress/cleanup.ts.
    beforeDelete: [
      preventCourseDeletionWithFiles,
      // A program törlése némán leválasztaná a témakurzusait (ON DELETE CASCADE).
      courseWithTopicsIsNotDeleted,
      ...(defaultCollection.hooks?.beforeDelete ?? []),
      deleteCourseProgressOnParentDelete('product'),
    ],
  },
  admin: {
    ...defaultCollection.admin,
    useAsTitle: 'sku',
    group: WEBSHOP_GROUP,
    description:
      'A megvásárolható kurzusok. Az árat és az élesítést a tulajdonos állítja, témakurzusnál a munkatárs is. Az előnézet a mentett kurzusoldalt mutatja, tananyag-hozzáférést nem ad.',
    // KÖTELEZŐ felülírás: a plugin `defaultColumns: ['prices']`-t állít be
    // (createProductsCollection), DE nincs `prices` nevű mező — a pricesField
    // egy NÉVTELEN group → row alá teszi a `priceInHUFEnabled` + `priceInHUF`
    // mezőket. A nem létező oszlopnév miatt a lista NULLA oszloppal rendelődik
    // ki: nincs cím, nincs kattintható link, a kurzus nem nyitható meg. A
    // `...defaultCollection.admin` ezt öröklené, ezért itt explicit lista kell.
    // Az első oszlop a dokumentumra mutató link, ezért `sku` áll elöl: ez a
    // useAsTitle, egyedi, és a gyakorlatban minden során ki van töltve — míg a
    // displayTitle a mező bevezetése előtti sorokon üres. (A `sku` nincs
    // `required`-re állítva, mert a plugin gyári mezője; a link üres címke
    // mellett is működik, csak a sor azonosíthatatlan lenne.)
    defaultColumns: ['sku', 'displayTitle', 'audience', 'priceInHUF', 'status', 'updatedAt'],
    // A useAsTitle önmagában csak a technikai azonosítóra keresne; a szerkesztő
    // a kurzus CÍMÉRE keres.
    listSearchableFields: ['sku', 'displayTitle'],
    preview: (doc) =>
      typeof doc.id === 'number' && Number.isSafeInteger(doc.id) && doc.id > 0
        ? buildAdminPreviewUrl('products', doc.slug)
        : null,
    // A lap teteje: a Payload „Állapot: Közzétéve” felirata helyett a közzétett
    // sorból számolt állapot; a közzététel és az előnézet gombja az oldalsáv
    // Állapot dobozában áll, egymás mellett, hogy ne legyen két közzétételi gomb
    // (src/components/admin/kurzusszerkeszto/KurzusFejlec.tsx).
    // A Kurzusok lista a „C” változat szerint (tulajdonosi döntés,
    // 2026-12-19). A szemetesben és a kapcsolatválasztó fiókban a nézet a
    // Payload alap listáját adja (KurzuslistaNezet, FiokbanAlapLista).
    components: {
      edit: {
        Status: '/components/admin/kurzusszerkeszto/KurzusFejlec#KurzusFejlecAllapot',
        PublishButton: '/components/admin/kurzusszerkeszto/KurzusFejlec#KurzusMentesBillentyu',
        PreviewButton: '/components/admin/kurzusszerkeszto/KurzusFejlec#NincsFelsoElonezet',
      },
      views: {
        list: { Component: '/components/admin/kurzuslista/KurzuslistaNezet#KurzuslistaNezet' },
      },
    },
  },
  fields: courseEditorCards([
    {
      /**
       * Az oldalsáv teteje: állapot, teendők, figyelmeztetés, hol látszik
       * (src/components/admin/kurzusszerkeszto/KurzusAllapotPanel.tsx). A lap
       * tetején a Payload „Állapot: Közzétéve” felirata csak a szerkesztői
       * változatról szól, a bolt viszont a közzétett sor „Megjelenés a
       * weboldalon” mezőjét nézi; a panel ezt a kettőt egy állapotban mondja ki.
       * UI-mező, nem tárol adatot.
       */
      name: 'kurzusAllapotPanel',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: {
          Field: '/components/admin/kurzusszerkeszto/KurzusAllapotPanel#KurzusAllapotPanel',
        },
      },
    },
    {
      // A bal hasáb teteje: a varázsló sikerüzenete és az ingyenes kurzus sávja.
      name: 'courseEditorNotices',
      type: 'ui',
      admin: {
        components: {
          Field: '/components/admin/kurzusszerkeszto/KurzusFelsoUzenetek#KurzusFelsoUzenetek',
        },
      },
    },
    ...mapFieldsDeep(
      mapFieldsDeep(
        mapFieldsDeep(
          mapFieldsDeep(defaultCollection.fields, withOwnerOnlyPriceAccess),
          withCourseFriendlyAdmin,
        ),
        withPluginPriceGuards,
      ),
      withUnlabelledPriceGroup,
    ),
    {
      // C3: a látogatónak szóló kurzuscím. A `sku` egyszerre volt eddig
      // azonosító és megjelenő név; a displayTitle ezt szétválasztja, és ez a
      // slug ELSŐDLEGES forrása is (src/lib/course-url.ts). Nem kötelező: ha
      // üres, a megjelenő név a `sku` marad (src/lib/courses.ts courseTitle).
      name: 'displayTitle',
      type: 'text',
      label: 'Kurzus címe',
      admin: {
        description:
          'A kurzus címe, ahogy a látogató látja (pl. „Kéztorna otthon: 8 hetes program”). Ebből készül a webcím is. Ha üresen hagyod, a lenti „Belső azonosító” jelenik meg helyette.',
      },
    },
    courseSlugField,
    {
      name: 'shortDescription',
      type: 'textarea',
      label: 'Rövid leírás',
      admin: {
        description:
          'Egy-három mondat. A kurzusoldal tetején, a kosárban, a Kapcsolódó kurzusok kártyáin és a blogbejegyzések kurzusajánlójában látszik. Az ingyenes kurzusnál a kezdőlapi sáv szövege is ez, ha ott nem írsz sajátot.',
      },
    },
    {
      // A kurzuskártya „mini-buybox" pipás előny-sorai (kezdőlap M3). A
      // kártyán MINDEN szöveg a CMS-ből jön — a komponensben hardcode-olt
      // marketingszöveg nincs, csak a szekció-feliratok fallbackja.
      // Legfeljebb 3 sor: a kártya összehasonlítható marad (UX-kutatás B4.1 —
      // minden kártya UGYANAZOKAT a mezőket UGYANABBAN a sorrendben hozza), és
      // a negyedik sor már folyószöveggé olvadna.
      name: 'cardHighlights',
      type: 'array',
      label: 'Kiemelt előnyök a kurzuskártyához',
      maxRows: 3,
      labels: {
        singular: 'Előny',
        plural: 'Előnyök',
      },
      admin: {
        // K34: a modul-térkép szerint ezt a mezőt ma semmi nem rajzolja ki. A
        // kezdőlapi és a Kurzusok oldali kártya (CourseShowcase.tsx) csak a
        // címet, a célközönséget, az árat és a gombot mutatja; a sorokat
        // kirajzoló ProductCard a használaton kívüli CourseCards-ból hívódik.
        // A súgó ezt őszintén kimondja (NN/g, Match Between the System and
        // the Real World).
        description:
          'Ma sehol nem jelenik meg a weboldalon: a kurzuskártya a kezdőlapon és a Kurzusok oldalon a címet, a célközönséget, az árat és a gombot mutatja. A beírt sorok megmaradnak. A kurzusoldal pipás sorait a lenti „Fő előnyök (pipás sorok)” mezőben írod.',
        components: kurzusTombSorcimke('Előny', ['text']),
      },
      fields: [
        {
          name: 'text',
          type: 'text',
          label: 'Előny szövege',
          required: true,
          maxLength: 80,
          admin: {
            description: 'Egy tömör, tényszerű állítás, legfeljebb 80 karakter.',
          },
        },
      ],
    },
    {
      name: 'longDescription',
      type: 'richText',
      label: 'Részletes leírás',
      editor: lexicalEditor({
        features: ({ rootFeatures }) => [
          ...rootFeatures,
          BlocksFeature({ blocks: [coursePackage] }),
        ],
      }),
      admin: {
        description:
          'A kurzusoldal „A kurzusról” szakaszának szövege. Egyes címsorok alatti részek innen külön sávba kerülnek, erről szól az alábbi leírás.',
      },
    },
    reszletesLeirasCimsorai,
    /**
     * Kurzusoldal strukturált szakaszai (előnyök, lépések, GYIK stb.) — mind opcionális;
     * üres mezőnél fallback: `src/components/courses/sales-content.ts`.
     */
    {
      name: 'salesHighlights',
      type: 'array',
      label: 'Fő előnyök (pipás sorok)',
      labels: { singular: 'Előny', plural: 'Előnyök' },
      maxRows: 5,
      admin: {
        description:
          'Rövid, konkrét sorok a vásárlódobozban, pipával (pl. „Örökös hozzáférés”, „50+ videós gyakorlat”). Három sor a legjobb. Ha üresen hagyod, a sorok a Részletes leírás első felsorolásából, ennek hiányában a tananyag adataiból készülnek.',
        components: kurzusTombSorcimke('Előny', ['text']),
      },
      fields: [
        {
          name: 'text',
          type: 'text',
          required: true,
          label: 'Előny',
        },
      ],
    },
    {
      name: 'howItWorks',
      type: 'array',
      label: 'Hogyan működik? (lépések)',
      labels: { singular: 'Lépés', plural: 'Lépések' },
      maxRows: 4,
      admin: {
        description:
          'Mi történik a vásárlás után, lépésről lépésre. Arra a kérdésre felel, hogy a vásárló mikor és hogyan éri el a kurzust. Ha üresen hagyod, a vásárlás három alaplépése jelenik meg.',
        components: kurzusTombSorcimke('Lépés', ['title', 'text']),
      },
      fields: [
        {
          name: 'title',
          type: 'text',
          required: true,
          label: 'Lépés címe',
        },
        {
          name: 'text',
          type: 'textarea',
          label: 'Lépés leírása',
        },
      ],
    },
    {
      name: 'fitFor',
      type: 'array',
      label: 'Kinek való (pipás lista)',
      labels: { singular: 'Sor', plural: 'Sorok' },
      admin: {
        description:
          'Az „Ez a program neked való, ha…” lista sorai, soronként egy állítás. Ha üresen hagyod, a Részletes leírás ilyen című szakaszának felsorolásából készül.',
        components: kurzusTombSorcimke('Sor', ['text']),
      },
      fields: [
        {
          name: 'text',
          type: 'text',
          required: true,
          label: 'Sor',
        },
      ],
    },
    {
      name: 'notFitFor',
      type: 'array',
      label: 'Kinek nem való',
      labels: { singular: 'Sor', plural: 'Sorok' },
      admin: {
        description:
          'A „Nem javasoljuk, ha…” lista sorai. Az őszinte kizárás bizalmat épít, és megelőzi a csalódott vásárlást. Ha üresen hagyod, a Részletes leírás ilyen című szakaszából készül.',
        components: kurzusTombSorcimke('Sor', ['text']),
      },
      fields: [
        {
          name: 'text',
          type: 'text',
          required: true,
          label: 'Sor',
        },
      ],
    },
    {
      name: 'guaranteeTitle',
      type: 'text',
      label: 'Garancia címe',
      admin: {
        description:
          'Pl. „30 napos kipróbálási garancia”. A garancia kiemelt sávba kerül a kurzusoldalon, és rövid formában a vásárlódobozban is látszik. Ha üresen hagyod, a Részletes leírás garancia-szakasza jelenik meg (ha van ilyen).',
      },
    },
    {
      name: 'guaranteeText',
      type: 'textarea',
      label: 'Garancia szövege',
      admin: {
        description: 'Egy-három mondat arról, mit vállalunk, és hogyan lehet élni vele.',
      },
    },
    {
      name: 'faq',
      type: 'array',
      label: 'Gyakori kérdések (GYIK)',
      labels: { singular: 'Kérdés', plural: 'Kérdések' },
      admin: {
        description:
          'A kurzusoldal alján, összecsukható listában. Ide a vásárlás előtti kételyek valók (mennyi idő, kinek jó, meddig érem el). Ha üresen hagyod, a Részletes leírás kérdés-szakaszából képződik.',
        components: kurzusTombSorcimke('Kérdés', ['question']),
      },
      fields: [
        {
          name: 'question',
          type: 'text',
          required: true,
          label: 'Kérdés',
        },
        {
          name: 'answer',
          type: 'textarea',
          required: true,
          label: 'Válasz',
        },
      ],
    },
    {
      name: 'coverImage',
      type: 'upload',
      relationTo: 'media',
      label: 'Borítókép',
      admin: {
        // H47 + H34: hol látszik (CourseShowcase, CourseCard, Kurzusaim; a
        // kezdőlap alsó felhívás-sávja: a HomeView → RenderBlocks → CtaBanner
        // montázs nélkül, a src/lib/cta-banner-course.ts resolveCtaBannerFigure
        // a gomb céljához tartozó kurzus borítóját adja, /kurzusok célnál az
        // első fizetős kurzusét; a kurzusoldal teteje: page.tsx previewFigure
        // ?? cover, az akciós nézet hőse mindig a borítókép), és a megosztási
        // tartaléklánc (src/lib/seo.ts productSeoDoc: heroImage = coverImage;
        // resolveOgImage: ogImage → heroImage → DEFAULT_OG_IMAGE). A mondat a
        // Posts.ts heroImage-súgójának mintája.
        // Források: GOV.UK Design System, Text input, Hint text: „Use hint text
        // for help that's relevant to the majority of users, like how their
        // information will be used, or where to find it.”
        // (https://design-system.service.gov.uk/components/text-input/), ezért
        // a súgó azt mondja meg, hol jelenik meg a kép; NN/g, 10 Usability
        // Heuristics, #10 Help and Documentation: „it may be necessary to
        // provide documentation to help users understand how to complete their
        // tasks.” (https://www.nngroup.com/articles/ten-usability-heuristics/),
        // ezért a tartaléklánc a mező mellett áll, nem külön kézikönyvben.
        description: `A kurzus kártyáján (kezdőlap, Kurzusok oldal, Kapcsolódó kurzusok, Kurzusaim), a kezdőlap alsó felhívás-sávjában és a kurzusoldal tetején látszik (az akciós megjelenésen kívül csak akkor, ha nincs Nyilvános előzetes videó). Ha a Megosztási kép üres, megosztáskor is ez látszik; ha ez is üres, a Kineticare alapképe (csapatfotó). ${KEP_CSERE_SUGO}`,
      },
    },
    {
      name: 'gallery',
      type: 'array',
      label: 'Képgaléria',
      labels: {
        singular: 'Kép',
        plural: 'Képek',
      },
      admin: {
        // H23: a CourseGalleryFigure csak az ELSŐ feloldott képet rajzolja ki,
        // a kurzusoldalon az „A kurzusról” (Részletes leírás) szakasz után
        // (src/app/(frontend)/kurzusok/[slug]/page.tsx, firstGalleryMedia). A
        // régi „További képek a kurzus oldalára” többet ígért, mint ami
        // megjelenik (NN/g, Match Between the System and the Real World,
        // https://www.nngroup.com/articles/match-system-real-world/; GOV.UK
        // Design System, hint text: „how their information will be used”,
        // https://design-system.service.gov.uk/components/text-input/).
        description:
          'Jelenleg csak az első kép jelenik meg, a kurzusoldalon a Részletes leírás után. A további képek megmaradnak, de nem látszanak. Nem kötelező.',
        components: kurzusTombSorcimke('Kép', [], 'image'),
      },
      fields: [
        {
          name: 'image',
          type: 'upload',
          relationTo: 'media',
          label: 'Kép',
          admin: {
            description: KEP_CSERE_SUGO,
          },
        },
      ],
    },
    // SEO-mezők — a Pages/Posts collectionök mintájára, azonos mezőnevekkel,
    // label-ekkel és pozícióval (a borítókép UTÁN), hogy a szerkesztő minden
    // tartalomtípusnál ugyanazt lássa ugyanott. A kurzusoldal fallback-lánca
    // ezekre épül (src/lib/seo.ts: seoTitle → név, seoDescription → rövid
    // leírás, seoKeywords → meta/JSON-LD, ogImage → borítókép).
    {
      name: 'seoTitle',
      type: 'text',
      label: 'SEO-cím',
      hooks: { beforeDuplicate: [nullOnDuplicate] },
      admin: {
        description: 'Ha üresen hagyod, a Google a kurzus nevét használja.',
      },
    },
    {
      name: 'seoDescription',
      type: 'text',
      label: 'SEO-leírás',
      hooks: { beforeDuplicate: [nullOnDuplicate] },
      admin: {
        description: 'A Google találati listáján megjelenő rövid leírás (kb. 150 karakter).',
      },
    },
    seoKeywordsField,
    {
      name: 'ogImage',
      type: 'upload',
      relationTo: 'media',
      label: 'Megosztási kép',
      hooks: { beforeDuplicate: [nullOnDuplicate] },
      admin: {
        // H47: a Pages.ts ogImage-súgójának mintája, a kurzus képtartalékával
        // (src/lib/seo.ts productSeoDoc + resolveOgImage).
        // Források: GOV.UK Design System, Text input, Hint text: „Use hint text
        // for help that's relevant to the majority of users, like how their
        // information will be used, or where to find it.”
        // (https://design-system.service.gov.uk/components/text-input/), ezért
        // a súgó kimondja, hol és mikor látszik a kép; NN/g, 10 Usability
        // Heuristics, #2 Match Between the System and the Real World: „Use
        // words, phrases, and concepts familiar to the user, rather than
        // internal jargon.” (https://www.nngroup.com/articles/ten-usability-heuristics/),
        // ezért a súgó a szerkesztő által látott mezőnevet (Borítókép) és a
        // hétköznapi helyet (Facebook, Messenger) nevezi meg, nem az og:image-et.
        description: `Ez a kép jelenik meg, ha valaki Facebookon vagy Messengeren megosztja a kurzust. Ha üres, a Borítókép, annak híján a Kineticare alapképe (csapatfotó) látszik. ${KEP_CSERE_SUGO}`,
      },
    },
    {
      name: 'category',
      type: 'relationship',
      relationTo: 'categories',
      required: true,
      label: 'Kategória',
      admin: {
        description:
          'Kötelező. Ha nincs megfelelő, előbb hozd létre a Tartalom → Kategóriák alatt.',
      },
    },
    {
      // Kétirányú kurzusstruktúra: a kínálat két ága. NEM kötelező, mert a mező
      // bevezetése előtti sorokban NULL marad — a felület minden nem-'szakember'
      // értéket a laikus ágba sorol (src/lib/course-audience.ts).
      name: 'audience',
      type: 'select',
      label: 'Kinek szól',
      defaultValue: 'laikus',
      options: [
        { label: 'Otthoni gyakorlóknak', value: 'laikus' },
        { label: 'Szakembereknek', value: 'szakember' },
      ],
      admin: {
        // Az Alapadatok dobozban, a cím és a webcím mellett („B” terv).
        description:
          'Ez dönti el, melyik célközönség felirata áll a kurzuskártyán és a kurzusoldalon: „Otthoni gyakorlóknak” vagy „Szakembereknek”. A Statisztika is e szerint csoportosít. Ha üresen marad, az otthoni csoportba kerül.',
      },
    },
    {
      name: 'previewVideoStreamId',
      type: 'text',
      label: 'Nyilvános előzetes videó',
      admin: {
        components: { Field: '/components/admin/BunnyVideoField#PublicBunnyVideoField' },
        description:
          'Vásárlás nélkül is látható a kurzusoldalon. Nem kötelező; ha nincs, a borítókép jelenik meg.',
      },
    },
    // A kurzus tananyaga fejezetekre bontva (modulok → leckék). A mező
    // szándékosan a régi, lapos `videos` lista ELŐTT áll: az új kurzusokat itt
    // kell összeállítani, a `videos` már csak a korábbi tartalom hordozója.
    // A két szerkezet egyesítése a src/lib/curriculum/curriculum.ts-ben él.
    {
      // A modulok fölött: témakurzuson „Lecke hozzáadása a felsőbb
      // kurzusból”, leckés kurzuson az „Új témakurzus” belépője (csak
      // megjelenítés, nem tárol adatot; a hozzáadást a végpont végzi).
      name: 'temakurzusLeckek',
      type: 'ui',
      admin: {
        components: {
          Field: '/components/admin/LeckeValasztoMezo#LeckeValasztoMezo',
        },
      },
    },
    courseModulesField,
    // Az egész kurzushoz tartozó segédanyagok (gyakorlatfüzet, PDF).
    {
      ...courseMaterialsField,
      admin: {
        ...courseMaterialsField.admin,
        components: kurzusTombSorcimke('Segédanyag', ['label']),
      },
    },
    {
      name: 'videos',
      type: 'array',
      label: 'Videók (régi, fejezet nélküli lista)',
      labels: {
        singular: 'Videó',
        plural: 'Videók',
      },
      admin: {
        // CSAK a régi kurzusokon jelenik meg. Az admin UX-audit mérte, hogy ez
        // volt a lap legnagyobb eleme (1081 px), és egy ÚJ kurzuson is
        // megjelent, üresen: a szerkesztő két, majdnem azonos mezőt látott
        // („Tananyag (modulok)" és „Videók"), mindkettőben „hozzáadása"
        // gombbal, és a leírásból kellett kitalálnia, melyikbe NE tegyen
        // semmit. Ezt a döntést a felületnek kell meghoznia helyette.
        condition: (data: unknown) => {
          const videos = (data as { videos?: unknown } | null)?.videos
          return Array.isArray(videos) && videos.length > 0
        },
        description:
          'A kurzus korábbi, modulok nélküli videólistája. Csak a régi kurzusokon látszik. Új leckét a fenti „Tananyag (modulok)” mezőben vegyél fel. Az itt lévő videókat nem kell átmozgatni, azok változatlanul működnek.',
        components: kurzusTombSorcimke('Videó', ['title']),
      },
      fields: [
        {
          name: 'title',
          type: 'text',
          label: 'Videó címe',
        },
        {
          name: 'streamAssetId',
          type: 'text',
          label: 'Lecke videója',
          admin: {
            components: { Field: '/components/admin/BunnyVideoField#ProtectedBunnyVideoField' },
            description:
              'A korábbi lecke felvétele a védett videótárból. A lista és a vásárlók haladása megmarad.',
          },
          // S2/b: a fizetős tartalom kulcsa nem kerülhet ki a nyilvános REST
          // API-n. Staff/owner és a terméket MEGVÁSÁRLÓ vevő olvassa; anonim és
          // nem-vevő felé a Payload törli a mezőt a válaszból. A szerver-oldali
          // lejátszási út (stream-token, lejátszó-oldal) overrideAccess: true-val
          // olvas, azt a szabály nem érinti — a részletek a függvény fejlécében
          // (src/access/streamAssetRead.ts).
          access: {
            read: streamAssetReadAccess,
          },
        },
        {
          name: 'durationSec',
          type: 'number',
          label: 'Hossz (másodperc)',
          admin: { readOnly: true, description: 'A videó kiválasztásakor átvett hossz.' },
        },
        {
          name: 'status',
          type: 'select',
          defaultValue: 'processing',
          label: 'Videó állapota',
          options: [
            { label: 'Feldolgozás alatt', value: 'processing' },
            { label: 'Kész', value: 'ready' },
            { label: 'Hiba', value: 'error' },
          ],
          admin: {
            readOnly: true,
            description:
              'A videó kiválasztásakor átvett feldolgozási állapot. Csak a Kész állapotú videó játszható le.',
          },
        },
      ],
    },
    {
      name: 'accessDurationDays',
      type: 'number',
      label: 'Hozzáférés hossza (nap)',
      access: {
        create: isOwnerFieldAccess,
        update: isOwnerFieldAccess,
      },
      validate: validateAccessDurationDays,
      admin: {
        // r2-termekor (a-cms-8): a hozzáférést a rendszer minden ellenőrzéskor
        // ebből a mezőből számolja (src/lib/course-access.ts
        // resolveCourseAccess), a vásárláskor nem készül róla pillanatkép. A
        // módosítás ezért a korábbi vásárlókra is visszamenőleg érvényes; a
        // súgó ezt a mező mellett mondja ki (NN/g, Confirmation Dialogs:
        // „Be specific and inform users about the consequence of their
        // action”, https://www.nngroup.com/articles/confirmation-dialog/; GOV.UK
        // Design System, Warning text: „warn users about something important,
        // such as legal consequences of an action”,
        // https://design-system.service.gov.uk/components/warning-text/).
        description:
          'Hány napig érvényes a hozzáférés a vásárlástól számítva. Hagyd üresen, ha a hozzáférés soha nem jár le. Figyelem: a módosítás a korábbi vásárlókra is érvényes, mert a rendszer a hozzáférést mindig ebből a mezőből számolja. Ha például 365 napra állítod, aki egy évnél régebben vásárolt, azonnal elveszíti a hozzáférést, pedig a kurzusoldal lejárat nélküli hozzáférést ígérhetett neki. Csak a tulajdonos állíthatja.',
      },
    },
    {
      /**
       * WP58 „Akciós megjelenés”: a szerkesztő egy időablakban akciósra
       * állíthatja a kurzust. Az időablakban a kurzusoldal az akciós sablont
       * kapja, a kurzuskártyán Akció címke áll; a döntést EGY helyen a
       * `resolveCoursePromo` hozza (src/lib/course-promo.ts), hogy az oldal, a
       * kártya és az admin állapotjelző ugyanazt mondja. Collapsible és NEM
       * group: a mezőnevek laposak maradnak (promoEnabled, promoStart…), így a
       * tárolt útvonal és a feloldó bemenete egy. WP63: az Ár mező a RENDES ár
       * marad, az akciós ár külön mező; az időablakban a vevő az akciós árat
       * fizeti, a lejárat után magától a rendes árat (nincs visszaírás, a
       * fizetendő árat a `coursePriceHuf` számolja, src/lib/courses.ts).
       */
      type: 'collapsible',
      label: 'Akciós megjelenés',
      admin: {
        initCollapsed: false,
        // H37 (B20): az akciós sablon állandó feliratai kódban vannak
        // (src/components/courses/promo/PromoHero.tsx, PromoHighlights.tsx,
        // PromoClosingCta.tsx). A komponenseket a configba NEM importáljuk (a
        // payload CLI-t React-komponenssel terhelné): a szöveg literál, az
        // egyezést a src/__tests__/kurzus-admin-sugok.test.ts őrzi.
        description:
          'Az akciós kurzusoldal állandó feliratai („Akciós ár”, „A kurzus fő előnyei”, „Kezdd el az akciós áron”) a weboldal kódjában vannak, itt nem írhatók át.',
      },
      fields: [
        {
          name: 'promoEnabled',
          type: 'checkbox',
          defaultValue: false,
          label: 'Akciós kurzus',
          hooks: { beforeDuplicate: [() => false] },
          // WP63 óta a pipa és a két dátum dönti el, hogy a vevő az akciós vagy
          // a rendes árat fizeti (`coursePriceHuf`), tehát ár-mező: az Ár és az
          // Akciós ár mezővel azonos owner-only írás védi (T-011).
          access: promoWindowFieldAccess,
          admin: {
            description:
              'Bekapcsolva a megadott időablakban a kurzusoldal az akciós megjelenést kapja, a kurzuskártyán Akció címke jelenik meg, és a vásárló a lenti Akciós árat fizeti. Az akció végén magától a fenti Ár (Ft) érvényes újra. Csak a tulajdonos állíthatja.',
          },
        },
        {
          name: 'promoStart',
          type: 'date',
          label: 'Akció kezdete',
          hooks: { beforeDuplicate: [nullOnDuplicate] },
          access: promoWindowFieldAccess,
          admin: {
            description:
              'Az akció első napja, például 2026. 12. 20. Ha üresen hagyod, az akció azonnal érvényes.',
            // Csak NAP, óra nélkül (a Posts.ts reviewedAt mintája): a szerkesztő
            // napban gondolkodik, az órának itt nincs jelentése. Az oszlop
            // timestamp marad, a feloldó a Budapest szerinti napra vetít.
            // K25: számjegyes magyar keltezés, évvel kezdve (A magyar
            // helyesírás szabályai, 12. kiadás, 295. pont, pl. „2026. 09. 22.”).
            // A Payload 3.88 DatePicker a hu locale-t csak useEffect-ben
            // regisztrálja (node_modules/@payloadcms/ui/dist/elements/DatePicker/DatePicker.js:108-129),
            // ezért az első render angol (mérve: products/5 „2026. September 20.”).
            // Hónapnevet adó token (MMM, MMMM, LLL, EEE) ezért tilos.
            date: { pickerAppearance: 'dayOnly', displayFormat: 'yyyy. MM. dd.' },
          },
        },
        {
          name: 'promoEnd',
          type: 'date',
          label: 'Akció vége',
          hooks: { beforeDuplicate: [nullOnDuplicate] },
          access: promoWindowFieldAccess,
          validate: validatePromoEnd,
          admin: {
            description:
              'Az akció utolsó napja, például 2026. 12. 31. Az akció a megadott nap végéig, éjfélig él. Bekapcsolt akciónál kötelező; egy korábban vég nélkül közzétett akció addig marad így, amíg meg nem adod a végét.',
            date: { pickerAppearance: 'dayOnly', displayFormat: 'yyyy. MM. dd.' },
          },
        },
        {
          name: 'promoPriceHuf',
          type: 'number',
          label: 'Akciós ár (Ft)',
          hooks: { beforeDuplicate: [nullOnDuplicate] },
          // A tényleges alsó határt a validatePromoPriceHuf kényszeríti ki;
          // a `min` ugyanazt mondja, hogy a konfiguráció ne állítson mást.
          min: MIN_PRICE_HUF,
          // Fizetendő ár, ezért az Ár mezővel azonos owner-only írás védi
          // (T-011). Az `ownerOnlyProductFieldNames` bejárása csak a plugin
          // gyári mezőit éri el, ezért itt közvetlenül áll (őr:
          // src/__tests__/course-promo.test.ts).
          access: {
            create: isOwnerFieldAccess,
            update: isOwnerFieldAccess,
          },
          validate: validatePromoPriceHuf,
          admin: {
            step: 1,
            // r2-termekor: ugyanaz a forintos beviteli mező, mint az Ár (Ft)
            // mellett (ezres tagoló, előnézet, megerősítés nagy csökkentésnél).
            components: {
              Field: { path: HUF_PRICE_FIELD_COMPONENT, clientProps: { kind: 'akcios' } },
            },
            description: `Ezt fizeti a vásárló az akció ideje alatt, a fenti Ár (Ft) áthúzva jelenik meg mellette. Egész forint, legalább ${MIN_PRICE_HUF} Ft, és kisebb a rendes árnál. Ha üresen hagyod, az akció csak a megjelenést változtatja, az ár marad. Csak a tulajdonos állíthatja.`,
          },
        },
        {
          /*
           * ÖRÖKSÉG (WP58): a kézzel beírt áthúzott ár. A WP63-tól nem olvassa
           * senki (az áthúzott ár a rendes Ár). Rejtve marad, amíg a content-job
           * `akcios-ar-atallas` szabálya át nem viszi az értékét; utána külön
           * PR-ben, generált migrációval szűnik meg az oszlop.
           */
          name: 'promoOriginalPriceHuf',
          type: 'number',
          admin: { hidden: true },
        },
        {
          /*
           * UI-mező (nem tárol adatot, nincs séma-hatása). Csak bekapcsolt
           * pipa mellett látszik, és kimondja, MOST él-e az akció, és mikortól
           * vagy meddig; a Menus.unlistedLinkPanel mintája
           * (src/components/admin/CoursePromoStatus.tsx).
           */
          name: 'promoStatusPanel',
          type: 'ui',
          label: 'Az akció állapota',
          admin: {
            condition: (_, siblingData) => siblingData?.promoEnabled === true,
            components: {
              Field: '/components/admin/CoursePromoStatus#CoursePromoStatus',
            },
          },
        },
      ],
    },
    {
      name: 'unlisted',
      type: 'checkbox',
      defaultValue: false,
      label: 'Rejtett kurzus (csak közvetlen linkkel)',
      access: {
        create: isOwnerFieldAccess,
        // Témakurzuson a munkatárs is (tulajdonosi döntés, 2026-11-28).
        update: ownerOrStaffOnTopicCourseFieldAccess,
      },
      admin: {
        // K34: legfeljebb 150 karakter, hogy átlátható maradjon (a részletek:
        // docs/course-unlisted.md).
        description:
          'Kimarad a listákból, ajánlókból és menükből, de linkkel megnyitható és megvásárolható. Ez nem hozzáférés-védelem.',
      },
    },
    parentCoursesField,
    {
      // A teljes program lapján: mely témakurzusok hivatkoznak rá (csak olvasás).
      name: 'topicCoursesPanel',
      type: 'ui',
      admin: {
        components: {
          Field: '/components/admin/TopicCoursesPanel#TopicCoursesPanel',
        },
      },
    },
    pageLayoutField,
    {
      name: 'status',
      type: 'select',
      /**
       * A címke SZÁNDÉKOSAN nem „Állapot".
       *
       * Az admin UX-audit mérte: a lap tetején a Payload dokumentum-státusza
       * áll („Állapot: Közzétett", `_status`), és a szerkesztő ANNAK hisz —
       * miközben a bolt kizárólag EZT a mezőt nézi (src/lib/courses.ts). A
       * normál folyamattal felvitt kurzus `_status=published`, `status=NULL`
       * állapotban maradt, és nem jelent meg a /kurzusok oldalon, figyelmeztetés
       * nélkül. Két, azonos nevű mező közül a láthatatlanabbik döntött.
       * A név most kimondja, mit csinál; a lap tetején és az oldalsáv
       * Állapot dobozában a KÖZZÉTETT sorból számolt állapot áll
       * (src/components/admin/kurzusszerkeszto/), az „Élesítem a boltban”
       * gomb pedig ezt a mezőt és a közzétételt egy lépésben állítja.
       */
      label: 'Megjelenés a weboldalon',
      // Duplikáláskor a másolat mindig piszkozat: a forrás „Közzétéve” értéke
      // nem öröklődhet, mert a bolt (lista, pénztár) ezt a mezőt nézi, és a
      // szerkesztetlen másolat a program árán, a teljes tananyaggal
      // megvásárolható lett volna (témakurzus-terv, támadói átnézés).
      hooks: { beforeDuplicate: [() => 'draft'] },
      // Alapérték, hogy a mező SOSE maradjon jelöletlen: az üres select („Válassz
      // egy értéket”, korábban „Válasszon ki egy értéket”) volt a csapda egyik fele.
      defaultValue: 'draft',
      // A Payload a drafts `_status` mezőnek ugyanazt az enum-nevet generálná
      // (toSnakeCase('_status') === 'status'), így az alapértelmezett névütközés
      // miatt a 'archived' érték elveszne az adatbázis-enumokból. Külön enum-név
      // a products és a _products_v (versions) táblában is — az oszlopnév és az
      // API-mezőnév változatlanul `status` marad.
      enumName: ({ tableName }) => `enum_${tableName}_product_status`,
      options: [
        { label: 'Piszkozat (még nem látszik)', value: 'draft' },
        { label: 'Közzétéve (látszik az oldalon)', value: 'published' },
        { label: 'Archivált (levéve az oldalról)', value: 'archived' },
      ],
      admin: {
        // Az oldalsávban, a közzététel-gomb MELLETT a helye — nem az űrlap
        // közepén, 3000 px-rel lejjebb, ahol az audit szerint sosem találták meg.
        position: 'sidebar',
        // Csak ott látszik, ahol a felhasználó írhatja (a field access
        // tükre, nem jogosultság): a munkatársnak a nem témakurzuson ez csak
        // egy második, írásvédett állapotjelzés lenne az Állapot doboz alatt.
        // A szerver a feltételt csak a validálásnál nézi, az értéket nem dobja.
        condition: (data, _siblingData, { user }) => hasOwnerRole(user) || isTopicCourse(data),
        description:
          'Ez dönti el, hogy a kurzus látszik-e a weboldalon. A változás a közzététellel lép életbe; a fenti „Élesítem a boltban” gomb ezt a mezőt is beállítja. Témakurzusnál a munkatárs is állíthatja, minden más kurzusnál csak a tulajdonos.',
      },
      // T-011: a publikálás/archiválás (status create/update) owneri döntés,
      // a staff draftot készíthet. Kivétel a témakurzus: ott a munkatárs is
      // közzéteheti (tulajdonosi döntés, 2026-11-28), ár nélkül viszont nem
      // (topicPublishNeedsPrice).
      access: {
        create: isOwnerFieldAccess,
        update: ownerOrStaffOnTopicCourseFieldAccess,
      },
    },
    {
      name: 'sku',
      type: 'text',
      unique: true,
      label: 'Belső azonosító',
      // Duplikáláskor a Payload „ - Copy” végződést tesz az egyedi szövegre.
      // Ez a számlára és a Barion-tételre kerülne, ezért közzétett kurzuson nem
      // maradhat (a piszkozat menthető vele, a szerkesztő ott javítja).
      validate: (value: unknown, { data }: { data: unknown }) =>
        typeof data === 'object' &&
        data !== null &&
        (data as { status?: unknown }).status === 'published' &&
        hasDuplicateSkuSuffix(value)
          ? DUPLICATE_SKU_PUBLISH_MESSAGE
          : true,
      admin: {
        // H25, mérve: a rendelés LÉTREHOZÁSAKOR készül pillanatkép a sku-ról
        // (order-integrity.ts: `item.titleSnapshot = product.sku`, csak
        // create-kor), és a számla (szamlazz/invoice.ts), a visszaigazoló levél
        // (order-paid.ts) és a Barion-tétel (checkout/start-checkout.ts) ezt
        // olvassa; ezért igaz a „következő vásárlástól”. A weboldal a
        // courseTitle láncát követi (displayTitle, különben sku). Források:
        // NN/g, Match Between the System and the Real World
        // (https://www.nngroup.com/articles/match-system-real-world/); GOV.UK
        // Design System, hint text (https://design-system.service.gov.uk/components/text-input/).
        description:
          'A kurzus egyedi azonosítója, két kurzusnak nem lehet ugyanaz. Ez áll a számlán, a rendeléseken, a vásárlási visszaigazoló e-mailben és a Barion fizetőoldalán (egy módosítás a következő vásárlástól látszik). A weboldalon a fenti „Kurzus címe” látszik, ha ki van töltve, különben ez az azonosító.',
      },
    },
    {
      name: 'relatedProducts',
      type: 'relationship',
      relationTo: 'products',
      hasMany: true,
      label: 'Kapcsolódó kurzusok',
      hooks: { beforeDuplicate: [() => []] },
      admin: {
        // H37 (B20): a sáv címe és bevezetője a RelatedCourses.tsx
        // konstansaiban él (RELATED_COURSES_HEADING, CROSS_SELL_HEADING,
        // CROSS_SELL_LEAD*); a configba nem importáljuk (React-komponens), az
        // egyezést a src/__tests__/kurzus-admin-sugok.test.ts őrzi. Csak a
        // közzétett, nem rejtett kurzus látszik (isDiscoverableCourse).
        // Források (ez és az Akciós megjelenés súgója): W3C ATAG 2.0 A.4.2.2
        // (https://www.w3.org/TR/ATAG20/#sc_a422) és NN/g #10 Help and
        // Documentation (https://www.nngroup.com/articles/ten-usability-heuristics/):
        // a szerkesztő ott tudja meg, mit nem írhat át, ahol keresné.
        description:
          'A kurzusoldal alján ajánlott további kurzusok. Csak a közzétett, nem rejtett kurzusok látszanak. A sáv címe („Kapcsolódó kurzusok”, ingyenes kurzusnál „Mi jön az ingyenes kurzus után?”) és az ingyenes kurzusnál megjelenő bevezető szöveg a weboldal kódjában van, itt nem írható át.',
      },
    },
    {
      // Kurzus-haladás panel: „ki kezdte el, ki nem, és hány százaléknál tart".
      // UI-mező, NEM tárol adatot → nincs séma-változás, migrációt nem igényel
      // (a users.grantPurchasePanel és az orders.refundPanel mintája).
      //
      // Az adatot a GET /api/admin/course-progress végpont adja (staff+owner),
      // és a KÖZÖS summarizeCurriculum-mal számol — így az adminban és a
      // vásárló felületén definíció szerint UGYANAZ a szám áll. Ha a kettő
      // eltérne, a szerkesztő egyik számban sem bízna meg többé.
      //
      // A mező a lap VÉGÉN áll. Az admin UX-audit mérte, hogy az űrlap közepén
      // ülő panel 305 beiratkozottnál 17 126 px magas lett, és ennyivel tolta
      // lejjebb az utána következő öt SZERKESZTENDŐ mezőt — köztük épp azt,
      // amelyik a közzétételi csapdát feloldotta volna. Kimutatás nem
      // állhat szerkesztendő mezők útjában.
      name: 'courseProgressPanel',
      type: 'ui',
      label: 'Kurzus-haladás',
      admin: {
        components: {
          Field: '/components/admin/CourseProgressPanel#CourseProgressPanel',
        },
      },
    },
  ]),
})

/**
 * Orders override: a plugin gyári mezői (items, customer, status, amount…) megmaradnak,
 * a Barion-/számlázás-specifikus mezők mögéjük kerülnek.
 *
 * T-011 mezőszintű védelem:
 * - a pénzügyi/személyes mezők (customerSnapshot, ipAddress, invoiceNumber,
 *   barionPaymentId) read-access-e owner-only — a staff ugyan olvashatja a
 *   rendelést (collection-szint), de ezeket a mezőket nem;
 * - a checkout/refund által töltött mezők create/update access-e zárt; a
 *   szerveroldali `overrideAccess: true` folyamatok írják őket.
 *
 * T-017 rendelés-integritás:
 * - orderNumber + totalHufSnapshot + item-snapshotok (titleSnapshot,
 *   priceHufSnapshot) — mindegyiket az orderIntegrityBeforeChange hook tölti
 *   szerver-oldalon, kizárólag create-kor; update-kor újraszámolás nincs.
 *   A kliens ezeket nem írhatja (create/update access zárt).
 */
const ordersCollectionOverride: CollectionOverride = ({ defaultCollection }) => ({
  ...defaultCollection,
  labels: {
    singular: 'Rendelés',
    plural: 'Rendelések',
  },
  admin: {
    ...defaultCollection.admin,
    group: WEBSHOP_GROUP,
    description:
      'A leadott rendelések és a fizetésük állapota. A rendeléseket a rendszer kezeli, kézzel ne módosítsd őket.',
    // A plugin `useAsTitle: 'createdAt'`-ot állít be. A lista keresőmezője a
    // useAsTitle mezőre tesz ILIKE-ot, egy timestamptz oszlopon viszont nincs
    // ilyen operátor: a keresés Postgres-hibára fut ("operator does not exist:
    // timestamp with time zone ~~* unknown"). A rendelésszám a helyes cím is:
    // egyedi, ember által olvasható, és a hook minden rendelésre kitölti.
    useAsTitle: 'orderNumber',
    // A plugin nem ad defaultColumns-t az ordersre, így a Payload automatikus
    // választása szerepelt — rendelésszám, összeg és fizetési állapot nélkül.
    defaultColumns: [
      'orderNumber',
      'createdAt',
      'customerEmail',
      // „Ki mit vett": a tételsorokat (sku × db — tételár) az OrderItemsCell
      // rendereli (lásd withOrderItemsCell). Az oszlopfejléc a plugin magyar
      // „Tételek" fordítása.
      'items',
      'totalHufSnapshot',
      'status',
      'invoiceStatus',
    ],
    // A szerkesztő rendelésszámra és e-mailre keres; a useAsTitle önmagában
    // csak az elsőt fedné.
    listSearchableFields: ['orderNumber', 'customerEmail'],
  },
  fields: withOrderBillingCollapsible([
    ...mapFieldsDeep(
      mapFieldsDeep(defaultCollection.fields, visitOrderFields),
      withOrderFriendlyAdmin,
    ),
    {
      name: 'orderNumber',
      type: 'text',
      label: 'Rendelésszám',
      // Postgresben a unique index több NULL-t is megenged, így gyakorlatilag sparse.
      unique: true,
      index: true,
      access: {
        create: () => false,
        update: () => false,
      },
      admin: {
        readOnly: true,
        description:
          'A rendszer adja a rendelés leadásakor, például KH-2026-000001 (év és hatjegyű sorszám). Később nem változik.',
      },
    },
    {
      name: 'totalHufSnapshot',
      type: 'number',
      label: 'Végösszeg a megrendeléskor (Ft)',
      access: {
        create: () => false,
        update: () => false,
      },
      admin: {
        readOnly: true,
        // K34: a listában „79 500 Ft” alakban, mint a Tételek oszlopban.
        components: {
          Cell: '/components/admin/OrderTotalCell#OrderTotalCell',
        },
        description:
          'A rendelés végösszege a vásárlás pillanatában: a tételek ára szorozva a darabszámmal. A jobb oldali Összeg mező ugyanezt mutatja.',
      },
    },
    {
      name: 'barionPaymentId',
      type: 'text',
      label: 'Barion fizetésazonosító',
      // Postgresben a unique index több NULL-t is megenged, így gyakorlatilag sparse.
      unique: true,
      index: true,
      access: {
        read: isOwnerFieldAccess,
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        description:
          'A fizetés azonosítója a Barionnál. Akkor kell, ha a Barionnal egyeztetsz egy fizetésről.',
      },
    },
    {
      name: 'barionPaymentRequestId',
      type: 'text',
      label: 'Barion kérésazonosító',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
    },
    {
      name: 'invoiceNumber',
      type: 'text',
      label: 'Számla sorszáma',
      access: {
        read: isOwnerFieldAccess,
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
    },
    {
      name: 'invoicePdfUrl',
      type: 'text',
      label: 'Számla PDF linkje',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
    },
    {
      name: 'invoiceStatus',
      type: 'select',
      defaultValue: 'none',
      label: 'Számla állapota',
      options: [
        { label: 'Nincs', value: 'none' },
        { label: 'Függőben', value: 'pending' },
        { label: 'Kiállítva', value: 'issued' },
        { label: 'Sikertelen', value: 'failed' },
      ],
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        description: 'A számla állapota. A rendszer állítja be, kézzel nem módosítható.',
        readOnly: true,
      },
    },
    {
      // A Számlázz.hu hivatalos szabálya (A14): ugyanaz a kérés legfeljebb
      // ötször küldhető be, utána emberi beavatkozás kell — a perzisztens
      // számláló a job-újrapróbálás és a resweep együttesét is plafonozza.
      name: 'invoiceAttempts',
      type: 'number',
      defaultValue: 0,
      label: 'Számlakiállítási próbálkozások',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description:
          'Hányszor próbálta a rendszer kiállítani a számlát. Legfeljebb ötször próbálkozik, utána kézzel kell rendezni.',
      },
    },
    {
      name: 'invoiceLastError',
      type: 'text',
      label: 'Számlázás utolsó hibája',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description: 'Az utolsó sikertelen számlakiállítás hibaüzenete, hibakereséshez.',
      },
    },
    {
      // Az eredeti számla teljesítési dátuma (ÉÉÉÉ-HH-NN). A helyesbítő számla
      // dátumszabálya (NAV): a helyesbítő teljesítési dátumának naptári hónapja
      // nem térhet el az eredetiétől — a bevett gyakorlat az eredeti dátum
      // megismétlése, ezért a kiállításkor küldött teljesítési dátum itt rögzül.
      name: 'invoiceCompletionDate',
      type: 'text',
      label: 'Számla teljesítési dátuma',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description:
          'Az eredeti számla teljesítési dátuma, például 2026-01-16. A helyesbítő számla ugyanezt a dátumot kapja. A rendszer állítja be.',
      },
    },
    {
      // Stornó-számla állapota (C4). Az invoiceStatus mintáját követi: a
      // rendszer (refund-folyamat + storno-issue job) állítja, kézzel nem
      // írandó. A 'storned' a végállapot — az issueStornoForOrder ezt (vagy a
      // stornoNumber meglétét) látva idempotens no-opot ad.
      name: 'stornoStatus',
      type: 'select',
      defaultValue: 'none',
      label: 'Stornószámla állapota',
      options: [
        { label: 'Nincs', value: 'none' },
        { label: 'Függőben', value: 'pending' },
        { label: 'Stornózva', value: 'storned' },
        { label: 'Sikertelen', value: 'failed' },
      ],
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        description: 'A stornószámla állapota. A rendszer állítja be, kézzel nem módosítható.',
        readOnly: true,
      },
    },
    {
      // A kiállított stornó-számla száma — az invoiceNumber mezővel azonos
      // mezőszintű olvasás-védelemmel (pénzügyi bizonylatazonosító).
      name: 'stornoNumber',
      type: 'text',
      label: 'Stornószámla sorszáma',
      access: {
        read: isOwnerFieldAccess,
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
    },
    {
      name: 'stornoAttempts',
      type: 'number',
      defaultValue: 0,
      label: 'Stornózási próbálkozások',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description:
          'Hányszor próbálta a rendszer kiállítani a stornószámlát. Legfeljebb ötször próbálkozik, utána kézzel kell rendezni.',
      },
    },
    {
      name: 'stornoLastError',
      type: 'text',
      label: 'Stornó utolsó hibája',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description: 'Az utolsó sikertelen stornózás hibaüzenete, hibakereséshez.',
      },
    },
    {
      // Helyesbítő (módosító) számla állapota RÉSZLEGES visszatérítéshez (C5).
      // Teljes refundnál stornó készül, részlegesnél helyesbítő számla — a
      // döntést a refund összege hozza meg (src/lib/refund/refund-order.ts).
      name: 'correctiveInvoiceStatus',
      type: 'select',
      defaultValue: 'none',
      label: 'Helyesbítő számla állapota',
      options: [
        { label: 'Nincs', value: 'none' },
        { label: 'Függőben', value: 'pending' },
        { label: 'Kiállítva', value: 'issued' },
        { label: 'Sikertelen', value: 'failed' },
      ],
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        description:
          'A részleges visszatérítéskor kiállított helyesbítő számla állapota. A rendszer állítja be, kézzel nem módosítható.',
        readOnly: true,
      },
    },
    {
      // A LEGUTÓBB kiállított helyesbítő számla száma (több részrefund esetén
      // a korábbiak a naplóban és a Számlázz.hu-fiókban követhetők).
      name: 'correctiveInvoiceNumber',
      type: 'text',
      label: 'Helyesbítő számla sorszáma',
      access: {
        read: isOwnerFieldAccess,
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
    },
    {
      // Idempotencia-horgony a helyesbítőhöz: a refunds-nyom hányadik (1-alapú)
      // bejegyzéséhez tartozik a legutóbbi helyesbítő számla. Ismételt futás
      // (job-retry) ezt látva no-opot ad; a provider-oldali horgony a
      // szamlaKulsoAzon = `${orderNumber}-HELYESBITO-<sorszám>`.
      name: 'correctiveInvoiceSeq',
      type: 'number',
      defaultValue: 0,
      label: 'Helyesbítő számla visszatérítési sorszáma',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        // K34: belső sorszám, a szerkesztőnek nincs vele teendője.
        hidden: true,
        readOnly: true,
        description:
          'Belső sorszám: a visszatérítések közül melyikhez tartozik a legutóbbi helyesbítő számla. A rendszer állítja be.',
      },
    },
    {
      // A14: a helyesbítő-kiállítás kísérletei is plafonozva (max. 5).
      name: 'correctiveInvoiceAttempts',
      type: 'number',
      defaultValue: 0,
      label: 'Helyesbítő számla próbálkozásai',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description:
          'Hányszor próbálta a rendszer kiállítani a helyesbítő számlát. Legfeljebb ötször próbálkozik, utána kézzel kell rendezni.',
      },
    },
    {
      name: 'correctiveInvoiceLastError',
      type: 'text',
      label: 'Helyesbítő számla utolsó hibája',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        readOnly: true,
        description: 'Az utolsó sikertelen helyesbítő számla hibaüzenete, hibakereséshez.',
      },
    },
    {
      // A helyesbítő-számláló BIZONYLAT-szintű kulcsa: melyik refund-sorszámhoz
      // tartozik a correctiveInvoiceAttempts. Eltérő sorszámú új bizonylatnál a
      // számláló nulláról indul — a hivatalos „ugyanaz a kérés max. 5×" szabály
      // kérésenként (bizonylatonként) értendő, nem rendelésenként.
      name: 'correctiveInvoiceAttemptsSeq',
      type: 'number',
      defaultValue: 0,
      label: 'Helyesbítő számla próbálkozásainak sorszáma',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        // K34: belső sorszám, a szerkesztőnek nincs vele teendője.
        hidden: true,
        readOnly: true,
        description:
          'Belső sorszám: melyik visszatérítés helyesbítő számlájához tartozik a próbálkozások száma. A rendszer állítja be.',
      },
    },
    {
      name: 'customerSnapshot',
      type: 'json',
      label: 'Vásárlói adatok a megrendeléskor',
      access: {
        read: isOwnerFieldAccess,
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        // K01: csak olvasható JSON-nézet a CSP-tiltott Monaco-szerkesztő helyett.
        components: {
          Field: '/components/admin/JsonReadOnlyField#JsonReadOnlyField',
        },
        description: 'A számlázási adatok mentett másolata a rendelés idejéből.',
      },
    },
    {
      name: 'consentWithdrawalWaiver',
      type: 'checkbox',
      defaultValue: false,
      label: 'Lemondott az elállási jogról',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        description:
          'A vásárló a megrendeléskor kérte az azonnali hozzáférést, és tudomásul vette, hogy ezzel elveszti a 14 napos elállási jogát.',
      },
    },
    {
      name: 'consentWithdrawalWaiverAt',
      type: 'date',
      label: 'Elállási jogról lemondás időpontja',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        // K25: magyar, 24 órás alak (a globális admin.dateFormat mintája).
        date: { displayFormat: 'yyyy. MM. dd. HH:mm', timeFormat: 'HH:mm' },
      },
    },
    {
      // Számla panel és „Számla újraküldése” gomb (UI-mező, nem tárol adatot,
      // nincs migráció). A szabályok: src/lib/szamlazz/invoice-retry.ts.
      name: 'invoiceRetryPanel',
      type: 'ui',
      label: 'Számla',
      admin: {
        components: {
          Field: '/components/admin/InvoiceRetryPanel#InvoiceRetryPanel',
        },
      },
    },
    {
      // Visszatérítés-panel (UI-mező, NEM tárol adatot → nincs séma-változás,
      // migrációt nem igényel). A meglévő, kész refund-szolgáltatás fölé épült
      // felület: a kliens-komponens a POST /api/admin/orders/[orderNumber]/refund
      // végpontot hívja (owner-only, minden szabályt a szerver kényszerít ki).
      name: 'refundPanel',
      type: 'ui',
      label: 'Visszatérítés',
      admin: {
        components: {
          Field: '/components/admin/RefundPanel#RefundPanel',
        },
      },
    },
    {
      name: 'refundReason',
      type: 'text',
      label: 'Visszatérítés indoka',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
    },
    {
      name: 'refundedAt',
      type: 'date',
      label: 'Visszatérítés időpontja',
      access: {
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        // K25: magyar, 24 órás alak (a globális admin.dateFormat mintája).
        date: { displayFormat: 'yyyy. MM. dd. HH:mm', timeFormat: 'HH:mm' },
      },
    },
    {
      // Refund-nyom (pénzügyi audit): minden visszatérítés egy bejegyzés —
      // { transactionId, amountHuf, status (Barion RefundedTransactions-státusz),
      //   refundedAt, type: 'full' | 'partial', reason? }.
      // Kizárólag a refund-szolgáltatás írja (overrideAccess: true); a read
      // owner-only, mert pénzügyi tranzakció-adatokat hordoz.
      name: 'refunds',
      type: 'json',
      label: 'Visszatérítések',
      // A generált típus erős marad (lásd refundsTypescriptSchema). A kapott
      // sémát nem eldobjuk, hanem kiegészítjük — így az admin.description-ből
      // származó JSDoc-komment is megmarad a generált típuson.
      typescriptSchema: [({ jsonSchema }) => ({ ...jsonSchema, ...refundsTypescriptSchema })],
      access: {
        read: isOwnerFieldAccess,
        create: () => false,
        update: () => false,
      },
      admin: {
        readOnly: true,
        // K01: csak olvasható JSON-nézet a CSP-tiltott Monaco-szerkesztő helyett.
        components: {
          Field: '/components/admin/JsonReadOnlyField#JsonReadOnlyField',
        },
        description:
          'Az eddigi visszatérítések listája: összeg, a Barion válasza, időpont és típus (teljes vagy részleges). A rendszer írja.',
      },
    },
    {
      name: 'ipAddress',
      type: 'text',
      label: 'IP-cím a megrendeléskor',
      access: {
        read: isOwnerFieldAccess,
        create: denyFieldWrite,
        update: denyFieldWrite,
      },
      admin: {
        description: 'A megrendelő gép IP-címe, csalásgyanús eset kivizsgálásához.',
      },
    },
  ]),
  hooks: {
    ...defaultCollection.hooks,
    beforeChange: [...(defaultCollection.hooks?.beforeChange ?? []), orderIntegrityBeforeChange],
  },
})

/**
 * Az ecommerce plugin bekötése.
 *
 * - Variants kikapcsolva: egy kurzus = egy ár.
 * - Addresses kikapcsolva: digitális termék, a számlázási cím a users-en él.
 *   A plugin 3.88.0 sanitizePluginConfig-ja az `addresses: false` értéket is
 *   alapértelmezett mezőkkel tölti fel (azaz a boolean false önmagában nem
 *   tiltja le a collectiont), ezért a plugin lefutása után szűrjük ki az
 *   `addresses` slugot.
 * - Guest cart kikapcsolva: nincs guest checkout, a fiók kötelező.
 * - paymentMethods üres (T-063 plugin-adapter-kontroll): a saját Barion
 *   PaymentAdapter az src/lib/payments/barion-adapter.ts-ben él, de NINCS
 *   regisztrálva itt, mert a plugin initiate/confirm végpontjai KOSÁR-
 *   szemantikát követelnek (cartID kötelező), ami ütközik a kosármentes
 *   checkout-folyamatunkkal (POST /api/checkout/start). Így a plugin
 *   /payments/* végpontjai létre sem jönnek — a confirmOrder (ismert
 *   beta-hiba: nem ellenőrzi a fizetés tényleges státuszát) HTTP-n nem
 *   hívható; a paid átmenet kizárólag a Barion-callback-útvonal (T-022) joga.
 *   Védelemképpen a plugin lefutása után a withoutPluginPaymentEndpoints
 *   szűrő akkor is eltávolít minden /payments/* végpontot, ha egy későbbi
 *   módosítás mégis regisztrálná az adaptert.
 * - A saját collectionök (pages/posts/menus/categories/media) access-politikája
 *   szintén itt, központilag kapcsolódik be (applyCollectionAccessPolicies) —
 *   a collection-fájlok a koordinátor fájl-scope-ján kívül esnek; a mátrix és a
 *   leképezés az src/access/policies.ts-ben dokumentált. A users collection
 *   politikája közvetlenül az src/collections/Users.ts-ben él.
 */
export const ecommerce = async (config: Config): Promise<Config> => {
  const withEcommerce = await ecommercePlugin({
    access: {
      adminOnlyFieldAccess,
      adminOrPublishedStatus,
      isAdmin,
      isDocumentOwner,
    },
    addresses: false,
    carts: {
      allowGuestCarts: false,
      cartsCollectionOverride: ({ defaultCollection }) => ({
        ...defaultCollection,
        labels: {
          singular: 'Kosár',
          plural: 'Kosarak',
        },
        admin: {
          ...defaultCollection.admin,
          group: WEBSHOP_GROUP,
          // R1 vezetői döntés #4: a kosármentes pénztár (POST /api/checkout/start)
          // mellett ide semmi nem ír, ezért a menüpont halott. Csak az admin
          // felületről tűnik el (Payload: „exclude this Collection from
          // navigation and admin routing”,
          // https://payloadcms.com/docs/configuration/collections); a REST API,
          // az access és a plugin-beállítás változatlan.
          hidden: true,
          description:
            'A vásárlók félbehagyott kosarai. Automatikusan keletkeznek, ne szerkeszd őket.',
          // Ugyanaz a hiba, mint az ordersnél: a plugin `useAsTitle: 'createdAt'`-ja
          // miatt a lista keresője ILIKE-ot futtatna egy timestamptz oszlopon.
          // A kosárnak nincs ember által olvasható azonosítója, ezért az `id` —
          // erre a Payload külön, típushelyes keresést épít.
          useAsTitle: 'id',
        },
      }),
    },
    currencies: {
      defaultCurrency: 'HUF',
      supportedCurrencies: [HUF],
    },
    customers: {
      slug: 'users',
    },
    orders: {
      ordersCollectionOverride,
    },
    payments: {
      paymentMethods: [],
    },
    products: {
      productsCollectionOverride,
      variants: false,
    },
    transactions: {
      transactionsCollectionOverride: ({ defaultCollection }) => ({
        ...defaultCollection,
        labels: {
          singular: 'Tranzakció',
          plural: 'Tranzakciók',
        },
        admin: {
          ...defaultCollection.admin,
          group: WEBSHOP_GROUP,
          // R1 vezetői döntés #4: a paymentMethods üres (lásd lent), ezért a
          // plugin tranzakciót sosem hoz létre; a menüpont halott. Csak az
          // admin felületről tűnik el, az API és az access változatlan.
          hidden: true,
          description: 'A fizetési tranzakciók nyoma. Csak a rendszer írja, ne szerkeszd.',
        },
      }),
    },
  })(config)

  withEcommerce.collections = applyCollectionAccessPolicies(
    (withEcommerce.collections ?? []).filter((collection) => collection.slug !== 'addresses'),
  )

  // T-063: a plugin /payments/* végpontjai (initiate + confirm-order) sosem
  // maradhatnak a végleges configban — lásd a fejléc- és a payments-kommentet.
  withEcommerce.endpoints = withoutPluginPaymentEndpoints(withEcommerce.endpoints)

  // A plugin typescript.schema-hookja az addresses-collectionre is $ref-et generál
  // (a fenti sanitize-hiba miatt) — mivel a collectiont kiszűrtük, a hivatkozást is
  // el kell távolítani, különben a generate:types hibára fut.
  withEcommerce.typescript = {
    ...withEcommerce.typescript,
    schema: [
      ...(withEcommerce.typescript?.schema ?? []),
      ({ jsonSchema }) => {
        const collections = jsonSchema.properties?.ecommerce?.properties?.collections as
          { properties?: Record<string, unknown>; required?: string[] } | undefined
        if (collections?.properties) {
          delete collections.properties.addresses
          if (Array.isArray(collections.required)) {
            collections.required = collections.required.filter((slug) => slug !== 'addresses')
          }
        }
        return jsonSchema
      },
    ],
  }

  return withEcommerce
}
