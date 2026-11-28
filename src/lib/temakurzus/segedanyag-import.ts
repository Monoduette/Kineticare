import { existsSync } from 'node:fs'
import path from 'node:path'

import type { Payload } from 'payload'

import { OTTHONI_COURSE_SKU } from '../curriculum/bunny-keszlet'
import {
  attachMaterial,
  COURSE_MATERIAL_SEEDS,
  COURSE_MATERIALS_SOURCE_DIR,
  findOrCreateCourseFile,
  normalizeLessonTitle,
  type CourseMaterialSeed,
} from '../course-materials-import'
import { logger } from '../logger'
import { TEMAK } from './testreszek'
import { temakurzusAzonositoi } from './terv'

/**
 * A hat testrész-témakurzus PDF-jei (src/lib/temakurzus/testreszek.ts), az
 * alkalmazás indulásakor, mert a védett fájlok kötete csak a `Kineticare`
 * appservice-en látszik (docs/deploy-railway.md 7. pont).
 *
 * Kapu: `OWNER_TEMAKURZUS_ANYAG_CONFIRM`
 *  - nincs beállítva: a lépés kimarad;
 *  - `proba`: csak naplózza, mit tenne („TENNÉ” sorok);
 *  - `igen`: ír. Idempotens: a már feltöltött fájlt (`transferKey`) és a már
 *    meglévő csatolást kihagyja.
 *
 * Miben más, mint a program betöltője (src/lib/course-materials-import.ts):
 * - A védett fájl egy kurzushoz kötött, ezért minden témakurzus SAJÁT
 *   másolatot kap (`transferKey`: a kurzus azonosítója és a fájl neve). A
 *   program fájlja a témakurzus vevőjének nem tölthető le.
 * - A témakurzus rejtett piszkozat: a betöltő a piszkozatba ír, és nem teszi
 *   közzé. A már közzétett témakurzust kihagyja, mert ott a piszkozat a
 *   szerkesztő félkész munkája is lehet.
 * - Leckéhez csak akkor csatol, ha a témakurzusban pontosan egy ilyen lecke
 *   van; különben kihagyja (egy másik testrész gyakorlatfüzete nem kerülhet a
 *   kurzushoz).
 */

export const TEMAKURZUS_ANYAG_GATE_ENV = 'OWNER_TEMAKURZUS_ANYAG_CONFIRM'

type Seed = Pick<CourseMaterialSeed, 'file' | 'label' | 'lesson'>

/**
 * A program fájljai. A Szakemberajánló a táblázat szerint a Bónuszok közé,
 * a DREAM TEAM lecke alá kerül (a programban a „Mikor fordulj orvoshoz” alatt
 * is ott van, mert a program betöltője ott keresi).
 */
export const TEMAKURZUS_SEGEDANYAGOK: readonly Seed[] = [
  ...COURSE_MATERIAL_SEEDS.filter(
    (seed) => seed.sku === OTTHONI_COURSE_SKU && seed.file !== 'szakemberajanlo.pdf',
  ),
  { file: 'szakemberajanlo.pdf', label: 'Szakemberajánló', lesson: 'dream team' },
]

type Row = Record<string, unknown>

function leckeTalalatok(modules: unknown, keresett: string): number {
  if (!Array.isArray(modules)) return 0
  return modules.reduce<number>((db, modul: unknown) => {
    const lessons = (modul as Row | null)?.lessons
    if (!Array.isArray(lessons)) return db
    return (
      db +
      lessons.filter((lecke: unknown) =>
        normalizeLessonTitle((lecke as Row | null)?.title).includes(keresett),
      ).length
    )
  }, 0)
}

/** Kell-e a fájl ehhez a témakurzushoz: kurzusszintű, vagy egyértelmű leckéje van. */
export function kellATemakurzusba(seed: Seed, modules: unknown): boolean {
  return seed.lesson === null || leckeTalalatok(modules, seed.lesson) === 1
}

export async function importTemakurzusSegedanyagok(
  payload: Payload,
  options: { gate?: string; sourceDir?: string } = {},
): Promise<void> {
  const gate = options.gate ?? process.env[TEMAKURZUS_ANYAG_GATE_ENV]
  if (gate !== 'igen' && gate !== 'proba') return
  const write = gate === 'igen'
  const sourceDir = options.sourceDir ?? path.resolve(COURSE_MATERIALS_SOURCE_DIR)
  const log = (msg: string, context: Record<string, unknown>) =>
    logger.info(`temakurzus-segédanyag: ${msg}`, { mod: write ? 'iras' : 'proba', ...context })

  for (const tema of TEMAK) {
    const { sku } = temakurzusAzonositoi(tema.cim)
    try {
      const found = await payload.find({
        collection: 'products',
        where: { sku: { equals: sku } },
        depth: 0,
        limit: 2,
        draft: true,
        overrideAccess: true,
      })
      const kurzus = found.docs[0]
      if (found.docs.length !== 1 || kurzus === undefined) {
        logger.warn('temakurzus-segédanyag: a témakurzus nem azonosítható, kimarad', {
          sku,
          talalat: found.docs.length,
        })
        continue
      }
      if (kurzus._status === 'published') {
        logger.warn(
          'temakurzus-segédanyag: a témakurzus már közzé van téve, kimarad. A PDF-eket ilyenkor az adminban kell csatolni.',
          { sku },
        )
        continue
      }

      let state: { modules?: unknown; materials?: unknown } = {
        modules: kurzus.modules,
        materials: kurzus.materials,
      }
      let changed = false
      for (const seed of TEMAKURZUS_SEGEDANYAGOK) {
        if (!kellATemakurzusba(seed, state.modules)) continue
        const filePath = path.join(sourceDir, seed.file)
        if (!existsSync(filePath)) {
          logger.warn('temakurzus-segédanyag: a forrásfájl hiányzik, kimarad', {
            fajl: seed.file,
          })
          continue
        }
        if (!write) {
          const plan = attachMaterial(state, seed, -1)
          log('TENNÉ: feltöltés és csatolás', {
            sku,
            fajl: seed.file,
            hova: plan.target ?? 'a kurzushoz',
          })
          continue
        }
        const fileId = await findOrCreateCourseFile(payload, {
          transferKey: `temakurzus-segedanyag:${kurzus.id}:${seed.file}`,
          label: seed.label,
          courseId: kurzus.id,
          filePath,
        })
        const result = attachMaterial(state, seed, fileId)
        state = { modules: result.modules, materials: result.materials }
        changed ||= result.changed
        log(result.changed ? 'csatolva' : 'MÁR csatolva, kihagyva', {
          sku,
          fajl: seed.file,
          hova: result.target ?? 'a kurzushoz',
        })
      }
      if (write && changed) {
        await payload.update({
          collection: 'products',
          id: kurzus.id,
          data: { modules: state.modules, materials: state.materials } as never,
          draft: true,
          depth: 0,
          overrideAccess: true,
        })
        log('a témakurzus piszkozata mentve (nincs közzétéve)', { sku })
      }
    } catch (error) {
      // Best-effort, mint minden induláskori lépés: a hiba nem állíthatja meg az appot.
      logger.error('temakurzus-segédanyag: a betöltés hibába futott, a kurzus kimarad', {
        sku,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
