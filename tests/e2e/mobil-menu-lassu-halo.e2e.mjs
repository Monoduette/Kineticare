/**
 * Mobilmenü lassú hálózaton: az ELSŐ koppintás nyit, elnyelt koppintás nélkül.
 *
 * MIT VÉD. A PostHog szerint a mobil halott kattintások 54%-a a fejléc
 * hamburgerére esett: lassú hálózaton a fejléc már látszott, de a nyitás egy
 * React `onClick` volt, és a hidratálásig (3–5 mp) a koppintás elveszett. A
 * menü 2026-10-16 óta natív popover (MobileNav.tsx): a böngésző nyitja, a
 * hidratálás előtt is. Ha valaki visszateszi a nyitást JavaScriptre, ez a
 * teszt bukik (ellenpróba: a 2026-10-16 előtti main-en mind a három oldalon
 * bukik, lásd a PR-t).
 *
 * PROFIL (a halott kattintás-elemzés lassított profilja): iPhone 14 emuláció,
 * CDP Network.emulateNetworkConditions (150 ms késleltetés, 1,6 Mbit/s le),
 * Emulation.setCPUThrottlingRate 4. Minden oldalt `domcontentloaded`-ig
 * töltünk, és AZONNAL koppintunk. Az első pointerdown időbélyegétől számítva
 * 500 ms-on belül nyitott fiókot kell látnunk egy képkockában (`:popover-open`,
 * régi böngészőn `details[open]`). A Playwright teljes idejét külön mérjük.
 *
 * Futtatás egy `next build` + `next start` példány ellen (adatbázissal, a menü
 * a CMS-ből jön):
 *   node tests/e2e/mobil-menu-lassu-halo.e2e.mjs <playwright/index.mjs> <alap-URL>
 * Opcionális: KC_BROWSER_EXECUTABLE a Chromium útvonalával.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [playwrightPath, baseUrl] = process.argv.slice(2)
assert.ok(playwrightPath && baseUrl, 'Használat: node <fájl> <playwright/index.mjs> <alap-URL>')
const { chromium, devices } = await import(pathToFileURL(path.resolve(playwrightPath)).href)

const OLDALAK = ['/', '/szolgaltatasok', '/rolunk']
const NYITASI_HATAR_MS = 500
// A hosszabb megfigyelés csak a késés és a nyitás hiányának elkülönítésére való.
const MEGFIGYELES_MS = 5000
const GOMB = '.kc-site-header__bar .kc-nav-mobile__toggle'

/**
 * A tap() és az evaluate() is visszatérhet a határidő után. A böngészőben
 * ezért már az oldal indulásakor figyeljük az első valódi koppintást. Az
 * event.timeStamp a főszálra várást is beleszámítja. Képkockánként egyszer
 * olvassuk a natív állapotot, elrendezésmérés és eseménybeavatkozás nélkül.
 */
function meresInditasa({ gomb, megfigyelesMs }) {
  function nyitva() {
    const fiok = document.getElementById('kc-mobile-menu')
    if (fiok && fiok.hasAttribute('popover') && typeof fiok.showPopover === 'function') {
      return fiok.matches(':popover-open')
    }
    const tartalek = document.querySelector('.kc-nav-mobile__fallback')
    if (tartalek) return tartalek.hasAttribute('open')
    // A natív popover előtti kód ellenpróbájához a régi állapotjelző is kell.
    return document.querySelector('.kc-nav-mobile__drawer')?.getAttribute('data-open') === 'true'
  }

  function elsoKoppintas(event) {
    if (!event.isTrusted || !document.querySelector(gomb)?.contains(event.target)) return
    window.removeEventListener('pointerdown', elsoKoppintas, true)
    const kezdet = event.timeStamp
    window.kcMenuMeres = new Promise((resolve) => {
      let keret
      const lejarat = window.setTimeout(() => {
        cancelAnimationFrame(keret)
        resolve({ ms: null, vegenNyitva: nyitva() })
      }, megfigyelesMs)
      function vizsgalat() {
        if (!nyitva()) {
          keret = requestAnimationFrame(vizsgalat)
          return
        }
        // A rAF argumentuma a hosszú feladat előtt is keletkezhetett.
        const ms = performance.now() - kezdet
        window.clearTimeout(lejarat)
        resolve({ ms })
      }
      keret = requestAnimationFrame(vizsgalat)
    })
  }
  window.addEventListener('pointerdown', elsoKoppintas, { capture: true, passive: true })
}

/**
 * Csak a vizsgált szerver felé mehet kérés (CLAUDE.md 15.): a PostHog, a
 * Barion, a Meta és minden más külső hívás elutasítva.
 */
async function csakSajatSzerver(context, alapUrl) {
  const sajat = new URL(alapUrl).origin
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === sajat ? route.continue() : route.abort(),
  )
}

const browser = await chromium.launch(
  process.env.KC_BROWSER_EXECUTABLE ? { executablePath: process.env.KC_BROWSER_EXECUTABLE } : {},
)
const hibak = []
try {
  for (const oldal of OLDALAK) {
    const context = await browser.newContext({ ...devices['iPhone 14'] })
    await csakSajatSzerver(context, baseUrl)
    const page = await context.newPage()
    await page.addInitScript(meresInditasa, { gomb: GOMB, megfigyelesMs: MEGFIGYELES_MS })
    const cdp = await context.newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })

    const indulas = Date.now()
    await page.goto(new URL(oldal, baseUrl).href, { waitUntil: 'domcontentloaded' })
    const dcl = Date.now() - indulas

    // Nincs várakozás a hidratálásra: a gomb a szerver-HTML-ben már ott van.
    const gomb = page.locator(GOMB).first()
    const doboz = await gomb.boundingBox()
    assert.ok(doboz, `${oldal}: a menügomb nem látszik DOMContentLoaded után`)
    const koppintas = performance.now()
    await page.touchscreen.tap(doboz.x + doboz.width / 2, doboz.y + doboz.height / 2)
    const meres = await page.evaluate(() => window.kcMenuMeres ?? null)
    const teljesIdo = Math.round(performance.now() - koppintas)
    let eredmeny
    if (!meres) {
      eredmeny = 'nem érkezett pointerdown a menügombra'
    } else if (meres.ms === null) {
      eredmeny = meres.vegenNyitva
        ? 'a megfigyelés végén nyitva, de nem volt mérhető nyitott képkocka'
        : `${MEGFIGYELES_MS} ms alatt nem láttunk nyitott fiókot`
    } else {
      eredmeny = `első nyitott képkocka ${meres.ms.toFixed(2)} ms`
    }
    const idoben = Number.isFinite(meres?.ms) && meres.ms >= 0 && meres.ms <= NYITASI_HATAR_MS
    console.log(`${oldal}: DOMContentLoaded ${dcl} ms, ${eredmeny}, Playwright ${teljesIdo} ms`)
    if (!idoben) hibak.push(`${oldal}: ${eredmeny}, határ ${NYITASI_HATAR_MS} ms`)
    await context.close()
  }
} finally {
  await browser.close()
}

assert.deepEqual(hibak, [], hibak.join('\n'))
console.log(
  `PASS: az első koppintás után ${NYITASI_HATAR_MS} ms-on belül látható a nyitott állapot`,
)
