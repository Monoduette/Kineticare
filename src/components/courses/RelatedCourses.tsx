import { isDiscoverableCourse } from '../../lib/course-discovery'
import { coursePriceHuf } from '../../lib/courses'
import type { Product } from '../../payload-types'
import { Container } from '../ui/Container'
import { Section } from '../ui/Section'
import { CourseCard } from './CourseCard'

/**
 * RelatedCourses — kapcsolódó kurzusok sáv a kurzus-oldal alján.
 * (`docs/regi-oldal-valaszok.md` 21. ellentmondás) — ezt NEM hozzuk át. A
 */

/** A sáv címsorának horgonya — ettől kap a `section` hozzáférhető nevet. */
export const RELATED_COURSES_HEADING_ID = 'kapcsolodo-kurzusok-cim'

/** A semleges (fizetős kurzus) ág címe. VÁLTOZATLAN a 2026-08-17 előtti állapothoz képest. */
export const RELATED_COURSES_HEADING = 'Kapcsolódó kurzusok'

/**
 * A cross-sell ág címe. Kérdő alak, mint a lap többi szakaszcíme („Hogyan
 * működik?", „Kinek való, és kinek nem?") — a látogató szemszögéből mondja meg,
 * mire szolgál a sáv (Baymard: a felirat tegye egyértelművé, mire vonatkozik az
 * ajánlás). Felkiáltójel és sürgetés nincs benne.
 */
export const CROSS_SELL_HEADING = 'Mi jön az ingyenes kurzus után?'

/**
 * A cross-sell felvezető, ha a kapcsolt kurzuson LÁTSZIK ár. A második mondat
 * csak akkor állítja, hogy az ár alább van, ha tényleg ott van — különben a
 * szöveg hazudna (NN/g „Sincere").
 */
export const CROSS_SELL_LEAD_WITH_PRICE =
  'Ha az ingyenes anyag után rendszeresen gyakorolnál, itt folytathatod. Az árat alább látod, a teljes tananyagot pedig a kurzus oldalán.'

/** Ugyanaz, ár nélküli (pl. hiányosan konfigurált) kapcsolt kurzusnál. */
export const CROSS_SELL_LEAD =
  'Ha az ingyenes anyag után rendszeresen gyakorolnál, itt folytathatod. A teljes tananyagot a kurzus oldalán találod.'

/**
 * Legfeljebb ennyi kapcsolódó kurzus jelenik meg (a rács egy sora 1024 px
 * felett, kurzusok.css). Egy 1,6 millió vásárlós terepkísérletben az eredeti
 * mellett EGY hasonló ajánlat hozta a legtöbb kattintást és vásárlást, három-négy ajánlatnál a
 * hozam már csökkent (Long és mtsai., The Choice Overload Effect in Online
 * Recommender Systems, M&SOM 2024; összefoglaló:
 * https://anderson-review.ucla.edu/as-few-as-three-options-can-be-too-many-for-online-shoppers );
 * az NN/g szerint a túl sok választás nehezíti a döntést
 * (https://www.nngroup.com/videos/choice-overload/ ). A korlát a
 * megjeleníthető (közzétett, nem rejtett, nem ismétlődő) kurzusokra vonatkozik,
 * hogy egy rejtett kurzus ne foglaljon helyet.
 */
export const RELATED_COURSES_LIMIT = 3

export interface RelatedCoursesProps {
  products: Product[]
  /**
   * A lapon már máshol linkelt kurzusok (maga a kurzus, a morzsa és a „része”
   * mondat teljes programja, a „Csak egy területen fáj?” kártyái): ezek itt
   * nem ismétlődnek (NN/g, The Same Link Twice on the Same Page,
   * https://www.nngroup.com/articles/duplicate-links/ ).
   */
  excludeIds?: readonly number[]
  /**
   * Cross-sell keretezés (cím + felvezető). Az INGYENES kurzus oldalán `true`;
   * a fizetős kurzusoldal alapértelmezésben a semleges sávot kapja.
   */
  crossSell?: boolean
}

export function RelatedCourses({
  products,
  crossSell = false,
  excludeIds = [],
}: RelatedCoursesProps) {
  const published = products
    .filter((product) => isDiscoverableCourse(product) && !excludeIds.includes(product.id))
    .filter((product, index, all) => all.findIndex((other) => other.id === product.id) === index)
    .slice(0, RELATED_COURSES_LIMIT)
  if (published.length === 0) {
    return null
  }

  // Az ÁR ugyanabból az egyetlen forrásból dől el, mint a kártyán (courses.ts):
  // a felvezető és a kártya így nem tud szétcsúszni.
  const hasVisiblePrice = published.some((product) => coursePriceHuf(product) !== null)
  const lead = crossSell ? (hasVisiblePrice ? CROSS_SELL_LEAD_WITH_PRICE : CROSS_SELL_LEAD) : null

  return (
    <Section aria-labelledby={RELATED_COURSES_HEADING_ID} variant="tint">
      <Container>
        <h2 className="kc-course-related__title" id={RELATED_COURSES_HEADING_ID}>
          {crossSell ? CROSS_SELL_HEADING : RELATED_COURSES_HEADING}
        </h2>
        {lead === null ? null : <p className="kc-course-related__lead">{lead}</p>}
        <ul className="kc-course-grid" role="list">
          {published.map((product) => (
            <li key={product.id}>
              <CourseCard headingLevel="h3" product={product} />
            </li>
          ))}
        </ul>
      </Container>
    </Section>
  )
}
