import { describe, expect, it } from 'vitest'

import { courseEditorialChecklist } from '../components/admin/course-editorial-checklist'
import { alapszovegMaradt, temakurzusAlapszoveg } from '../lib/temakurzus/alapszoveg'

/**
 * A varázsló szövegváza (src/lib/temakurzus/alapszoveg.ts): a vevőnek tett
 * hozzáférési ígéret a program valódi hozzáférési idejét mondja, és a
 * változatlanul hagyott váz nem számít kész szövegnek a Kurzus áttekintése
 * dobozban (különben a munkatárs általános szöveggel tenné közzé a
 * témakurzust). A váz bekötését a terv tesztje méri (temakurzus-terv.test.ts).
 */
describe('a témakurzus szövegváza', () => {
  const hozzaferes = (accessDurationDays: number | null) =>
    temakurzusAlapszoveg({
      displayTitle: 'Kézrehab program',
      sku: 'x',
      accessDurationDays,
    }).faq.find((sor) => sor.question.startsWith('Mennyi ideig'))?.answer

  it('lejárat nélküli programnál nem jár le, időkorlátosnál a napok számát mondja', () => {
    expect(hozzaferes(null)).toMatch(/^A hozzáférés nem jár le\./)
    expect(hozzaferes(90)).toMatch(/^A vásárlástól számított 90 napig\./)
  })

  it('mássalhangzós programnévnél „a” névelőt kap', () => {
    expect(
      temakurzusAlapszoveg({ displayTitle: 'Kézrehab program', sku: 'x', accessDurationDays: null })
        .shortDescription,
    ).toMatch(/^A Kézrehab program válogatott része: /)
  })

  it('a változatlan rövid és részletes leírást a „Szövegek” sor nem fogadja el, a témára írtat igen', () => {
    const vaz = temakurzusAlapszoveg({
      displayTitle: 'Otthoni KézRehab Program',
      sku: 'x',
      accessDurationDays: null,
    })
    const szovegek = (product: Parameters<typeof courseEditorialChecklist>[0]) =>
      courseEditorialChecklist(product).items.find((item) => item.key === 'texts')!

    expect(alapszovegMaradt(vaz)).toEqual(['rövid leírás', 'részletes leírás'])
    expect(szovegek(vaz)).toMatchObject({ ready: false })
    expect(szovegek(vaz).detail).toContain('rövid leírás, részletes leírás')

    const sajat = {
      ...vaz,
      shortDescription: 'Csuklófájdalomra összeállított gyakorlatok gyógytornászoktól.',
      longDescription: {
        root: {
          ...vaz.longDescription.root,
          children: [
            ...vaz.longDescription.root.children,
            {
              type: 'paragraph',
              version: 1,
              children: [{ type: 'text', version: 1, text: 'Megismered a csukló gyakorlatait.' }],
            },
          ],
        },
      },
    }
    expect(alapszovegMaradt(sajat)).toEqual([])
    expect(szovegek(sajat)).toMatchObject({ ready: true })
  })
})
