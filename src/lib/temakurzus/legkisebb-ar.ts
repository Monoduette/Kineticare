import { formatPriceHuf } from '../format-price'

/**
 * A témakurzus legkisebb ára, amelyet a munkatárs maga beállíthat.
 *
 * Miért: a munkatárs a témakurzus árát beállíthatja és közzéteheti
 * (tulajdonosi döntés, 2026-11-28 19:43). A közzétett ár felénél kisebb árat
 * a tulajdonos erősíti meg, de egy még soha nem közzétett témakurzusnak nincs
 * korábbi ára, és a varázsló a program bármelyik leckéjét átveheti. E nélkül
 * egy munkatársi fiókkal (elütéssel vagy ellopott jelszóval) a teljes program
 * leckéi a tulajdonos tudta nélkül, töredékáron kerülhetnének eladásra
 * (támadói átnézés, 2026-11-28).
 *
 * A küszöb a teljes program (a felsőbb kurzus) közzétett árának 15%-a, felfelé
 * kerekítve; több felsőbb kurzusnál a legdrágábbé. A 79 500 Ft-os programnál
 * ez 11 925 Ft. Ennél kisebb árat csak a tulajdonos állíthat be. Az arányt a
 * tulajdonos döntése szerint lehet módosítani.
 */
export const TEMAKURZUS_LEGKISEBB_AR_ARANY = 0.15

/** A küszöb a felsőbb kurzusok áraiból; ár nélkül `null` (a hívó ilyenkor elutasít). */
export function temakurzusLegkisebbAra(szuloArak: readonly number[]): number | null {
  const ervenyes = szuloArak.filter((ar) => Number.isSafeInteger(ar) && ar > 0)
  if (ervenyes.length === 0 || ervenyes.length !== szuloArak.length) return null
  return Math.ceil(Math.max(...ervenyes) * TEMAKURZUS_LEGKISEBB_AR_ARANY)
}

export function temakurzusLegkisebbArUzenet(kuszob: number): string {
  return `A témakurzus ára legalább ${formatPriceHuf(kuszob)} legyen, ez a teljes program árának 15%-a. Ennél kisebb árat a tulajdonos állíthat be.`
}

export const TEMAKURZUS_SZULO_AR_ISMERETLEN_UZENET =
  'A teljes program ára nem olvasható ki, ezért ennek a témakurzusnak az árát most a tulajdonos állíthatja be.'
