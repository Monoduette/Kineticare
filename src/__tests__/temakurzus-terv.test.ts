import { describe, expect, it } from 'vitest'

import { leckekHozzaadasa, tervezdTemakurzust } from '../lib/temakurzus/terv'
import type { Product } from '../payload-types'

/**
 * A szerkesztői témakurzus-készítés terve (src/lib/temakurzus/terv.ts), tisztán.
 *
 * A terv a létrehozás EGYETLEN adatforrása: a végpont (temakurzus/route.ts)
 * owner-only mezőket is ezzel ír munkatársnak (TILOS ZÓNA 4). Ezért a
 * létrehozandó adatot itt teljes egészében, kézzel írt elvárt értékkel
 * vetjük össze: egy becsúszó ár- vagy szövegmező, vagy egy nem piszkozat,
 * nem rejtett kurzus azonnal buktatja. A mentés-őr és a láthatatlanság
 * valódi adatbázison: temakurzus-letrehozas-db.test.ts.
 */

function szulo(): Product {
  return {
    id: 100,
    sku: 'Otthoni program',
    category: 5,
    audience: 'laikus',
    coverImage: { id: 9 },
    modules: [
      {
        id: 'm1',
        title: 'Így kezdj neki',
        summary: 'Az első lépések.',
        lessons: [
          {
            id: 'l1',
            title: 'Fontos tudnivalók',
            kind: 'video',
            streamAssetId: 'g1',
            attachments: [
              { id: 'a1', file: 1 },
              { id: 'a2', file: 2 },
            ],
          },
          { id: 'l2', title: 'Jegyzet', kind: 'szoveg' },
        ],
      },
      {
        id: 'm2',
        title: 'Gyakorlatok',
        summary: 'A gyakorlatok.',
        lessons: [
          { id: 'l3', title: 'Csukló', kind: 'video', streamAssetId: 'g3' },
          { id: 'l4', title: 'Facebook-csoport', kind: 'link', url: 'https://example.test/' },
        ],
      },
    ],
  } as unknown as Product
}

const ALAP = {
  cim: 'Csukló témakurzus',
  leckeIdk: ['l3'],
  letezoSkuVagySlug: false,
  szuloSzintje: 1,
}

type TervBemenet = Parameters<typeof tervezdTemakurzust>[0]
type HibaEset = [
  string,
  Partial<TervBemenet>,
  'cim' | 'leckeIdk' | 'szuloId',
  'ervenytelen' | 'utkozes',
]

const HIBA_ESETEK: HibaEset[] = [
  ['túl rövid cím', { cim: '  ab ' }, 'cim', 'ervenytelen'],
  ['túl hosszú cím', { cim: 'a'.repeat(121) }, 'cim', 'ervenytelen'],
  ['betű és szám nélküli cím (nincs belőle webcím)', { cim: '!!! ???' }, 'cim', 'ervenytelen'],
  ['üres leckelista', { leckeIdk: [] }, 'leckeIdk', 'ervenytelen'],
  ['ismétlődő lecke', { leckeIdk: ['l1', 'l1'] }, 'leckeIdk', 'ervenytelen'],
  ['a felső kurzusban nem létező lecke', { leckeIdk: ['l1', 'nincs'] }, 'leckeIdk', 'ervenytelen'],
  [
    'a felső kurzus összes leckéje',
    { leckeIdk: ['l4', 'l3', 'l2', 'l1'] },
    'leckeIdk',
    'ervenytelen',
  ],
  ['a felső kurzus már a harmadik szinten van', { szuloSzintje: 3 }, 'szuloId', 'ervenytelen'],
  ['már van ilyen Belső azonosító vagy webcím', { letezoSkuVagySlug: true }, 'cim', 'utkozes'],
]

describe('tervezdTemakurzust', () => {
  it.each(HIBA_ESETEK)('HIBAS: %s', (_nev, elteres, mezo, tipus) => {
    const terv = tervezdTemakurzust({ szulo: szulo(), ...ALAP, ...elteres })
    expect([terv.allapot, terv.adat, terv.hiba?.mezo, terv.hiba?.tipus]).toEqual([
      'HIBAS',
      undefined,
      mezo,
      tipus,
    ])
  })

  it('a második szint alá még készíthető kurzus', () => {
    expect(tervezdTemakurzust({ szulo: szulo(), ...ALAP, szuloSzintje: 2 }).allapot).toBe(
      'LETREHOZANDO',
    )
  })

  it('rejtett piszkozat a felső kurzus leckéiből, a felső kurzus sorrendjében, ár és vevői szöveg nélkül', () => {
    const terv = tervezdTemakurzust({
      szulo: szulo(),
      ...ALAP,
      cim: '  Csukló   témakurzus ',
      leckeIdk: ['l3', 'l1'],
    })

    expect(terv.adat).toEqual({
      sku: 'Csukló témakurzus',
      displayTitle: 'Csukló témakurzus',
      slug: 'csuklo-temakurzus',
      status: 'draft',
      _status: 'draft',
      unlisted: true,
      pageLayout: 'landing',
      parentCourses: [100],
      category: 5,
      audience: 'laikus',
      coverImage: 9,
      modules: [
        {
          title: 'Így kezdj neki',
          summary: null,
          lessons: [
            { title: 'Fontos tudnivalók', kind: 'video', streamAssetId: 'g1', attachments: [] },
          ],
        },
        {
          title: 'Gyakorlatok',
          summary: null,
          lessons: [{ title: 'Csukló', kind: 'video', streamAssetId: 'g3', attachments: [] }],
        },
      ],
    })
    expect([terv.leckeSzam, terv.kihagyottMellekletek]).toEqual([
      2,
      [{ lecke: 'Fontos tudnivalók', db: 2 }],
    ])
  })
})

describe('leckekHozzaadasa', () => {
  const meglevoModul = {
    id: 'k1',
    title: 'Gyakorlatok',
    summary: 'Saját összefoglaló.',
    lessons: [
      { id: 'r1', title: 'Saját cím a csukló videóhoz', kind: 'video', streamAssetId: 'g3' },
    ],
  }

  it('a meglévőt kihagyja, az azonos című modulba fűz, a hiányzó modult a felső kurzus szerinti helyre teszi, és semmit nem töröl', () => {
    const kurzus = { modules: [meglevoModul] } as unknown as Product

    const eredmeny = leckekHozzaadasa({
      kurzus,
      szulo: szulo(),
      leckeIdk: ['l4', 'l3', 'l2', 'l1'],
    })

    expect(eredmeny).toEqual({
      hozzaadva: 3,
      marBenne: 1,
      modulok: [
        {
          title: 'Így kezdj neki',
          summary: null,
          lessons: [
            { title: 'Fontos tudnivalók', kind: 'video', streamAssetId: 'g1', attachments: [] },
            { title: 'Jegyzet', kind: 'szoveg', attachments: [] },
          ],
        },
        {
          ...meglevoModul,
          lessons: [
            ...meglevoModul.lessons,
            {
              title: 'Facebook-csoport',
              kind: 'link',
              url: 'https://example.test/',
              attachments: [],
            },
          ],
        },
      ],
    })
  })

  it.each([
    ['ugyanaz a szöveges lecke kis- és nagybetűben, más szóközökkel', 'szoveg', '  JEGYZET ', 0, 1],
    ['azonos cím, de más fajta (link)', 'link', 'Jegyzet', 1, 0],
  ] as const)('egyezés: %s', (_nev, kind, title, hozzaadva, marBenne) => {
    const kurzus = {
      modules: [{ id: 'k1', title: 'Bármi', lessons: [{ id: 'r1', title, kind }] }],
    } as unknown as Product

    const eredmeny = leckekHozzaadasa({ kurzus, szulo: szulo(), leckeIdk: ['l2'] })
    expect([eredmeny.hozzaadva, eredmeny.marBenne]).toEqual([hozzaadva, marBenne])
  })
})
