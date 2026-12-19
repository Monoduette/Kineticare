import { temakurzusProgramLefedese, type ProgramSor } from '../../lib/admin/kurzus-allapot'
import { KURZUS_KARTYA, type KurzusKartya } from '../../lib/admin/kurzus-kartyak'
import { hasDuplicateSkuSuffix, isTopicCourse } from '../../lib/course-family'
import { resolveCoursePromo } from '../../lib/course-promo'
import { buildCurriculum } from '../../lib/curriculum/curriculum'
import { coursePriceBadgeKind } from '../../lib/courses'
import { formatPriceHuf } from '../../lib/format-price'
import { alapszovegMaradt } from '../../lib/temakurzus/alapszoveg'
import { lexicalPlainText, pricesInText } from '../../lib/text-prices'
import type { Product } from '../../payload-types'

/**
 * Kié a sor. A tulajdonosi sorok mezőit (ár, felsőbb kurzus, rejtettség,
 * megjelenés) csak a tulajdonos írhatja (field access, TILOS ZÓNA 4), ezért a
 * munkatárs ezeket nem javíthatja, csak látja, hogy várnak-e még. Kivétel a
 * témakurzus: az árát, a rejtettségét és a megjelenését a munkatárs is
 * állíthatja (tulajdonosi döntés, 2026-11-28;
 * src/access/topic-course-field-access.ts), ezért ott ezek a sorok az övéi.
 */
export type EditorialOwner = 'munkatars' | 'tulajdonos'

export interface EditorialCheck {
  key: string
  label: string
  ready: boolean
  detail: string
  owner: EditorialOwner
  /** A kurzusszerkesztő doboza, ahol a sor javítható (ugrógombot kap). */
  card?: KurzusKartya
}

/**
 * K42: a Tananyag sora köznyelvi mondat („N lecke, ebből M videó még nem
 * kész.”), a korábbi „0 lecke, 0 videó vár ellenőrzésre” helyett.
 */
export function lessonsDetail(lessonCount: number, videoCount: number, pendingVideos: number) {
  if (lessonCount === 0) return 'Még nincs lecke.'
  if (pendingVideos > 0) return `${lessonCount} lecke, ebből ${pendingVideos} videó még nem kész.`
  return videoCount === 0
    ? `${lessonCount} lecke, videó nélkül.`
    : `${lessonCount} lecke, minden videó kész.`
}

/**
 * K42: az Árazás sora az akció állapotát is kimondja, ugyanazzal a
 * feloldással, mint a kurzusoldal és az akció állapotdoboza
 * (resolveCoursePromo, WCAG 2.2 SC 3.2.4). Csak fizetős kurzuson értelmes.
 */
function promoSentence(product: Partial<Product>, now: Date): { text: string; invalid: boolean } {
  const promo = resolveCoursePromo(
    {
      promoEnabled: product.promoEnabled,
      promoStart: product.promoStart,
      promoEnd: product.promoEnd,
      promoPriceHuf: product.promoPriceHuf,
      priceInHUF: product.priceInHUF,
      priceInHUFEnabled: product.priceInHUFEnabled,
    },
    now,
  )
  const wanted = typeof product.promoPriceHuf === 'number' && product.promoPriceHuf > 0
  const invalid = promo.enabled && wanted && promo.promoPriceHuf === null
  if (!promo.enabled) return { text: 'Akció: nincs.', invalid: false }
  if (invalid) {
    return { text: 'Akció: az akciós ár nem kisebb a rendes árnál.', invalid: true }
  }
  if (promo.reason === 'meg-nem-kezdodott') {
    return { text: 'Akció: még nem kezdődött el.', invalid: false }
  }
  if (promo.reason === 'lejart') return { text: 'Akció: lejárt.', invalid: false }
  return {
    text:
      promo.promoPriceHuf === null
        ? 'Akció: most él, akciós ár nélkül.'
        : `Akció: most él, a vásárló ${formatPriceHuf(promo.promoPriceHuf)}-ot fizet.`,
    invalid: false,
  }
}

/**
 * Témakurzus: a teljes programból másolt szövegben a program ára maradhatott
 * („79 500 Ft”), ami a témakurzus oldalán hamis állítás lenne (UCPD, valótlan
 * ár). A kurzusoldal árát a mező adja, a szövegben nem kell ár.
 */
function topicTextPriceCheck(product: Partial<Product>): EditorialCheck {
  const places: Array<[string, unknown]> = [
    ['Rövid leírás', product.shortDescription],
    ['Részletes leírás', product.longDescription],
    ['Garancia címe', product.guaranteeTitle],
    ['Garancia szövege', product.guaranteeText],
  ]
  const found = places
    .map(([place, value]) => [place, pricesInText(lexicalPlainText(value))] as const)
    .filter(([, prices]) => prices.length > 0)
  return {
    key: 'topic-course',
    label: 'Kézzel írt ár a szövegben',
    owner: 'munkatars',
    ready: found.length === 0,
    card: KURZUS_KARTYA.kurzusoldal,
    detail:
      found.length === 0
        ? 'A szövegben nincs kézzel írt ár.'
        : `Kézzel írt ár áll a szövegben: ${found
            .map(([place, prices]) => `${place} (${prices.join(', ')})`)
            .join('; ')}. A témakurzus árát az ár mező adja, ezt a szövegből vedd ki.`,
  }
}

/** A rövid és a részletes leírás: a kurzusoldal és a kártya szövege. */
function textsCheck(product: Partial<Product>): EditorialCheck {
  const missing: string[] = []
  if (!(typeof product.shortDescription === 'string' && product.shortDescription.trim())) {
    missing.push('rövid leírás')
  }
  if (lexicalPlainText(product.longDescription).trim().length === 0) {
    missing.push('részletes leírás')
  }
  // A varázsló szövegváza (src/lib/temakurzus/alapszoveg.ts) igaz, de
  // általános: a témára írt szöveg nélkül a sor nem kész.
  const template = missing.length === 0 ? alapszovegMaradt(product) : []
  return {
    key: 'texts',
    label: 'Szövegek',
    owner: 'munkatars',
    ready: missing.length === 0 && template.length === 0,
    card: KURZUS_KARTYA.kurzusoldal,
    detail:
      missing.length > 0
        ? `Hiányzik: ${missing.join(', ')}.`
        : template.length > 0
          ? `Még az Új témakurzus oldal általános szövege áll itt: ${template.join(', ')}. Írd át a témára.`
          : 'A rövid és a részletes leírás kitöltve.',
  }
}

const LAYOUT_LABELS: Record<string, string> = {
  standard: 'Oldalsó vásárlódoboz',
  landing: 'Fotós fejléc',
}

/** Borítókép és a kurzusoldal kinézete (témakurzushoz a Fotós fejléc ajánlott). */
function coverCheck(product: Partial<Product>, topic: boolean): EditorialCheck {
  const hasCover = product.coverImage !== null && product.coverImage !== undefined
  const layout = LAYOUT_LABELS[product.pageLayout ?? 'standard'] ?? LAYOUT_LABELS.standard
  const hint =
    topic && product.pageLayout !== 'landing' ? ' Témakurzushoz a Fotós fejlécet ajánljuk.' : ''
  return {
    key: 'cover',
    label: 'Borítókép és kinézet',
    owner: 'munkatars',
    ready: hasCover,
    card: KURZUS_KARTYA.kurzusoldal,
    detail: `${hasCover ? 'Borítókép megadva.' : 'Nincs borítókép.'} Kinézet: ${layout}.${hint}`,
  }
}

const PUBLISH_DETAILS: Record<string, string> = {
  published: 'Közzétéve: a weboldalon látszik.',
  archived: 'Archivált: a kurzuslistában nem látszik, és nem vehető meg.',
  draft: 'Piszkozat: a weboldalon még nem látszik.',
}

/**
 * A felsőbb kurzus sora (csak témakurzuson, mindig a tulajdonosé), a
 * rejtettség és a megjelenés (témakurzuson a munkatársé).
 */
function ownerChecks(product: Partial<Product>, topic: boolean): EditorialCheck[] {
  const salesOwner: EditorialOwner = topic ? 'munkatars' : 'tulajdonos'
  const items: EditorialCheck[] = []
  if (topic) {
    items.push({
      key: 'parent-course',
      // A mező saját felirata, betűre (WCAG 2.2 SC 3.2.4: egy fogalom, egy név).
      label: 'Teljes program, amelynek része',
      owner: 'tulajdonos',
      ready: true,
      detail:
        'Beállítva. Aki a teljes programot megvette, itt nem vásárlógombot lát, hanem a saját kurzusa linkjét.',
      card: KURZUS_KARTYA.ar,
    })
  }
  items.push(
    {
      key: 'unlisted',
      label: 'Rejtett kurzus',
      owner: salesOwner,
      // Döntés, nem hiba: mindkét érték lehet helyes, a sor az állapotot mondja ki.
      ready: true,
      detail: product.unlisted
        ? 'Rejtett: a kurzuslistában nem látszik, linkkel megnyitható.'
        : 'Nem rejtett: a kurzuslistában is látszik.',
    },
    {
      key: 'publish',
      label: 'Megjelenés a weboldalon',
      owner: salesOwner,
      ready: product.status === 'published',
      detail: PUBLISH_DETAILS[product.status ?? 'draft'] ?? PUBLISH_DETAILS.draft,
    },
  )
  return items
}

/** A munkatárs állapotszövege egy tulajdonosi soron, amely még nincs kész. */
export const OWNER_PENDING_LABEL = 'A tulajdonosra vár'

/**
 * Advisory only. The canonical curriculum owns precedence and playable semantics.
 *
 * `szulok`: a témakurzus teljes programjainak fő sora. Ha ismert, a lista egy
 * teendőt kap, amikor a témakurzus a teljes programot lefedi, mert ezt a
 * szerver élesítéskor elutasítja (temakurzusProgramLefedese). Ha nem ismert
 * (még töltődik), a sor kimarad.
 */
export function courseEditorialChecklist(
  product: Partial<Product>,
  now: Date = new Date(),
  szulok?: readonly ProgramSor[],
) {
  const curriculum = buildCurriculum(product, false)
  const videoLessons = curriculum.lessons.filter((lesson) => lesson.kind === 'video')
  const pendingVideoCount = videoLessons.filter((lesson) => !lesson.playable).length
  const hasTitle = [product.displayTitle, product.sku].some(
    (value) => typeof value === 'string' && value.trim().length > 0,
  )
  const price = coursePriceBadgeKind(product, now)
  const promo = price === 'price' ? promoSentence(product, now) : null
  const topic = isTopicCourse(product)
  const items: EditorialCheck[] = [
    {
      key: 'title',
      label: 'Kurzus címe',
      owner: 'munkatars',
      ready: hasTitle,
      detail: hasTitle ? 'Kitöltve.' : 'Hiányzik.',
      card: KURZUS_KARTYA.alapadatok,
    },
    {
      key: 'category',
      label: 'Kategória',
      owner: 'munkatars',
      ready: Boolean(product.category),
      detail: product.category ? 'Kiválasztva.' : 'Hiányzik.',
      card: KURZUS_KARTYA.alapadatok,
    },
    {
      key: 'price',
      label: 'Árazás',
      owner: topic ? 'munkatars' : 'tulajdonos',
      ready: price !== 'none' && !promo?.invalid,
      detail:
        price === 'price'
          ? `Ár megadva. ${promo?.text ?? ''}`.trim()
          : price === 'free'
            ? 'Ingyenes kurzus.'
            : topic
              ? 'Nincs érvényes ár. Kapcsold be a „Fizetős kurzus” pipát, és töltsd ki az Ár (Ft) mezőt.'
              : 'Nincs érvényes ár. Tulajdonosi ellenőrzés szükséges.',
      card: KURZUS_KARTYA.ar,
    },
    {
      key: 'lessons',
      label: 'Tananyag',
      owner: 'munkatars',
      ready: curriculum.lessons.length > 0 && pendingVideoCount === 0,
      detail: lessonsDetail(curriculum.lessons.length, videoLessons.length, pendingVideoCount),
      card: KURZUS_KARTYA.tananyag,
    },
    textsCheck(product),
    coverCheck(product, topic),
  ]
  // Duplikált kurzus: a „- Copy” jelölés a számlára és a Barion-oldalra is
  // kikerülne. Csak akkor jelenik meg, ha ott áll (a közzétételt a belső
  // azonosító mező is elutasítja).
  const copyMarked = [product.sku, product.displayTitle].some(hasDuplicateSkuSuffix)
  if (copyMarked) {
    items.push({
      key: 'copy-marker',
      label: 'Másolat jelölése',
      owner: 'munkatars',
      ready: false,
      detail: 'A cím vagy a belső azonosító még „- Copy” végű. Élesítés előtt írd át.',
      card: KURZUS_KARTYA.alapadatok,
    })
  }
  // A varázslóból jött témakurzus mindig felsőbb kurzushoz kötve jön létre
  // (a végpont állítja be), így a témakurzus sorai a mentés után is látszanak.
  if (topic) {
    items.push(topicTextPriceCheck(product))
    const lefedes = szulok === undefined ? null : temakurzusProgramLefedese(product, szulok)
    if (lefedes !== null) {
      items.push({
        key: 'program-coverage',
        label: 'Témakurzus leckéi',
        owner: 'munkatars',
        ready: false,
        detail: lefedes,
        card: KURZUS_KARTYA.tananyag,
      })
    }
  }
  items.push(...ownerChecks(product, topic))
  return {
    items,
    lessonCount: curriculum.lessons.length,
    pendingVideoCount,
    source: curriculum.legacy ? 'legacy' : 'modules',
    hiddenLegacyCount:
      !curriculum.legacy && Array.isArray(product.videos) ? product.videos.length : 0,
  }
}
