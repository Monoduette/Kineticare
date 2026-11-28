import { Window } from 'happy-dom'
import { act, createElement, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Az „Új témakurzus” varázsló (src/components/admin/TemakurzusVarazslo.tsx)
 * viselkedése a böngészőben (happy-dom): a modul háromállapotú négyzete, az
 * élő számláló, a beküldés előtti hibák (a tiltott „minden lecke” állapot is),
 * a hibaösszegzés fókusza, a mentés alatti letiltás okkal, és a sikeres
 * létrehozás utáni átadás. Hálózat nincs: a `fetch` csonk, a nem várt kérés
 * hangosan dob (CLAUDE.md, 15. tanulság).
 */

const ui = vi.hoisted(() => ({
  push: vi.fn<(url: string) => void>(),
  refresh: vi.fn(),
}))

vi.mock('@payloadcms/ui', () => ({
  useConfig: () => ({ config: { routes: { admin: '/admin', api: '/api' } } }),
  Button: ({
    children,
    disabled,
    onClick,
    type = 'button',
    extraButtonProps = {},
  }: {
    children: ReactNode
    disabled?: boolean
    onClick?: () => void
    type?: 'button' | 'submit'
    extraButtonProps?: Record<string, unknown>
  }) => createElement('button', { disabled, onClick, type, ...extraButtonProps }, children),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: ui.push, refresh: ui.refresh }),
}))

const { TemakurzusVarazslo, MENTES_OKA } = await import('../components/admin/TemakurzusVarazslo')
const logika = await import('../components/admin/TemakurzusVarazsloLogika')
const {
  CIM_HIANYZIK,
  LECKE_HIANYZIK,
  SZERVER_HIBA,
  alapSzulo,
  letrehozasEredmeny,
  mindKijelolveUzenet,
  sikerKulcs,
  szuloJeloltek,
  szuloParameter,
} = logika
type SzuloKurzus = import('../components/admin/LeckeValasztoLogika').SzuloKurzus

const lecke = (id: string, cim: string) => ({
  id,
  cim,
  kind: 'video' as const,
  mellekletDb: 0,
  hosszMp: null,
  videoAzonosito: `video-${id}`,
})

const PROGRAM: SzuloKurzus = {
  id: 7,
  cim: 'Otthoni KézRehab Program',
  temakurzus: false,
  modulok: [
    {
      cim: 'Így kezdj neki',
      leckek: [lecke('l-a', 'Ismerd meg a kezed'), lecke('l-b', 'Tudnivalók')],
    },
    { cim: 'Gyakorlatok', leckek: [lecke('l-c', 'Csuklógyakorlatok')] },
  ],
}

const fetchMock = vi.fn<typeof fetch>()
let window: Window
let container: HTMLDivElement
let root: Root

const $ = <T extends Element>(selector: string): T => {
  const elem = container.querySelector(selector)
  if (!elem) throw new Error(`Hiányzó elem: ${selector}`)
  return elem as unknown as T
}
const negyzet = (leckeId: string) => $<HTMLInputElement>(`#kc-temakurzus-leckek-lecke-${leckeId}`)
const modulNegyzet = (index: number) => $<HTMLInputElement>(`#kc-temakurzus-leckek-modul-${index}`)
const gomb = (szoveg: string) => {
  const talalat = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === szoveg,
  )
  if (!talalat) throw new Error(`Hiányzó gomb: ${szoveg}`)
  return talalat as unknown as HTMLButtonElement
}
const allapot = () => $<HTMLElement>('p[role="status"]').textContent
const katt = async (elem: { click: () => void }) => {
  await act(async () => {
    elem.click()
  })
}
async function cimBeirasa(ertek: string) {
  const input = $<HTMLInputElement>('#kc-temakurzus-cim')
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      ertek,
    )
    input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event)
  })
}
async function bekuldes() {
  await katt(gomb('Létrehozom a témakurzust'))
}

async function render(props: Partial<Parameters<typeof TemakurzusVarazslo>[0]> = {}) {
  await act(async () => {
    root.render(
      createElement(TemakurzusVarazslo, {
        jeloltek: [PROGRAM],
        alapSzuloId: PROGRAM.id,
        uresKert: null,
        betoltesiHiba: false,
        ...props,
      }),
    )
  })
}

beforeEach(async () => {
  ui.push.mockReset()
  ui.refresh.mockReset()
  fetchMock.mockReset().mockImplementation(async (url) => {
    throw new Error(`Nem várt kérés a varázsló tesztjében: ${String(url)}`)
  })
  window = new Window({ url: 'http://localhost:3000/admin/uj-temakurzus' })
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

describe('leckeválasztó: háromállapotú modul és élő számláló', () => {
  it('egy lecke → vegyes, a modul négyzete → mind, újra → egyik sem', async () => {
    await render()
    expect(allapot()).toBe('Kiválasztva: 0 lecke, összesen 3.')

    await katt(negyzet('l-a'))
    expect(modulNegyzet(0).indeterminate).toBe(true)
    expect(modulNegyzet(0).checked).toBe(false)
    expect(container.textContent).toContain('1 lecke kiválasztva, összesen 2')
    expect(allapot()).toBe('Kiválasztva: 1 lecke, összesen 3.')

    // APG: a vegyes állapotú csoport-négyzet a csoport összes elemét kijelöli.
    await katt(modulNegyzet(0))
    expect(modulNegyzet(0).indeterminate).toBe(false)
    expect(modulNegyzet(0).checked).toBe(true)
    expect(negyzet('l-b').checked).toBe(true)
    expect(negyzet('l-c').checked).toBe(false)
    expect(allapot()).toBe('Kiválasztva: 2 lecke, összesen 3.')

    await katt(modulNegyzet(0))
    expect(negyzet('l-a').checked).toBe(false)
    expect(negyzet('l-b').checked).toBe(false)
    expect(allapot()).toBe('Kiválasztva: 0 lecke, összesen 3.')
  })

  it('a számláló élő régió, és nincs „minden lecke” vezérlő', async () => {
    await render()
    const regio = $<HTMLElement>('p[role="status"]')
    expect(regio.getAttribute('aria-live')).toBe('polite')
    // A modulnégyzetek száma a modulokéval egyezik: nincs egész-kurzus négyzet.
    expect(container.querySelectorAll('[data-kc-modul-allapot]')).toHaveLength(2)
  })
})

describe('beküldés előtti hibák (GOV.UK Error summary)', () => {
  it('üresen: összegzés fókuszban, a mezőhiba betűre ugyanaz, kérés nincs, a gomb nem tiltott', async () => {
    await render()
    await bekuldes()

    const osszegzes = $<HTMLElement>('[data-kc-uzenet="hibaosszegzes"]')
    expect(document.activeElement).toBe(osszegzes)
    expect(osszegzes.getAttribute('role')).toBe('alert')
    const tetelek = Array.from(osszegzes.querySelectorAll('li a')).map((a) => [
      a.textContent,
      a.getAttribute('href'),
    ])
    expect(tetelek).toEqual([
      [CIM_HIANYZIK, '#kc-temakurzus-cim'],
      [LECKE_HIANYZIK, '#kc-temakurzus-leckek-lecke-l-a'],
    ])
    const cimMezo = $<HTMLInputElement>('#kc-temakurzus-cim')
    expect(cimMezo.getAttribute('aria-invalid')).toBe('true')
    const cimHibaId = cimMezo.getAttribute('aria-describedby')?.split(' ')[1] ?? ''
    expect(document.getElementById(cimHibaId)?.textContent).toBe(`Hiba: ${CIM_HIANYZIK}`)
    expect(container.querySelector('#kc-temakurzus-leckek-hiba')?.textContent).toBe(
      `Hiba: ${LECKE_HIANYZIK}`,
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(gomb('Létrehozom a témakurzust').disabled).toBe(false)

    // Az összegzés linkje a hibás mezőre teszi a fókuszt.
    await katt(osszegzes.querySelector('li a') as unknown as HTMLAnchorElement)
    expect(document.activeElement).toBe(cimMezo)
  })

  it('minden lecke bejelölve: a tiltott állapot a beküldés előtt hibát kap', async () => {
    await render()
    await cimBeirasa('Csukló témakurzus')
    await katt(modulNegyzet(0))
    await katt(modulNegyzet(1))
    await bekuldes()
    expect($('[data-kc-uzenet="hibaosszegzes"]').textContent).toContain(mindKijelolveUzenet(3))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('mentés és válaszok', () => {
  async function kitoltes() {
    await render()
    await cimBeirasa('  Ismerkedés témakurzus  ')
    await katt(negyzet('l-b'))
    await katt(negyzet('l-a'))
  }

  it('mentés közben letiltva, okkal, második kérés nélkül; siker után átadás és navigáció', async () => {
    let valaszol: (valasz: Response) => void = () => undefined
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          valaszol = resolve
        }),
    )
    await kitoltes()
    await bekuldes()

    const mentesGomb = gomb('Mentés…')
    expect(mentesGomb.disabled).toBe(true)
    expect(mentesGomb.getAttribute('aria-busy')).toBe('true')
    const okId = mentesGomb.getAttribute('aria-describedby') ?? ''
    expect(document.getElementById(okId)?.textContent).toBe(MENTES_OKA)
    await act(async () => {
      $<HTMLFormElement>('form').dispatchEvent(
        new window.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event,
      )
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('/api/admin/temakurzus')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('include')
    // A leckék a szülő tananyag-sorrendjében mennek, nem a kattintáséban.
    expect(JSON.parse(String(init?.body))).toEqual({
      szuloId: 7,
      cim: 'Ismerkedés témakurzus',
      leckeIdk: ['l-a', 'l-b'],
    })

    await act(async () => {
      valaszol(
        Response.json(
          {
            id: 41,
            adminUrl: '/admin/collections/products/41',
            leckeSzam: 2,
            kihagyottMellekletek: [{ lecke: 'Tudnivalók', db: 2 }],
          },
          { status: 201 },
        ),
      )
    })
    expect(ui.push).toHaveBeenCalledWith('/admin/collections/products/41')
    expect(JSON.parse(window.sessionStorage.getItem(sikerKulcs(41)) ?? 'null')).toEqual({
      leckeSzam: 2,
      kihagyottMellekletek: [{ lecke: 'Tudnivalók', db: 2 }],
    })
    // Navigáció közben sem indulhat második létrehozás.
    expect(gomb('Mentés…').disabled).toBe(true)
  })

  it('mezőhöz kötött szerverhiba a mezőnél áll, a bevitel megmarad', async () => {
    const hiba = 'Már van kurzus ezzel a webcímmel. Adj más címet, vagy írd át a webcímet.'
    fetchMock.mockResolvedValue(Response.json({ hiba, mezo: 'cim' }, { status: 409 }))
    await kitoltes()
    await bekuldes()
    expect($<HTMLInputElement>('#kc-temakurzus-cim').getAttribute('aria-invalid')).toBe('true')
    expect(container.textContent).toContain(`Hiba: ${hiba}`)
    expect($<HTMLInputElement>('#kc-temakurzus-cim').value).toBe('  Ismerkedés témakurzus  ')
    expect(negyzet('l-a').checked).toBe(true)
    expect(document.activeElement).toBe($('[data-kc-uzenet="hibaosszegzes"]'))
  })

  it('a felsőbb kurzus szerveroldali hibája egy jelöltnél is a mezőnél áll, a link célba ér', async () => {
    const hiba = 'Témakurzus nem lehet egy másik témakurzus része. Válaszd a teljes programot.'
    fetchMock.mockResolvedValue(Response.json({ hiba, mezo: 'szuloId' }, { status: 400 }))
    await kitoltes()
    await bekuldes()
    const link = $<HTMLAnchorElement>('[data-kc-uzenet="hibaosszegzes"] a')
    expect(link.getAttribute('href')).toBe('#kc-temakurzus-szulo')
    const cel = $('#kc-temakurzus-szulo')
    expect(cel.textContent).toContain(PROGRAM.cim)
    expect(document.getElementById(cel.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      `Hiba: ${hiba}`,
    )
    await katt(link)
    expect(document.activeElement).toBe(cel)
  })

  it('szerverhiba: a UX-mondat és „Újrapróbálom”, amely ugyanazt újraküldi', async () => {
    fetchMock.mockResolvedValue(Response.json({ hiba: 'belső' }, { status: 500 }))
    await kitoltes()
    await bekuldes()
    expect($('[data-kc-uzenet="hibaosszegzes"]').textContent).toContain(SZERVER_HIBA)
    expect(container.textContent).not.toContain('belső')
    await katt(gomb('Újrapróbálom'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(fetchMock.mock.calls[0]?.[1]?.body)
  })
})

describe('szerveroldali segédek', () => {
  const doc = (id: number, cim: string, extra: Record<string, unknown> = {}) => ({
    id,
    displayTitle: cim,
    modules: [
      {
        title: 'M',
        lessons: [
          { id: `x${id}`, title: 'L', kind: 'video' },
          { id: `y${id}`, title: 'K', kind: 'video' },
        ],
      },
    ],
    ...extra,
  })

  it('a program elöl, a témakurzus nem jelölt, a kettőnél kevesebb leckések külön', () => {
    const { jeloltek, uresek } = szuloJeloltek([
      doc(3, 'Szakmai kurzus'),
      doc(5, 'Csukló témakurzus', { parentCourses: [1] }),
      doc(1, 'Otthoni KézRehab Program', { sku: 'Otthoni KézRehab Program' }),
      doc(2, 'Alapozó'),
      { id: 9, displayTitle: 'Üres', modules: [] },
      // Egy leckéből nem választható rész: minden kijelölés elbukna (Codex P2, PR #361).
      {
        id: 8,
        displayTitle: 'Egyleckés',
        modules: [{ title: 'M', lessons: [{ id: 'e', title: 'E' }] }],
      },
    ])
    // Egy szint: a témakurzus (5) nem lehet felsőbb kurzus.
    expect(jeloltek.map((k) => k.id)).toEqual([1, 2, 3])
    expect(uresek).toEqual([
      { id: 9, cim: 'Üres' },
      { id: 8, cim: 'Egyleckés' },
    ])
    expect(alapSzulo(jeloltek, null)).toBe(1)
    expect(alapSzulo(jeloltek, 3)).toBe(3)
    expect(alapSzulo(jeloltek, 9)).toBe(1)
  })

  it('a ?szulo csak pozitív egész, az adminUrl csak saját cím lehet', () => {
    expect([szuloParameter('12'), szuloParameter(['4']), szuloParameter('0')]).toEqual([
      12,
      4,
      null,
    ])
    expect([szuloParameter('1e3'), szuloParameter(undefined)]).toEqual([null, null])
    expect(letrehozasEredmeny({ id: 5, adminUrl: '//idegen.example/x' }, '/admin')?.adminUrl).toBe(
      '/admin/collections/products/5',
    )
    expect(letrehozasEredmeny({ id: '5' }, '/admin')).toBeNull()
  })
})
