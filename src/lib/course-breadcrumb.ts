import type { Payload } from 'payload'

import { parentCourseIdsOf } from './course-family'
import { courseHref } from './course-url'
import { courseTitle } from './courses'
import type { Logger } from './logger'

/** A teljes program a témakurzus morzsamenüjében és „része” mondatában. */
export interface CourseParentLink {
  id: number
  title: string
  href: string
}

/**
 * A témakurzus KANONIKUS helye: az a teljes program, amelynek része. Több
 * szülőnél a `parentCourses` ELSŐ eleme, így egyetlen, felhasználónként nem
 * változó utat mutatunk (NN/g, Breadcrumbs: több szülő esetén egy kanonikus
 * út, https://www.nngroup.com/articles/breadcrumbs/ ; GOV.UK Breadcrumbs,
 * https://design-system.service.gov.uk/components/breadcrumbs/ ). A
 * szerkezet egyszintű (tulajdonosi döntés, 2026-11-28): témakurzus csak a
 * teljes program része lehet, ezért a lánc legfeljebb ez az egy elem.
 *
 * Csak közzétett programra mutat link (piszkozatra 404 vinne): nem közzétett
 * vagy hiányzó szülőnél `null`. Nyilvános olvasással fut
 * (`overrideAccess: false`), és csak a link adatai töltődnek be, a program
 * tananyaga nem.
 *
 * Hibánál `null`: a kurzusoldal a lapos morzsával (Kurzusok › cím) és
 * „része” mondat nélkül is teljes.
 */
export async function findCanonicalParentCourse(input: {
  payload: Payload
  product: { id: number; parentCourses?: unknown }
  logger: Logger
}): Promise<CourseParentLink | null> {
  const parentId = parentCourseIdsOf(input.product)[0]
  if (parentId === undefined || parentId === input.product.id) return null
  try {
    const { docs } = await input.payload.find({
      collection: 'products',
      where: { and: [{ id: { equals: parentId } }, { status: { equals: 'published' } }] },
      depth: 0,
      limit: 1,
      pagination: false,
      select: { slug: true, displayTitle: true, sku: true, status: true },
      overrideAccess: false,
    })
    const parent = docs[0]
    if (parent === undefined || parent.status !== 'published') return null
    return { id: parent.id, title: courseTitle(parent), href: courseHref(parent) }
  } catch (error) {
    input.logger.warn('kurzusoldal: a teljes program lekérdezése sikertelen', {
      productId: input.product.id,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
