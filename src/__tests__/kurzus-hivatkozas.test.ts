import { describe, expect, it } from 'vitest'

import {
  ajanloCelja,
  kurzusHivatkozasok,
  kurzusOldalElerheto,
  kurzusraMutat,
} from '../lib/admin/kurzus-hivatkozas'

/**
 * A blogbejegyzés és a kurzusszerkesztő figyelmeztetése ezekből dönt: mutat-e
 * egy link a kurzusra, és hibaoldalt kap-e az olvasó. Ha a felismerés vagy a
 * szabály eltér a kurzusoldal route-jától, a figyelmeztetés hamisan hallgat
 * (az olvasó 404-et kap) vagy hamisan riaszt.
 */

/** Lexical rich-text gyökér a megadott bekezdés-gyerekekkel. */
function tartalom(...gyerekek: unknown[]) {
  return { root: { type: 'root', children: [{ type: 'paragraph', children: gyerekek }] } }
}

const link = (fields: Record<string, unknown>, type = 'link') => ({ type, fields, children: [] })

describe('kurzusHivatkozasok: a kurzusoldalra mutató linkek', () => {
  it('belső link a products sorára (nyers id vagy betöltött sor), a más gyűjteményre mutató kimarad', () => {
    expect(
      kurzusHivatkozasok(
        tartalom(
          link({ linkType: 'internal', doc: { relationTo: 'products', value: 2 } }),
          link({ linkType: 'internal', doc: { relationTo: 'products', value: { id: 5 } } }),
          link({ linkType: 'internal', doc: { relationTo: 'posts', value: 9 } }),
        ),
      ),
    ).toEqual([
      { kind: 'id', id: 2 },
      { kind: 'id', id: 5 },
    ])
  })

  it.each([
    ['/kurzusok/csuklo', { kind: 'slug', slug: 'csuklo' }],
    ['/kurzusok/csuklo/', { kind: 'slug', slug: 'csuklo' }],
    ['/kurzusok/csuklo?utm=blog#tananyag', { kind: 'slug', slug: 'csuklo' }],
    ['https://kineticare.hu/kurzusok/csuklo/', { kind: 'slug', slug: 'csuklo' }],
    ['/kurzusok/12', { kind: 'id', id: 12 }],
  ])('egyedi URL: %s', (url, vart) => {
    expect(kurzusHivatkozasok(tartalom(link({ linkType: 'custom', url })))).toEqual([vart])
  })

  it.each([
    '/kurzusok',
    '/kurzusok/csuklo/tananyag',
    '/kurzusaim/csuklo',
    'https://pelda.hu/kurzusok/csuklo',
  ])('nem kurzusoldal: %s', (url) => {
    expect(kurzusHivatkozasok(tartalom(link({ linkType: 'custom', url })))).toEqual([])
  })

  it('a mélyen beágyazott és az automatikus linket is megtalálja, egy kurzust egyszer ad', () => {
    const lista = {
      type: 'list',
      children: [
        { type: 'listitem', children: [link({ url: '/kurzusok/csuklo' }, 'autolink')] },
        { type: 'listitem', children: [link({ url: 'https://kineticare.hu/kurzusok/csuklo' })] },
      ],
    }
    expect(kurzusHivatkozasok(tartalom(lista))).toEqual([{ kind: 'slug', slug: 'csuklo' }])
    expect(kurzusHivatkozasok(null)).toEqual([])
  })

  it('kurzusraMutat: azonosító vagy bármelyik ismert webcím szerint', () => {
    const kurzus = { id: 2, slugok: ['csuklo', null] }
    expect(kurzusraMutat({ kind: 'id', id: 2 }, kurzus)).toBe(true)
    expect(kurzusraMutat({ kind: 'id', id: 3 }, kurzus)).toBe(false)
    expect(kurzusraMutat({ kind: 'slug', slug: 'csuklo' }, kurzus)).toBe(true)
    expect(kurzusraMutat({ kind: 'slug', slug: 'kez' }, kurzus)).toBe(false)
  })
})

describe('a kurzusoldal és az ajánló doboz célja', () => {
  // A kurzusoldal route-ja (src/app/(frontend)/kurzusok/[slug]/page.tsx):
  // notFound, ha a változat piszkozat, vagy a megjelenés nem közzétett és nem
  // archivált.
  it.each([
    [{ _status: 'published', status: 'published', unlisted: true }, true],
    [{ _status: 'published', status: 'archived', unlisted: false }, true],
    [{ _status: 'published', status: 'draft', unlisted: false }, false],
    [{ _status: 'draft', status: 'published', unlisted: false }, false],
  ])('kurzusOldalElerheto(%o) = %s', (sor, vart) => {
    expect(kurzusOldalElerheto(sor)).toBe(vart)
  })

  it('a nem létező sor hibaoldal, az ajánló a kurzuslistára visz', () => {
    expect(kurzusOldalElerheto(null)).toBe(false)
    expect(ajanloCelja(null)).toBe('kurzuslista')
  })

  it('az ajánló a felfedezhető kurzust mutatja, a többi helyett a kurzuslistára visz', () => {
    expect(ajanloCelja({ _status: 'published', status: 'published', unlisted: false })).toBe(
      'kurzus',
    )
    expect(ajanloCelja({ _status: 'published', status: 'published', unlisted: true })).toBe(
      'kurzuslista',
    )
    expect(ajanloCelja({ _status: 'published', status: 'draft', unlisted: false })).toBe(
      'kurzuslista',
    )
    // A fő sor felfedezhető, de a változat piszkozat: a doboz a kurzusra
    // mutat, a linkje mégis hibaoldal.
    expect(ajanloCelja({ _status: 'draft', status: 'published', unlisted: false })).toBe(
      'hibaoldal',
    )
  })
})
