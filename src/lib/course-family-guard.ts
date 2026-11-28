import { sql } from '@payloadcms/db-postgres/drizzle'
import { ValidationError, type CollectionBeforeChangeHook, type PayloadRequest } from 'payload'

import {
  COURSE_FAMILY_MESSAGES,
  MAX_COURSE_FAMILY_DEPTH,
  courseFamilyViolation,
  lessonRefsOf,
  lessonRowCount,
  missingLessons,
  missingLessonsMessage,
  parentCourseIdsOf,
  topicCoversProgram,
  topicCoversProgramMessage,
  walkCourseLevels,
  type CourseFamilyViolation,
  type LessonRef,
} from './course-family'
import { courseTitle } from './courses'

/**
 * A kurzuscsalád mentés-őre (products beforeChange).
 *
 * Szerkezet (tulajdonosi döntés, 2026-11-28): egy kurzus a teljes program
 * vagy egy másik témakurzus része lehet. Nem lehet önmaga része, a kapcsolat
 * nem érhet körbe, és a teljes lánc (a mentett kurzus felmenői és
 * leszármazottai együtt) legfeljebb `MAX_COURSE_FAMILY_DEPTH` szint. A
 * `filterOptions` a választólistában csak önmagát szűri ki; a szerver itt
 * dönt, mert a REST-hívó a listát megkerülheti.
 *
 * A bejárás a fő táblás sorokon fut (piszkozat nélkül), mint a pénztár-kapu:
 * az a szerkezet, amely a vevőre hat. Minden fő sort író mentés itt megy át a
 * közös zár alatt, ezért a fő sorok gráfja mindig érvényes; egy piszkozat
 * mentése csak előzetes ellenőrzés, a közzététel újra ellenőriz.
 *
 * Verseny: két egyszerre mentett kurzus (A része B-nek, B része A-nak)
 * külön-külön mindkét ellenőrzésen átmenne, mert egyik sem látja a másik még
 * nem commitolt írását, és a `productUpdateLocksRow` csak a saját sort zárja.
 * Ezért minden olyan mentés, amely felső kurzust állít be, ugyanazt a
 * tranzakció-szintű advisory-zárat veszi fel a kérés saját tranzakciójában;
 * a második mentés így az első commitja után olvas (READ COMMITTED).
 *
 * Tartalom: ha a kurzusnak van felső kurzusa, és közzétett, vagy a mentés a
 * felső kurzust vagy a leckéket változtatja, minden leckéjének meg kell
 * lennie MINDEN közvetlen felső kurzusban (`missingLessons`). Közzétételkor a
 * leckeszám kisebb kell legyen a felső kurzusénál (`topicCoversProgram`): egy
 * duplikált program így nem kerülhet élesbe a témakurzus áráért.
 */

const HIERARCHY_LOCK_KEY = 'kineticare:products:course-family'

interface RequestTransactionAdapter {
  execute: (args: { db: unknown; sql: ReturnType<typeof sql> }) => Promise<unknown>
  sessions?: Record<string, { db?: unknown } | undefined>
}

function isRequestTransactionAdapter(value: unknown): value is RequestTransactionAdapter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { execute?: unknown }).execute === 'function'
  )
}

/** Igaz, ha a zárat a kérés tranzakciójában sikerült felvenni. */
async function lockCourseFamily(req: PayloadRequest): Promise<boolean> {
  const transactionID = await req.transactionID
  const rawAdapter: unknown = req.payload?.db
  if (!isRequestTransactionAdapter(rawAdapter)) return false
  if (transactionID === undefined || transactionID === null) return false
  const transaction = rawAdapter.sessions?.[String(transactionID)]?.db
  if (transaction === undefined || transaction === null) return false
  await rawAdapter.execute({
    db: transaction,
    sql: sql`SELECT pg_advisory_xact_lock(hashtext(${HIERARCHY_LOCK_KEY}))`,
  })
  return true
}

function numericId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function violationError(violation: CourseFamilyViolation): ValidationError {
  return new ValidationError({
    collection: 'products',
    errors: [{ path: 'parentCourses', message: COURSE_FAMILY_MESSAGES[violation] }],
  })
}

function modulesError(message: string): ValidationError {
  return new ValidationError({
    collection: 'products',
    errors: [{ path: 'modules', message }],
  })
}

function sameIds(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function lessonSignature(lessons: readonly LessonRef[]): string {
  return JSON.stringify(lessons.map((lesson) => [lesson.kind, lesson.title, lesson.streamAssetId]))
}

export const courseFamilyGuard: CollectionBeforeChangeHook = async ({ data, originalDoc, req }) => {
  if (typeof data !== 'object' || data === null) return data
  const incoming = data as {
    parentCourses?: unknown
    status?: unknown
    modules?: unknown
    videos?: unknown
  }
  const original = originalDoc as
    | {
        id?: unknown
        parentCourses?: unknown
        status?: unknown
        modules?: unknown
        videos?: unknown
      }
    | undefined
  const parentIds = parentCourseIdsOf(Array.isArray(incoming.parentCourses) ? incoming : original)
  if (parentIds.length === 0) return data

  const selfId = numericId(original?.id)
  if (selfId !== null && parentIds.includes(selfId)) throw violationError('self')

  if (!(await lockCourseFamily(req))) {
    req.payload.logger.warn(
      'Kurzuscsalád-őr: a szerkezeti zár nem vehető fel (nincs kérés-tranzakció), az ellenőrzés zár nélkül fut',
    )
  }

  const parents = await req.payload.find({
    collection: 'products',
    where: { id: { in: parentIds } },
    depth: 0,
    limit: parentIds.length,
    pagination: false,
    select: { sku: true, displayTitle: true, parentCourses: true, modules: true, videos: true },
    overrideAccess: true,
    req,
  })
  const parentsOf = async (ids: readonly number[]): Promise<number[]> => {
    if (ids.every((id) => parents.docs.some((doc) => doc.id === id))) {
      return parents.docs.filter((doc) => ids.includes(doc.id)).flatMap(parentCourseIdsOf)
    }
    const found = await req.payload.find({
      collection: 'products',
      where: { id: { in: [...ids] } },
      depth: 0,
      limit: ids.length,
      pagination: false,
      select: { parentCourses: true },
      overrideAccess: true,
      req,
    })
    return found.docs.flatMap(parentCourseIdsOf)
  }
  const childrenOf = async (ids: readonly number[]): Promise<number[]> => {
    const found = await req.payload.find({
      collection: 'products',
      where: { parentCourses: { in: [...ids] } },
      depth: 0,
      pagination: false,
      select: { sku: true },
      overrideAccess: true,
      req,
    })
    return found.docs.map((doc) => doc.id)
  }

  // Felfelé a teljes korlátig járunk, hogy a körbeérés a mélységnél előbb
  // derüljön ki; lefelé csak annyit, amennyi a maradék szintekhez kell.
  const ancestorLevels = await walkCourseLevels({
    start: parentIds,
    next: parentsOf,
    maxLevels: MAX_COURSE_FAMILY_DEPTH,
  })
  const levelsLeftBelow = MAX_COURSE_FAMILY_DEPTH - ancestorLevels.length - 1
  const descendantLevels =
    selfId === null || levelsLeftBelow < 0
      ? []
      : await walkCourseLevels({
          start: await childrenOf([selfId]),
          next: childrenOf,
          maxLevels: levelsLeftBelow + 1,
        })

  const violation = courseFamilyViolation({
    selfId,
    parentIds,
    ancestorLevels,
    descendantLevelCount: descendantLevels.length,
  })
  if (violation !== null) throw violationError(violation)

  const effective = {
    modules: 'modules' in incoming ? incoming.modules : original?.modules,
    videos: 'videos' in incoming ? incoming.videos : original?.videos,
  }
  const lessons = lessonRefsOf(effective)
  const status = 'status' in incoming ? incoming.status : original?.status
  const parentsChanged = !sameIds(parentIds, parentCourseIdsOf(original))
  const lessonsChanged =
    original === undefined || lessonSignature(lessons) !== lessonSignature(lessonRefsOf(original))
  if (status === 'published' || parentsChanged || lessonsChanged) {
    for (const id of parentIds) {
      const parent = parents.docs.find((doc) => doc.id === id)
      // Törölt (lomtárba tett) vagy nem létező felső kurzus: a relációs mező
      // saját ellenőrzése dönt róla, itt nincs mihez mérni.
      if (parent === undefined) continue
      const missing = missingLessons(lessons, lessonRefsOf(parent))
      if (missing.length > 0)
        throw modulesError(missingLessonsMessage(courseTitle(parent), missing))
    }
  }

  if (status === 'published') {
    const topicLessons = lessonRowCount(effective)
    const parentLessons = topicCoversProgram({
      topicLessons,
      parentLessons: parents.docs.map((parent) => lessonRowCount(parent)),
    })
    if (parentLessons !== null) {
      throw modulesError(topicCoversProgramMessage(topicLessons, parentLessons))
    }
  }
  return data
}
