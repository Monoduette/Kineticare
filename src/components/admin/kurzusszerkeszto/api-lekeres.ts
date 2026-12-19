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
 * villog.
 */

export type Lekeres = { tipus: 'betoltes' } | { tipus: 'kesz'; adat: unknown } | { tipus: 'hiba' }

const BETOLTES: Lekeres = { tipus: 'betoltes' }
const tar = new Map<string, Lekeres>()
const futo = new Set<string>()
/** A futás közben kért frissítés: a futó kérés után még egyszer lekér. */
const ujra = new Set<string>()
const figyelok = new Set<() => void>()

function feliratkozas(ertesit: () => void): () => void {
  figyelok.add(ertesit)
  return () => figyelok.delete(ertesit)
}

async function lekeres(url: string, frissites = false): Promise<void> {
  if (futo.has(url)) {
    if (frissites) ujra.add(url)
    return
  }
  futo.add(url)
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
  } finally {
    futo.delete(url)
  }
  tar.set(url, eredmeny)
  figyelok.forEach((ertesit) => ertesit())
  if (ujra.delete(url)) await lekeres(url, true)
}

export function useApiLekeres(url: string | null): { allapot: Lekeres; frissit: () => void } {
  const allapot = useSyncExternalStore(
    feliratkozas,
    () => (url === null ? BETOLTES : (tar.get(url) ?? BETOLTES)),
    () => BETOLTES,
  )
  useEffect(() => {
    if (url !== null) void lekeres(url)
  }, [url])
  const frissit = useCallback(() => {
    if (url !== null) void lekeres(url, true)
  }, [url])
  return { allapot, frissit }
}
