/**
 * Témakurzusok (2026-11-26, tulajdonosi kérés): a nagy fizetős program
 * témánként (csukló, könyök, hüvelykujj…) külön is megvehető. A témakurzus
 * egy rendes kurzus, a `parentCourses` mező mondja meg, melyik kurzusban
 * van benne a teljes anyaga.
 *
 * Többszintű (tulajdonosi döntés, 2026-11-28): egy kurzus a teljes program
 * vagy egy másik témakurzus része lehet, összesen legfeljebb három szinten
 * (program, témakurzus, a témakurzus része). A „része” azt jelenti, hogy az
 * alsó kurzus minden leckéje megvan a felette állóban (`missingLessons`).
 *
 * A mező SOHA nem ad hozzáférést: a lejátszó, a videó-token, a letöltés és a
 * haladás szabályai (src/access/*) kurzusonként, változatlanul döntenek. A
 * mező csak két dolgot vált ki: bármelyik felmenő kurzus élő hozzáférésével
 * rendelkező vevő a témakurzus oldalán annak linkjét látja vásárlógomb
 * helyett, és a pénztár nem engedi, hogy ugyanazért kétszer fizessen
 * (src/lib/checkout/start-checkout.ts). Terv:
 * https://claude.ai/artifact/8c1cDmfE2LvFnp3R8a7GYb
 */

/** Egy relációs érték (id vagy populate-olt objektum) pozitív egész azonosítója. */
function relationId(value: unknown): number | null {
  const id = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * A kurzus „Melyik kurzus része” mezőjének azonosítói, ismétlés nélkül,
 * az eredeti sorrendben. Hibás vagy hiányzó érték üres listát ad.
 */
export function parentCourseIdsOf(
  product: { parentCourses?: unknown } | null | undefined,
): number[] {
  const raw: unknown = product?.parentCourses
  if (!Array.isArray(raw)) return []
  const ids: number[] = []
  for (const entry of raw) {
    const id = relationId(entry)
    if (id !== null && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** Témakurzus-e: része legalább egy másik kurzusnak. */
export function isTopicCourse(product: { parentCourses?: unknown } | null | undefined): boolean {
  return parentCourseIdsOf(product).length > 0
}

/**
 * Ennyi szint lehet összesen egy láncban: teljes program, témakurzus és a
 * témakurzus egy része (tulajdonosi döntés, 2026-11-28).
 */
export const MAX_COURSE_FAMILY_DEPTH = 3

/** A szerkezeti szabályok megsértésének fajtái (a mentés-őr ezekre ad üzenetet). */
export type CourseFamilyViolation = 'self' | 'cycle' | 'too-deep'

export const COURSE_FAMILY_MESSAGES: Record<CourseFamilyViolation, string> = {
  self: 'Egy kurzus nem lehet önmaga része. Válassz másik kurzust.',
  cycle:
    'A kiválasztott kurzus maga is ennek a kurzusnak a része, így a kapcsolat körbeérne. Olyan kurzust válassz, amelyik nem tartozik ehhez a kurzushoz.',
  'too-deep':
    'Legfeljebb három szint lehet egymás alatt: teljes program, témakurzus és a témakurzus egy része. Ezzel a választással több lenne. Válassz magasabb szintű kurzust, vagy előbb bontsd meg a meglévő kapcsolatokat.',
}

/**
 * Szintenkénti bejárás a kurzusok között (felfelé a „része” kapcsolaton, vagy
 * lefelé a gyerekeken). A `levels[0]` a kezdő azonosítók, a `levels[k]` a
 * `k` lépésben elérhetők. Szinten belül nincs ismétlés, szintek között van:
 * így a szintek száma a leghosszabb lánc hossza (több szülőnél is), és a
 * `maxLevels` korlát egy hibás, körbeérő adatsoron is véget vet a bejárásnak.
 */
export async function walkCourseLevels(input: {
  start: readonly number[]
  next: (ids: readonly number[]) => Promise<readonly number[]>
  maxLevels: number
}): Promise<number[][]> {
  const levels: number[][] = []
  let current = [...new Set(input.start)]
  while (current.length > 0 && levels.length < input.maxLevels) {
    levels.push(current)
    if (levels.length === input.maxLevels) break
    current = [...new Set(await input.next(current))]
  }
  return levels
}

/** A szintek azonosítói közelség szerint, ismétlés nélkül (a legközelebbi előfordulás számít). */
export function nearestFirst(levels: readonly (readonly number[])[]): number[] {
  const ids: number[] = []
  for (const level of levels) {
    for (const id of level) if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * A többszintű szerkezet tiszta ellenőrzése (DB nélkül). A hívó adja a
 * mentett kurzus felmenőinek szintjeit (`ancestorLevels[0]` a közvetlen
 * szülők) és a leszármazottak szintjeinek számát. Az első sértést adja.
 */
export function courseFamilyViolation(input: {
  selfId: number | null
  parentIds: readonly number[]
  ancestorLevels: readonly (readonly number[])[]
  descendantLevelCount: number
}): CourseFamilyViolation | null {
  if (input.parentIds.length === 0) return null
  const { selfId } = input
  if (selfId !== null && input.parentIds.includes(selfId)) return 'self'
  if (selfId !== null && input.ancestorLevels.some((level) => level.includes(selfId))) {
    return 'cycle'
  }
  const depth = input.ancestorLevels.length + 1 + input.descendantLevelCount
  return depth > MAX_COURSE_FAMILY_DEPTH ? 'too-deep' : null
}

/**
 * A kurzusoldal elrendezése (`pageLayout`). Ismeretlen vagy üres érték: a mai,
 * oldalsó vásárlódobozos oldal, így a régi soroknál semmi nem változik.
 */
export type CoursePageLayout = 'standard' | 'landing'

export function coursePageLayout(
  product: { pageLayout?: unknown } | null | undefined,
): CoursePageLayout {
  return product?.pageLayout === 'landing' ? 'landing' : 'standard'
}

/**
 * A kurzus leckesorainak száma: a modulok leckéi, ha van ilyen, különben a régi
 * videólista (ugyanaz a sorrend, mint a buildCurriculum-ban). Sorokat számol,
 * nem lejátszható leckéket, mert mentés előtt az új soroknak még nincs
 * azonosítójuk.
 */
export function lessonRowCount(product: { modules?: unknown; videos?: unknown }): number {
  let count = 0
  if (Array.isArray(product.modules)) {
    for (const entry of product.modules) {
      const lessons: unknown =
        typeof entry === 'object' && entry !== null
          ? (entry as { lessons?: unknown }).lessons
          : undefined
      if (Array.isArray(lessons)) count += lessons.length
    }
  }
  if (count > 0) return count
  return Array.isArray(product.videos) ? product.videos.length : 0
}

/**
 * Közzétett témakurzusnak kevesebb leckéje kell legyen, mint bármelyik
 * kurzusnak, amelynek része. Egy duplikált, ki nem húzott teljes program
 * témakurzusként olcsóbban adná a teljes anyagot, és a vevő a program áráért
 * járó leckéket a témakurzus áráért kapná meg. Üres (még lecke nélküli)
 * felső kurzussal nem hasonlítunk: ott nincs mit kiárusítani.
 */
export function topicCoversProgram(input: {
  topicLessons: number
  parentLessons: readonly number[]
}): number | null {
  for (const parentLessons of input.parentLessons) {
    if (parentLessons > 0 && input.topicLessons >= parentLessons) return parentLessons
  }
  return null
}

export function topicCoversProgramMessage(topicLessons: number, parentLessons: number): string {
  return `Ennek a témakurzusnak ${topicLessons} leckéje van, annak a kurzusnak, amelynek része, ${parentLessons}. Témakurzusként csak a felső kurzus egy része tehető közzé, különben a teljes anyag a témakurzus áráért lenne megvehető. Töröld a más témájú leckéket, vagy vedd ki a felső kurzust a „Melyik kurzus része” mezőből.`
}

/** Egy lecke az összevetéshez: a modulok leckéje vagy a régi videólista sora. */
export interface LessonRef {
  title: string
  kind: string
  streamAssetId: string | null
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Cím összevetéshez: levágott szélek, kisbetű, egy szóköz a szóközsorozatok helyén. */
export function normalizeLessonTitle(title: unknown): string {
  return textOf(title).trim().replace(/\s+/gu, ' ').toLocaleLowerCase('hu')
}

function lessonRefOf(entry: unknown, fallbackKind: string): LessonRef | null {
  if (typeof entry !== 'object' || entry === null) return null
  const row = entry as { title?: unknown; kind?: unknown; streamAssetId?: unknown }
  const streamAssetId = textOf(row.streamAssetId).trim()
  const kind = textOf(row.kind).trim()
  return {
    title: textOf(row.title),
    kind: kind.length > 0 ? kind : fallbackKind,
    streamAssetId: streamAssetId.length > 0 ? streamAssetId : null,
  }
}

/**
 * A kurzus leckéi a `lessonRowCount` szabálya szerint: a modulok leckéi, ha
 * van ilyen, különben a régi videólista (videós leckeként).
 */
export function lessonRefsOf(product: { modules?: unknown; videos?: unknown }): LessonRef[] {
  const refs: LessonRef[] = []
  if (Array.isArray(product.modules)) {
    for (const entry of product.modules) {
      const lessons: unknown =
        typeof entry === 'object' && entry !== null
          ? (entry as { lessons?: unknown }).lessons
          : undefined
      if (!Array.isArray(lessons)) continue
      for (const lesson of lessons) {
        const ref = lessonRefOf(lesson, 'video')
        if (ref !== null) refs.push(ref)
      }
    }
  }
  if (refs.length > 0) return refs
  if (!Array.isArray(product.videos)) return []
  return product.videos.flatMap((video) => {
    const ref = lessonRefOf(video, 'video')
    return ref === null ? [] : [{ ...ref, kind: 'video' }]
  })
}

function kindTitleKey(lesson: LessonRef): string {
  return `${lesson.kind}\u0000${normalizeLessonTitle(lesson.title)}`
}

/**
 * Leckék keresője az „ugyanaz a lecke” szabállyal: a videó azonosítója
 * (Bunny GUID) szerint, ha a leckének van ilyen; különben a fajta és a
 * normalizált cím szerint (szöveges és link lecke, vagy még videó nélküli
 * videós sor).
 */
export interface LessonIndex {
  has: (lesson: LessonRef) => boolean
}

export function lessonIndexOf(lessons: readonly LessonRef[]): LessonIndex {
  const streams = new Set<string>()
  const kindTitles = new Set<string>()
  for (const lesson of lessons) {
    if (lesson.streamAssetId !== null) streams.add(lesson.streamAssetId)
    kindTitles.add(kindTitleKey(lesson))
  }
  return {
    has: (lesson) =>
      lesson.streamAssetId !== null
        ? streams.has(lesson.streamAssetId)
        : kindTitles.has(kindTitleKey(lesson)),
  }
}

/** A `lessons` azon leckéi, amelyek a `container` kurzusban nincsenek meg. */
export function missingLessons(
  lessons: readonly LessonRef[],
  container: readonly LessonRef[],
): LessonRef[] {
  const index = lessonIndexOf(container)
  return lessons.filter((lesson) => !index.has(lesson))
}

/** Ennyi hiányzó lecke címét írja ki az üzenet. */
export const MISSING_LESSONS_LISTED = 5

export function missingLessonsMessage(
  containerTitle: string,
  missing: readonly LessonRef[],
): string {
  const listed = missing
    .slice(0, MISSING_LESSONS_LISTED)
    .map((lesson) => `„${lesson.title.trim() || 'cím nélküli lecke'}”`)
    .join(', ')
  const rest = missing.length - MISSING_LESSONS_LISTED
  const tail = rest > 0 ? `, és még ${rest} lecke` : ''
  return `Ezek a leckék nincsenek benne a(z) „${containerTitle}” kurzusban: ${listed}${tail}. Egy kurzus csak olyan leckét tartalmazhat, amely abban a kurzusban is megvan, amelynek része. Töröld ezeket a leckéket, vagy előbb vedd fel őket oda.`
}

/** Duplikálás után a belső azonosító így végződik (Payload alapviselkedés egyedi szövegmezőn). */
const DUPLICATE_SKU_SUFFIX = /-\s*copy\s*$/i

export function hasDuplicateSkuSuffix(sku: unknown): boolean {
  return typeof sku === 'string' && DUPLICATE_SKU_SUFFIX.test(sku.trim())
}

export const DUPLICATE_SKU_PUBLISH_MESSAGE =
  'A belső azonosító még a másolat jelölését viseli („- Copy”). Ez áll a számlán és a Barion fizetőoldalán, ezért közzététel előtt írd át.'
