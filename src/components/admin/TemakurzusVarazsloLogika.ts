import { OTTHONI_COURSE_SKU } from '../../lib/curriculum/bunny-keszlet'
import { osszesLecke, szuloKurzusDokbol, type SzuloKurzus } from './LeckeValasztoLogika'

/**
 * Az „Új témakurzus” varázsló tiszta logikája: a szülőjelöltek sorrendje, a
 * beküldés előtti ellenőrzés, a végpont válaszának olvasása és a sikerüzenet
 * átadása a piszkozat szerkesztőjének. A szövegek a UX-követelmények 3.1.4
 * táblájából valók, betűre (/mnt/project-files/temakurzus/ux-kovetelmenyek.md).
 */

/** A végpont (src/app/(frontend)/api/admin/temakurzus) címei. */
export const TEMAKURZUS_VEGPONT = '/api/admin/temakurzus'
export const leckekVegpont = (id: number): string => `${TEMAKURZUS_VEGPONT}/${id}/leckek`

export const KERES_IDOKORLAT_MS = 20_000

export const CIM_MIN = 3
export const CIM_MAX = 120

export const VARAZSLO_CIM = 'Új témakurzus'
export const NINCS_JOGOSULTSAG = 'Témakurzust csak munkatárs vagy tulajdonos készíthet.'
export const LISTA_HIBA = 'A leckék listája most nem tölthető be. Frissítsd az oldalt.'
export const CIM_HIANYZIK = 'Írd be a témakurzus címét.'
export const CIM_ROVID = `A cím legyen legalább ${CIM_MIN} karakter.`
export const CIM_HOSSZU = `A cím legfeljebb ${CIM_MAX} karakter lehet.`
export const LECKE_HIANYZIK = 'Jelölj be legalább egy leckét.'
export const SZERVER_HIBA =
  'A témakurzus most nem jött létre. A kiválasztásod megmaradt, próbáld újra.'
export const HALOZATI_HIBA =
  'Nem sikerült elérni a szervert. A kiválasztásod megmaradt, ellenőrizd a kapcsolatot, és próbáld újra.'
export const SIKER_CIM = 'Elkészült a témakurzus piszkozata.'
export const SIKER_TEENDO =
  'A szövegek a csuklós minta felépítésében, általános mondatokkal előre ki vannak töltve. Írd át őket a témára (Rövid leírás az Alapadatok fülön, a többi a Kurzusoldal fülön), majd az Ár és hozzáférés fülön add meg az árat, és tedd közzé.'
export const MENTES_ELOTT = 'Előbb mentsd el a változtatásokat.'

/** „Mind a 23 leckét bejelölted…” (a topicCoversProgram tiltott állapota). */
export function mindKijelolveUzenet(osszes: number): string {
  return `Mind a ${osszes} leckét bejelölted. Témakurzusba a kurzusnak csak egy része kerülhet, vegyél ki legalább egy leckét.`
}

/**
 * A leckeválasztó (Tananyag fül) mondata: ott a már bent lévő leckék is
 * számítanak, ezért nem a bejelöltek számáról szól, hanem az eredményről.
 */
export function mindBekerulneUzenet(osszes: number): string {
  return `Ezzel a kurzus mind a ${osszes} leckéje a témakurzusba kerülne. Legalább egyet hagyj ki.`
}

/** Az üres szülő mondata (UX 3.1.4: a gomb helyett mondat és visszaút). */
export const URES_SZULO =
  'Ebből a kurzusból nem készíthető témakurzus: a témakurzus a leckéinek csak egy része lehet, ehhez legalább két lecke kell. Előbb a Tananyag fülön vegyél fel leckéket.'
export const NINCS_JELOLT =
  'Még egyik kurzusnak sincs legalább két leckéje, ezért témakurzus sem készíthető. Előbb egy kurzus Tananyag fülén vegyél fel leckéket.'

/**
 * Ennyi lecke kell egy kurzusban, hogy témakurzus készülhessen belőle: legalább
 * egyet ki kell jelölni, és legalább egyet ki kell hagyni (terv.ts
 * `RESZ_LEHET_CSAK`), különben minden választás elbukna.
 */
export const SZULO_MIN_LECKE = 2

export interface UresKurzus {
  id: number
  cim: string
}

export interface SzuloJeloltek {
  jeloltek: SzuloKurzus[]
  uresek: UresKurzus[]
}

/**
 * A szülőnek választható kurzusok: minden kurzus, amelynek van leckéje.
 * Sorrend: a teljes program elöl (a leggyakoribb kiinduló kurzus), utána a
 * többi nem témakurzus, végül a témakurzusok, mindkét csoport magyar
 * ábécérendben. A kettőnél kevesebb leckés kurzusok külön listába kerülnek,
 * hogy a `?szulo=` egy ilyen kurzusra a magyarázó mondatot kaphassa.
 */
/**
 * Felsőbb kurzus csak olyan kurzus lehet, amelynek magának nincs felsőbb
 * kurzusa (tulajdonosi döntés, 2026-11-28: egy szint, a témakurzus csak a
 * teljes program része lehet). A létrehozó végpont a témakurzust szülőként
 * `mezo: 'szuloId'` 400-zal utasítja el, ezért a lista eleve nem kínálja.
 * Sorrend: a teljes program elöl, utána a többi önálló kurzus ábécérendben.
 */
export function szuloJeloltek(docs: readonly unknown[]): SzuloJeloltek {
  const jeloltek: { kurzus: SzuloKurzus; program: boolean }[] = []
  const uresek: UresKurzus[] = []
  for (const doc of docs) {
    const kurzus = szuloKurzusDokbol(doc)
    if (kurzus === null || kurzus.temakurzus) continue
    if (osszesLecke(kurzus.modulok).length < SZULO_MIN_LECKE) {
      uresek.push({ id: kurzus.id, cim: kurzus.cim })
      continue
    }
    const sku = (doc as Record<string, unknown>).sku
    jeloltek.push({ kurzus, program: sku === OTTHONI_COURSE_SKU })
  }
  const rang = (j: { program: boolean }) => (j.program ? 0 : 1)
  jeloltek.sort((a, b) => rang(a) - rang(b) || a.kurzus.cim.localeCompare(b.kurzus.cim, 'hu'))
  return { jeloltek: jeloltek.map((j) => j.kurzus), uresek }
}

/** A `?szulo=` lekérdezési paraméter számként; minden más alak `null`. */
export function szuloParameter(value: unknown): number | null {
  const nyers = Array.isArray(value) ? value[0] : value
  if (typeof nyers !== 'string' || !/^[1-9]\d{0,9}$/.test(nyers)) return null
  return Number(nyers)
}

/** Az előre kiválasztott szülő: a kért, ha jelölt; különben az első (a program). */
export function alapSzulo(jeloltek: readonly SzuloKurzus[], kert: number | null): number | null {
  if (kert !== null && jeloltek.some((kurzus) => kurzus.id === kert)) return kert
  return jeloltek[0]?.id ?? null
}

export type VarazsloMezo = 'cim' | 'leckeIdk' | 'szuloId'

export interface MezoHiba {
  mezo: VarazsloMezo
  uzenet: string
}

/**
 * Beküldés előtti ellenőrzés, helyzetre szabott üzenettel (üres ≠ rövid ≠
 * hosszú; docs/ui-sztenderdek.md 2.7). A szerver ugyanezt újra ellenőrzi.
 */
export function cimHibaja(cim: string): string | null {
  const hossz = cim.trim().length
  if (hossz === 0) return CIM_HIANYZIK
  if (hossz < CIM_MIN) return CIM_ROVID
  return hossz > CIM_MAX ? CIM_HOSSZU : null
}

export function varazsloEllenorzes(cim: string, kijelolt: number, osszes: number): MezoHiba[] {
  const hibak: MezoHiba[] = []
  const cimHiba = cimHibaja(cim)
  if (cimHiba !== null) hibak.push({ mezo: 'cim', uzenet: cimHiba })
  if (kijelolt === 0) hibak.push({ mezo: 'leckeIdk', uzenet: LECKE_HIANYZIK })
  else if (osszes > 0 && kijelolt >= osszes) {
    hibak.push({ mezo: 'leckeIdk', uzenet: mindKijelolveUzenet(osszes) })
  }
  return hibak
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A végpont hibatörzse: `{ hiba, mezo? }`. */
export function hibaTorzs(body: unknown): { hiba: string | null; mezo: VarazsloMezo | null } {
  if (!isRecord(body)) return { hiba: null, mezo: null }
  const hiba = typeof body.hiba === 'string' && body.hiba.trim().length > 0 ? body.hiba : null
  const mezo =
    body.mezo === 'cim' || body.mezo === 'leckeIdk' || body.mezo === 'szuloId' ? body.mezo : null
  return { hiba, mezo }
}

export interface KihagyottMelleklet {
  lecke: string
  db: number
}

export interface LetrehozasEredmeny {
  id: number
  adminUrl: string
  leckeSzam: number
  kihagyottMellekletek: KihagyottMelleklet[]
}

/**
 * A 201-es válasz. Az `adminUrl` csak saját, gyökér-relatív cím lehet
 * (nyitott átirányítás ellen); más alaknál a dokumentum szerkesztőjének
 * szokásos címe áll a helyén.
 */
export function letrehozasEredmeny(body: unknown, adminRoute: string): LetrehozasEredmeny | null {
  if (!isRecord(body) || typeof body.id !== 'number' || !Number.isSafeInteger(body.id)) return null
  const tartalek = `${adminRoute.replace(/\/+$/, '')}/collections/products/${body.id}`
  const url = body.adminUrl
  const adminUrl =
    typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : tartalek
  const kihagyott = Array.isArray(body.kihagyottMellekletek) ? body.kihagyottMellekletek : []
  return {
    id: body.id,
    adminUrl,
    leckeSzam: typeof body.leckeSzam === 'number' ? body.leckeSzam : 0,
    kihagyottMellekletek: kihagyott
      .filter(isRecord)
      .filter((sor) => typeof sor.lecke === 'string' && typeof sor.db === 'number' && sor.db > 0)
      .map((sor) => ({ lecke: String(sor.lecke), db: Number(sor.db) })),
  }
}

/** A sikerüzenet a varázslótól a piszkozat szerkesztőjéig (sessionStorage). */
export const sikerKulcs = (id: number): string => `kc-temakurzus-letrehozva:${id}`

export interface SikerAdat {
  leckeSzam: number
  kihagyottMellekletek: KihagyottMelleklet[]
}

export function sikerAdatOlvasasa(nyers: string | null): SikerAdat | null {
  if (nyers === null) return null
  try {
    const adat: unknown = JSON.parse(nyers)
    if (!isRecord(adat) || typeof adat.leckeSzam !== 'number') return null
    const lista = Array.isArray(adat.kihagyottMellekletek) ? adat.kihagyottMellekletek : []
    return {
      leckeSzam: adat.leckeSzam,
      kihagyottMellekletek: lista
        .filter(isRecord)
        .filter((sor) => typeof sor.lecke === 'string' && typeof sor.db === 'number')
        .map((sor) => ({ lecke: String(sor.lecke), db: Number(sor.db) })),
    }
  } catch {
    return null
  }
}
