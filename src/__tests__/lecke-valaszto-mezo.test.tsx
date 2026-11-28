import { Window } from 'happy-dom'
import { act, createElement, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { leckekHozzaadasa } from '../lib/temakurzus/terv'
import type { Product } from '../payload-types'

/**
 * A Tananyag fül témakurzus-mezője (src/components/admin/LeckeValasztoMezo.tsx):
 * felsőbb kurzus nélkül a varázsló belépője, témakurzuson a „Lecke hozzáadása
 * a felsőbb kurzusból” választó. A „már benne van” lecke bejelölve és
 * letiltva áll, mentetlen módosítás mellett a gomb okkal tiltott, a hozzáadás
 * után a dokumentum újratöltődik. Hálózat nincs: a `fetch` csonk, a nem várt
 * kérés hangosan dob (CLAUDE.md, 15. tanulság).
 */

const ui = vi.hoisted(() => ({
  id: 12 as number | undefined,
  fields: {} as Record<string, { value: unknown; disableFormData?: boolean }>,
  modified: false,
  clearRouteCache: vi.fn(),
}))

vi.mock('@payloadcms/ui', () => ({
  useConfig: () => ({ config: { routes: { admin: '/admin', api: '/api' } } }),
  useDocumentInfo: () => ({ id: ui.id }),
  useFormFields: (
    selector: (state: [Record<string, { value: unknown; disableFormData?: boolean }>]) => unknown,
  ) => selector([ui.fields]),
  useFormModified: () => ui.modified,
  useRouteCache: () => ({ clearRouteCache: ui.clearRouteCache }),
  Button: ({
    children,
    disabled,
    onClick,
    el,
    url,
    extraButtonProps = {},
  }: {
    children: ReactNode
    disabled?: boolean
    onClick?: () => void
    el?: string
    url?: string
    extraButtonProps?: Record<string, unknown>
  }) =>
    el === 'anchor'
      ? createElement('a', { href: url }, children)
      : createElement(
          'button',
          { disabled, onClick, type: 'button', ...extraButtonProps },
          children,
        ),
}))

const { LeckeValasztoMezo } = await import('../components/admin/LeckeValasztoMezo')
const { marBenneLevoLeckek } = await import('../components/admin/LeckeValasztoLogika')
const { MENTES_ELOTT, mindBekerulneUzenet } =
  await import('../components/admin/TemakurzusVarazsloLogika')

type Mezo = { value: unknown; disableFormData?: boolean }

/**
 * A Payload űrlapállapota lapos útvonalakkal (ahogy a useFormFields adja). A
 * nem üres tömbmező értéke a sorok száma, `disableFormData: true` jelzéssel
 * (@payloadcms/ui addFieldStatePromise), a sorok mezői külön útvonalon állnak.
 */
function temakurzusMezok(parentCourses: number[], videok: string[]) {
  const mezok: Record<string, Mezo> = {
    parentCourses: { value: parentCourses },
    modules: { value: videok.length > 0 ? 1 : 0, disableFormData: videok.length > 0 },
  }
  if (videok.length > 0) {
    mezok['modules.0.title'] = { value: 'Saját modul' }
    mezok['modules.0.lessons'] = { value: videok.length, disableFormData: true }
    videok.forEach((video, index) => {
      mezok[`modules.0.lessons.${index}.title`] = { value: `Lecke ${index}` }
      mezok[`modules.0.lessons.${index}.kind`] = { value: 'video' }
      mezok[`modules.0.lessons.${index}.streamAssetId`] = { value: video }
    })
  }
  return mezok
}

const SZULO = {
  id: 7,
  displayTitle: 'Otthoni KézRehab Program',
  modules: [
    {
      title: 'Alapok',
      lessons: [
        { id: 'l-a', title: 'Ismerd meg a kezed', kind: 'video', streamAssetId: 'v-a' },
        { id: 'l-b', title: 'Tudnivalók', kind: 'video', streamAssetId: 'v-b', durationSec: 360 },
      ],
    },
    {
      title: 'Gyakorlatok',
      lessons: [{ id: 'l-c', title: 'Csukló', kind: 'szoveg', attachments: [{ id: 'm1' }] }],
    },
  ],
}

const fetchMock = vi.fn<typeof fetch>()
let window: Window
let container: HTMLDivElement
let root: Root

const gomb = (szoveg: string) => {
  const talalat = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === szoveg,
  )
  if (!talalat) throw new Error(`Hiányzó gomb: ${szoveg}`)
  return talalat as unknown as HTMLButtonElement
}
const negyzet = (id: string) =>
  container.querySelector(`#kc-temakurzus-hozzaadas-lecke-${id}`) as unknown as HTMLInputElement
const katt = async (elem: { click: () => void }) => {
  await act(async () => {
    elem.click()
  })
}

async function render() {
  await act(async () => {
    root.render(createElement(LeckeValasztoMezo))
  })
}

async function megnyitas() {
  await render()
  await katt(gomb('Válaszd ki a leckéket'))
}

beforeEach(async () => {
  ui.id = 12
  ui.fields = temakurzusMezok([7], ['v-a'])
  ui.modified = false
  ui.clearRouteCache.mockReset()
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    if (String(url).startsWith('/api/products/7?') && init?.method === undefined) {
      return Response.json(SZULO)
    }
    throw new Error(`Nem várt kérés a mező tesztjében: ${String(url)}`)
  })
  window = new Window({ url: 'http://localhost:3000/admin/collections/products/12' })
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  vi.stubGlobal('navigator', window.navigator)
  vi.stubGlobal('HTMLElement', window.HTMLElement)
  vi.stubGlobal('Event', window.Event)
  vi.stubGlobal('MouseEvent', window.MouseEvent)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', fetchMock)
  const { createRoot } = await import('react-dom/client')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  try {
    await act(async () => {
      root?.unmount()
    })
    container?.remove()
    await window.happyDOM.close()
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

describe('felsőbb kurzus nélkül: a varázsló belépője', () => {
  it('leckés kurzuson a kiinduló kurzussal előválasztott linket adja', async () => {
    ui.fields = temakurzusMezok([], ['v-a', 'v-b'])
    await render()
    const link = container.querySelector('a')
    expect(link?.textContent).toBe('Készíts új témakurzust')
    expect(link?.getAttribute('href')).toBe('/admin/uj-temakurzus?szulo=12')
  })

  it.each([
    ['lecke nélküli kurzuson', 12, temakurzusMezok([], [])],
    // Egy leckéből nem választható rész (Codex P2, PR #361).
    ['egyleckés kurzuson', 12, temakurzusMezok([], ['v-a'])],
    ['mentetlen új kurzuson', undefined, temakurzusMezok([], ['v-a'])],
  ])('%s nem rajzol semmit', async (_nev, id, mezok) => {
    ui.id = id
    ui.fields = mezok
    await render()
    expect(container.innerHTML).toBe('')
  })
})

describe('témakurzuson: lecke hozzáadása a felsőbb kurzusból', () => {
  it('a felsőbb kurzus leckéi; ami már benne van, bejelölve, letiltva, szöveggel', async () => {
    await megnyitas()
    const [url] = fetchMock.mock.calls[0] ?? []
    expect(String(url)).toContain('draft=false')
    expect(String(url)).toContain(encodeURIComponent('select[modules][lessons][streamAssetId]'))
    expect(container.textContent).toContain('Felsőbb kurzus: Otthoni KézRehab Program')

    expect(negyzet('l-a').checked).toBe(true)
    expect(negyzet('l-a').disabled).toBe(true)
    expect(negyzet('l-a').closest('li')?.textContent).toContain('Már benne van')
    expect(negyzet('l-b').checked).toBe(false)
    expect(negyzet('l-b').closest('li')?.textContent).toContain('6 perc')
    expect(negyzet('l-c').closest('li')?.textContent).toContain('szöveges lecke, 1 melléklet')
    const allapotok = Array.from(container.querySelectorAll('p[role="status"]')).map(
      (p) => p.textContent,
    )
    expect(allapotok).toContain('Kiválasztva: 0 lecke, összesen 2.')
  })

  it('mentetlen módosítás mellett a gomb tiltott, az ok mellette áll, kérés nincs', async () => {
    ui.modified = true
    await megnyitas()
    await katt(negyzet('l-b'))
    const hozzaado = gomb('Hozzáadom a leckéket')
    expect(hozzaado.disabled).toBe(true)
    const okId = hozzaado.getAttribute('aria-describedby') ?? ''
    expect(document.getElementById(okId)?.textContent).toBe(MENTES_ELOTT)
    await katt(hozzaado)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a hozzáadás a végpontot hívja, utána újratölt és kimondja az eredményt', async () => {
    await megnyitas()
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ hozzaadva: 1, marBenne: 0 }, { status: 200 }),
    )
    await katt(negyzet('l-c'))
    await katt(gomb('Hozzáadom a leckéket'))

    const [url, init] = fetchMock.mock.calls[1] ?? []
    expect(url).toBe('/api/admin/temakurzus/12/leckek')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('include')
    expect(JSON.parse(String(init?.body))).toEqual({ leckeIdk: ['l-c'] })
    expect(ui.clearRouteCache).toHaveBeenCalledTimes(1)
    expect(container.querySelector('p[role="status"]')?.textContent).toBe(
      '1 lecke bekerült a témakurzusba.',
    )
  })

  it('a maradék összes lecke a tiltott állapot: hiba, kérés nélkül', async () => {
    await megnyitas()
    await katt(negyzet('l-b'))
    await katt(negyzet('l-c'))
    await katt(gomb('Hozzáadom a leckéket'))
    expect(container.textContent).toContain(mindBekerulneUzenet(3))
    // A modul számlálója külön mondja a bent lévőt, így nem mond ellent az
    // alsó összegzésnek (amely csak az újakat számolja).
    expect(container.textContent).toContain('1 már benne van, 1 új kiválasztva (2 leckéből)')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('„Már benne van”: ugyanaz a szabály, mint a hozzáadás végpontján', () => {
  it('pontosan azt jelöli, amit a végpont kihagyna: videó, tartalom és elavult másolat szerint', () => {
    const szulo = [
      {
        title: 'Alapok',
        lessons: [
          { id: 'v', kind: 'video', title: 'Bármi', streamAssetId: 'v-1' },
          { id: 'sz1', kind: 'szoveg', title: 'Csukló  Nyújtás', content: 'Első szöveg.' },
          // Ugyanaz a cím, más szöveg: külön lecke (Codex P2, PR #361).
          { id: 'sz2', kind: 'szoveg', title: 'Csukló nyújtás', content: 'Második szöveg.' },
          { id: 'jav', kind: 'szoveg', title: 'Javított', content: 'Új változat.' },
          { id: 'mas', kind: 'video', title: 'Más cím', streamAssetId: 'v-9' },
        ],
      },
    ]
    const sajat = [
      {
        title: 'Alapok',
        lessons: [
          { kind: 'video', title: 'Átnevezett', streamAssetId: 'v-1' },
          { kind: 'szoveg', title: ' csukló nyújtás ', content: 'Első szöveg.' },
          // A programban azóta javított lecke régi másolata.
          { kind: 'szoveg', title: 'Javított', content: 'Régi változat.' },
          { kind: 'szoveg', title: 'Más cím' },
        ],
      },
    ]
    const benne = marBenneLevoLeckek(szulo, sajat)
    expect([...benne].sort()).toEqual(['jav', 'sz1', 'v'])
    // A végpont tiszta szabálya leckénként ugyanezt mondja.
    for (const lecke of szulo[0].lessons) {
      const { marBenne } = leckekHozzaadasa({
        kurzus: { modules: sajat } as unknown as Product,
        szulo: { modules: szulo } as unknown as Product,
        leckeIdk: [lecke.id],
      })
      expect([lecke.id, marBenne === 1]).toEqual([lecke.id, benne.has(lecke.id)])
    }
  })
})
