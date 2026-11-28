import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A /kurzusok/[slug] útvonal AKCIÓS kapcsolója (WP59).
 *  - élő akció + kiírt ár + nem előnézet → PromoCourseView (hero, záró sáv,
 *    `priceValidUntil` az Offer-ben);
 *  - kikapcsolt vagy lejárt akció → a rendes kurzusoldal (vásárlódoboz);
 *  - ingyenes kurzus és szerkesztői előnézet → SOHA nem akciós sablon.
 */

const mocks = vi.hoisted(() => ({
  draft: vi.fn(),
  auth: vi.fn(),
  find: vi.fn(),
}))
vi.mock('next/headers', () => ({ draftMode: mocks.draft, headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
  permanentRedirect: () => {
    throw new Error('REDIRECT')
  },
}))
vi.mock('payload', () => ({ getPayload: async () => ({ auth: mocks.auth, find: mocks.find }) }))
vi.mock('../payload.config', () => ({ default: {} }))
vi.mock('../components/analytics/TrackEvent', () => ({ TrackEvent: () => <span>TRACKING</span> }))
vi.mock('../components/courses/CourseBarionView', () => ({
  CourseBarionView: () => <span>BARION</span>,
}))
vi.mock('../components/courses/FreeCourseRequestForm', () => ({
  FreeCourseRequestForm: () => <span>CLAIM_FORM</span>,
}))

import CoursePage from '../app/(frontend)/kurzusok/[slug]/page'
import { formatPriceHuf } from '../lib/format-price'

const props = { params: Promise.resolve({ slug: 'kez-torna' }) }
const base = {
  id: 12,
  slug: 'kez-torna',
  displayTitle: 'Akciós kéztorna',
  shortDescription: 'Otthon végezhető kézrehabilitáció.',
  status: 'published',
  priceInHUFEnabled: true,
  // WP63: az Ár a rendes ár (áthúzva), az akciós ár a promoPriceHuf; az
  // ablakon kívül a rendes ár magától visszaáll.
  priceInHUF: 79500,
  promoEnabled: true,
  promoPriceHuf: 39500,
  promoStart: '2020-01-01T00:00:00.000Z',
  promoEnd: '2099-12-31T00:00:00.000Z',
  modules: [
    {
      id: 'module',
      title: 'Alapok',
      lessons: [{ id: 'lesson', title: 'Elso lecke', status: 'ready', streamAssetId: 'GUID' }],
    },
  ],
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.draft.mockResolvedValue({ isEnabled: false })
  mocks.auth.mockResolvedValue({ user: null })
  mocks.find.mockResolvedValue({ docs: [base] })
})

describe('kurzusoldal — akciós kapcsoló', () => {
  it.each(['package', 'normal', 'preview', 'no-package'])(
    'a galériakép mérettippje csak a széles csomagos oldalon változik: %s',
    async (mode) => {
      if (mode === 'preview') {
        mocks.draft.mockResolvedValue({ isEnabled: true })
        mocks.auth.mockResolvedValue({ user: { id: 7, role: 'staff' } })
      }
      mocks.find.mockResolvedValue({
        docs: [
          {
            ...base,
            promoEnabled: mode !== 'normal',
            longDescription: mode === 'no-package' ? null : packageDescription,
            gallery: [
              {
                image: {
                  id: 77,
                  url: '/media/gallery.webp',
                  width: 864,
                  height: 988,
                  alt: 'Eredeti galériakép',
                },
              },
            ],
          },
        ],
      })
      const html = renderToStaticMarkup(await CoursePage(props))
      const figure = html.match(/<figure class="kc-course-figure">[\s\S]*?<\/figure>/)?.[0]
      expect(figure).toBeDefined()
      expect(figure).toContain('alt="Eredeti galériakép"')
      expect(figure).toContain(
        mode === 'package'
          ? 'sizes="(min-width: 1120px) 1072px, calc(100vw - 48px)"'
          : 'sizes="(max-width: 899px) 100vw, 60vw"',
      )
    },
  )

  const packageDescription = {
    root: {
      type: 'root',
      version: 1,
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'LEIRAS_ELOTTE' }] },
        {
          type: 'block',
          fields: {
            blockType: 'coursePackage',
            heading: 'CSOMAG_CIM',
            items: [{ icon: 'book', title: 'CSOMAG_TETEL', description: 'CSOMAG_LEIRAS' }],
          },
        },
        { type: 'paragraph', children: [{ type: 'text', text: 'LEIRAS_UTANA' }] },
      ],
    },
  }

  it('csak explicit CMS-csomag esetén rendezi előre a csomagot, alkalmasságot és működést', async () => {
    mocks.find.mockResolvedValue({
      docs: [
        {
          ...base,
          longDescription: packageDescription,
          fitFor: [{ text: 'ALKALMAS' }],
          notFitFor: [{ text: 'KIZARAS' }],
        },
      ],
    })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-promo-course--content')
    expect(html).toContain('kc-course-description')
    expect(html).toContain('kc-promo-course__band--description')
    const positions = ['id="csomag"', 'id="kinek-valo"', 'id="hogyan-mukodik"', 'id="mi-ez"'].map(
      (id) => html.indexOf(id),
    )
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    for (const text of [
      'CSOMAG_CIM',
      'CSOMAG_TETEL',
      'CSOMAG_LEIRAS',
      'LEIRAS_ELOTTE',
      'LEIRAS_UTANA',
      'ALKALMAS',
      'KIZARAS',
    ]) {
      expect(html.split(text).length - 1, text).toBe(1)
    }
    expect(html).toContain('href="/penztar?termek=12"')
    expect(html).toContain('id="kurzus-vasarlas-gomb"')
  })

  it.each(['promo', 'normal', 'preview'])(
    'a felismert szakaszcím alatti csomag megmarad: %s',
    async (mode) => {
      mocks.draft.mockResolvedValue({ isEnabled: mode === 'preview' })
      if (mode === 'preview') mocks.auth.mockResolvedValue({ user: { id: 7, role: 'staff' } })
      mocks.find.mockResolvedValue({
        docs: [
          {
            ...base,
            promoEnabled: mode !== 'normal',
            longDescription: {
              ...packageDescription,
              root: {
                ...packageDescription.root,
                children: [
                  { type: 'heading', tag: 'h2', children: [{ type: 'text', text: 'Kinek való?' }] },
                  packageDescription.root.children[1],
                  {
                    type: 'list',
                    listType: 'bullet',
                    children: [
                      { type: 'listitem', children: [{ type: 'text', text: 'SZAKASZ_TETEL' }] },
                    ],
                  },
                ],
              },
            },
          },
        ],
      })
      const html = renderToStaticMarkup(await CoursePage(props))
      for (const text of ['CSOMAG_CIM', 'CSOMAG_TETEL', 'CSOMAG_LEIRAS', 'SZAKASZ_TETEL']) {
        expect(html.split(text).length - 1, text).toBe(1)
      }
      expect(html.includes('kc-promo-course--content')).toBe(mode === 'promo')
    },
  )

  it('az akció kikapcsolásakor a CMS-csomag a normál leírásban is olvasható marad', async () => {
    mocks.find.mockResolvedValue({
      docs: [{ ...base, promoEnabled: false, longDescription: packageDescription }],
    })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).not.toContain('kc-promo-course--content')
    expect(html).not.toContain('kc-course-description')
    expect(html).not.toContain('kc-promo-course__band--description')
    for (const text of [
      'CSOMAG_CIM',
      'CSOMAG_TETEL',
      'CSOMAG_LEIRAS',
      'LEIRAS_ELOTTE',
      'LEIRAS_UTANA',
    ]) {
      expect(html.split(text).length - 1, text).toBe(1)
    }
    expect(html.indexOf('LEIRAS_ELOTTE')).toBeLessThan(html.indexOf('CSOMAG_CIM'))
    expect(html.indexOf('CSOMAG_CIM')).toBeLessThan(html.indexOf('LEIRAS_UTANA'))
  })

  it('CMS-előnézetben a csomag tartalma megmarad vásárlási vezérlők nélkül', async () => {
    mocks.draft.mockResolvedValue({ isEnabled: true })
    mocks.auth.mockResolvedValue({ user: { id: 7, role: 'staff' } })
    mocks.find.mockResolvedValue({
      docs: [{ ...base, _status: 'draft', longDescription: packageDescription }],
    })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('CSOMAG_TETEL')
    expect(html).toContain('CSOMAG_LEIRAS')
    expect(html).not.toContain('kc-course-description')
    expect(html).not.toContain('kc-promo-course--content')
    expect(html).not.toContain('/penztar')
  })

  it('a listából rejtett kurzus közvetlenül anonim látogatónak is megvehető', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, unlisted: true }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-promo-hero')
    expect(html).toContain('href="/penztar?termek=12"')
    expect(html).not.toContain('kc-course-description')
    expect(html).toContain('Megveszem a kurzust')
    expect(html).toContain(formatPriceHuf(39500))
    expect(JSON.stringify(mocks.find.mock.calls[0]?.[0].where)).not.toContain('unlisted')
  })

  it('élő akciónál az akciós sablon megy, az akciós árral és az áthúzott rendes árral', async () => {
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-promo-hero')
    expect(html).toContain('id="akcios-vasarlas"')
    expect(html).toContain(`<s>${formatPriceHuf(79500)}</s>`)
    expect(html).toContain(
      `<span class="kc-visually-hidden">Akciós ár: </span>${formatPriceHuf(39500)}`,
    )
    expect(html).toContain(`<p class="kc-course-buybar__price">${formatPriceHuf(39500)}</p>`)
    // A strukturált adat is a MOST fizetendő (akciós) árat mondja.
    expect(html).toContain('"price":39500')
    expect(html).not.toContain('"price":79500')
    expect(html).toContain('id="kurzus-vasarlas-gomb"')
    expect(html).toContain('id="tananyag"')
    expect(html).toContain('TRACKING')
    expect(html).toContain('BARION')
    expect(html).not.toContain('priceValidUntil')
    expect(html).not.toContain('kc-course-buybox')
    // A fotós sablon is morzsát kap (2026-11-28, a témakurzusok helye miatt):
    // a sötét fejléc ELŐTT, és felső kurzus nélkül a lapos, kétszintű lánc.
    expect(html).toContain(
      '<nav aria-label="Morzsamenü" class="kc-course-breadcrumb kc-course-breadcrumb--band"><ol role="list"><li><a href="/kurzusok">Kurzusok</a></li><li aria-current="page">Akciós kéztorna</li></ol></nav>',
    )
    expect(html.indexOf('kc-course-breadcrumb')).toBeLessThan(html.indexOf('kc-promo-hero'))
  })

  it('kikapcsolt akciónál a rendes kurzusoldal a rendes árral, priceValidUntil nélkül', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, promoEnabled: false }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-course-buybox')
    expect(html).not.toContain('kc-promo-hero')
    expect(html).not.toContain('priceValidUntil')
    expect(html).toContain(formatPriceHuf(79500))
    expect(html).not.toContain(formatPriceHuf(39500))
  })

  it('lejárt akciónál a rendes kurzusoldal, az ár magától a rendes ár', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, promoEnd: '2020-01-02T00:00:00.000Z' }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-course-buybox')
    expect(html).not.toContain('kc-promo-hero')
    expect(html).not.toContain('<s>')
    expect(html).toContain(formatPriceHuf(79500))
    expect(html).not.toContain(formatPriceHuf(39500))
    expect(html).toContain('"price":79500')
  })

  it('akciós ár nélkül az akciós sablon áthúzott ár nélkül, a rendes árral', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, promoPriceHuf: null }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-promo-hero')
    expect(html).not.toContain('<s>')
    expect(html).toContain(
      `<span class="kc-visually-hidden">Akciós ár: </span>${formatPriceHuf(79500)}`,
    )
  })

  it('ingyenes kurzuson sosem akciós sablon', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, priceInHUFEnabled: false }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).not.toContain('kc-promo-hero')
    expect(html).toContain('CLAIM_FORM')
  })

  it('archivált kurzuson sosem akciós sablon: a rendes oldal mondja ki, hogy nem vásárolható', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, status: 'archived' }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).not.toContain('kc-promo-hero')
    expect(html).not.toContain('Akciós ár')
    expect(html).toContain('nem vásárolható')
  })

  it('az ingyenes előzetes videó az akciós sablonon is megmarad', async () => {
    mocks.find.mockResolvedValue({ docs: [{ ...base, previewVideoStreamId: 'elozetes-guid' }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-promo-hero')
    expect(html).toContain('kc-promo-course__preview')
    expect(html).toContain('Ingyenes előzetes')
  })

  it('szerkesztői előnézetben sosem akciós sablon', async () => {
    mocks.draft.mockResolvedValue({ isEnabled: true })
    mocks.auth.mockResolvedValue({ user: { id: 7, role: 'staff' } })
    mocks.find.mockResolvedValue({ docs: [{ ...base, _status: 'draft' }] })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('Előnézet:')
    expect(html).not.toContain('kc-promo-hero')
    expect(html).not.toContain('/penztar')
  })
})
