/**
 * Témakurzusok (2026-11-26, tulajdonosi kérés): a nagy fizetős program
 * témánként (csukló, könyök, hüvelykujj…) külön is megvehető. A témakurzus
 * egy rendes kurzus, a `parentCourses` mező mondja meg, melyik teljes
 * programban van benne a teljes anyaga.
 *
 * Egy szint (tulajdonosi döntés, 2026-11-28): témakurzus csak a teljes
 * program része lehet, témakurzus alá nem kerül másik kurzus. Az egymásra
 * épülő kurzusokat a meglévő ajánlások (`relatedProducts`) kötik össze,
 * vásárlási hatás nélkül. A „része” azt jelenti, hogy a témakurzus minden
 * leckéje megvan a programban (`missingLessons`).
 *
 * A mező SOHA nem ad hozzáférést: a lejátszó, a videó-token, a letöltés és a
 * haladás szabályai (src/access/*) kurzusonként, változatlanul döntenek. A
 * mező csak két dolgot vált ki: a program élő hozzáférésével rendelkező
 * vevő a témakurzus oldalán a programja linkjét látja vásárlógomb helyett, és a pénztár nem engedi, hogy ugyanazért kétszer fizessen
 * (src/lib/checkout/start-checkout.ts). Terv:
 * https://claude.ai/artifact/8c1cDmfE2LvFnp3R8a7GYb
 */

/** Egy relációs érték (id vagy populate-olt objektum) pozitív egész azonosítója. */
function relationId(value: unknown): number | null {
  const id = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * A kurzus „Teljes program, amelynek része” mezőjének azonosítói, ismétlés nélkül,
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

/** Témakurzus-e: van legalább egy teljes programja. */
export function isTopicCourse(product: { parentCourses?: unknown } | null | undefined): boolean {
  return parentCourseIdsOf(product).length > 0
}

/**
 * Ennyi szint lehet összesen egy láncban: teljes program és témakurzus
 * (tulajdonosi döntés, 2026-11-28). A bejárás általános marad, a korlát dönt.
 */
export const MAX_COURSE_FAMILY_DEPTH = 2

const ONE_LEVEL_MESSAGE =
  'Témakurzus csak a teljes program része lehet: témakurzus alá nem tehető másik kurzus, és amelynek már vannak témakurzusai, az nem lehet témakurzus. Teljes programot válassz, vagy előbb bontsd meg a meglévő kapcsolatot.'

/** A szerkezeti szabályok megsértésének fajtái (a mentés-őr ezekre ad üzenetet). */
export type CourseFamilyViolation = 'self' | 'cycle' | 'too-deep'

export const COURSE_FAMILY_MESSAGES: Record<CourseFamilyViolation, string> = {
  self: 'Egy kurzus nem lehet a saját teljes programja. Válassz másik kurzust.',
  cycle: ONE_LEVEL_MESSAGE,
  'too-deep': ONE_LEVEL_MESSAGE,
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
  return `Ennek a témakurzusnak ${topicLessons} leckéje van, a teljes programnak ${parentLessons}. Témakurzusként csak a program egy része tehető közzé, különben a teljes anyag a témakurzus áráért lenne megvehető. Töröld a más témájú leckéket, vagy vedd ki a teljes programot a „Teljes program, amelynek része” mezőből.`
}

/** Egy lecke az összevetéshez: a modulok leckéje vagy a régi videólista sora. */
export interface LessonRef {
  title: string
  kind: string
  streamAssetId: string | null
  /**
   * A videó nélküli lecke tartalmának lenyomata (a szöveg és a link): két
   * azonos című, de más szövegű lecke így nem számít ugyanannak.
   */
  fingerprint: string
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Cím összevetéshez: levágott szélek, kisbetű, egy szóköz a szóközsorozatok helyén. */
export function normalizeLessonTitle(title: unknown): string {
  return textOf(title).trim().replace(/\s+/gu, ' ').toLocaleLowerCase('hu')
}

/**
 * JSON-szöveg rendezett kulcsokkal: a Postgres `jsonb` a kulcsok sorrendjét
 * nem őrzi meg, ezért ugyanaz a rich text a mentés előtt és után csak így ad
 * azonos lenyomatot. A hiányzó érték és a `null` ugyanaz.
 */
export function stableJson(value: unknown): string {
  if (value === undefined || value === null) return 'null'
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function lessonRefOf(entry: unknown, fallbackKind: string): LessonRef | null {
  if (typeof entry !== 'object' || entry === null) return null
  const row = entry as {
    title?: unknown
    kind?: unknown
    streamAssetId?: unknown
    content?: unknown
    url?: unknown
  }
  const streamAssetId = textOf(row.streamAssetId).trim()
  const kind = textOf(row.kind).trim()
  return {
    title: textOf(row.title),
    kind: kind.length > 0 ? kind : fallbackKind,
    streamAssetId: streamAssetId.length > 0 ? streamAssetId : null,
    fingerprint: `${stableJson(row.content)}\u0000${textOf(row.url).trim()}`,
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

/**
 * `content`: a szöveg és a link is része az egyezésnek (alapértelmezés);
 * `title`: csak a fajta és a normalizált cím számít.
 */
export type LessonMatch = 'content' | 'title'

function kindTitleKey(lesson: LessonRef, match: LessonMatch): string {
  const base = `${lesson.kind}\u0000${normalizeLessonTitle(lesson.title)}`
  return match === 'content' ? `${base}\u0000${lesson.fingerprint}` : base
}

/**
 * Leckék keresője az „ugyanaz a lecke” szabállyal: a videó azonosítója
 * (Bunny GUID) szerint, ha a leckének van ilyen; különben a fajta, a
 * normalizált cím, a szöveg (rich text, rendezett kulcsokkal) és a link
 * együtt (szöveges és link lecke, vagy még videó nélküli videós sor).
 */
export interface LessonIndex {
  has: (lesson: LessonRef) => boolean
}

export function lessonIndexOf(
  lessons: readonly LessonRef[],
  match: LessonMatch = 'content',
): LessonIndex {
  const streams = new Set<string>()
  const kindTitles = new Set<string>()
  for (const lesson of lessons) {
    if (lesson.streamAssetId !== null) streams.add(lesson.streamAssetId)
    kindTitles.add(kindTitleKey(lesson, match))
  }
  return {
    has: (lesson) =>
      lesson.streamAssetId !== null
        ? streams.has(lesson.streamAssetId)
        : kindTitles.has(kindTitleKey(lesson, match)),
  }
}

/** A `lessons` azon leckéi, amelyek a `container` kurzusban nincsenek meg. */
export function missingLessons(
  lessons: readonly LessonRef[],
  container: readonly LessonRef[],
  match: LessonMatch = 'content',
): LessonRef[] {
  const index = lessonIndexOf(container, match)
  return lessons.filter((lesson) => !index.has(lesson))
}

/** Ennyi hiányzó lecke címét írja ki az üzenet. */
export const MISSING_LESSONS_LISTED = 5

export function missingLessonsMessage(
  containerTitle: string,
  missing: readonly { title: string }[],
): string {
  const listed = missing
    .slice(0, MISSING_LESSONS_LISTED)
    .map((lesson) => `„${lesson.title.trim() || 'cím nélküli lecke'}”`)
    .join(', ')
  const rest = missing.length - MISSING_LESSONS_LISTED
  const tail = rest > 0 ? `, és még ${rest} lecke` : ''
  return `Ezek a leckék nincsenek benne a(z) „${containerTitle}” teljes programban: ${listed}${tail}. Egy témakurzus csak olyan leckét tartalmazhat, amely a teljes programban is megvan. Töröld ezeket a leckéket, vagy előbb vedd fel őket a programba.`
}

function quotedTitles(
  titles: readonly string[],
  limit: number,
  noun: string,
  total = titles.length,
): string {
  const listed = titles
    .slice(0, limit)
    .map((title) => `„${title.trim() || `cím nélküli ${noun}`}”`)
    .join(', ')
  const rest = total - Math.min(limit, titles.length)
  return rest > 0 ? `${listed}, és még ${rest} ${noun}` : listed
}

/**
 * A témakurzus tartalmilag a teljes program: a program minden leckéje megvan
 * benne (akkor is, ha a programban egy lecke két sorban szerepel, és ezért a
 * sorok száma kisebb). Közzétéve a teljes anyag a témakurzus áráért lenne
 * megvehető.
 */
export function topicHasAllLessonsMessage(parentTitle: string): string {
  return `Ebben a témakurzusban a(z) „${parentTitle}” teljes program minden leckéje megvan. Témakurzusként csak a program egy része tehető közzé, különben a teljes anyag a témakurzus áráért lenne megvehető. Törölj legalább egy leckét, vagy vedd ki a teljes programot a „Teljes program, amelynek része” mezőből.`
}

/** A program mentése után egy témakurzusának leckéi közül ezek hiányoznának a programból. */
export function childLessonsWouldGoMissingMessage(
  childTitle: string,
  missing: readonly { title: string }[],
  otherChildren: number,
): string {
  const others =
    otherChildren > 0 ? ` Még ${otherChildren} másik témakurzusnál is hiányozna lecke.` : ''
  return `Így nem menthető: a(z) „${childTitle}” témakurzus ennek a programnak a része, és ezek a leckéi nem lennének meg a programban: ${quotedTitles(
    missing.map((lesson) => lesson.title),
    MISSING_LESSONS_LISTED,
    'lecke',
  )}.${others} Előbb töröld ezeket a leckéket a témakurzusból, vagy hagyd meg őket a programban.`
}

/** Ennyi témakurzus nevét írja ki a törlés-őr üzenete. */
export const CHILD_COURSES_LISTED = 3

/**
 * Teljes program nem tehető lomtárba és nem törölhető, amíg témakurzus a
 * része. A végleges törlés a `parentCourses` kapcsolatot is törli
 * (products_rels ON DELETE CASCADE), a lomtár pedig a program birtokosainak
 * hozzáférését veszi el: mindkét esetben a témakurzus szerkezet nélkül
 * maradna, és a pénztár egy későbbi visszaállítás után már kétszer fizetett
 * vásárlást hagyna maga után.
 */
export function courseHasChildrenMessage(
  childTitles: readonly string[],
  total = childTitles.length,
): string {
  return `Ez a kurzus témakurzusok teljes programja, ezért nem tehető lomtárba és nem törölhető. Előbb ezeknél a témakurzusoknál vedd ki a „Teljes program, amelynek része” mezőből: ${quotedTitles(
    childTitles,
    CHILD_COURSES_LISTED,
    'témakurzus',
    total,
  )}.`
}

/** Duplikálás után a belső azonosító így végződik (Payload alapviselkedés egyedi szövegmezőn). */
const DUPLICATE_SKU_SUFFIX = /-\s*copy\s*$/i

export function hasDuplicateSkuSuffix(sku: unknown): boolean {
  return typeof sku === 'string' && DUPLICATE_SKU_SUFFIX.test(sku.trim())
}

export const DUPLICATE_SKU_PUBLISH_MESSAGE =
  'A belső azonosító még a másolat jelölését viseli („- Copy”). Ez áll a számlán és a Barion fizetőoldalán, ezért közzététel előtt írd át.'
