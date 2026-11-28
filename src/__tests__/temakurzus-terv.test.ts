import { describe, expect, it } from 'vitest'

import { leckekHozzaadasa, tervezdTemakurzust } from '../lib/temakurzus/terv'
import { lexicalPlainText, pricesInText } from '../lib/text-prices'
import type { Product } from '../payload-types'

/**
 * A szerkesztői témakurzus-készítés terve (src/lib/temakurzus/terv.ts), tisztán.
 *
 * A terv a létrehozás EGYETLEN adatforrása: a végpont (temakurzus/route.ts)
 * owner-only mezőket is ezzel ír munkatársnak (TILOS ZÓNA 4). Ezért a
 * létrehozandó adatot itt teljes egészében, kézzel írt elvárt értékkel
 * vetjük össze: egy becsúszó ármező, vagy egy nem piszkozat, nem rejtett
 * kurzus azonnal buktatja. A szövegváz (alapszoveg.ts) hét mezőjét név
 * szerint vesszük ki, minden más kulcs a szerkezeti egyezésben áll. A mentés-őr és a láthatatlanság
 * valódi adatbázison: temakurzus-letrehozas-db.test.ts.
 */

function szulo(): Product {
  return {
    id: 100,
    sku: 'Otthoni program',
    category: 5,
    audience: 'laikus',
    accessDurationDays: 365,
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
}

/**
 * A programban két sor ugyanaz a lecke lehet: azonos Bunny-videó (`l5`), és
 * azonos című, szövegű szöveges lecke (`l6`). A sorok száma így több, mint a
 * leckéké.
 */
function duplikaltSoruSzulo(): Product {
  const alap = szulo()
  return {
    ...alap,
    modules: [
      ...(alap.modules ?? []),
      {
        id: 'm3',
        title: 'Ismétlés',
        lessons: [
          { id: 'l5', title: 'Csukló újra', kind: 'video', streamAssetId: 'g3' },
          { id: 'l6', title: 'Jegyzet', kind: 'szoveg' },
        ],
      },
    ],
  } as unknown as Product
}

/** Mint a duplikált sorú, de a második „Jegyzet” más szöveg: az másik lecke. */
function masSzovegu(): Product {
  const alap = duplikaltSoruSzulo()
  const modulok = alap.modules ?? []
  return {
    ...alap,
    modules: [
      ...modulok.slice(0, 2),
      {
        id: 'm3',
        title: 'Ismétlés',
        lessons: [
          {
            id: 'l6',
            title: 'Jegyzet',
            kind: 'szoveg',
            content: { root: { children: [{ text: 'Más szöveg' }] } },
          },
        ],
      },
    ],
  } as unknown as Product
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
  [
    'a sorok száma kevesebb, de a program minden leckéje benne van (duplikált sorok)',
    { szulo: duplikaltSoruSzulo(), leckeIdk: ['l1', 'l2', 'l3', 'l4'] },
    'leckeIdk',
    'ervenytelen',
  ],
  ['sortörés a címben', { cim: 'Csukló\ntémakurzus' }, 'cim', 'ervenytelen'],
  ['nulla szélességű szóköz a címben', { cim: 'Csukló\u200btémakurzus' }, 'cim', 'ervenytelen'],
  ['irányváltó jel a címben', { cim: 'Csukló \u202etémakurzus' }, 'cim', 'ervenytelen'],
  [
    'a kiválasztott kurzus maga is témakurzus',
    { szulo: { ...szulo(), parentCourses: [7] } as Product },
    'szuloId',
    'ervenytelen',
  ],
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

  it('az azonos című, de más szövegű sor másik lecke: nélküle a témakurzus csak egy rész', () => {
    const terv = tervezdTemakurzust({
      szulo: masSzovegu(),
      ...ALAP,
      leckeIdk: ['l1', 'l2', 'l3', 'l4'],
    })
    expect([terv.allapot, terv.hiba]).toEqual(['LETREHOZANDO', undefined])
  })

  it('rejtett piszkozat a felső kurzus leckéiből, a felső kurzus sorrendjében, ár nélkül, a program szövegvázával', () => {
    const terv = tervezdTemakurzust({
      szulo: szulo(),
      ...ALAP,
      cim: '  Csukló   témakurzus ',
      leckeIdk: ['l3', 'l1'],
    })

    const {
      shortDescription,
      longDescription,
      fitFor,
      notFitFor,
      guaranteeTitle,
      guaranteeText,
      faq,
      ...szerkezet
    } = terv.adat!
    // A szövegváz a program nevével és hozzáférési idejével készül, ár nélkül.
    expect(shortDescription).toBe(
      'Az Otthoni program válogatott része: könnyen követhető, otthon is biztonságosan alkalmazható gyakorlatok gyógytornászoktól, a saját tempódban.',
    )
    expect(faq?.find((sor) => sor.question.startsWith('Mennyi ideig'))?.answer).toMatch(
      /^A vásárlástól számított 365 napig\./,
    )
    const szovegek = [
      shortDescription,
      lexicalPlainText(longDescription),
      ...[...(fitFor ?? []), ...(notFitFor ?? [])].map((sor) => sor.text),
      guaranteeTitle,
      guaranteeText,
      ...(faq ?? []).flatMap((sor) => [sor.question, sor.answer]),
    ].join('\n')
    expect(pricesInText(szovegek)).toEqual([])
    expect(szovegek).not.toMatch(/[–—]/)

    expect(szerkezet).toEqual({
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
      accessDurationDays: 365,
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

  it('azonos cím és fajta, de más szöveg: új lecke, ahogy a mentés-őr is látja', () => {
    const kurzus = {
      modules: [
        { id: 'k1', title: 'Ismétlés', lessons: [{ id: 'r1', title: 'Jegyzet', kind: 'szoveg' }] },
      ],
    } as unknown as Product

    const eredmeny = leckekHozzaadasa({ kurzus, szulo: masSzovegu(), leckeIdk: ['l6'] })
    expect([eredmeny.hozzaadva, eredmeny.marBenne]).toEqual([1, 0])
  })

  it('a programban közben javított lecke régi másolata „már benne van”, nem kerül be másodszor', () => {
    // A témakurzus „Jegyzet” sora egyik programleckével sem egyezik már
    // szöveggel együtt: elavult másolat, cím szerint is felismerjük.
    const kurzus = {
      modules: [
        {
          id: 'k1',
          title: 'Ismétlés',
          lessons: [
            {
              id: 'r1',
              title: 'Jegyzet',
              kind: 'szoveg',
              content: { root: { children: [{ text: 'Régi, elírt szöveg.' }] } },
            },
          ],
        },
      ],
    } as unknown as Product

    const eredmeny = leckekHozzaadasa({ kurzus, szulo: szulo(), leckeIdk: ['l2'] })
    expect([eredmeny.hozzaadva, eredmeny.marBenne]).toEqual([0, 1])
  })
})
