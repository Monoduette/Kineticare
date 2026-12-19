import type { KurzusAllapotKod } from '../../../lib/admin/kurzus-allapot'

/**
 * A Kurzusok lista („C” változat) tiszta logikája: szűrőfülek, csoportok és az
 * alapból kiválasztott sor. Adatbázis és React nélkül, a nézet
 * (KurzuslistaNezet.tsx) a kész sorokat adja be.
 *
 * A szűrőfülek az NN/g táblázatos feladatai közül az elsőt szolgálják („Find
 * record(s) that fit specific criteria”, https://www.nngroup.com/articles/data-tables/),
 * a csoportok a szülő és a gyermek viszonyát mutatják (Apple HIG, Layout:
 * „Group related items”, https://developer.apple.com/design/human-interface-guidelines/layout).
 */

export type KurzusSzuro = 'mind' | 'teendo' | 'elo' | 'piszkozat'

export const SZUROK: ReadonlyArray<{ kod: KurzusSzuro; felirat: string }> = [
  { kod: 'mind', felirat: 'Mind' },
  { kod: 'teendo', felirat: 'Teendő van' },
  { kod: 'elo', felirat: 'Élő' },
  { kod: 'piszkozat', felirat: 'Piszkozat' },
]

/** Melyik állapot melyik fülön látszik (`null`: mind). */
const FUL_ALLAPOTAI: Record<KurzusSzuro, readonly KurzusAllapotKod[] | null> = {
  mind: null,
  teendo: ['hianyzik', 'elesitesre-kesz'],
  elo: ['elo', 'elo-linkkel'],
  piszkozat: ['hianyzik', 'elesitesre-kesz', 'ures'],
}

/** A lista egy sora annyiban, amennyi a csoportosításhoz és a szűréshez kell. */
export interface ListaSorAlap {
  id: number
  kod: KurzusAllapotKod
  /** A „Teljes program, amelynek része” azonosítói, a mező sorrendjében. */
  szulok: readonly number[]
}

export interface ProgramCsoport<T extends ListaSorAlap> {
  /** A teljes program sora (akkor is, ha a szűrő őt magát elrejti). */
  program: T
  /** A látható sorok: elöl a program (ha látszik), utána a témakurzusai. */
  sorok: T[]
}

export interface Csoportok<T extends ListaSorAlap> {
  programok: ProgramCsoport<T>[]
  kulonallok: T[]
  uresek: T[]
  /** A megjelenés sorrendje: programok, különálló kurzusok, üres piszkozatok. */
  sorrend: T[]
}

/** Ismeretlen vagy hiányzó érték: „Mind” (a link sosem vezet üres nézetbe). */
export function szuroParameter(ertek: unknown): KurzusSzuro {
  return SZUROK.find((szuro) => szuro.kod === ertek)?.kod ?? 'mind'
}

/** A panel bezárt állapota a címben (üres érték helyett, mert a Payload a `?x=`-et törli). */
export const PANEL_ZARVA = 'nincs'

/**
 * A `?kurzus=` értéke: pozitív egész azonosító, a bezárt panel jele, vagy
 * `null` (nincs megadva vagy értelmezhetetlen: alapválasztás).
 */
export function kurzusParameter(ertek: unknown): number | typeof PANEL_ZARVA | null {
  if (ertek === PANEL_ZARVA) return PANEL_ZARVA
  if (typeof ertek !== 'string' || !/^[1-9]\d{0,9}$/.test(ertek)) return null
  const id = Number(ertek)
  return Number.isSafeInteger(id) ? id : null
}

/**
 * A `?where[slug][equals]=<webcím>` mélylink webcíme, akár a Payload már
 * objektummá bontotta (`where.slug.equals`), akár nyers kulcsként érkezik.
 * Csak kisbetűs, kötőjeles webcím fogadható el; minden más `null`.
 */
export function webcimParameter(parameterek: unknown): string | null {
  if (typeof parameterek !== 'object' || parameterek === null) return null
  const p = parameterek as Record<string, unknown>
  const where = p.where as { slug?: { equals?: unknown } } | undefined
  const ertek = where?.slug?.equals ?? p['where[slug][equals]']
  return typeof ertek === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ertek) ? ertek : null
}

export function szurtSorok<T extends ListaSorAlap>(sorok: readonly T[], szuro: KurzusSzuro): T[] {
  const engedett = FUL_ALLAPOTAI[szuro]
  return engedett === null ? [...sorok] : sorok.filter((sor) => engedett.includes(sor.kod))
}

export function darabszamok(sorok: readonly ListaSorAlap[]): Record<KurzusSzuro, number> {
  return {
    mind: sorok.length,
    teendo: szurtSorok(sorok, 'teendo').length,
    elo: szurtSorok(sorok, 'elo').length,
    piszkozat: szurtSorok(sorok, 'piszkozat').length,
  }
}

/**
 * Teljes program az a kurzus, amelyre egy másik kurzus a „Teljes program,
 * amelynek része” mezőben hivatkozik. A témakurzus az első olyan programja alá
 * kerül, amely a listában szerepel; ha egyik sincs benne, különálló kurzus.
 * Az üres piszkozatok külön, a lista végére kerülnek. A sorrend a bemeneté.
 */
export function csoportositas<T extends ListaSorAlap>(
  osszes: readonly T[],
  lathato: readonly T[],
): Csoportok<T> {
  const szerint = new Map(osszes.map((sor) => [sor.id, sor]))
  const programja = (sor: T): number | null => sor.szulok.find((id) => szerint.has(id)) ?? null
  const programIdk = new Set(osszes.map(programja).filter((id): id is number => id !== null))

  const uresek = lathato.filter((sor) => sor.kod === 'ures')
  const tobbi = lathato.filter((sor) => sor.kod !== 'ures')
  const programok: ProgramCsoport<T>[] = []
  for (const program of osszes) {
    if (!programIdk.has(program.id)) continue
    const sorok = tobbi.filter((sor) => sor.id === program.id || programja(sor) === program.id)
    if (sorok.length > 0) programok.push({ program, sorok })
  }
  const kulonallok = tobbi.filter((sor) => !programIdk.has(sor.id) && programja(sor) === null)
  return {
    programok,
    kulonallok,
    uresek,
    sorrend: [...programok.flatMap((csoport) => csoport.sorok), ...kulonallok, ...uresek],
  }
}

/**
 * A panel kurzusa. Megadott és látható azonosító: az. Bezárt panel: nincs.
 * Egyébként az első „Élesítésre kész”, ennek híján az első „Hiányzik”, ennek
 * híján az első sor, a megjelenés sorrendjében.
 */
export function kivalasztottSor<T extends ListaSorAlap>(
  sorrend: readonly T[],
  kert: number | typeof PANEL_ZARVA | null,
): T | null {
  if (kert === PANEL_ZARVA) return null
  const megadott = kert === null ? undefined : sorrend.find((sor) => sor.id === kert)
  return (
    megadott ??
    sorrend.find((sor) => sor.kod === 'elesitesre-kesz') ??
    sorrend.find((sor) => sor.kod === 'hianyzik') ??
    sorrend[0] ??
    null
  )
}
