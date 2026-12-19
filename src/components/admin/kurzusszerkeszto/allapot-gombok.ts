import type { KurzusAllapotKod } from '../../../lib/admin/kurzus-allapot'

/**
 * Az Állapot doboz gombjai, tiszta függvényben: melyik az elsődleges, melyik
 * a másodlagos, és ha le van tiltva, miért (a letiltott gomb mellett mindig
 * ott a szöveges ok: GOV.UK, Button, https://design-system.service.gov.uk/components/button/;
 * Carbon, Disabled states, https://carbondesignsystem.com/patterns/disabled-states/).
 *
 * - Betöltés alatt nincs gomb: amíg a közzétett sor nem ismert, nem tudni,
 *   élesítés kell-e vagy közzététel.
 * - Hibánál sincs közzétevő gomb, csak az „Újrapróbálom”: a közzétett sor
 *   ismerete nélkül egy közzététel a piszkozatban hagyott „Megjelenés a
 *   weboldalon” értéket is élesbe vihetné.
 * - Élő kurzuson a „Módosítások közzététele” csak közzé nem tett módosítás
 *   mellett áll; archiváltnál is, és a `status` mezőt nem írja át. Archivált
 *   kurzusnál az élesítés másodlagos út, ha a felhasználó állíthatja.
 * - Nem élő kurzuson az „Élesítem a boltban” az elsődleges.
 *
 * A jogokat a szerver dönti el (field access); a bemenet a Payload
 * docPermissions-éből jön, a felület csak tükrözi.
 */

export const TULAJDONOS_ELESITI = 'Ezt a kurzust a tulajdonos élesíti.'
export const TULAJDONOS_TESZI_KOZZE = 'Ezt a kurzust a tulajdonos teszi közzé.'

export type GombFajta = 'elesit' | 'kozzetesz' | 'ujraprobal'

export interface AllapotGomb {
  fajta: GombFajta
  /** A letiltás szöveges oka; null, ha a gomb használható. */
  tiltva: string | null
}

export interface AllapotGombok {
  elsodleges: AllapotGomb | null
  masodlagos: AllapotGomb | null
}

export interface AllapotGombBemenet {
  /** A közzétett sor betöltése. */
  betoltes: 'betoltes' | 'hiba' | 'kesz'
  /** A közzétett sorból számolt állapot (kurzusAllapot), betöltés után. */
  kod: KurzusAllapotKod | null
  /** Van-e közzé nem tett módosítás (az űrlapon vagy mentett piszkozatban). */
  vanModositas: boolean
  /** A Payload hasPublishPermission-je: közzéteheti-e a változatot. */
  kozzeteheti: boolean
  /** Írhatja-e a „Megjelenés a weboldalon” (`status`) mezőt. */
  statusIrhato: boolean
  /** A nyitott teendők száma. */
  nyitott: number
  /**
   * Az első nyitott teendő, amelyet a szerver közzétételkor is kikényszerít:
   * ilyenkor élő kurzus módosításai sem tehetők közzé.
   */
  szerverTeendo: { label: string } | null
}

export function allapotGombok(be: AllapotGombBemenet): AllapotGombok {
  if (be.betoltes === 'betoltes') return { elsodleges: null, masodlagos: null }
  if (be.betoltes === 'hiba') {
    return { elsodleges: { fajta: 'ujraprobal', tiltva: null }, masodlagos: null }
  }
  const elesites: AllapotGomb = {
    fajta: 'elesit',
    tiltva:
      !be.statusIrhato || !be.kozzeteheti
        ? TULAJDONOS_ELESITI
        : be.nyitott > 0
          ? `Előbb a teendők: még ${be.nyitott} nyitott.`
          : null,
  }
  const kozzetetel: AllapotGomb | null = be.vanModositas
    ? {
        fajta: 'kozzetesz',
        tiltva: !be.kozzeteheti
          ? TULAJDONOS_TESZI_KOZZE
          : be.szerverTeendo !== null
            ? `Előbb ez a teendő: ${be.szerverTeendo.label.toLocaleLowerCase('hu')}.`
            : null,
      }
    : null
  if (be.kod === 'elo' || be.kod === 'elo-linkkel') {
    return { elsodleges: kozzetetel, masodlagos: null }
  }
  if (be.kod === 'archivalt') {
    return {
      elsodleges: kozzetetel,
      masodlagos: elesites.tiltva === TULAJDONOS_ELESITI ? null : elesites,
    }
  }
  return { elsodleges: elesites, masodlagos: null }
}
