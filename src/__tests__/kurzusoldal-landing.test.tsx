import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A /kurzusok/[slug] „Fotós fejléc” kinézete (pageLayout = landing) és a
 * program oldalának témakurzus-szakasza.
 *  - landing + kiírt ár → a fotós sablon akció NÉLKÜL: nincs „Akciós ár”
 *    jelzés, nincs áthúzott ár, a rejtett ár-címke „Ár:” (a felirat igaz);
 *  - élő akció mellett az akciós jelzés marad (az akció él, az állítás igaz);
 *  - ingyenes kurzuson nincs fotós sablon (nincs ár-sor);
 *  - előnézetben a fotós sablon látszik, kivéve ha a kurzus élesben akciós
 *    lenne (az előnézet szalagja a normál elrendezést ígéri);
 *  - a program oldalán a közzétett, listázható témakurzusok rácsa a
 *    tananyag után; témakurzuson nincs ilyen lekérdezés;
 *  - témakurzuson a kanonikus szülő (a `parentCourses` első eleme) adja a
 *    morzsát, a JSON-LD BreadcrumbList-et és a „része” mondatot, mindkét
 *    elrendezésen; nem közzétett programra nem mutat link;
 *  - kijelentkezett látogató témakurzuson halk belépő sort kap, visszatéréssel;
 *  - a kapcsolódó kurzusok legfeljebb hárman, a lapon már linkelt kurzusok
 *    nélkül.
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
import { PARENT_OWNER_SIGN_IN_NOTE } from '../components/courses/CourseOwnerSignIn'
import { formatPriceHuf } from '../lib/format-price'

const props = { params: Promise.resolve({ slug: 'csuklo' }) }
const base = {
  id: 21,
  slug: 'csuklo',
  displayTitle: 'Csukló témakurzus',
  shortDescription: 'A csukló otthoni tornája.',
  status: 'published',
  pageLayout: 'landing',
  priceInHUFEnabled: true,
  priceInHUF: 19900,
  promoEnabled: false,
  modules: [
    {
      id: 'module',
      title: 'Alapok',
      lessons: [{ id: 'lesson', title: 'Elso lecke', status: 'ready', streamAssetId: 'GUID' }],
    },
  ],
}

const program = {
  ...base,
  id: 1,
  slug: 'otthoni-kezrehab-program',
  displayTitle: 'Otthoni KézRehab Program',
  pageLayout: 'standard',
  priceInHUF: 79500,
}

function topic(id: number, slug: string, title: string, extra: Record<string, unknown> = {}) {
  return { ...base, id, slug, displayTitle: title, parentCourses: [1], ...extra }
}

function isTopicQuery(args: { where?: unknown } | undefined): boolean {
  return JSON.stringify(args?.where ?? null).includes('parentCourses')
}

/** A felsőbb kurzus egyenkénti lekérdezése (a lánc egy lépése): a kért azonosító. */
function idQueried(args: { where?: unknown } | undefined): number | null {
  const match = /"id":\{"equals":(\d+)\}/u.exec(JSON.stringify(args?.where ?? null))
  return match === null ? null : Number(match[1])
}

/**
 * A route lekérdezései: a kurzus maga, a közvetlen témakurzusai, illetve a
 * felsőbb kurzusai azonosító szerint (`byId`).
 */
function serve(
  page: Record<string, unknown>,
  topics: Record<string, unknown>[] = [],
  byId: Record<number, Record<string, unknown>> = {},
) {
  mocks.find.mockImplementation(async (args: { where?: unknown }) => {
    if (isTopicQuery(args)) return { docs: topics }
    const id = idQueried(args)
    if (id !== null) return { docs: byId[id] === undefined ? [] : [byId[id]] }
    return { docs: [page] }
  })
}

/** A lap JSON-LD BreadcrumbList-jének elemnevei, sorrendben. */
function breadcrumbNames(html: string): string[] {
  for (const match of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gu)) {
    const data: unknown = JSON.parse(match[1] ?? 'null')
    const graph =
      typeof data === 'object' && data !== null && '@graph' in data
        ? (data as { '@graph': unknown[] })['@graph']
        : []
    for (const node of graph) {
      const typed = node as { '@type'?: unknown; itemListElement?: { name: string }[] }
      if (typed['@type'] === 'BreadcrumbList') {
        return (typed.itemListElement ?? []).map((item) => item.name)
      }
    }
  }
  return []
}

/** A látható morzsamenü. */
function breadcrumbNav(html: string): string {
  return /<nav aria-label="Morzsamenü"[^>]*>(.*?)<\/nav>/u.exec(html)?.[1] ?? ''
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.draft.mockResolvedValue({ isEnabled: false })
  mocks.auth.mockResolvedValue({ user: null })
  serve(base)
})

describe('kurzusoldal — Fotós fejléc kinézet', () => {
  it('akció nélkül a fotós sablon akció-jelzés és áthúzott ár nélkül, igaz ár-címkével', async () => {
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('kc-promo-hero')
    expect(html).toContain('kc-promo-course--landing')
    expect(html).not.toContain('Akciós ár')
    expect(html).not.toContain('akciós áron')
    expect(html).not.toContain('<s>')
    expect(html).toContain(`<span class="kc-visually-hidden">Ár: </span>${formatPriceHuf(19900)}`)
    // A záró sáv címe a kurzus címe: a „Kezdd el a kurzust” a §3.2 #8 felirata
    // (a megvett kurzus megnyitása), egy vásárlógomb fölött mást ígérne.
    expect(html).toContain('id="akcios-vasarlas-cim">Csukló témakurzus</h2>')
    expect(html).not.toContain('Kezdd el a kurzust')
    expect(html).toContain('href="/penztar?termek=21"')
    expect(html).toContain('"price":19900')
    expect(html).not.toContain('kc-course-buybox')
  })

  it('élő akció mellett a fotós kurzus az akciós jelzést kapja', async () => {
    serve({
      ...base,
      promoEnabled: true,
      promoPriceHuf: 14900,
      promoStart: '2020-01-01T00:00:00.000Z',
      promoEnd: '2099-12-31T00:00:00.000Z',
    })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('<p class="kc-promo-hero__badge">Akciós ár</p>')
    expect(html).toContain(`<s>${formatPriceHuf(19900)}</s>`)
    expect(html).not.toContain('kc-promo-course--landing')
  })

  it('ingyenes kurzuson a fotós kinézet sem ad fotós sablont', async () => {
    serve({ ...base, priceInHUFEnabled: false })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).not.toContain('kc-promo-hero')
    expect(html).toContain('CLAIM_FORM')
  })

  it('a rendes kinézet a rendes kurzusoldalt adja', async () => {
    serve({ ...base, pageLayout: 'standard' })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).not.toContain('kc-promo-hero')
    expect(html).toContain('kc-course-buybox')
  })

  it('előnézetben a fotós sablon látszik az előnézet-sávval, kapcsolódó kurzusok nélkül', async () => {
    mocks.draft.mockResolvedValue({ isEnabled: true })
    mocks.auth.mockResolvedValue({ user: { id: 7, role: 'staff' } })
    serve({
      ...base,
      _status: 'draft',
      relatedProducts: [{ ...program, id: 2, slug: 'masik', displayTitle: 'KAPCSOLODO_KURZUS' }],
    })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('Előnézet:')
    expect(html).toContain('kc-promo-hero')
    expect(html).not.toContain('KAPCSOLODO_KURZUS')
    expect(html).not.toContain('TRACKING')
  })

  it('előnézetben a normál elrendezés marad, ha a kurzus élesben akciós lenne', async () => {
    mocks.draft.mockResolvedValue({ isEnabled: true })
    mocks.auth.mockResolvedValue({ user: { id: 7, role: 'staff' } })
    serve({
      ...base,
      _status: 'draft',
      promoEnabled: true,
      promoPriceHuf: 14900,
      promoStart: '2020-01-01T00:00:00.000Z',
      promoEnd: '2099-12-31T00:00:00.000Z',
    })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).toContain('Előnézet:')
    expect(html).not.toContain('kc-promo-hero')
  })
})

describe('kurzusoldal — témakurzusok a program oldalán', () => {
  const programProps = { params: Promise.resolve({ slug: 'otthoni-kezrehab-program' }) }

  it('a program oldalán a közzétett, listázható témakurzusok rácsa a tananyag után', async () => {
    serve(program, [
      topic(21, 'csuklo', 'CSUKLO_TEMA'),
      topic(22, 'vall', 'REJTETT_TEMA', { unlisted: true }),
    ])
    const html = renderToStaticMarkup(await CoursePage(programProps))
    expect(html).toContain('Csak egy területen fáj?')
    expect(html).toContain('CSUKLO_TEMA')
    expect(html).not.toContain('REJTETT_TEMA')
    expect(html).toContain('href="/kurzusok/csuklo"')
    expect(html.indexOf('id="tananyag"')).toBeLessThan(html.indexOf('id="temakurzusok"'))
    expect(html).toContain('href="#temakurzusok"')
    // A lekérdezés nyilvános olvasással fut, csak közzétett témakurzusra.
    const query = mocks.find.mock.calls.map((call) => call[0]).find(isTopicQuery)
    expect(query?.overrideAccess).toBe(false)
    expect(JSON.stringify(query?.where)).toContain('"published"')
  })

  it('témakurzus nélkül nincs szakasz, a program oldala változatlan', async () => {
    serve(program, [])
    const html = renderToStaticMarkup(await CoursePage(programProps))
    expect(html).not.toContain('Csak egy területen fáj?')
    expect(html).not.toContain('temakurzusok')
  })

  it('hibás lekérdezésnél a program oldala szakasz nélkül is megjelenik', async () => {
    mocks.find.mockImplementation(async (args: { where?: unknown }) => {
      if (isTopicQuery(args)) {
        throw new Error('adatbázis-hiba')
      }
      return { docs: [program] }
    })
    const html = renderToStaticMarkup(await CoursePage(programProps))
    expect(html).toContain('Otthoni KézRehab Program')
    expect(html).not.toContain('Csak egy területen fáj?')
  })

  it('témakurzus oldalán nem kérdezi le a testvér-témakurzusokat', async () => {
    serve(topic(21, 'csuklo', 'CSUKLO_TEMA', { pageLayout: 'standard' }), [], { 1: program })
    renderToStaticMarkup(await CoursePage(props))
    expect(mocks.find.mock.calls.map((call) => call[0]).some(isTopicQuery)).toBe(false)
  })
})

describe('kurzusoldal — a témakurzus helye', () => {
  const otherProgram = { ...program, id: 2, slug: 'masik-program', displayTitle: 'MASIK_PROGRAM' }
  const wrist = (extra: Record<string, unknown> = {}) =>
    topic(21, 'csuklo', 'Csuklófájdalom témakurzus', { parentCourses: [1, 2], ...extra })

  it.each(['landing', 'standard'])(
    '%s elrendezésen: Kurzusok › első szülő › kurzus a morzsában és a JSON-LD-ben, „része” mondattal',
    async (pageLayout) => {
      serve(wrist({ pageLayout }), [], { 1: program, 2: otherProgram })
      const html = renderToStaticMarkup(await CoursePage(props))
      const nav = breadcrumbNav(html)
      expect(nav).toBe(
        '<ol role="list"><li><a href="/kurzusok">Kurzusok</a></li><li><a href="/kurzusok/otthoni-kezrehab-program">Otthoni KézRehab Program</a></li><li aria-current="page">Csuklófájdalom témakurzus</li></ol>',
      )
      expect(html).not.toContain('MASIK_PROGRAM')
      expect(breadcrumbNames(html)).toEqual([
        'Kurzusok',
        'Otthoni KézRehab Program',
        'Csuklófájdalom témakurzus',
      ])
      expect(html).toContain(
        'Ez a témakurzus az <a href="/kurzusok/otthoni-kezrehab-program">Otthoni KézRehab Program</a> része.',
      )
    },
  )

  it('nem közzétett programnál nincs link a piszkozatra és nincs „része” mondat', async () => {
    serve(wrist(), [], { 1: { ...program, status: 'draft' } })
    const html = renderToStaticMarkup(await CoursePage(props))
    expect(html).not.toContain('href="/kurzusok/otthoni-kezrehab-program"')
    expect(html).not.toContain('Ez a témakurzus az')
    expect(breadcrumbNames(html)).toEqual(['Kurzusok', 'Csuklófájdalom témakurzus'])
  })

  it('kijelentkezve halk belépő sor visszatéréssel; belépve vagy nem témakurzuson nincs', async () => {
    serve(wrist(), [], { 1: program })
    const loggedOut = renderToStaticMarkup(await CoursePage(props))
    expect(loggedOut).toContain(PARENT_OWNER_SIGN_IN_NOTE)
    expect(loggedOut).toContain('href="/belepes?returnUrl=%2Fkurzusok%2Fcsuklo"')

    mocks.auth.mockResolvedValue({ user: { id: 9, purchases: [] } })
    expect(renderToStaticMarkup(await CoursePage(props))).not.toContain(PARENT_OWNER_SIGN_IN_NOTE)

    mocks.auth.mockResolvedValue({ user: null })
    serve(base)
    expect(renderToStaticMarkup(await CoursePage(props))).not.toContain(PARENT_OWNER_SIGN_IN_NOTE)
  })

  const extra = [41, 42, 43, 44].map((id) => ({
    ...program,
    id,
    slug: `kapcsolodo-${id}`,
    displayTitle: `KAPCSOLODO_${id}`,
  }))
  const relatedPart = (html: string) => html.slice(html.indexOf('id="kapcsolodo-kurzusok-cim"'))

  it('kapcsolódó kurzusok a témakurzuson: legfeljebb 3, a morzsa programja nélkül', async () => {
    serve(wrist({ relatedProducts: [program, ...extra] }), [], { 1: program })
    const related = relatedPart(renderToStaticMarkup(await CoursePage(props)))
    expect(related).toContain('KAPCSOLODO_43')
    expect(related).not.toContain('KAPCSOLODO_44')
    expect(related).not.toContain('href="/kurzusok/otthoni-kezrehab-program"')
  })

  it('kapcsolódó kurzusok a programon: a „Csak egy területen fáj?” kártyái nem ismétlődnek', async () => {
    const programProps = { params: Promise.resolve({ slug: 'otthoni-kezrehab-program' }) }
    const child = topic(21, 'csuklo', 'CSUKLO_TEMA')
    serve({ ...program, relatedProducts: [child, ...extra] }, [child])
    const related = relatedPart(renderToStaticMarkup(await CoursePage(programProps)))
    expect(related).toContain('KAPCSOLODO_41')
    expect(related).not.toContain('href="/kurzusok/csuklo"')
  })
})
