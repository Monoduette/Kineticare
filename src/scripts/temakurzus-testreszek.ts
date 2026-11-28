/**
 * CLI: a teljes program átrendezése és a hat testrész-témakurzus létrehozása
 * a Katák „Kézrehab kurzus struktúra” táblázata szerint.
 *
 *   npm run temakurzus:testreszek
 *     → próbafutás; kiírja, mit tenne, és ha nem, miért nem.
 *   OWNER_TESTRESZEK_CONFIRM=igen npm run temakurzus:testreszek
 *     → tényleges írás: a program átrendezve és közzétéve (a leckék
 *       azonosítója, így a vevők haladása megmarad), a témakurzusok rejtett,
 *       ár nélküli piszkozatok.
 *
 * A PDF-ek az alkalmazás indulásakor kerülnek a témakurzusokba
 * (OWNER_TEMAKURZUS_ANYAG_CONFIRM, src/lib/temakurzus/segedanyag-import.ts).
 * Útmutató: docs/szerkesztoi-utmutato.md, „Témakurzus készítése”.
 */

import { pathToFileURL } from 'node:url'

import { getPayload } from 'payload'

import { createLogger } from '../lib/logger'
import { futtatTestreszek } from '../lib/temakurzus/testreszek-futtatas'
import config from '../payload.config'

const kapuNyitva = (nev: string): boolean => process.env[nev]?.trim().toLowerCase() === 'igen'

const log = createLogger({ script: 'temakurzus-testreszek' })

async function futtat(): Promise<void> {
  const dryRun = !kapuNyitva('OWNER_TESTRESZEK_CONFIRM')
  log.info(
    dryRun
      ? 'temakurzus-testreszek: PRÓBAFUTÁS (OWNER_TESTRESZEK_CONFIRM=igen nélkül semmi nem íródik).'
      : 'temakurzus-testreszek: ÉLES futás (OWNER_TESTRESZEK_CONFIRM=igen).',
  )
  const payload = await getPayload({ config })
  const eredmeny = await futtatTestreszek({ payload, dryRun, log })
  if (eredmeny.hiba) {
    process.exitCode = 1
    return
  }
  if (!dryRun) log.info('OWNER_TESTRESZEK_OK')
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  futtat()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error: unknown) => {
      log.error('temakurzus-testreszek: hiba történt.', {
        error: error instanceof Error ? error.message : String(error),
      })
      process.exit(1)
    })
}
