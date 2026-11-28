import Link from 'next/link'

import type { CourseParentLink } from '../../lib/course-breadcrumb'
import { partOfCourseSentence } from '../../lib/courses'

/**
 * A témakurzus „része” mondata a fejlécben, a lead UTÁN és az ár ELŐTT:
 * „Ez a témakurzus az Otthoni KézRehab Program része.” A teljes program címe
 * a link, a program értékesítő oldalára.
 *
 * Miért ott: a látogató ott dönt arról, hogy neki a rész vagy az egész kell,
 * és a tágabb ajánlat léte ehhez döntési információ. A Baymard szerint az
 * alternatív ajánlat annak segít, akinek a nézett termék nem illik a céljához
 * (https://baymard.com/research-articles/product-page-suggestions ). A
 * linkszöveg a cél oldal címe (GOV.UK, Add links,
 * https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/add-links/ ),
 * és környezete nélkül is értelmes (NN/g, Better Link Labels,
 * https://www.nngroup.com/articles/better-link-labels/ ). Mondatba ágyazott
 * link, ezért aláhúzott: nem csak a szín különbözteti meg (WCAG 2.2 SC 1.4.1).
 * Nem ár-összevetés és nem sürgetés (docs/ertekesitesi-ux-skill.md).
 *
 * A névelő a címtől függ (a/az), a szabály és a kettőspontos tartalék a
 * `partOfCourseSentence`-ben él (src/lib/courses.ts).
 */
export interface CoursePartOfProps {
  /** A teljes program, amelynek a témakurzus része (a kanonikus szülő). */
  parent: CourseParentLink
  className: string
}

export function CoursePartOf({ parent, className }: CoursePartOfProps) {
  const sentence = partOfCourseSentence(parent.title)
  return (
    <p className={className}>
      {sentence.before}
      <Link href={parent.href}>{parent.title}</Link>
      {sentence.after}
    </p>
  )
}
