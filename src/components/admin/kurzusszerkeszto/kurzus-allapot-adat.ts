'use client'

import { useConfig, useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { useCallback } from 'react'
import { formatAdminURL, reduceFieldsToValues } from 'payload/shared'

import {
  kurzusAllapot,
  vasarloiSor,
  type KurzusAllapot,
  type ProgramSor,
} from '../../../lib/admin/kurzus-allapot'
import type { KozzetettKurzus } from '../../../lib/admin/kurzus-hivatkozas'
import { parentCourseIdsOf } from '../../../lib/course-family'
import type { Product } from '../../../payload-types'
import { courseEditorialChecklist, type EditorialCheck } from '../course-editorial-checklist'
import { useApiLekeres, type Lekeres } from './api-lekeres'

/**
 * A kurzus KÖZZÉTETT sora és a belőle számolt állapot, a lap tetejének és az
 * oldalsávnak közösen.
 *
 * Miért a REST: a bolt a fő sort nézi (src/lib/courses.ts), az űrlap viszont a
 * legutóbbi, akár automatikusan mentett piszkozatot tölti be. Autosave-es
 * mentésnél a fő sor nem változik (payload/dist/collections/operations/
 * utilities/update.js: piszkozatnál nincs db.updateOne), ezért a közzétett
 * állapot csak a `draft=false` olvasásból tudható. A kérés a Payload saját
 * REST-jén, a felhasználó sütijével fut, a read-access dönt; új végpont nincs.
 * A szerverkomponens mentés után nem renderelődik újra, a kliens tára igen.
 */

export interface KozzetettSor extends KozzetettKurzus {
  slug: string | null
  /** A fő sor utolsó írása: a közzététel ebből látja, átment-e. */
  updatedAt: unknown
  /** A teljes program(ok) azonosítója, amelynek a kurzus a része. */
  programIdk: number[]
}

export type KozzetettAllapot =
  { tipus: 'betoltes' } | { tipus: 'hiba' } | { tipus: 'kesz'; sor: KozzetettSor | null }

function rekord(ertek: unknown): ertek is Record<string, unknown> {
  return typeof ertek === 'object' && ertek !== null && !Array.isArray(ertek)
}

function szoveg(ertek: unknown): string | null {
  return typeof ertek === 'string' && ertek.trim().length > 0 ? ertek.trim() : null
}

/** A fő sor a `draft=false` válaszból (a még soha közzé nem tett sor is: `_status: 'draft'`). */
export function kozzetettSor(adat: unknown): KozzetettSor | null {
  if (!rekord(adat)) return null
  const programIdk = (Array.isArray(adat.parentCourses) ? adat.parentCourses : [])
    .map((szulo) => (rekord(szulo) ? szulo.id : szulo))
    .filter((id): id is number => typeof id === 'number')
  return {
    _status: adat._status,
    status: adat.status,
    unlisted: adat.unlisted,
    slug: szoveg(adat.slug),
    updatedAt: adat.updatedAt,
    programIdk,
  }
}

const KOZZETETT_MEZOK = ['_status', 'status', 'unlisted', 'slug', 'parentCourses', 'updatedAt']

export function useKozzetettKurzus(): {
  allapot: KozzetettAllapot
  frissit: () => Promise<Lekeres>
} {
  const { id, collectionSlug } = useDocumentInfo()
  const {
    config: {
      routes: { api },
    },
  } = useConfig()
  const params = new URLSearchParams({ depth: '0', draft: 'false' })
  for (const mezo of KOZZETETT_MEZOK) params.set(`select[${mezo}]`, 'true')
  const url =
    id === undefined || id === null
      ? null
      : formatAdminURL({ apiRoute: api, path: `/${collectionSlug}/${id}?${params.toString()}` })
  const { allapot, frissit } = useApiLekeres(url)
  if (url === null) return { allapot: { tipus: 'kesz', sor: null }, frissit }
  if (allapot.tipus !== 'kesz') return { allapot, frissit }
  return { allapot: { tipus: 'kesz', sor: kozzetettSor(allapot.adat) }, frissit }
}

/**
 * A teljes programok fő sora: a neve és a leckéi. A `parentCourses` mező
 * `maxDepth: 0` (src/fields/course-family.ts), a kapcsolat ezért csak
 * azonosítót ad; a sorok külön, a felhasználó jogosultságával futó
 * listakérésből jönnek. A témakurzus élesítésének őre a programok fő sorával
 * méri össze a leckéket, ezért `draft=false`. Betöltés vagy hiba alatt a
 * `sorok` null.
 */
function useProgramSorok(idk: readonly number[]): {
  tipus: Lekeres['tipus']
  sorok: ProgramSor[] | null
  frissit: () => Promise<Lekeres>
} {
  const {
    config: {
      routes: { api },
    },
  } = useConfig()
  const params = new URLSearchParams({
    depth: '0',
    draft: 'false',
    limit: '0',
    pagination: 'false',
  })
  for (const mezo of ['displayTitle', 'sku', 'modules', 'videos']) {
    params.set(`select[${mezo}]`, 'true')
  }
  idk.forEach((id, i) => params.set(`where[id][in][${i}]`, String(id)))
  const url =
    idk.length === 0
      ? null
      : formatAdminURL({ apiRoute: api, path: `/products?${params.toString()}` })
  const { allapot, frissit } = useApiLekeres(url)
  if (url === null) return { tipus: 'kesz', sorok: [], frissit }
  if (allapot.tipus !== 'kesz') return { tipus: allapot.tipus, sorok: null, frissit }
  if (!rekord(allapot.adat) || !Array.isArray(allapot.adat.docs)) {
    return { tipus: 'hiba', sorok: null, frissit }
  }
  const sorok = allapot.adat.docs.filter(
    (doc): doc is ProgramSor => rekord(doc) && typeof doc.id === 'number',
  )
  return { tipus: 'kesz', sorok, frissit }
}

/** A teljes programok közzétett címe. */
export function useProgramNevek(idk: readonly number[]): string[] {
  return (useProgramSorok(idk).sorok ?? [])
    .map((sor) => szoveg(sor.displayTitle) ?? szoveg(sor.sku))
    .filter((nev): nev is string => nev !== null)
}

/** Cím nélküli üres piszkozat (a félbehagyott „Új kurzus”). */
function ures(product: Partial<Product>): boolean {
  return ![product.displayTitle, product.sku].some((ertek) => szoveg(ertek) !== null)
}

export interface KurzusAllapotAdat {
  kozzetett: KozzetettAllapot
  frissit: () => Promise<Lekeres>
  /** Betöltés vagy hiba alatt null: amíg a közzétett sor nem ismert, nincs állapot. */
  allapot: KurzusAllapot | null
  /** A teendők a piszkozat-űrlapból, az élesítés („publish”) sora nélkül. */
  teendok: EditorialCheck[]
  product: Partial<Product>
}

export function useKurzusAllapot(): KurzusAllapotAdat {
  const fields = useFormFields(([mezok]) => mezok)
  const product = reduceFieldsToValues(fields, true) as Partial<Product>
  const { allapot: kozzetettSorAllapot, frissit: sortFrissit } = useKozzetettKurzus()
  const programok = useProgramSorok(parentCourseIdsOf(product))
  const { frissit: programokatFrissit } = programok
  const items = courseEditorialChecklist(product, new Date(), programok.sorok ?? undefined).items
  // A témakurzus lefedettség-teendője a programok sorából jön: amíg azok nem
  // ismertek, az állapot sem az (különben a hiányzó teendő miatt „kész”-nek
  // látszana, amit a szerver élesítéskor elutasít).
  const kozzetett: KozzetettAllapot =
    kozzetettSorAllapot.tipus === 'kesz' && programok.tipus !== 'kesz'
      ? { tipus: programok.tipus }
      : kozzetettSorAllapot
  const frissit = useCallback(async (): Promise<Lekeres> => {
    const [sor] = await Promise.all([sortFrissit(), programokatFrissit()])
    return sor
  }, [sortFrissit, programokatFrissit])
  const allapot =
    kozzetett.tipus === 'kesz'
      ? kurzusAllapot({ elo: vasarloiSor(kozzetett.sor), teendok: items, ures: ures(product) })
      : null
  return {
    kozzetett,
    frissit,
    allapot,
    teendok: items.filter((item) => item.key !== 'publish'),
    product,
  }
}
