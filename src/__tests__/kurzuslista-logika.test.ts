import { describe, expect, it } from 'vitest'

import {
  csoportositas,
  darabszamok,
  kivalasztottSor,
  kurzusParameter,
  PANEL_ZARVA,
  szuroParameter,
  szurtSorok,
  webcimParameter,
  type ListaSorAlap,
} from '../components/admin/kurzuslista/kurzuslista-logika'
import type { KurzusAllapotKod } from '../lib/admin/kurzus-allapot'

const sor = (id: number, kod: KurzusAllapotKod, szulok: number[] = []): ListaSorAlap => ({
  id,
  kod,
  szulok,
})

// A helyi mintaadat alakja: élő program (1) két témakurzussal (2, 3), egy
// különálló élő kurzus (4), egy témakurzus, amelynek a programja nincs a
// listában (5), és egy üres piszkozat (6).
const osszes = [
  sor(1, 'elo'),
  sor(2, 'elesitesre-kesz', [1]),
  sor(3, 'hianyzik', [1]),
  sor(4, 'elo'),
  sor(5, 'hianyzik', [99]),
  sor(6, 'ures'),
]
const idk = (lista: readonly ListaSorAlap[]) => lista.map((s) => s.id)

describe('Kurzusok lista: csoportok', () => {
  it('a program elöl, alatta a témakurzusai; árva témakurzus különálló; üres piszkozat külön', () => {
    const csoportok = csoportositas(osszes, osszes)
    expect(csoportok.programok.map((c) => [c.program.id, idk(c.sorok)])).toEqual([[1, [1, 2, 3]]])
    expect(idk(csoportok.kulonallok)).toEqual([4, 5])
    expect(idk(csoportok.uresek)).toEqual([6])
    expect(idk(csoportok.sorrend)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('szűrve a program csoportja megmarad, ha csak a témakurzusa látszik', () => {
    const csoportok = csoportositas(osszes, szurtSorok(osszes, 'teendo'))
    expect(csoportok.programok.map((c) => [c.program.id, idk(c.sorok)])).toEqual([[1, [2, 3]]])
    expect(idk(csoportok.kulonallok)).toEqual([5])
    expect(csoportok.uresek).toEqual([])
  })
})

describe('Kurzusok lista: fülek', () => {
  it('a fülek tagsága és darabszáma', () => {
    expect(darabszamok([...osszes, sor(7, 'archivalt'), sor(8, 'elo-linkkel')])).toEqual({
      mind: 8,
      teendo: 3,
      elo: 3,
      piszkozat: 4,
    })
  })

  it('ismeretlen szűrő: Mind; a kurzus csak pozitív egész vagy a bezárt panel jele', () => {
    expect(szuroParameter('torolt')).toBe('mind')
    expect(szuroParameter(['elo'])).toBe('mind')
    expect(szuroParameter('elo')).toBe('elo')
    expect(kurzusParameter('12')).toBe(12)
    expect(kurzusParameter(PANEL_ZARVA)).toBe(PANEL_ZARVA)
    for (const rossz of ['0', '-1', '1e3', '12abc', '', undefined, ['12']]) {
      expect(kurzusParameter(rossz)).toBeNull()
    }
  })

  // A kezdőlap szekció-súgója (section-row-label.ts) így linkel az SOS kurzusra.
  it('a régi ?where[slug][equals]= mélylink webcímét mindkét alakban felismeri', () => {
    expect(webcimParameter({ where: { slug: { equals: 'sos-kezrelax' } } })).toBe('sos-kezrelax')
    expect(webcimParameter({ 'where[slug][equals]': 'sos-kezrelax' })).toBe('sos-kezrelax')
    expect(webcimParameter({ where: { slug: { equals: { in: 'x' } } } })).toBeNull()
    expect(webcimParameter({ 'where[slug][equals]': '<script>' })).toBeNull()
    expect(webcimParameter(undefined)).toBeNull()
  })
})

describe('Kurzusok lista: a panel kurzusa', () => {
  const sorrend = csoportositas(osszes, osszes).sorrend

  it.each([
    ['alapból az első élesítésre kész', null, 2],
    ['a megadott, látható kurzus', 4, 4],
    ['a nem látható azonosító helyett az alapválasztás', 42, 2],
  ] as const)('%s', (_nev, kert, vart) => {
    expect(kivalasztottSor(sorrend, kert)?.id).toBe(vart)
  })

  it('kész híján az első hiányos, ennek híján az első sor; bezárva nincs panel', () => {
    expect(kivalasztottSor([sor(1, 'elo'), sor(3, 'hianyzik')], null)?.id).toBe(3)
    expect(kivalasztottSor([sor(1, 'elo'), sor(4, 'elo')], null)?.id).toBe(1)
    expect(kivalasztottSor(sorrend, PANEL_ZARVA)).toBeNull()
  })
})
