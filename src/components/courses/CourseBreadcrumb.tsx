import Link from 'next/link'

import type { CourseParentLink } from '../../lib/course-breadcrumb'

/**
 * A kurzusoldal morzsamenüje, MINDKÉT elrendezésen (oldalsó vásárlódoboz és
 * fotós fejléc): Kurzusok › (témakurzusnál a teljes program ›) ez a kurzus.
 *
 * Miért a teljes lánc: a témakurzus a teljes program szelete, és a
 * látogatónak a „Hol vagyok?” kérdésre itt kell választ kapnia, mielőtt
 * eldönti, hogy neki a rész vagy az egész kell. Az NN/g szerint a morzsa a
 * hierarchiát mutatja, nem az előzményt; a jelenlegi oldal az utolsó elem,
 * nem link; asztalon mindig a teljes lánc
 * (https://www.nngroup.com/articles/breadcrumbs/ ). A Baymard mobil-kutatása
 * szerint a csonkított, csak a szülőt mutató morzsa tájékozódási gond; a fő
 * szinteket, lehetőleg a teljes utat kell adni
 * (https://baymard.com/research-articles/implementing-mobile-hierarchy-breadcrumbs ).
 * Ezért mobilon sem csonkolunk: legfeljebb három elem van (a szerkezet
 * egyszintű), sortöréssel 320 px-en is elfér. A GOV.UK a morzsát a lap tetejére, a
 * fő tartalom elé teszi (https://design-system.service.gov.uk/components/breadcrumbs/ ).
 *
 * Az utolsó elem `aria-current="page"` (WAI-ARIA APG Breadcrumb minta,
 * https://www.w3.org/WAI/ARIA/apg/patterns/breadcrumb/ ). Az elválasztó a CSS
 * `::before` tartalma, nem a linkszöveg része.
 */
export interface CourseBreadcrumbProps {
  /** Témakurzusnál a teljes program, amelynek része; különben null. */
  parent: CourseParentLink | null
  /** Ennek a kurzusnak a címe (a H1-gyel azonos). */
  title: string
  className?: string
}

export function CourseBreadcrumb({ parent, title, className }: CourseBreadcrumbProps) {
  return (
    <nav
      aria-label="Morzsamenü"
      className={className ? `kc-course-breadcrumb ${className}` : 'kc-course-breadcrumb'}
    >
      <ol role="list">
        <li>
          <Link href="/kurzusok">Kurzusok</Link>
        </li>
        {parent !== null ? (
          <li>
            <Link href={parent.href}>{parent.title}</Link>
          </li>
        ) : null}
        <li aria-current="page">{title}</li>
      </ol>
    </nav>
  )
}
