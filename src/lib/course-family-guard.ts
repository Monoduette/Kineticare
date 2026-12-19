import { sql } from '@payloadcms/db-postgres/drizzle'
import {
  APIError,
  ValidationError,
  type CollectionBeforeChangeHook,
  type CollectionBeforeDeleteHook,
  type PayloadRequest,
} from 'payload'

import { hasOwnerRole } from '../access/roles'
import {
  CHILD_COURSES_LISTED,
  COURSE_FAMILY_MESSAGES,
  MAX_COURSE_FAMILY_DEPTH,
  childLessonsWouldGoMissingMessage,
  courseHasChildrenMessage,
  courseFamilyViolation,
  lessonIndexOf,
  lessonRefsOf,
  lessonRowCount,
  missingLessons,
  missingLessonsMessage,
  parentCourseIdsOf,
  topicCoversProgram,
  topicCoversProgramMessage,
  topicHasAllLessonsMessage,
  walkCourseLevels,
  type CourseFamilyViolation,
  type LessonRef,
} from './course-family'
import { courseTitle } from './courses'

/**
 * A kurzuscsalád mentés-őre (products beforeChange).
 *
 * Szerkezet (tulajdonosi döntés, 2026-11-28): témakurzus csak a teljes
 * program része lehet, egy szinten. A kurzus nem lehet önmaga része, a
 * kapcsolat nem érhet körbe, és a teljes lánc (a mentett kurzus felmenői és
 * leszármazottai együtt) legfeljebb `MAX_COURSE_FAMILY_DEPTH` szint. A
 * `filterOptions` a választólistában csak témakurzusnak nem számító kurzust
 * kínál; a szerver itt dönt, mert a REST-hívó a listát megkerülheti. A
 * bejárás a lomtárba tett kurzusokat is látja: a lomtárban álló témakurzus
 * visszaállítva ugyanúgy a lánc része.
 *
 * A bejárás a fő táblás sorokon fut (piszkozat nélkül), mint a pénztár-kapu:
 * az a szerkezet, amely a vevőre hat. Minden fő sort író mentés itt megy át a
 * közös zár alatt, ezért a fő sorok gráfja mindig érvényes; egy piszkozat
 * mentése csak előzetes ellenőrzés, a közzététel újra ellenőriz.
 *
 * Verseny: két egyszerre mentett kurzus (A része B-nek, B része A-nak)
 * külön-külön mindkét ellenőrzésen átmenne, mert egyik sem látja a másik még
 * nem commitolt írását, és a `productUpdateLocksRow` csak a saját sort zárja.
 * Ezért minden olyan mentés, amely programot állít be, vagy egy kurzus
 * leckéit változtatja, ugyanazt a tranzakció-szintű advisory-zárat veszi fel
 * a kérés saját tranzakciójában;
 * a második mentés így az első commitja után olvas (READ COMMITTED).
 *
 * Tartalom: ha a kurzusnak van programja, és közzétett, vagy a mentés a
 * programot vagy a leckéket változtatja, minden leckéjének meg kell lennie
 * MINDEN programjában (`missingLessons`). Közzétételkor a leckeszám kisebb
 * kell legyen a programénál (`topicCoversProgram`), és a programnak legalább
 * egy leckéje hiányozzon a témakurzusból: egy duplikált program (vagy egy
 * program, amelyben egy lecke két sorban áll) így nem kerülhet élesbe a
 * témakurzus áráért. A program mentésekor (piszkozatként is) a közvetlen
 * témakurzusai leckéinek meg kell maradniuk benne.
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
  return JSON.stringify(
    lessons.map((lesson) => [lesson.kind, lesson.title, lesson.streamAssetId, lesson.fingerprint]),
  )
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
  const selfId = numericId(original?.id)
  const effective = {
    modules: 'modules' in incoming ? incoming.modules : original?.modules,
    videos: 'videos' in incoming ? incoming.videos : original?.videos,
  }
  const lessons = lessonRefsOf(effective)
  const status = 'status' in incoming ? incoming.status : original?.status
  // Az archivált kurzus a vevőinek továbbra is nyitva áll (a videó-token a
  // közzétett és az archivált kurzusra is kiadható), ezért a lefedettségi
  // szabályok rá is vonatkoznak.
  const live = status === 'published' || status === 'archived'
  const wasLive = original?.status === 'published' || original?.status === 'archived'
  const restoring =
    (original as { deletedAt?: unknown } | undefined)?.deletedAt != null &&
    'deletedAt' in incoming &&
    (incoming as { deletedAt?: unknown }).deletedAt == null
  const lessonsChanged =
    original === undefined || lessonSignature(lessons) !== lessonSignature(lessonRefsOf(original))
  // A program mentése: a témakurzusai leckéinek benne kell maradniuk. A
  // piszkozat-mentés is ellenőriz, így a szerkesztő már akkor látja a hibát,
  // nem csak a közzétételnél. Itt csak a videó azonosítója, illetve a fajta
  // és a cím számít: a program egy szöveges leckéjének javítása (elírás,
  // link) nem akadhat el azon, hogy a témakurzusban még a régi szöveg áll.
  const checkChildren = selfId !== null && (live || lessonsChanged)
  if (parentIds.length === 0 && !checkChildren) return data

  if (selfId !== null && parentIds.includes(selfId)) throw violationError('self')

  if (!(await lockCourseFamily(req))) {
    req.payload.logger.warn(
      'Kurzuscsalád-őr: a szerkezeti zár nem vehető fel (nincs kérés-tranzakció), az ellenőrzés zár nélkül fut',
    )
  }

  if (checkChildren) {
    // A közvetlen témakurzusok fő sora, a lomtárban állóké is: a lomtárból
    // visszaállított témakurzus különben a programból már kivett leckét
    // árulná. A visszaállítást a témakurzus oldalán is ellenőrizzük.
    const children = await req.payload.find({
      collection: 'products',
      where: { parentCourses: { in: [selfId] } },
      depth: 0,
      pagination: false,
      select: { sku: true, displayTitle: true, modules: true, videos: true },
      overrideAccess: true,
      trash: true,
      req,
    })
    const broken = children.docs
      .map((child) => ({
        child,
        missing: missingLessons(lessonRefsOf(child), lessons, 'title'),
      }))
      .filter((entry) => entry.missing.length > 0)
    const first = broken[0]
    if (first !== undefined) {
      throw modulesError(
        childLessonsWouldGoMissingMessage(
          courseTitle(first.child),
          first.missing,
          broken.length - 1,
        ),
      )
    }
  }
  if (parentIds.length === 0) return data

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
      // A lomtárba tett köztes kurzus is a lánc része: kihagyva a lánc
      // rövidebbnek látszana, mint amilyen.
      trash: true,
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
      trash: true,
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

  const parentsChanged = !sameIds(parentIds, parentCourseIdsOf(original))
  // A témakurzus leckéit akkor mérjük a programhoz, amikor a leckéi vagy a
  // programja változik, vagy először kerül közzé. Egy közzétett témakurzus
  // más mezőjének (leírás, kép) mentését nem akasztja meg, ha a programban
  // közben egy szöveges leckét javítottak.
  const becomesLive = live && !wasLive
  if (becomesLive || restoring || parentsChanged || lessonsChanged) {
    // A témakurzusban már meglévő sort elég a fajtája és a címe szerint a
    // programhoz mérni: ha a programban közben a szövegét javították, a régi
    // másolat ne akassza meg egy új lecke felvételét. Az új vagy átírt sornak
    // a szövegével együtt kell a program leckéjének lennie.
    const ownBefore =
      original === undefined || restoring || parentsChanged
        ? null
        : lessonIndexOf(lessonRefsOf(original))
    const kept = ownBefore === null ? [] : lessons.filter((lesson) => ownBefore.has(lesson))
    const added = ownBefore === null ? lessons : lessons.filter((lesson) => !ownBefore.has(lesson))
    for (const id of parentIds) {
      const parent = parents.docs.find((doc) => doc.id === id)
      // Törölt (lomtárba tett) vagy nem létező felső kurzus: a relációs mező
      // saját ellenőrzése dönt róla, itt nincs mihez mérni.
      if (parent === undefined) continue
      const parentRefs = lessonRefsOf(parent)
      const missing = [
        ...missingLessons(kept, parentRefs, 'title'),
        ...missingLessons(added, parentRefs),
      ]
      if (missing.length > 0)
        throw modulesError(missingLessonsMessage(courseTitle(parent), missing))
    }
  }

  if (live) {
    const topicLessons = lessonRowCount(effective)
    const parentLessons = topicCoversProgram({
      topicLessons,
      parentLessons: parents.docs.map((parent) => lessonRowCount(parent)),
    })
    if (parentLessons !== null) {
      throw modulesError(topicCoversProgramMessage(topicLessons, parentLessons))
    }
    // A sorok száma nem elég: ha a programban egy lecke két sorban áll, a
    // témakurzus kevesebb sorral is a teljes anyagot adhatja. Üres (még lecke
    // nélküli) programmal nem hasonlítunk, mint a `topicCoversProgram`.
    for (const parent of parents.docs) {
      const parentLessons = lessonRefsOf(parent)
      if (parentLessons.length > 0 && missingLessons(parentLessons, lessons).length === 0) {
        throw modulesError(topicHasAllLessonsMessage(courseTitle(parent)))
      }
    }
  }
  return data
}

/**
 * Teljes program nem kerülhet lomtárba és nem törölhető, amíg témakurzus a
 * része (a témakurzus fő sora számít, a piszkozatként vagy lomtárban álló
 * témakurzusé is). A végleges törlés a `parentCourses` kapcsolatot némán
 * törölné (products_rels ON DELETE CASCADE), a lomtár pedig a program
 * birtokosaitól venné el a programot, miközben a témakurzus a programra
 * mutat. Indoklás: `courseHasChildrenMessage`.
 */
async function refuseWhenCourseHasTopics(req: PayloadRequest, id: unknown): Promise<void> {
  const courseId = numericId(id)
  if (courseId === null) return
  // Ugyanaz a zár, mint a témakurzus mentésénél: különben egy épp készülő
  // témakurzus még nem commitolt `parentCourses` kapcsolatát a lekérdezés nem
  // látná, a törlés után pedig a CASCADE leválasztaná a programjáról.
  await lockCourseFamily(req)
  const children = await req.payload.find({
    collection: 'products',
    where: { parentCourses: { in: [courseId] } },
    depth: 0,
    limit: CHILD_COURSES_LISTED,
    select: { sku: true, displayTitle: true },
    overrideAccess: true,
    trash: true,
    req,
  })
  if (children.totalDocs === 0) return
  throw new APIError(
    courseHasChildrenMessage(
      children.docs.map((child) => courseTitle(child)),
      children.totalDocs,
    ),
    409,
  )
}

export const courseWithTopicsStaysOutOfTrash: CollectionBeforeChangeHook = async ({
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (operation !== 'update' || typeof data !== 'object' || data === null) return data
  const trashing = (data as { deletedAt?: unknown }).deletedAt
  const alreadyTrashed = (originalDoc as { deletedAt?: unknown } | undefined)?.deletedAt
  if (trashing === undefined || trashing === null) return data
  if (alreadyTrashed !== undefined && alreadyTrashed !== null) return data
  await refuseWhenCourseHasTopics(req, (originalDoc as { id?: unknown } | undefined)?.id)
  return data
}

export const courseWithTopicsIsNotDeleted: CollectionBeforeDeleteHook = async ({ id, req }) => {
  await refuseWhenCourseHasTopics(req, id)
}

/** A munkatárs ár nélkül nem teheti közzé a témakurzust. */
export const TOPIC_PUBLISH_NEEDS_PRICE_MESSAGE =
  'A témakurzus csak árral tehető közzé. Az „Ár és hozzáférés” dobozban kapcsold be a „Fizetős kurzus” pipát, és töltsd ki az Ár (Ft) mezőt.'

function positivePrice(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * A munkatárs a témakurzust közzéteheti (tulajdonosi döntés, 2026-11-28), de
 * csak árral: a varázsló ár nélkül hozza létre, és ingyenessé tenni továbbra
 * is csak a tulajdonos tud (megerősítéssel). Ár nélkül a kurzus a vevőnek
 * nem megvehető, hanem hibás állapotban jelenne meg. A tulajdonos és a
 * rendszerfolyamat (felhasználó nélkül) nem esik ez alá.
 */
export const topicPublishNeedsPrice: CollectionBeforeChangeHook = ({ data, originalDoc, req }) => {
  if (typeof data !== 'object' || data === null) return data
  const user = req.user
  if (user === null || user === undefined || hasOwnerRole(user)) return data
  const incoming = data as Record<string, unknown>
  const original = (originalDoc ?? {}) as Record<string, unknown>
  const status = 'status' in incoming ? incoming.status : original.status
  if (status !== 'published' || original.status === 'published') return data
  const enabled =
    'priceInHUFEnabled' in incoming ? incoming.priceInHUFEnabled : original.priceInHUFEnabled
  const price = 'priceInHUF' in incoming ? incoming.priceInHUF : original.priceInHUF
  if (enabled === true && positivePrice(price)) return data
  throw new ValidationError({
    collection: 'products',
    errors: [{ path: 'priceInHUF', message: TOPIC_PUBLISH_NEEDS_PRICE_MESSAGE }],
  })
}
