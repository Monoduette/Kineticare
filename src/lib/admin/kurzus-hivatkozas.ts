import { isDiscoverableCourse } from '../course-discovery'
import { COURSE_BASE_PATH, parseCourseRouteParam, type CourseRouteParam } from '../course-url'
import { sajatUtvonal } from '../tudastar-kapcsolo'

/**
 * Egy Lexical rich-text érték kurzusoldalra mutató linkjei, tiszta függvény.
 *
 * Két alak számít:
 * - belső link (`linkType: 'internal'`) a `products` gyűjtemény egy sorára:
 *   az azonosító (a hivatkozott sor lehet csak id, vagy betöltött objektum);
 * - egyedi link (`url`), ha a saját webhely kurzusoldalára mutat:
 *   `/kurzusok/<webcím>` vagy a régi `/kurzusok/<id>`, relatív vagy abszolút
 *   (kineticare.hu) alakban, záró perjellel, query-vel és ugróponttal is. A
 *   szegmenst ugyanaz a `parseCourseRouteParam` oldja fel, mint a
 *   kurzusoldal route-ja (src/app/(frontend)/kurzusok/[slug]/page.tsx), így
 *   a két döntés nem válhat el.
 *
 * A `/kurzusok` lista, a `/kurzusaim/…` lejátszó és a mélyebb útvonalak nem
 * kurzusoldalak. Az eredmény ismétlés nélküli, a bejárás sorrendjében.
 */
export function kurzusHivatkozasok(tartalom: unknown): CourseRouteParam[] {
  const talalatok = new Map<string, CourseRouteParam>()
  const bejar = (csomopont: unknown): void => {
    if (!rekord(csomopont)) return
    if (csomopont.type === 'link' || csomopont.type === 'autolink') {
      const cel = linkCelja(csomopont.fields)
      if (cel) talalatok.set(kulcs(cel), cel)
    }
    if (Array.isArray(csomopont.children)) csomopont.children.forEach(bejar)
  }
  if (rekord(tartalom)) bejar(tartalom.root)
  return [...talalatok.values()]
}

/** Ugyanarra a kurzusra mutat-e a hivatkozás (azonosító vagy webcím szerint). */
export function kurzusraMutat(
  hivatkozas: CourseRouteParam,
  kurzus: { id: number; slugok: readonly unknown[] },
): boolean {
  return hivatkozas.kind === 'id'
    ? hivatkozas.id === kurzus.id
    : kurzus.slugok.some((slug) => slug === hivatkozas.slug)
}

/** A kurzus KÖZZÉTETT sora, ahogy a kurzusoldal route-ja látja. */
export interface KozzetettKurzus {
  _status: unknown
  status: unknown
  unlisted: unknown
}

/**
 * Megnyílik-e a kurzusoldal az olvasónak. Ugyanaz a szabály, mint a route-é
 * (src/app/(frontend)/kurzusok/[slug]/page.tsx): közzétett változat, és a
 * „Megjelenés a weboldalon” közzétett vagy archivált (az archivált oldal
 * megnyílik, „nem vásárolható” üzenettel). Különben az olvasó hibaoldalt kap.
 */
export function kurzusOldalElerheto(sor: KozzetettKurzus | null): boolean {
  return (
    sor !== null &&
    sor._status !== 'draft' &&
    (sor.status === 'published' || sor.status === 'archived')
  )
}

/**
 * Hová visz a blogbejegyzés végi ajánló doboza, ha ez a kurzus az „Ajánlott
 * kurzus”. A doboz a kurzust csak felfedezhető kurzusnál mutatja
 * (courseCtaTargetOf, src/components/content/post-article.ts), különben a
 * kurzuslistára visz. A felfedezhetőség a fő sor `status` mezőjét nézi, a
 * kurzusoldal a közzétett változatot is: ha a kettő elválik, a doboz a
 * kurzusra mutat, a linkje mégis hibaoldalra visz.
 */
export function ajanloCelja(sor: KozzetettKurzus | null): 'kurzus' | 'kurzuslista' | 'hibaoldal' {
  if (sor === null || !isDiscoverableCourse(sor)) return 'kurzuslista'
  return kurzusOldalElerheto(sor) ? 'kurzus' : 'hibaoldal'
}

function linkCelja(mezok: unknown): CourseRouteParam | null {
  if (!rekord(mezok)) return null
  if (mezok.linkType === 'internal') {
    const doc = rekord(mezok.doc) ? mezok.doc : null
    if (doc?.relationTo !== 'products') return null
    const ertek = rekord(doc.value) ? doc.value.id : doc.value
    return typeof ertek === 'number' && Number.isSafeInteger(ertek) && ertek > 0
      ? { kind: 'id', id: ertek }
      : null
  }
  const utvonal = sajatUtvonal(mezok.url)
  if (utvonal === null || !utvonal.startsWith(`${COURSE_BASE_PATH}/`)) return null
  const szegmens = utvonal.slice(COURSE_BASE_PATH.length + 1)
  return szegmens.includes('/') ? null : parseCourseRouteParam(szegmens)
}

function kulcs(cel: CourseRouteParam): string {
  return cel.kind === 'id' ? `id:${cel.id}` : `slug:${cel.slug}`
}

function rekord(ertek: unknown): ertek is Record<string, unknown> {
  return typeof ertek === 'object' && ertek !== null && !Array.isArray(ertek)
}
