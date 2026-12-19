import { describe, expect, it } from 'vitest'

import {
  courseEditorialChecklist,
  type EditorialCheck,
} from '../components/admin/course-editorial-checklist'
import { kurzusAllapot, vasarloiSor, type ProgramSor } from '../lib/admin/kurzus-allapot'
import { courseFamilyGuard } from '../lib/course-family-guard'
import type { Product } from '../payload-types'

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
    // „Teendő”, nem „Hiányzik”: a sor lehet kiveendő is (például „- Copy”).
    expect(allapot.cimke).toBe('Teendő: árazás')
    expect(allapot.nyitott.map((item) => item.key)).toEqual(['price', 'cover'])
  })

  it('az archivált kurzus nyitott teendők mellett is archivált, és nem állítja, hogy senki nem látja', () => {
    const allapot = kurzusAllapot({
      elo: { status: 'archived', unlisted: false },
      teendok: [...kesz, sor('price', 'Árazás', false)],
      ures: false,
    })
    expect(allapot.kod).toBe('archivalt')
    expect(allapot.mondat).toContain('A meglévő vásárlók tovább nézik.')
  })

  it('az üres piszkozat üres, amíg nem élő; az élő sor akkor is élő, ha az űrlap üres', () => {
    expect(kurzusAllapot({ elo: null, teendok: kesz, ures: true }).kod).toBe('ures')
    expect(
      kurzusAllapot({ elo: { status: 'published', unlisted: false }, teendok: kesz, ures: true })
        .kod,
    ).toBe('elo')
  })

  it('a draft _status-ú fő sor nem élő, akkor sem, ha a status published (visszaállított kurzus)', () => {
    expect(vasarloiSor({ _status: 'draft', status: 'published', unlisted: false })).toBeNull()
    expect(vasarloiSor(undefined)).toBeNull()
    const elo = { _status: 'published', status: 'published', unlisted: false }
    expect(vasarloiSor(elo)).toBe(elo)
  })
})

/**
 * B1 (2026-12-19): az „Élesítésre kész” témakurzus élesítését a szerver
 * elutasította, mert a teljes program minden leckéje benne volt. A szerződés:
 * amit az állapot élesítésre késznek mond, azt a közzététel szerveroldali őre
 * (courseFamilyGuard) átengedi, és amit az őr elutasít, ott a teendő ugyanazt
 * mondja. A valódi őr fut, a kérés csak a programok fő sorát adja vissza.
 */
describe('témakurzus: az állapot és a közzététel őre ugyanazt dönti el', () => {
  const lecke = (guid: string, title: string) => ({
    id: `${title}-${guid}`,
    title,
    kind: 'video' as const,
    streamAssetId: guid,
    status: 'ready' as const,
  })
  const program = (leckek: ReturnType<typeof lecke>[]): ProgramSor => ({
    id: 1,
    sku: 'Otthoni KézRehab Program',
    displayTitle: null,
    modules: [{ title: 'Alapok', lessons: leckek }],
  })
  const tema = (leckek: ReturnType<typeof lecke>[]): Partial<Product> => ({
    sku: 'Csuklófájdalom témakurzus',
    category: 2,
    shortDescription: 'Csuklóra szabott gyakorlatok.',
    longDescription: {
      root: {
        type: 'root',
        children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Gyakorlatok.' }] }],
      },
    } as unknown as Product['longDescription'],
    coverImage: 3,
    priceInHUFEnabled: true,
    priceInHUF: 19_900,
    parentCourses: [1],
    modules: [{ title: 'Csukló', lessons: leckek }],
  })
  const [a, b, c] = [lecke('g-1', 'Bemelegítés'), lecke('g-2', 'Erősítés'), lecke('g-3', 'Nyújtás')]

  async function szerverDontese(t: Partial<Product>, p: ProgramSor): Promise<string | null> {
    const req = {
      payload: {
        db: {},
        logger: { warn: () => undefined },
        find: async ({ where }: { where: Record<string, unknown> }) => ({
          docs: 'id' in where ? [p] : [],
          totalDocs: 'id' in where ? 1 : 0,
        }),
      },
    }
    try {
      await courseFamilyGuard({
        data: { ...t, status: 'published', _status: 'published' },
        originalDoc: { ...t, id: 2, status: 'draft' },
        req,
      } as unknown as Parameters<typeof courseFamilyGuard>[0])
      return null
    } catch (hiba) {
      const uzenet = (hiba as { data?: { errors?: { message?: string }[] } }).data?.errors?.[0]
      return uzenet?.message ?? String(hiba)
    }
  }

  it.each([
    ['a program minden sora benne van', [a, b, c], [a, b, c]],
    ['kevesebb sorral is a program minden leckéje benne van', [a, b, c, a], [a, b, c]],
    ['a programnak csak egy része', [a, b, c], [a, b]],
  ])('%s', async (_eset, programLeckei, temaLeckei) => {
    const p = program(programLeckei)
    const t = tema(temaLeckei)
    const allapot = kurzusAllapot({
      elo: null,
      teendok: courseEditorialChecklist(t, new Date('2026-12-19T12:00:00Z'), [p]).items,
      ures: false,
    })
    const szerver = await szerverDontese(t, p)
    expect(allapot.kod === 'elesitesre-kesz').toBe(szerver === null)
    expect(allapot.nyitott.map((item) => item.detail)).toEqual(szerver === null ? [] : [szerver])
  })
})
