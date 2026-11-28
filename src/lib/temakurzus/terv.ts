import type { RequiredDataFromCollectionSlug } from 'payload'

import type { Product } from '../../payload-types'
import {
  MAX_COURSE_FAMILY_DEPTH,
  lessonIndexOf,
  lessonRefsOf,
  normalizeLessonTitle,
  type LessonRef,
} from '../course-family'
import { buildCourseSlug } from '../course-url'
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
 * a felső kurzust, számolja ki a szintjét, és keresi meg az ütköző Belső
 * azonosítót vagy webcímet.
 *
 * A leckéket a felső kurzus leckesorának azonosítója (`modules[].lessons[].id`)
 * jelöli ki, mert a szöveges és a link leckének nincs videó-azonosítója. Az
 * adat úgy épül, hogy a „része” szabály (minden lecke megvan a felső
 * kurzusban) szerkezetéből adódóan teljesüljön: csak a felső kurzus leckéi
 * kerülnek bele, változatlanul.
 *
 * A létrehozott kurzus piszkozat és rejtett, ár és vevői szöveg nélkül: az
 * árat és a közzétételt a tulajdonos dönti el, a szövegeket a szerkesztő írja.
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
  if (leckeIdk.length === 0) return 'Válassz legalább egy leckét.'
  if (new Set(leckeIdk).size !== leckeIdk.length) {
    return 'Egy leckét csak egyszer választhatsz ki. Frissítsd az oldalt, és válaszd ki újra a leckéket.'
  }
  const letezo = new Set(szuloLeckeIdk(szulo))
  if (leckeIdk.some((id) => !letezo.has(id))) {
    return 'A kiválasztott leckék egy része már nincs meg a felső kurzusban. Frissítsd az oldalt, és válaszd ki újra a leckéket.'
  }
  return null
}

function hibas(hiba: TemakurzusHiba): TemakurzusTerv {
  return { allapot: 'HIBAS', hiba, leckeSzam: 0, kihagyottMellekletek: [] }
}

/**
 * A témakurzus terve.
 *
 * `szuloSzintje`: hány szintű a felső kurzus lánca a felső kurzussal együtt
 * (1 = a felső kurzus maga nem része másiknak). Az új kurzus egy szinttel
 * lejjebb kerül, ezért legfeljebb `MAX_COURSE_FAMILY_DEPTH - 1` lehet.
 */
export function tervezdTemakurzust(input: {
  szulo: Product
  cim: string
  leckeIdk: string[]
  letezoSkuVagySlug: boolean
  szuloSzintje: number
}): TemakurzusTerv {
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
    return hibas({
      uzenet:
        'A témakurzus a felső kurzusnak csak egy része lehet. Hagyj ki legalább egy leckét, különben a teljes anyag a témakurzus áráért lenne megvehető.',
      mezo: 'leckeIdk',
      tipus: 'ervenytelen',
    })
  }

  if (input.szuloSzintje + 1 > MAX_COURSE_FAMILY_DEPTH) {
    return hibas({
      uzenet:
        'Ez a kurzus már a harmadik szinten van, alá nem készíthető újabb témakurzus. Válassz magasabb szintű kurzust.',
      mezo: 'szuloId',
      tipus: 'ervenytelen',
    })
  }

  const kategoria = relacioId(input.szulo.category)
  if (kategoria === null) {
    return hibas({
      uzenet:
        'A felső kurzusnak nincs kategóriája, ezért a témakurzus nem készíthető el. Előbb állítsd be a felső kurzus kategóriáját.',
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
    coverImage: relacioId(input.szulo.coverImage),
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
 * A felső kurzus kiválasztott leckéinek hozzáadása egy meglévő témakurzushoz.
 *
 * Semmit nem töröl és nem rendez át. A már meglévő leckét (a „része” szabály
 * egyezése szerint: videó azonosító, különben fajta és cím) kihagyja. Az új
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
      if (lessonIndexOf(meglevo).has(ref)) {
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
