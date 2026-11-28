import type { Product } from '../../payload-types'

/**
 * A varázslóval készült témakurzus előre kitöltött szövegváza (tulajdonosi
 * kérés, 2026-11-28: a testrész-kurzusok a csuklós minta mintájára készüljenek).
 *
 * A váz a csuklós minta (src/lib/temakurzus-minta.ts) felépítését követi:
 * rövid és részletes leírás, „Kinek való”, „Nem javasoljuk, ha…”, garancia és
 * gyakori kérdések. Csak olyan mondat kerül bele, amely bármelyik
 * témakurzusra igaz, és a teljes program már jóváhagyott mondataiból áll: új
 * egészségügyi állítás és ár nincs benne. Ami témánként más (mit tanul a
 * vevő, kinek való elsősorban), azt a szerkesztő írja hozzá, és amíg a rövid
 * vagy a részletes leírás változatlanul a váz, a Kurzus áttekintése doboz
 * „Szövegek” sora nem kész (`alapszovegMaradt`).
 *
 * A hozzáférési kérdés válasza a program hozzáférési idejéből készül, mert a
 * témakurzus azt örökli (terv.ts). A „beszámít-e az ára” kérdés a
 * tulajdonosi árdöntést mondja ki (2026-11-26: a teljes program ára fix).
 *
 * TISZTA FÜGGVÉNYEK, a kliensoldali áttekintő doboz is használja, ezért a
 * modul nem húz be adat- vagy szervermodult.
 */

/** A program „Nem javasoljuk, ha…” listája, változatlan tartalommal. */
export const PROGRAM_NEM_JAVASOLT: readonly string[] = [
  'a kezed érintő traumás (pl. törés) sérülésed volt, és az orvos még nem enged mindent csinálni,',
  'már jelentkezett érzéskiesés, vagy régebb óta tart, észlelhető, jelentős gyengülés a szorítóerőben, esetleg látható izomtömeg-vesztés a tenyéren,',
  'már műtétre vársz, esetleg onkológiai kezelés alatt állsz, vagy folyamatban lévő orvosi kezelésben részesülsz, ilyenkor mindenképp kérdezd meg előbb a kezelőorvosod,',
  'nem szeretnéd megérteni a kézproblémáid miértjét,',
  'csak az olyan passzív kezelésektől (masszázs, manuálterápia) várod a megoldást, amiket „rajtad végeznek”, de otthon nem akarod végezni a gyakorlatokat,',
  'nincs napi 5 perced magadra.',
]

export const GARANCIA_CIM = '30 napos kipróbálási garancia'
/** A program garancia-szövege a program ár-mondata nélkül. */
export const GARANCIA_SZOVEG =
  'Próbáld ki a kurzust 30 napig, és tapasztald meg, milyen változást hoz a kezed állapotában! Ha úgy érzed, hogy nem segített, csak írj egy e-mailt, és kérdés nélkül visszafizetjük a kurzus árát. (A kurzus nem helyettesíti a szakorvosi kontrollt.)'

/** A csuklós minta „Kinek való” sorai közül azok, amelyek bármelyik témára igazak. */
export const ALTALANOS_KINEK_VALO: readonly string[] = [
  'szeretnél aktívan tenni a gyógyulásodért, és nem csak a fájdalomcsillapításra hagyatkozni,',
  'olyan megoldást akarsz, ami biztonságos, szakmailag megalapozott, mégis otthon is végezhető.',
]

/** A váz rövid leírásának állandó vége; a program neve áll előtte. */
export const ALAP_ROVID_LEIRAS_VEGE =
  ' válogatott része: könnyen követhető, otthon is biztonságosan alkalmazható gyakorlatok gyógytornászoktól, a saját tempódban.'

const ALAP_BEKEZDES_VEGEK = [
  ' válogatott leckéit tartalmazza, ugyanazokkal a videókkal.',
  ' minden témát tartalmaz.',
] as const

type AlapszovegMezo =
  | 'shortDescription'
  | 'longDescription'
  | 'fitFor'
  | 'notFitFor'
  | 'guaranteeTitle'
  | 'guaranteeText'
  | 'faq'

type Alapszoveg = { [Mezo in AlapszovegMezo]-?: NonNullable<Product[Mezo]> }

/** A határozott névelő a következő szó hangja szerint („az Otthoni…”, „a Kéz…”). */
function nevelo(szo: string, nagybetu: boolean): string {
  const az = /^[aáeéiíoóöőuúüű]/iu.test(szo.trim())
  const alak = az ? 'az' : 'a'
  return nagybetu ? alak.charAt(0).toUpperCase() + alak.slice(1) : alak
}

function bekezdes(szoveg: string) {
  return {
    type: 'paragraph',
    version: 1,
    direction: 'ltr' as const,
    format: '' as const,
    indent: 0,
    textFormat: 0,
    children: [
      { type: 'text', version: 1, text: szoveg, format: 0, style: '', mode: 'normal', detail: 0 },
    ],
  }
}

function programNeve(program: Pick<Product, 'displayTitle' | 'sku'>): string {
  const cim = [program.displayTitle, program.sku].find(
    (ertek): ertek is string => typeof ertek === 'string' && ertek.trim().length > 0,
  )
  return (cim ?? 'teljes program').trim()
}

function hozzaferesValasz(napok: number | null | undefined): string {
  if (typeof napok === 'number' && Number.isSafeInteger(napok) && napok > 0) {
    return `A vásárlástól számított ${napok} napig. Ezalatt bejelentkezés után a Kurzusaim oldalon bármikor visszanézheted a leckéket.`
  }
  return 'A hozzáférés nem jár le. Bejelentkezés után a Kurzusaim oldalon bármikor visszanézheted a leckéket.'
}

/** A témakurzus szövegváza a teljes program adataiból. */
export function temakurzusAlapszoveg(
  program: Pick<Product, 'displayTitle' | 'sku' | 'accessDurationDays'>,
): Alapszoveg {
  const nev = programNeve(program)
  const Az = nevelo(nev, true)
  const az = nevelo(nev, false)
  return {
    shortDescription: `${Az} ${nev}${ALAP_ROVID_LEIRAS_VEGE}`,
    longDescription: {
      root: {
        type: 'root',
        version: 1,
        direction: 'ltr',
        format: '',
        indent: 0,
        children: [
          bekezdes(`Ez a témakurzus ${az} ${nev}${ALAP_BEKEZDES_VEGEK[0]}`),
          bekezdes(`Ha a kezed más részén is fáj, ${az} ${nev}${ALAP_BEKEZDES_VEGEK[1]}`),
        ],
      },
    },
    fitFor: ALTALANOS_KINEK_VALO.map((text) => ({ text })),
    notFitFor: PROGRAM_NEM_JAVASOLT.map((text) => ({ text })),
    guaranteeTitle: GARANCIA_CIM,
    guaranteeText: GARANCIA_SZOVEG,
    faq: [
      {
        question: 'Miben különbözik a teljes programtól?',
        answer: `A témakurzus ${az} ${nev} egy témára válogatott része, ugyanazokkal a videókkal. A teljes program minden témát tartalmaz.`,
      },
      {
        question: 'Beszámít az ára, ha később a teljes programot is megveszem?',
        answer:
          'Nem, a teljes program ára ettől független. Ha a kezed több részén is fáj, érdemes rögtön a teljes programmal kezdeni, mert az minden témát tartalmaz.',
      },
      {
        question: 'Mennyi ideig férek hozzá a videókhoz?',
        answer: hozzaferesValasz(program.accessDurationDays),
      },
      {
        question: 'Mi van, ha nem válik be?',
        answer:
          '30 napos kipróbálási garanciát adunk. Ha úgy érzed, nem segített, egy e-mailben kérheted a kurzus árának visszafizetését.',
      },
    ],
  }
}

function bekezdesek(ertek: unknown): string[] {
  if (typeof ertek !== 'object' || ertek === null) return []
  const root = (ertek as { root?: { children?: unknown } }).root
  if (root === undefined || !Array.isArray(root.children)) return []
  const szoveg = (csomopont: unknown): string => {
    if (typeof csomopont !== 'object' || csomopont === null) return ''
    const elem = csomopont as { text?: unknown; children?: unknown }
    if (typeof elem.text === 'string') return elem.text
    return Array.isArray(elem.children) ? elem.children.map(szoveg).join('') : ''
  }
  return root.children.map(szoveg).filter((sor) => sor.trim().length > 0)
}

/**
 * A váz mely leírásai állnak még változatlanul: a rövid leírás, ha a váz
 * mondata, és a részletes leírás, ha minden bekezdése a váz bekezdése.
 */
export function alapszovegMaradt(
  product: Pick<Partial<Product>, 'shortDescription' | 'longDescription'>,
): ('rövid leírás' | 'részletes leírás')[] {
  const maradt: ('rövid leírás' | 'részletes leírás')[] = []
  if (
    typeof product.shortDescription === 'string' &&
    product.shortDescription.trim().endsWith(ALAP_ROVID_LEIRAS_VEGE.trim())
  ) {
    maradt.push('rövid leírás')
  }
  const sorok = bekezdesek(product.longDescription)
  if (
    sorok.length > 0 &&
    sorok.every((sor) => ALAP_BEKEZDES_VEGEK.some((vege) => sor.trim().endsWith(vege.trim())))
  ) {
    maradt.push('részletes leírás')
  }
  return maradt
}
