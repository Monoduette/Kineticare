import type { Payload } from 'payload'

import { OTTHONI_COURSE_SKU } from '../curriculum/bunny-keszlet'
import type { Logger } from '../logger'
import type { Product } from '../../payload-types'
import type { Modul } from './modulok'
import { programAtrendezese, temaLeckeIdk, TEMAK, type ProgramAtrendezes } from './testreszek'
import { temakurzusAzonositoi, tervezdTemakurzust } from './terv'

/**
 * A program átrendezése és a hat témakurzus létrehozása
 * (src/scripts/temakurzus-testreszek.ts hívja; a szabály:
 * src/lib/temakurzus/testreszek.ts).
 *
 * Próbafutásban semmit nem ír, csak a tervet naplózza. Éles futásban:
 * 1. a programot átrendezi és közzéteszi (csak akkor, ha a legutóbbi változata
 *    közzétett, különben a mentés egy félkész piszkozatot is élesítene);
 * 2. a hat témakurzust a varázsló szabályával (`tervezdTemakurzust`) rejtett,
 *    ár nélküli piszkozatként hozza létre.
 *
 * Idempotens: a kész szerkezetű programhoz nem nyúl, és a már létező (Belső
 * azonosító vagy webcím szerint egyező) témakurzust kihagyja, így egy
 * szerkesztő által átírt kurzust sosem ír felül.
 */

export type TemaAllapot = 'LETREHOZANDO' | 'LETREHOZVA' | 'MAR_LETEZIK' | 'HIBA'

export interface TestreszekEredmeny {
  program: ProgramAtrendezes | { allapot: 'NINCS_PROGRAM' | 'PISZKOZAT'; uzenet: string }
  temak: { cim: string; allapot: TemaAllapot; uzenet: string; id: number | null }[]
  hiba: boolean
}

/** Próbafutásban az új DREAM TEAM leckének még nincs sor-azonosítója. */
const PROBA_ID = 'probafutas-uj-lecke'

function probaAzonositokkal(modulok: Modul[]): Modul[] {
  return modulok.map((modul) => ({
    ...modul,
    lessons: (modul.lessons ?? []).map((lecke) => (lecke.id ? lecke : { ...lecke, id: PROBA_ID })),
  }))
}

export async function futtatTestreszek(input: {
  payload: Payload
  dryRun: boolean
  log: Logger
}): Promise<TestreszekEredmeny> {
  const { payload, dryRun, log } = input
  const talalat = await payload.find({
    collection: 'products',
    where: { sku: { equals: OTTHONI_COURSE_SKU } },
    draft: true,
    depth: 0,
    limit: 2,
    overrideAccess: true,
    pagination: false,
  })
  if (talalat.docs.length !== 1) {
    const uzenet = `A teljes program („${OTTHONI_COURSE_SKU}”) nem azonosítható (${talalat.docs.length} találat). Nem írok semmit.`
    log.warn(uzenet)
    return { program: { allapot: 'NINCS_PROGRAM', uzenet }, temak: [], hiba: true }
  }
  const legutobbi = talalat.docs[0]
  if (legutobbi._status !== 'published') {
    const uzenet =
      'A teljes programnak közzé nem tett piszkozata van. Előbb tedd közzé vagy vesd el, mert az átrendezés élesítené. Nem írok semmit.'
    log.warn(uzenet)
    return { program: { allapot: 'PISZKOZAT', uzenet }, temak: [], hiba: true }
  }

  const atrendezes = programAtrendezese(legutobbi.modules)
  log.info(atrendezes.uzenet)
  if (atrendezes.allapot === 'HIBA') {
    return { program: atrendezes, temak: [], hiba: true }
  }

  let program: Product = legutobbi
  if (atrendezes.allapot === 'ATRENDEZENDO' && !dryRun) {
    program = await payload.update({
      collection: 'products',
      id: legutobbi.id,
      data: { modules: atrendezes.modulok, _status: 'published' },
      depth: 0,
      overrideAccess: true,
    })
    log.info('temakurzus-testreszek: a program átrendezve és közzétéve.', { id: program.id })
  }
  const szulo: Product = dryRun
    ? { ...legutobbi, modules: probaAzonositokkal(atrendezes.modulok) }
    : program

  const temak: TestreszekEredmeny['temak'] = []
  for (const tema of TEMAK) {
    const { sku, slug } = temakurzusAzonositoi(tema.cim)
    const letezo = await payload.find({
      collection: 'products',
      where: {
        or: [{ sku: { equals: sku } }, ...(slug === null ? [] : [{ slug: { equals: slug } }])],
      },
      draft: true,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
    })
    if (letezo.docs.length > 0) {
      const uzenet = `„${tema.cim}”: már létezik (Belső azonosító vagy webcím szerint), kihagyom.`
      log.info(uzenet)
      temak.push({ cim: tema.cim, allapot: 'MAR_LETEZIK', uzenet, id: letezo.docs[0].id })
      continue
    }
    const { idk, hianyzo } = temaLeckeIdk(tema, szulo.modules)
    const terv =
      hianyzo.length > 0
        ? null
        : tervezdTemakurzust({ szulo, cim: tema.cim, leckeIdk: idk, letezoSkuVagySlug: false })
    if (terv === null || terv.allapot !== 'LETREHOZANDO' || terv.adat === undefined) {
      const ok =
        terv === null
          ? `hiányzó leckék: ${hianyzo.join(', ')}`
          : terv.allapot === 'HIBAS'
            ? (terv.hiba?.uzenet ?? 'ismeretlen ok')
            : 'ismeretlen ok'
      const uzenet = `„${tema.cim}” (${tema.lap}): nem hozható létre, ${ok}`
      log.warn(uzenet)
      temak.push({ cim: tema.cim, allapot: 'HIBA', uzenet, id: null })
      continue
    }
    if (dryRun) {
      const uzenet = `„${tema.cim}” (${tema.lap}): rejtett piszkozatként létrehozandó, ${terv.leckeSzam} lecke, ár nélkül.`
      log.info(uzenet)
      temak.push({ cim: tema.cim, allapot: 'LETREHOZANDO', uzenet, id: null })
      continue
    }
    const letrehozott = await payload.create({
      collection: 'products',
      data: terv.adat,
      draft: true,
      overrideAccess: true,
    })
    const uzenet = `„${tema.cim}” (${tema.lap}): rejtett piszkozat elkészült, ${terv.leckeSzam} lecke.`
    log.info(uzenet, { id: letrehozott.id })
    temak.push({ cim: tema.cim, allapot: 'LETREHOZVA', uzenet, id: letrehozott.id })
  }
  return { program: atrendezes, temak, hiba: temak.some((t) => t.allapot === 'HIBA') }
}
