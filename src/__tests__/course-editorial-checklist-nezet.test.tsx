import { Window } from 'happy-dom'
import { act, createElement, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A kurzusszerkesztő „Kurzus áttekintése” doboza (CourseEditorialChecklist):
 * a munkatárs a tulajdonosi sort olvashatja, de nem ugorhat rá („A
 * tulajdonosra vár”, gomb nélkül), a tulajdonos a saját sorát javíthatja. A
 * varázsló sikerüzenete a sessionStorage-ból jön, és a bezárással eltűnik.
 */

const ui = vi.hoisted(() => ({
  role: 'staff' as string,
  id: 12 as number | undefined,
  fields: {} as Record<string, { value: unknown }>,
}))

vi.mock('@payloadcms/ui', () => ({
  useAuth: () => ({ user: { id: 1, role: ui.role } }),
  useDocumentInfo: () => ({ id: ui.id }),
  useFormFields: (selector: (state: [Record<string, { value: unknown }>]) => unknown) =>
    selector([ui.fields]),
  Button: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) =>
    createElement('button', { onClick, type: 'button' }, children),
}))

const { CourseEditorialChecklist } = await import('../components/admin/CourseEditorialChecklist')
const { sikerKulcs, SIKER_CIM } = await import('../components/admin/TemakurzusVarazsloLogika')

/** Piszkozat témakurzus a munkatárs kész részével, ár nélkül. */
const TEMAKURZUS = {
  sku: { value: 'Kéztőalagút szindróma témakurzus' },
  category: { value: 2 },
  parentCourses: { value: [7] },
  priceInHUFEnabled: { value: true },
  status: { value: 'draft' },
}

let window: Window
let container: HTMLDivElement
let root: Root

const sor = (felirat: string) =>
  Array.from(container.querySelectorAll('li')).find(
    (li) => li.querySelector('strong')?.textContent === felirat,
  )

async function render() {
  await act(async () => {
    root.render(createElement(CourseEditorialChecklist))
  })
}

beforeEach(async () => {
  ui.role = 'staff'
  ui.id = 12
  ui.fields = TEMAKURZUS
  window = new Window({ url: 'http://localhost:3000/admin/collections/products/12' })
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  vi.stubGlobal('navigator', window.navigator)
  vi.stubGlobal('HTMLElement', window.HTMLElement)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', () => {
    throw new Error('Nem várt kérés az ellenőrzőlista tesztjében')
  })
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

describe('szerepkör szerinti sorok', () => {
  it('témakurzuson a munkatárs árazza be (ugrógombbal), más kurzuson csak olvassa; a tulajdonosnak gomb jár', async () => {
    await render()
    const csoportok = () =>
      Array.from(container.querySelectorAll('[data-kc-csoport] h3')).map((h3) => h3.textContent)
    const ugras = 'Ugrás az „Ár és hozzáférés” fülre'
    // Tulajdonosi döntés, 2026-11-28: a témakurzus árát a munkatárs is állítja.
    expect(csoportok()).toEqual(['Ezt te intézed', 'A tulajdonos állítja be'])
    expect(sor('Árazás')?.querySelector('button')?.textContent).toBe(ugras)
    expect(sor('Teljes program, amelynek része')?.querySelector('button')).toBeNull()

    const ujra = async () => {
      await act(async () => {
        root.unmount()
      })
      const { createRoot } = await import('react-dom/client')
      root = createRoot(container)
      await render()
    }
    ui.fields = { ...TEMAKURZUS, parentCourses: { value: [] } }
    await ujra()
    expect(csoportok()).toEqual(['Ezt te intézed', 'A tulajdonosra vár: ár, közzététel'])
    const ar = sor('Árazás')
    expect(ar?.querySelector('[data-kc-allapot]')?.textContent).toContain('A tulajdonosra vár')
    expect(ar?.querySelector('button')).toBeNull()

    ui.role = 'owner'
    await ujra()
    const tulajdonosAr = sor('Árazás')
    expect(tulajdonosAr?.querySelector('[data-kc-allapot]')?.textContent).toContain('Ellenőrizendő')
    expect(tulajdonosAr?.querySelector('button')?.textContent).toBe(ugras)
  })

  it('felsőbb kurzus nélkül a Témakurzus sorai nem látszanak', async () => {
    ui.fields = { ...TEMAKURZUS, parentCourses: { value: [] } }
    await render()
    expect(sor('Teljes program, amelynek része')).toBeUndefined()
    expect(sor('Kézzel írt ár a szövegben')).toBeUndefined()
  })
})

describe('a varázsló sikerüzenete', () => {
  it('a lecke- és mellékletszámot mutatja, fókuszt kap, a bezárás törli', async () => {
    window.sessionStorage.setItem(
      sikerKulcs(12),
      JSON.stringify({ leckeSzam: 4, kihagyottMellekletek: [{ lecke: 'Csukló', db: 2 }] }),
    )
    await render()
    const doboz = container.querySelector('[data-kc-uzenet="temakurzus-letrehozva"]')
    expect(doboz?.querySelector('h3')?.textContent).toBe(SIKER_CIM)
    expect(doboz?.textContent).toContain('4 lecke került bele.')
    expect(doboz?.querySelector('li')?.textContent).toBe('Csukló (2 melléklet)')
    expect(document.activeElement).toBe(doboz)

    await act(async () => {
      ;(doboz?.querySelector('button') as unknown as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-kc-uzenet="temakurzus-letrehozva"]')).toBeNull()
    expect(window.sessionStorage.getItem(sikerKulcs(12))).toBeNull()
  })
})
