import type { Payload } from 'payload'

import {
  MAX_COURSE_FAMILY_DEPTH,
  nearestFirst,
  parentCourseIdsOf,
  walkCourseLevels,
} from './course-family'

/**
 * Egy kurzus összes felmenője (a kurzusok, amelyeknek közvetve vagy
 * közvetlenül része), közelség szerint: előbb a közvetlen felső kurzusok,
 * aztán azok felső kurzusai. A lánc legfeljebb `MAX_COURSE_FAMILY_DEPTH`
 * szintű, ezért a kurzus fölött legfeljebb ennél eggyel kevesebb szintet
 * járunk be, egy hibásan mentett, mélyebb vagy körbeérő láncon is.
 *
 * A fő táblás (közzétett) sorokat olvassa, mint a pénztár. Csak a
 * `parentCourses` mező töltődik be: a felmenők tananyaga nem kerül elő. A
 * lekérdezés hibáját a hívó kezeli (a pénztár zárva marad, a kurzusoldal
 * vásárlógombot mutat).
 */
export async function findCourseAncestorLevels(input: {
  payload: Payload
  product: { id: number; parentCourses?: unknown }
  maxLevels?: number
}): Promise<number[][]> {
  return walkCourseLevels({
    start: parentCourseIdsOf(input.product),
    next: async (ids) => {
      const found = await input.payload.find({
        collection: 'products',
        where: { id: { in: [...ids] } },
        depth: 0,
        limit: ids.length,
        pagination: false,
        select: { parentCourses: true },
        overrideAccess: true,
        // A lomtárba tett köztes kurzus sem vághatja el a láncot.
        trash: true,
      })
      return found.docs.flatMap(parentCourseIdsOf)
    },
    maxLevels: input.maxLevels ?? MAX_COURSE_FAMILY_DEPTH - 1,
  })
}

export async function findCourseAncestorIds(input: {
  payload: Payload
  product: { id: number; parentCourses?: unknown }
}): Promise<number[]> {
  const levels = await findCourseAncestorLevels(input)
  return nearestFirst(levels).filter((id) => id !== input.product.id)
}
