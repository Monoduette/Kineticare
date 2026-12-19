import { describe, expect, it } from 'vitest'

import type { EditorialCheck } from '../components/admin/course-editorial-checklist'
import { kurzusAllapot, vasarloiSor } from '../lib/admin/kurzus-allapot'

const sor = (key: string, label: string, ready: boolean): EditorialCheck => ({
  key,
  label,
  ready,
  detail: '',
  owner: 'munkatars',
})

const kesz = [sor('title', 'Kurzus címe', true), sor('publish', 'Megjelenés a weboldalon', false)]

describe('kurzusAllapot', () => {
  // A 2026-12-19-i csapda: a piszkozat „Közzétéve”, a bolt mégsem mutatja.
  // Az állapot a KÖZZÉTETT sorból dől el, nem az űrlapból.
  it('nem élő, amíg a közzétett sor nem published, bármit mutat a piszkozat', () => {
    const allapot = kurzusAllapot({
      elo: { status: 'draft', unlisted: false },
      teendok: kesz,
      ures: false,
    })
    expect(allapot.kod).toBe('elesitesre-kesz')
  })

  it('élő, és a rejtett kurzust kimondja', () => {
    expect(
      kurzusAllapot({ elo: { status: 'published', unlisted: false }, teendok: kesz, ures: false })
        .cimke,
    ).toBe('Élő')
    expect(
      kurzusAllapot({ elo: { status: 'published', unlisted: true }, teendok: kesz, ures: false })
        .cimke,
    ).toBe('Élő, csak linkkel')
  })

  it('az élesítés sora nem teendő, a többi nyitott sor igen', () => {
    const allapot = kurzusAllapot({
      elo: null,
      teendok: [...kesz, sor('price', 'Árazás', false), sor('cover', 'Borítókép', false)],
      ures: false,
    })
    expect(allapot.kod).toBe('hianyzik')
    expect(allapot.cimke).toBe('Hiányzik: árazás')
    expect(allapot.nyitott.map((item) => item.key)).toEqual(['price', 'cover'])
  })

  it('a draft _status-ú fő sor nem élő, akkor sem, ha a status published (visszaállított kurzus)', () => {
    expect(vasarloiSor({ _status: 'draft', status: 'published', unlisted: false })).toBeNull()
    expect(vasarloiSor(undefined)).toBeNull()
    const elo = { _status: 'published', status: 'published', unlisted: false }
    expect(vasarloiSor(elo)).toBe(elo)
  })
})
