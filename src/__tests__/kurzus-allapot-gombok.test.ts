import { describe, expect, it } from 'vitest'

import {
  allapotGombok,
  TULAJDONOS_ELESITI,
  TULAJDONOS_TESZI_KOZZE,
  type AllapotGombBemenet,
  type AllapotGombok,
} from '../components/admin/kurzusszerkeszto/allapot-gombok'

/**
 * Az Állapot doboz gombjai (2026-12-19-i javítási kör): hibánál nincs
 * közzétevő gomb, archivált kurzuson a módosítások a `status` átírása nélkül
 * tehetők közzé, és a letiltott gomb mindig megmondja, miért.
 */
const alap: AllapotGombBemenet = {
  betoltes: 'kesz',
  kod: 'elesitesre-kesz',
  vanModositas: false,
  kozzeteheti: true,
  statusIrhato: true,
  nyitott: 0,
  szerverTeendo: null,
}

const elesit = (tiltva: string | null = null) => ({ fajta: 'elesit' as const, tiltva })
const kozzetesz = (tiltva: string | null = null) => ({ fajta: 'kozzetesz' as const, tiltva })

describe('allapotGombok', () => {
  it.each<[string, Partial<AllapotGombBemenet>, AllapotGombok]>([
    ['betöltés alatt nincs gomb', { betoltes: 'betoltes' }, { elsodleges: null, masodlagos: null }],
    [
      'hibánál csak az Újrapróbálom, akkor is, ha közzé tehetne',
      { betoltes: 'hiba', kod: null, vanModositas: true },
      { elsodleges: { fajta: 'ujraprobal', tiltva: null }, masodlagos: null },
    ],
    ['élesítésre kész: élesítés', {}, { elsodleges: elesit(), masodlagos: null }],
    [
      'nyitott teendőnél az élesítés tiltva, az ok a teendők száma',
      { kod: 'hianyzik', nyitott: 2 },
      { elsodleges: elesit('Előbb a teendők: még 2 nyitott.'), masodlagos: null },
    ],
    [
      'aki a megjelenést nem írhatja, annak a tulajdonos élesít',
      { statusIrhato: false },
      { elsodleges: elesit(TULAJDONOS_ELESITI), masodlagos: null },
    ],
    [
      'élő kurzus módosítás nélkül: nincs gomb',
      { kod: 'elo' },
      { elsodleges: null, masodlagos: null },
    ],
    [
      'élő kurzus módosítással: közzététel',
      { kod: 'elo-linkkel', vanModositas: true },
      { elsodleges: kozzetesz(), masodlagos: null },
    ],
    [
      'közzétételi jog nélkül a tulajdonos teszi közzé',
      { kod: 'elo', vanModositas: true, kozzeteheti: false },
      { elsodleges: kozzetesz(TULAJDONOS_TESZI_KOZZE), masodlagos: null },
    ],
    [
      'élő kurzuson a szerver által is kikényszerített teendő a közzétételt is tiltja',
      { kod: 'elo', vanModositas: true, szerverTeendo: { label: 'Témakurzus leckéi' } },
      { elsodleges: kozzetesz('Előbb ez a teendő: témakurzus leckéi.'), masodlagos: null },
    ],
    [
      'archivált, módosítással: közzététel, mellette másodlagosan élesítés',
      { kod: 'archivalt', vanModositas: true },
      { elsodleges: kozzetesz(), masodlagos: elesit() },
    ],
    [
      'archivált, munkatárs nem témakurzuson: élesítés nincs',
      { kod: 'archivalt', vanModositas: true, statusIrhato: false },
      { elsodleges: kozzetesz(), masodlagos: null },
    ],
  ])('%s', (_eset, bemenet, vart) => {
    expect(allapotGombok({ ...alap, ...bemenet })).toEqual(vart)
  })
})
