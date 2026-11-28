import type { RequiredDataFromCollectionSlug } from 'payload'

import type { Product } from '../../payload-types'
import {
  isTopicCourse,
  lessonIndexOf,
  lessonRefsOf,
  missingLessons,
  normalizeLessonTitle,
  type LessonRef,
} from '../course-family'
import { buildCourseSlug } from '../course-url'
import { temakurzusAlapszoveg } from './alapszoveg'
import {
  atvettLecke,
  kihagyottMellekletekOf,
  valogatottModulok,
  type KihagyottMelleklet,
  type Lecke,
  type Modul,
} from './modulok'

/**
 * Témakurzus készítése egy meglévő kurzus leckéiből (szerkesztői végpont,
 * src/lib/temakurzus/route.ts).
 *
 * TISZTA FÜGGVÉNYEK: nincs adatbázis, hálózat vagy naplózás. A hívó tölti be
 * a felső kurzust (a teljes programot), és keresi meg az ütköző Belső
 * azonosítót vagy webcímet. Témakurzus csak a teljes program része lehet,
 * egy szinten (tulajdonosi döntés, 2026-11-28).
 *
 * A leckéket a felső kurzus leckesorának azonosítója (`modules[].lessons[].id`)
 * jelöli ki, mert a szöveges és a link leckének nincs videó-azonosítója. Az
 * adat úgy épül, hogy a „része” szabály (minden lecke megvan a felső
 * kurzusban) szerkezetéből adódóan teljesüljön: csak a felső kurzus leckéi
 * kerülnek bele, változatlanul.
 *
 * A létrehozott kurzus piszkozat és rejtett, ár nélkül, a csuklós minta
 * szövegvázával (alapszoveg.ts): a szerkesztő a témára írja át, majd árat ad
 * és közzéteszi (a munkatárs is, tulajdonosi döntés, 2026-11-28).
 */

export const TEMAKURZUS_CIM_MIN = 3
export const TEMAKURZUS_CIM_MAX = 120

export type TemakurzusAdat = RequiredDataFromCollectionSlug<'products'>

export interface TemakurzusHiba {
  uzenet: string
  mezo?: 'cim' | 'leckeIdk' | 'szuloId'
  /** `utkozes`: már van ilyen Belső azonosítójú vagy webcímű kurzus (409). */
  tipus: 'ervenytelen' | 'utkozes'
}

export interface TemakurzusTerv {
  allapot: 'LETREHOZANDO' | 'HIBAS'
  hiba?: TemakurzusHiba
  adat?: TemakurzusAdat
  leckeSzam: number
  kihagyottMellekletek: KihagyottMelleklet[]
}

function relacioId(ertek: unknown): number | null {
  if (typeof ertek === 'number') return ertek
  if (
    typeof ertek === 'object' &&
    ertek !== null &&
    typeof (ertek as { id?: unknown }).id === 'number'
  ) {
    return (ertek as { id: number }).id
  }
  return null
}

/** A cím levágott szélekkel és egy szóközzel a szóközsorozatok helyén. */
export function tisztaCim(cim: string): string {
  return cim.trim().replace(/\s+/gu, ' ')
}

/** A létrehozandó kurzus Belső azonosítója és webcíme a címből. */
export function temakurzusAzonositoi(cim: string): { sku: string; slug: string | null } {
  const sku = tisztaCim(cim)
  return { sku, slug: buildCourseSlug(sku) }
}

/** A felső kurzus leckesorainak azonosítói, a felső kurzus sorrendjében. */
export function szuloLeckeIdk(szulo: Pick<Product, 'modules'>): string[] {
  return (szulo.modules ?? []).flatMap((modul) =>
    (modul.lessons ?? []).flatMap((lecke) =>
      typeof lecke.id === 'string' && lecke.id.length > 0 ? [lecke.id] : [],
    ),
  )
}

/**
 * A kért lecke-azonosítók ellenőrzése a felső kurzushoz: nem üres, nincs
 * ismétlés, és mindegyik a felső kurzus egy leckesora. Hibánál a szerkesztőnek
 * szóló üzenetet adja.
 */
export function leckeIdkHibaja(
  szulo: Pick<Product, 'modules'>,
  leckeIdk: readonly string[],
): string | null {
  if (leckeIdk.length === 0) return 'Jelölj be legalább egy leckét.'
  if (new Set(leckeIdk).size !== leckeIdk.length) {
    return 'Egy leckét csak egyszer választhatsz ki. Frissítsd az oldalt, és válaszd ki újra a leckéket.'
  }
  const letezo = new Set(szuloLeckeIdk(szulo))
  if (leckeIdk.some((id) => !letezo.has(id))) {
    return 'A kiválasztott leckék egy része már nincs meg a teljes programban. Frissítsd az oldalt, és válaszd ki újra a leckéket.'
  }
  return null
}

function hibas(hiba: TemakurzusHiba): TemakurzusTerv {
  return { allapot: 'HIBAS', hiba, leckeSzam: 0, kihagyottMellekletek: [] }
}

/** Vezérlő- és formázókarakter (sortörés, tabulátor, nulla szélességű jel, irányváltó jel). */
const VEZERLO_KARAKTER = /[\p{Cc}\p{Cf}]/u

export const RESZ_LEHET_CSAK =
  'A témakurzus a teljes programnak csak egy része lehet. Hagyj ki legalább egy leckét, különben a teljes anyag a témakurzus áráért lenne megvehető.'

/** A témakurzus terve. A `szulo` a teljes program fő táblás sora. */
export function tervezdTemakurzust(input: {
  szulo: Product
  cim: string
  leckeIdk: string[]
  letezoSkuVagySlug: boolean
}): TemakurzusTerv {
  // A láthatatlan karakter a Belső azonosítóba és a vevői címbe is bekerülne,
  // és két, szemre azonos nevű kurzust adna.
  if (VEZERLO_KARAKTER.test(input.cim)) {
    return hibas({
      uzenet:
        'A cím nem tartalmazhat sortörést, tabulátort vagy más láthatatlan karaktert. Írd be újra a címet.',
      mezo: 'cim',
      tipus: 'ervenytelen',
    })
  }
  const cim = tisztaCim(input.cim)
  if (cim.length < TEMAKURZUS_CIM_MIN || cim.length > TEMAKURZUS_CIM_MAX) {
    return hibas({
      uzenet: `A cím ${TEMAKURZUS_CIM_MIN} és ${TEMAKURZUS_CIM_MAX} karakter közötti legyen.`,
      mezo: 'cim',
      tipus: 'ervenytelen',
    })
  }
  const { sku, slug } = temakurzusAzonositoi(cim)
  if (slug === null) {
    return hibas({
      uzenet: 'A címben legyen legalább egy betű vagy szám, ebből készül a kurzus webcíme.',
      mezo: 'cim',
      tipus: 'ervenytelen',
    })
  }

  const leckeHiba = leckeIdkHibaja(input.szulo, input.leckeIdk)
  if (leckeHiba !== null) {
    return hibas({ uzenet: leckeHiba, mezo: 'leckeIdk', tipus: 'ervenytelen' })
  }
  if (input.leckeIdk.length === szuloLeckeIdk(input.szulo).length) {
    return hibas({ uzenet: RESZ_LEHET_CSAK, mezo: 'leckeIdk', tipus: 'ervenytelen' })
  }

  if (isTopicCourse(input.szulo)) {
    return hibas({
      uzenet:
        'A kiválasztott kurzus maga is témakurzus. Témakurzus csak a teljes program része lehet, ezért teljes programot válassz.',
      mezo: 'szuloId',
      tipus: 'ervenytelen',
    })
  }

  const kategoria = relacioId(input.szulo.category)
  if (kategoria === null) {
    return hibas({
      uzenet:
        'A teljes programnak nincs kategóriája, ezért a témakurzus nem készíthető el. Előbb állítsd be a program kategóriáját.',
      mezo: 'szuloId',
      tipus: 'ervenytelen',
    })
  }

  if (input.letezoSkuVagySlug) {
    return hibas({
      uzenet:
        'Már van ilyen című kurzus (a Belső azonosító vagy a webcím egyezik). Adj a témakurzusnak más címet.',
      mezo: 'cim',
      tipus: 'utkozes',
    })
  }

  const kert = new Set(input.leckeIdk)
  const { modulok, atvett } = valogatottModulok(
    input.szulo.modules,
    (lecke) => typeof lecke.id === 'string' && kert.has(lecke.id),
  )
  // A sorok száma nem elég: ha a programban egy lecke két sorban áll, a
  // kevesebb sor is a program minden leckéjét adhatja.
  if (missingLessons(lessonRefsOf(input.szulo), lessonRefsOf({ modules: modulok })).length === 0) {
    return hibas({ uzenet: RESZ_LEHET_CSAK, mezo: 'leckeIdk', tipus: 'ervenytelen' })
  }
  const adat: TemakurzusAdat = {
    sku,
    displayTitle: cim,
    slug,
    status: 'draft',
    _status: 'draft',
    unlisted: true,
    pageLayout: 'landing',
    parentCourses: [input.szulo.id],
    category: kategoria,
    audience: input.szulo.audience ?? null,
    // A hozzáférés ideje a programé: üresen (null) a témakurzus örök
    // hozzáférést adna egy időkorlátos program mellett is.
    accessDurationDays: input.szulo.accessDurationDays ?? null,
    coverImage: relacioId(input.szulo.coverImage),
    ...temakurzusAlapszoveg(input.szulo),
    modules: modulok,
  }
  return {
    allapot: 'LETREHOZANDO',
    adat,
    leckeSzam: atvett.length,
    kihagyottMellekletek: kihagyottMellekletekOf(atvett),
  }
}

function leckeRef(lecke: Lecke): LessonRef {
  return lessonRefsOf({ modules: [{ lessons: [lecke] }] })[0]
}

/**
 * Elavult másolat: a témakurzus olyan sora, amely szöveggel együtt már nem
 * egyezik a program egyik leckéjével sem (a programban közben javították).
 * Ezeket elég cím szerint felismerni, hogy a javított lecke ne kerüljön be
 * másodszor; a többi sornál a szöveg is számít, így a programban több
 * azonos című, de más szövegű lecke is külön átvehető.
 */
function elavultMasolatok(
  kurzus: Pick<Product, 'modules' | 'videos'>,
  szulo: Pick<Product, 'modules'>,
) {
  const szuloLeckei = lessonIndexOf(lessonRefsOf(szulo))
  return lessonIndexOf(
    lessonRefsOf(kurzus).filter((ref) => !szuloLeckei.has(ref)),
    'title',
  )
}

/**
 * A felső kurzus azon leckesorai (azonosító szerint), amelyeket a
 * `leckekHozzaadasa` „már benne van”-nak venne és kihagyna. A leckeválasztó
 * ezt jelöli bejelölve és letiltva, így ugyanazt látja a szerkesztő, amit a
 * szerver tesz.
 */
export function marBenneLevoSzuloLeckek(
  kurzus: Pick<Product, 'modules' | 'videos'>,
  szulo: Pick<Product, 'modules'>,
): Set<string> {
  const meglevo = lessonIndexOf(lessonRefsOf(kurzus))
  const elavult = elavultMasolatok(kurzus, szulo)
  const benne = new Set<string>()
  for (const modul of szulo.modules ?? []) {
    for (const lecke of modul.lessons ?? []) {
      if (typeof lecke.id !== 'string') continue
      const ref = leckeRef(lecke)
      if (meglevo.has(ref) || elavult.has(ref)) benne.add(lecke.id)
    }
  }
  return benne
}

/**
 * A felső kurzus kiválasztott leckéinek hozzáadása egy meglévő témakurzushoz.
 *
 * Semmit nem töröl és nem rendez át. A már meglévő leckét (a „része” szabály
 * egyezése szerint: videó azonosító, különben fajta, cím, szöveg és link)
 * kihagyja. Az új
 * lecke abba a modulba kerül, amelynek a címe egyezik a felső kurzusbeli
 * moduljáéval; ha nincs ilyen, új modul készül, a felső kurzus sorrendje
 * szerinti helyen (az előtte álló, már meglévő modulok után).
 */
export function leckekHozzaadasa(input: {
  kurzus: Pick<Product, 'modules' | 'videos'>
  szulo: Pick<Product, 'modules'>
  leckeIdk: readonly string[]
}): { modulok: Modul[]; hozzaadva: number; marBenne: number } {
  const modulok: Modul[] = (input.kurzus.modules ?? []).map((modul) => ({
    ...modul,
    lessons: [...(modul.lessons ?? [])],
  }))
  const meglevo = lessonRefsOf(input.kurzus)
  const elavult = elavultMasolatok(input.kurzus, input.szulo)
  const kert = new Set(input.leckeIdk)
  let hozzaadva = 0
  let marBenne = 0
  const szuloModulok = input.szulo.modules ?? []

  const modulHelye = (szuloIndex: number): number => {
    const cim = normalizeLessonTitle(szuloModulok[szuloIndex].title)
    return modulok.findIndex((modul) => normalizeLessonTitle(modul.title) === cim)
  }

  szuloModulok.forEach((szuloModul, szuloIndex) => {
    for (const lecke of szuloModul.lessons ?? []) {
      if (typeof lecke.id !== 'string' || !kert.has(lecke.id)) continue
      const ref = leckeRef(lecke)
      if (lessonIndexOf(meglevo).has(ref) || elavult.has(ref)) {
        marBenne += 1
        continue
      }
      let hely = modulHelye(szuloIndex)
      if (hely === -1) {
        let utana = -1
        for (let elozo = 0; elozo < szuloIndex; elozo += 1) {
          utana = Math.max(utana, modulHelye(elozo))
        }
        hely = utana + 1
        modulok.splice(hely, 0, { title: szuloModul.title, summary: null, lessons: [] })
      }
      modulok[hely].lessons = [...(modulok[hely].lessons ?? []), atvettLecke(lecke)]
      meglevo.push(ref)
      hozzaadva += 1
    }
  })
  return { modulok, hozzaadva, marBenne }
}
