'use client'

import { useCallback, useEffect, useSyncExternalStore } from 'react'

/**
 * Egy Payload REST GET válasza a bejelentkezett felhasználó sütijével, közös
 * tárban: a lap teteje és az oldalsáv ugyanazt az egy kérést látja, és egy
 * közzététel után egyszerre frissül. Új végpont nincs, a kérés a Payload
 * saját REST-jén, a felhasználó jogosultságával fut (a szerver dönt).
 *
 * Minden csatoláskor újra lekér (más lapon közben változhatott), de egy már
 * futó kérést nem indít el kétszer: a közben kért frissítés a futó kérés után
 * fut le. Frissítés közben a korábbi válasz marad a helyén, így a felület nem
 * villog. A frissítés ígérete a friss választ adja: a közzététel ebből dönti
 * el, sikerült-e, ha a Payload `submit` nem ad választ.
 */

export type Lekeres = { tipus: 'betoltes' } | { tipus: 'kesz'; adat: unknown } | { tipus: 'hiba' }

const BETOLTES: Lekeres = { tipus: 'betoltes' }
const tar = new Map<string, Lekeres>()
const futo = new Map<string, Promise<Lekeres>>()
const figyelok = new Set<() => void>()

function feliratkozas(ertesit: () => void): () => void {
  figyelok.add(ertesit)
  return () => figyelok.delete(ertesit)
}

async function letolt(url: string): Promise<Lekeres> {
  let eredmeny: Lekeres
  try {
    const valasz = await fetch(url, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    eredmeny = valasz.ok
      ? { tipus: 'kesz', adat: await valasz.json() }
      : valasz.status === 404
        ? { tipus: 'kesz', adat: null }
        : { tipus: 'hiba' }
  } catch {
    eredmeny = { tipus: 'hiba' }
  }
  tar.set(url, eredmeny)
  figyelok.forEach((ertesit) => ertesit())
  return eredmeny
}

/**
 * A válasz ígérete. Frissítésnél (`frissites`) a futó kérés után még egyszer
 * lekér, mert a futó kérés a változás előtti állapotot láthatta.
 */
function lekeres(url: string, frissites = false): Promise<Lekeres> {
  const fut = futo.get(url)
  if (fut !== undefined) return frissites ? fut.then(() => lekeres(url, true)) : fut
  const uj = letolt(url).finally(() => futo.delete(url))
  futo.set(url, uj)
  return uj
}

export function useApiLekeres(url: string | null): {
  allapot: Lekeres
  /** Újra lekér; az ígéret a friss választ adja (null URL-nél a betöltést). */
  frissit: () => Promise<Lekeres>
} {
  const allapot = useSyncExternalStore(
    feliratkozas,
    () => (url === null ? BETOLTES : (tar.get(url) ?? BETOLTES)),
    () => BETOLTES,
  )
  useEffect(() => {
    if (url !== null) void lekeres(url)
  }, [url])
  const frissit = useCallback(
    () => (url === null ? Promise.resolve(BETOLTES) : lekeres(url, true)),
    [url],
  )
  return { allapot, frissit }
}
