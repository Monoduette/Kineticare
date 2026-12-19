import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * ADMIN TÉMA-RÉTEG ŐR — a src/app/(payload)/custom.scss végén álló,
 * az EGÉSZ Payload-adminra ható téma-réteg gépi párja (admin-audit CS1,
 * K02–K11, K30, K31; 2026-09-22; a Kineticare tervezési nyelve az egész
 * adminon: 2026-12-19).
 *
 * Mit véd:
 *   1. a szakasz rétegen KÍVÜL áll (a Payload CSS-e a @layer payload-default
 *      rétegben van, a rétegen kívüli szabály ezért nyer), és a Statisztika
 *      `.kc-adminstat` blokkja UTÁN, hogy annak regexes őrei érintetlenek
 *      maradjanak (statisztika-elrendezes.test.tsx, statisztika-diagram-tick.test.ts);
 *   2. a kontraszt-bizonyítás előfeltétele: az admin CSAK világos témát
 *      ismer (payload.config.ts `theme: 'light'`), és a fájlban nincs halott
 *      sötét-témás szabály. Ha valaki a témaválasztót visszakapcsolná, a
 *      sötét témán semmi nem volna mérve, ezért ez az őr hangosan bukik;
 *   3. minden `--kc-a-*` token, amelyre az admin-komponensek és a téma-réteg
 *      hivatkoznak, definiálva van (egy átnevezés vagy elgépelés némán üres
 *      `var()`-t adna), és a méretek a három betűméret lépcsőjén állnak;
 *   4. a Payload változóinak leképezése után minden szöveg ≥ 4,5:1, a
 *      mezőhatár és a fókuszgyűrű ≥ 3:1 a Payload VALÓDI háttérszínein
 *      (WCAG 2.2 SC 1.4.3, 1.4.11, 2.4.7);
 *   5. a közös osztályok (.kc-a-badge, .kc-a-dot, .kc-a-button, a Payload
 *      gombjai, .kc-admin-notice) a szabályukban ténylegesen álló színpárral
 *      tartják a küszöböt, és a gombok a 44 px-es célfelületet kapják;
 *   6. a vizsgáló függvény nem vakon zöld: szintetikus gyenge tokenre bukik.
 *
 * A háttérszíneket a teszt a node_modules/@payloadcms/ui colors.scss-éből
 * oldja fel, és a jegyzőkönyvben rögzített referencia-értékeket ez ellen
 * egyezteti: ha a pinned Payload színei változnának, az őr hangosan bukik.
 */

const REPO = process.cwd()
const olvas = (...reszek: string[]): string => readFileSync(join(REPO, ...reszek), 'utf8')

const CUSTOM_SCSS = olvas('src', 'app', '(payload)', 'custom.scss')
const PAYLOAD_CONFIG = olvas('src', 'payload.config.ts')
const PAYLOAD_SCSS = ['node_modules', '@payloadcms', 'ui', 'dist', 'scss']
const COLORS_SCSS = olvas(...PAYLOAD_SCSS, 'colors.scss')
const APP_SCSS = olvas(...PAYLOAD_SCSS, 'app.scss')

/** A téma-réteg fejkommentjének azonosító sora. */
const SZAKASZ_JEL = 'ADMIN TÉMA-RÉTEG'

// ───────────────────────────────────────────────────────────────────────────
// 1. KONTRASZT-MOTOR — a WCAG 2.2 normatív definíciója
//    https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
//    https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio
// ───────────────────────────────────────────────────────────────────────────

type RGB = readonly [number, number, number]

function hexRgb(hex: string): RGB {
  const jel = hex.trim().replace('#', '').toLowerCase()
  if (!/^[0-9a-f]{6}$/.test(jel)) {
    throw new Error(`nem hatjegyű hexa szín: ${hex}`)
  }
  return [
    Number.parseInt(jel.slice(0, 2), 16),
    Number.parseInt(jel.slice(2, 4), 16),
    Number.parseInt(jel.slice(4, 6), 16),
  ]
}

function rgbHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

function luminancia([r, g, b]: RGB): number {
  const csatorna = (c: number): number => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * csatorna(r) + 0.7152 * csatorna(g) + 0.0722 * csatorna(b)
}

/** Kontraszt-arány két hexa színre, két tizedesre kerekítve. */
function arany(elo: string, hatter: string): number {
  const a = luminancia(hexRgb(elo))
  const b = luminancia(hexRgb(hatter))
  const [vilagos, sotet] = a >= b ? [a, b] : [b, a]
  return Math.round(((vilagos + 0.05) / (sotet + 0.05)) * 100) / 100
}

interface Par {
  elo: string
  hatter: string
  kuszob: number
  mire: string
}

interface Bukas extends Par {
  ertek: number
}

/**
 * A vizsgáló: minden párt kiszámol, és a küszöb alattiakat adja vissza.
 * A tesztek ezt hívják a valódi tokenekre, és a negatív eset egy szintetikus,
 * gyenge tokenre is (ott bukást KELL jeleznie).
 */
function vizsgal(parok: readonly Par[]): Bukas[] {
  return parok
    .map((p) => ({ ...p, ertek: arany(p.elo, p.hatter) }))
    .filter((p) => p.ertek < p.kuszob)
}

// ───────────────────────────────────────────────────────────────────────────
// 2. A PAYLOAD VALÓDI SZÍNEI (colors.scss + app.scss), világos téma
// ───────────────────────────────────────────────────────────────────────────

const kommentNelkul = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** `--color-<csalad>-<n>: rgb(r, g, b)` → hexa, a :root blokkból. */
function nyersPaletta(): Record<string, string> {
  const ki: Record<string, string> = {}
  for (const t of COLORS_SCSS.matchAll(/(--color-[a-z]+-\d+):\s*rgb\((\d+),\s*(\d+),\s*(\d+)\)/g)) {
    ki[t[1]] = rgbHex([Number(t[2]), Number(t[3]), Number(t[4])])
  }
  return ki
}

/** A Payload core világos téma-tokenjei hexára oldva (a :root leképezése). */
function payloadVilagos(): Record<string, string> {
  const paletta = nyersPaletta()
  const gyoker = /:root\s*\{([\s\S]*?)\n {2}\}/.exec(COLORS_SCSS)?.[1] ?? ''
  const ki: Record<string, string> = {}
  for (const t of gyoker.matchAll(/(--theme-[a-z]+-\d+):\s*var\((--color-[a-z]+-\d+)\)/g)) {
    const hex = paletta[t[2]]
    if (hex !== undefined) ki[t[1]] = hex
  }
  return ki
}

/**
 * A jegyzőkönyvben (custom.scss) rögzített core-referenciák. A teszt ezeket
 * NEM hiszi el: a colors.scss-ből feloldott értékkel egyezteti.
 */
const REFERENCIA: Record<string, string> = {
  '--theme-elevation-0': '#ffffff',
  '--theme-elevation-300': '#b5b5b5',
  '--theme-elevation-1000': '#000000',
}

// ───────────────────────────────────────────────────────────────────────────
// 3. A TÉMA-RÉTEG A custom.scss-BŐL
// ───────────────────────────────────────────────────────────────────────────

function szakasz(): string {
  const kezdet = CUSTOM_SCSS.indexOf(SZAKASZ_JEL)
  expect(kezdet, `a custom.scss-ben nincs „${SZAKASZ_JEL}” szakasz`).toBeGreaterThan(-1)
  const nyito = CUSTOM_SCSS.lastIndexOf('/*', kezdet)
  return CUSTOM_SCSS.slice(nyito)
}

/** A szakasz `:root { … }` blokkja: a tokenek és a Payload-leképezés. */
function gyokerBlokk(): string {
  return /(?:^|\n):root\s*\{([^}]*)\}/.exec(kommentNelkul(szakasz()))?.[1] ?? ''
}

/** A :root deklarációi: név → nyers érték. */
function gyokerDeklaraciok(): Record<string, string> {
  const ki: Record<string, string> = {}
  for (const t of gyokerBlokk().matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    ki[t[1]] = t[2].trim().replace(/\s+/g, ' ')
  }
  return ki
}

/**
 * A ténylegesen érvényes színek: a core világos leképezése, rajta a :root
 * felülírásai. A `var(--x)` értéket a már feloldott színre képezi; a nem
 * hexára oldódó (betű, méret) deklarációk kimaradnak.
 */
function hatalyos(): Record<string, string> {
  const ki: Record<string, string> = { ...payloadVilagos() }
  const dekl = gyokerDeklaraciok()
  for (let kor = 0; kor < 3; kor += 1) {
    for (const [nev, ertek] of Object.entries(dekl)) {
      if (/^#[0-9a-fA-F]{6}$/.test(ertek)) ki[nev] = ertek.toLowerCase()
      const hivatkozas = /^var\((--[\w-]+)\)$/.exec(ertek)?.[1]
      if (hivatkozas !== undefined && ki[hivatkozas] !== undefined) ki[nev] = ki[hivatkozas]
    }
  }
  return ki
}

/** Egy szabályblokk törzse a szakaszból, pontos szelektor szerint. */
function szabaly(szelektor: string): string {
  const tiszta = kommentNelkul(szakasz())
  const i = tiszta.indexOf(`${szelektor} {`)
  expect(i, `nincs „${szelektor}” szabály a téma-rétegben`).toBeGreaterThan(-1)
  const vege = tiszta.indexOf('}', i)
  return tiszta.slice(i, vege)
}

/** Egy deklaráció színe a szabályból (`color`, `background`, `--bg-color` …), hexára oldva. */
function szin(torzs: string, tulajdonsag: string, szinek: Record<string, string>): string {
  const ertek = new RegExp(
    `(?:^|[\\s;{])${tulajdonsag}:\\s*(?:2px solid )?var\\((--[\\w-]+)\\)`,
  ).exec(torzs)?.[1]
  expect(ertek, `nincs ${tulajdonsag} a szabályban: ${torzs.slice(0, 60)}`).toBeDefined()
  const hex = szinek[ertek ?? '']
  expect(hex, `${String(ertek)} nem oldódik hexára`).toBeDefined()
  return hex ?? ''
}

// ───────────────────────────────────────────────────────────────────────────
// 4. A PÁROK
// ───────────────────────────────────────────────────────────────────────────

const SZOVEG_TOKENEK = [
  '--theme-elevation-400',
  '--theme-elevation-450',
  '--theme-elevation-500',
  '--theme-elevation-550',
  '--theme-elevation-800',
  '--theme-error-500',
  '--theme-success-500',
] as const

/**
 * Háttérszerepek: mező, kártya és lenyíló (elevation-0), a lap földje
 * (--theme-bg), sor- és sávháttér (50), csak olvasható mező és hover-sor (100).
 */
const HATTEREK = [
  '--theme-elevation-0',
  '--theme-bg',
  '--theme-elevation-50',
  '--theme-elevation-100',
] as const

/** A fókuszgyűrű színe a --accessibility-outline-ból. */
function gyuruSzin(szinek: Record<string, string>): string {
  const gyuru = /^2px solid var\((--[\w-]+)\)$/.exec(
    gyokerDeklaraciok()['--accessibility-outline'] ?? '',
  )?.[1]
  expect(gyuru, 'a --accessibility-outline nem 2px solid var(--…)').toBeDefined()
  return szinek[gyuru ?? '']
}

function parok(szinek: Record<string, string>): Par[] {
  const ki: Par[] = []
  for (const hatter of HATTEREK) {
    for (const token of SZOVEG_TOKENEK) {
      ki.push({
        elo: szinek[token],
        hatter: szinek[hatter],
        kuszob: 4.5,
        mire: `${token} szöveg a ${hatter} háttéren`,
      })
    }
    ki.push(
      {
        elo: szinek['--kc-admin-field-border'],
        hatter: szinek[hatter],
        kuszob: 3,
        mire: `--kc-admin-field-border mezőhatár a ${hatter} háttéren`,
      },
      {
        elo: gyuruSzin(szinek),
        hatter: szinek[hatter],
        kuszob: 3,
        mire: `fókuszgyűrű a ${hatter} háttéren`,
      },
    )
  }
  return ki
}

const hiba = (b: Bukas): string =>
  `${b.mire}: ${b.elo} / ${b.hatter} = ${String(b.ertek)}:1 < ${String(b.kuszob)}`

// ───────────────────────────────────────────────────────────────────────────
// 5. TESZTEK
// ───────────────────────────────────────────────────────────────────────────

describe('a kontraszt-motor önmagán (WCAG 2.2 ismert értékei)', () => {
  it('a szélső esetek pontosak', () => {
    expect(arany('#000000', '#ffffff')).toBe(21)
    expect(arany('#ffffff', '#ffffff')).toBe(1)
    expect(arany('#767676', '#ffffff')).toBe(4.54)
  })
})

describe('a téma-réteg helye a custom.scss-ben', () => {
  it('a szakasz a Statisztika .kc-adminstat szabályai UTÁN áll', () => {
    const kezdet = CUSTOM_SCSS.indexOf(SZAKASZ_JEL)
    const tiszta = kommentNelkul(CUSTOM_SCSS)
    const utolsoStat = tiszta.lastIndexOf('.kc-adminstat')
    expect(utolsoStat).toBeGreaterThan(-1)
    expect(kommentNelkul(CUSTOM_SCSS.slice(0, kezdet)).length).toBeGreaterThan(utolsoStat)
  })

  it('rétegen KÍVÜL áll: a szakaszban nincs @layer, és 0-s zárójel-mélységen kezdődik', () => {
    expect(kommentNelkul(szakasz())).not.toMatch(/@layer\b/)
    const elotte = kommentNelkul(CUSTOM_SCSS.slice(0, CUSTOM_SCSS.indexOf(SZAKASZ_JEL)))
    const melyseg = [...elotte].reduce((m, c) => m + (c === '{' ? 1 : c === '}' ? -1 : 0), 0)
    expect(melyseg).toBe(0)
  })

  it('az egyetlen !important a react-select fókuszán áll', () => {
    const tiszta = kommentNelkul(szakasz())
    const talalatok = [...tiszta.matchAll(/!important/g)]
    expect(talalatok).toHaveLength(1)
    expect(szabaly('.react-select .rs__control--is-focused')).toContain('!important')
  })
})

describe('a mérés előfeltétele: csak világos téma', () => {
  it('a Payload-konfiguráció a világos témát rögzíti, és a CSS-ben nincs sötét-témás szabály', () => {
    // A kontraszt-bizonyítás csak a világos palettára készült. Ha a
    // témaválasztó visszatérne, a sötét témán semmi nem volna mérve.
    expect(PAYLOAD_CONFIG).toMatch(/\n {4}theme: 'light',\n/)
    expect(kommentNelkul(CUSTOM_SCSS)).not.toMatch(/data-theme=['"]?dark/)
  })
})

describe('a Payload referenciái egyeznek a pinned colors.scss-sel és app.scss-sel', () => {
  it('a core világos színei', () => {
    const core = payloadVilagos()
    for (const [token, hex] of Object.entries(REFERENCIA)) {
      expect(core[token], `${token} a colors.scss-ben`).toBe(hex)
    }
  })

  it('a felülírt változók a core-ban léteznek, és a --theme-text az elevation-800-ról számol', () => {
    expect(APP_SCSS).toMatch(/--accessibility-outline:\s*2px solid var\(--theme-text\)/)
    expect(APP_SCSS).toMatch(/--theme-text:\s*var\(--theme-elevation-800\)/)
    expect(APP_SCSS).toMatch(/--theme-bg:\s*var\(--theme-elevation-0\)/)
    expect(APP_SCSS).toMatch(/--theme-input-bg:\s*var\(--theme-elevation-0\)/)
    expect(APP_SCSS).toMatch(/--font-body:/)
    expect(APP_SCSS).toMatch(/--style-radius-s:/)
  })
})

describe('a közös tokenek (vezetői terv, közös szerződés 2.)', () => {
  // A lista- és a szerkesztő-komponensek CSAK ezekre hivatkoznak: egy
  // átnevezett vagy elgépelt token némán üres var()-t adna (eltűnő szín,
  // keret, térköz), és ezt semmilyen kontraszt-számolás nem venné észre.
  it('minden var(--kc-a-*) hivatkozás a custom.scss :root-jában definiált tokenre mutat', () => {
    const forrasok = [
      join('src', 'app', '(payload)', 'custom.scss'),
      ...readdirSync(join(REPO, 'src', 'components', 'admin'), { recursive: true })
        .map(String)
        .filter((ut) => /\.(css|scss|tsx?)$/.test(ut))
        .map((ut) => join('src', 'components', 'admin', ut)),
    ]
    const definialt = new Set(Object.keys(gyokerDeklaraciok()))
    const hivatkozasok = forrasok.flatMap((ut) =>
      [...olvas(ut).matchAll(/var\((--kc-a-[\w-]+)/g)].map((t) => ({ ut, token: t[1] })),
    )
    // A felderítés nem üresült ki: a lista és a szerkesztő is ezekkel rajzol.
    expect(new Set(hivatkozasok.map((h) => h.ut)).size).toBeGreaterThan(3)
    const hianyzo = hivatkozasok
      .filter((h) => !definialt.has(h.token))
      .map((h) => `${h.ut}: ${h.token}`)
    expect(hianyzo).toEqual([])
  })

  it('a méretek a 13-as gyökérhez igazított egységben, a három betűméret L 32 / M 18 / S 16', () => {
    const dekl = gyokerDeklaraciok()
    expect(dekl['--kc-a-px']).toBe('calc(1rem / 13)')
    const px = (nev: string): number => {
      const n = /^calc\((\d+) \* var\(--kc-a-px\)\)$/.exec(dekl[nev] ?? '')?.[1]
      expect(n, `${nev} nem calc(N * var(--kc-a-px))`).toBeDefined()
      return Number(n)
    }
    expect([px('--kc-a-font-l'), px('--kc-a-font-m'), px('--kc-a-font-s')]).toEqual([32, 18, 16])
    expect([px('--kc-a-radius-m'), px('--kc-a-radius-l')]).toEqual([8, 12])
    expect(['1', '2', '3', '4', '5', '6', '7'].map((i) => px(`--kc-a-space-${i}`))).toEqual([
      4, 8, 12, 16, 24, 32, 48,
    ])
    expect(px('--kc-a-target')).toBe(44)
    expect(dekl['--kc-a-font-heading']).toMatch(/^'Tenor Sans'/)
    expect(dekl['--kc-a-font-body']).toMatch(/^'Nunito Sans'/)
  })
})

describe('a Payload-leképezés után (SC 1.4.3, 1.4.11, 2.4.7)', () => {
  const szinek = hatalyos()

  it('minden vizsgált token hexára oldódik', () => {
    const kell = [...SZOVEG_TOKENEK, ...HATTEREK, '--kc-admin-field-border']
    const hianyzo = kell.filter((t) => szinek[t] === undefined)
    expect(hianyzo, `nincs érték: ${hianyzo.join(', ')}`).toEqual([])
  })

  it('szöveg ≥ 4,5:1, mezőhatár és fókuszgyűrű ≥ 3:1 a Payload valódi hátterein', () => {
    expect(vizsgal(parok(szinek)).map(hiba)).toEqual([])
  })
})

describe('a közös osztályok színpárjai a szabályukból számolva', () => {
  const sz = hatalyos()
  const fekvo = sz['--kc-a-surface']

  it('a .kc-a-badge négy tónusa ≥ 4,5:1 (félkövér S szöveg)', () => {
    const parok: Par[] = ['siker', 'info', 'figyelem', 'semleges'].map((tonus) => {
      const t = szabaly(`.kc-a-badge--${tonus}`)
      return {
        elo: szin(t, 'color', sz),
        hatter: szin(t, 'background', sz),
        kuszob: 4.5,
        mire: `${tonus} jelvény`,
      }
    })
    expect(vizsgal(parok).map(hiba)).toEqual([])
  })

  it('a .kc-a-dot négy tónusa ≥ 3:1 a fehér soron és a tint hover-soron (SC 1.4.11)', () => {
    const parok: Par[] = ['siker', 'info', 'figyelem', 'semleges'].flatMap((tonus) => {
      const potty = szin(szabaly(`.kc-a-dot--${tonus}`), 'background', sz)
      return [fekvo, sz['--kc-a-tint']].map((hatter) => ({
        elo: potty,
        hatter,
        kuszob: 3,
        mire: `${tonus} pötty`,
      }))
    })
    expect(vizsgal(parok).map(hiba)).toEqual([])
  })

  it('a .kc-a-button és a Payload primary/secondary gombja: felirat ≥ 4,5:1 minden állapotban', () => {
    const elsodleges = szabaly('.kc-a-button--primary')
    const payloadPrimary = szabaly('.btn--style-primary')
    const payloadSecondary = szabaly('.btn--style-secondary')
    const letiltott = szabaly(
      '.btn--style-primary.btn--disabled,\n.btn--style-secondary.btn--disabled',
    )
    const tiltott = szabaly(".kc-a-button:disabled,\n.kc-a-button[aria-disabled='true']")
    const parok: Par[] = [
      {
        elo: szin(elsodleges, 'color', sz),
        hatter: szin(elsodleges, 'background', sz),
        kuszob: 4.5,
        mire: 'primary',
      },
      {
        elo: szin(payloadPrimary, '--color', sz),
        hatter: szin(payloadPrimary, '--bg-color', sz),
        kuszob: 4.5,
        mire: 'Payload primary',
      },
      {
        elo: szin(payloadPrimary, '--hover-color', sz),
        hatter: szin(payloadPrimary, '--hover-bg', sz),
        kuszob: 4.5,
        mire: 'Payload primary hover',
      },
      {
        elo: szin(payloadSecondary, '--color', sz),
        hatter: sz['--theme-bg'],
        kuszob: 4.5,
        mire: 'Payload secondary a lapon',
      },
      {
        elo: szin(payloadSecondary, '--btn-border', sz),
        hatter: sz['--theme-bg'],
        kuszob: 3,
        mire: 'Payload secondary kerete',
      },
      {
        elo: szin(payloadSecondary, '--hover-color', sz),
        hatter: szin(payloadSecondary, '--hover-bg', sz),
        kuszob: 4.5,
        mire: 'Payload secondary hover',
      },
      {
        elo: szin(letiltott, '--color', sz),
        hatter: szin(letiltott, '--bg-color', sz),
        kuszob: 4.5,
        mire: 'Payload letiltott felirat',
      },
      {
        elo: szin(letiltott, '--btn-border', sz),
        hatter: szin(letiltott, '--bg-color', sz),
        kuszob: 3,
        mire: 'Payload letiltott keret',
      },
      {
        elo: szin(tiltott, 'color', sz),
        hatter: szin(tiltott, 'background', sz),
        kuszob: 4.5,
        mire: 'letiltott felirat',
      },
      {
        elo: szin(tiltott, 'border-color', sz),
        hatter: szin(tiltott, 'background', sz),
        kuszob: 3,
        mire: 'letiltott keret',
      },
      {
        elo: szin(szabaly('.kc-a-button--ghost'), 'color', sz),
        hatter: sz['--kc-a-paper'],
        kuszob: 4.5,
        mire: 'ghost a paperen',
      },
    ]
    expect(vizsgal(parok).map(hiba)).toEqual([])
  })

  it('a gombok célfelülete a 44 px-es token, a folyamatban-állapot nem halványít', () => {
    expect(szabaly('.kc-a-button')).toMatch(/min-height:\s*var\(--kc-a-target\)/)
    expect(
      szabaly(
        '.btn--style-primary:not(.btn--icon-only),\n.btn--style-secondary:not(.btn--icon-only)',
      ),
    ).toMatch(/min-height:\s*var\(--kc-a-target\)/)
    // Az áttetszőség a feliratot is olvashatatlanná mossa (ui.css letiltott gomb).
    expect(szabaly(".kc-a-button[aria-busy='true']")).not.toMatch(/opacity/)
    expect(szabaly(".kc-a-button:disabled,\n.kc-a-button[aria-disabled='true']")).not.toMatch(
      /opacity/,
    )
  })

  it('a .kc-admin-notice két változata: szöveg ≥ 4,5:1, határ és linkgyűrű ≥ 3:1', () => {
    const alap = szabaly('.kc-admin-notice')
    const figyelem = szabaly('.kc-admin-notice--figyelem')
    const szoveg = szin(alap, 'color', sz)
    const parok: Par[] = [alap, figyelem].flatMap((t, i) => {
      const nev = i === 0 ? 'tájékoztató' : 'figyelem'
      const jelzo = szin(t, '--kc-admin-notice-accent', sz)
      const hatter = szin(t, '--kc-admin-notice-bg', sz)
      return [
        { elo: szoveg, hatter, kuszob: 4.5, mire: `${nev}: szöveg` },
        { elo: jelzo, hatter, kuszob: 3, mire: `${nev}: határ a dobozon` },
        { elo: jelzo, hatter: sz['--theme-bg'], kuszob: 3, mire: `${nev}: határ a lapon` },
        { elo: jelzo, hatter: fekvo, kuszob: 3, mire: `${nev}: határ a kártyán` },
        { elo: gyuruSzin(sz), hatter, kuszob: 3, mire: `${nev}: link fókuszgyűrűje` },
      ]
    })
    expect(vizsgal(parok).map(hiba)).toEqual([])
  })
})

describe('stílusszerződés: a régebbi közös osztályok', () => {
  it('.kc-admin-input: mezőhatár, mezőháttér, szöveg, ≥ 40 px, fókusz, letiltott állapot', () => {
    const alap = szabaly('.kc-admin-input')
    expect(alap).toMatch(/border:\s*1px solid var\(--kc-admin-field-border\)/)
    expect(alap).toMatch(/background:\s*var\(--theme-input-bg\)/)
    expect(alap).toMatch(/color:\s*var\(--theme-elevation-800\)/)
    expect(alap).toMatch(/min-height:\s*max\(40px,/)
    expect(alap).toMatch(/font:\s*inherit/)
    expect(szabaly('.kc-admin-input::placeholder')).toMatch(/color:\s*var\(--theme-elevation-400\)/)
    expect(szabaly('.kc-admin-input:focus-visible')).toMatch(
      /outline:\s*var\(--accessibility-outline\)/,
    )
    expect(kommentNelkul(szakasz())).toMatch(
      /\.kc-admin-input:disabled,\s*\.kc-admin-input\[readonly\]\s*\{[^}]*border-color:\s*transparent/,
    )
  })

  it('.kc-admin-notice: S betű, 1,6-os sor, 24 px-es célú linkek aláhúzással', () => {
    const alap = szabaly('.kc-admin-notice')
    expect(alap).toMatch(/font-size:\s*var\(--kc-a-font-s\)/)
    expect(alap).toMatch(/line-height:\s*1\.6/)
    const linkek = szabaly('.kc-admin-notice__linkek a')
    expect(linkek).toMatch(/min-height:\s*24px/)
    expect(linkek).toMatch(/text-decoration:\s*underline/)
    expect(szabaly('.kc-admin-notice__linkek a:focus-visible')).toMatch(
      /outline:\s*var\(--accessibility-outline\)/,
    )
  })

  it('a mezőleírás S betűméretű, 1,5-ös sormagasságú és mértékkel áll, az ármező leírásán is', () => {
    // A webshop-bővítmény ármezőjének saját, rétegen kívüli (0,2,0)-s
    // max-width szabálya van (plugin-ecommerce ui/PriceInput/index.css):
    // a szelektorlistának azt is le kell fednie, különben 96 karakteres sor.
    const talalat =
      /\.field-description,\s*\.custom-view-description,\s*\.field-type\.formattedPrice \.formattedPriceDescription\s*\{([^}]*)\}/.exec(
        kommentNelkul(szakasz()),
      )
    expect(talalat, 'nincs a mezőleírás-szabály a várt szelektorlistával').not.toBeNull()
    const leiras = talalat?.[1] ?? ''
    expect(leiras).toMatch(/font-size:\s*var\(--kc-a-font-s\)/)
    expect(leiras).toMatch(/line-height:\s*1\.5/)
    expect(leiras).toMatch(/max-width:\s*34em/)
  })
})

describe('mért regressziók ellen', () => {
  const tiszta = (): string => kommentNelkul(szakasz()).replace(/\s+/g, ' ')

  it('a globális link-fókusz :where()-rel nulla specifikusságú, így a saját komponensek gyűrűje nyer', () => {
    // A .kc-adminstat, a videótár és a .kc-admin-notice saját fókuszgyűrűje
    // (0,2,1)-es szelektor; a korábbi (0,3,1)-es globális szabály felülírta.
    expect(tiszta()).toMatch(
      /:where\(a:not\(\.step-nav__home\):not\(\.app-header__account\)\):focus-visible \{/,
    )
    expect(tiszta()).not.toMatch(
      /(^|[\s,}])a:not\(\.step-nav__home\):not\(\.app-header__account\):focus-visible/,
    )
  })

  it('a fejléc Fiók-ikonja ≥ 3:1 nyugalomban és aktív állapotban (SC 1.4.11)', () => {
    // Mérve: a core graphic-account sziluettje fehéren 1,54:1, aktívan 2,84:1.
    const css = tiszta()
    expect(css).toMatch(
      /\.graphic-account:not\(\.graphic-account--active\):not\(:hover\) \.graphic-account__bg \{ stroke: var\(--kc-admin-field-border\); \}/,
    )
    expect(css).toMatch(/\.graphic-account__body \{ fill: var\(--theme-elevation-500\); \}/)
    expect(css).toMatch(
      /\.graphic-account--active \.graphic-account__body \{ fill: var\(--theme-elevation-800\); \}/,
    )
    const sz = hatalyos()
    const parok: Par[] = [
      {
        elo: sz['--theme-elevation-500'],
        hatter: sz['--theme-elevation-50'],
        kuszob: 3,
        mire: 'sziluett a kör kitöltésén',
      },
      {
        elo: sz['--kc-admin-field-border'],
        hatter: sz['--theme-bg'],
        kuszob: 3,
        mire: 'kör kerete a fejlécen',
      },
      {
        elo: sz['--theme-elevation-800'],
        hatter: sz['--theme-elevation-300'],
        kuszob: 3,
        mire: 'aktív sziluett a körön',
      },
    ]
    expect(vizsgal(parok).map(hiba)).toEqual([])
  })

  it('mobilon csak a gombsor ragad, és a sáv homályosító rétege nem takarja az űrlapot', () => {
    // Mérve 320/390 px-en: a tördelt meta 30–54 px-e a gombsor fölött ragadt;
    // a display: contents nélkül maradt blur-bg ::before/::after pedig az
    // egész űrlapot elhomályosította.
    const mobil = /@media \(max-width: 768px\) \{(.*)$/.exec(tiszta())?.[1] ?? ''
    expect(mobil).toMatch(/\.doc-controls, \.doc-controls__wrapper \{ display: contents; \}/)
    expect(mobil).toMatch(
      /\.doc-controls::before, \.doc-controls::after, \.doc-controls__divider \{ display: none; \}/,
    )
    expect(mobil).toMatch(/\.doc-controls__controls-wrapper \{ position: sticky; top: 0;/)
    expect(mobil).toMatch(/\.doc-controls__controls \{ flex-wrap: wrap; overflow: visible;/)
  })

  it('a „Szekció hozzáadása” választó blokkneve tördel, nem csonkol (SC 1.4.10)', () => {
    // Mérve: 1280 px-en 4, 390 px-en 12, 320 px-en 17 név végződött „…”-ra a 19-ből.
    const css = tiszta()
    expect(css).toMatch(
      /\.blocks-drawer__block \.thumbnail-card__label \{ white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: break-word; \}/,
    )
    expect(css).toMatch(/\.blocks-drawer__block > \.thumbnail-card \{ height: 100%; \}/)
  })

  it('a morzsamenü levágása kihagyja az Irányítópult lenyíló választóját', () => {
    // Mérve 1440 px-en: az overflow: hidden a választó menüjét láthatatlanná
    // tette (a core ugyanezért veszi le ott a csonkolást, StepNav/index.scss).
    const css = tiszta()
    for (const osztaly of ['app-header__step-nav-wrapper', 'step-nav__last']) {
      const szabalyok = [...css.matchAll(new RegExp(`\\.${osztaly}([^{}]*)\\{([^}]*)\\}`, 'g'))]
      const levago = szabalyok.filter((t) => /overflow:\s*hidden/.test(t[2]))
      expect(levago.length, `${osztaly}: nincs levágó szabály`).toBeGreaterThan(0)
      for (const t of levago) {
        expect(t[1], `${osztaly}: a levágás nem zárja ki a dashboard-választót`).toMatch(
          /:not\( ?:has\(\.dashboard-breadcrumb-select, \.dashboard-breadcrumb-dropdown__editing\) ?\)/,
        )
      }
    }
  })
})

describe('negatív eset: a vizsgáló nem vakon zöld', () => {
  it('a core eredeti, gyenge 400-as szürkéje (#9a9a9a) bukik', () => {
    const gyenge = { ...hatalyos(), '--theme-elevation-400': '#9a9a9a' }
    expect(vizsgal(parok(gyenge)).some((b) => b.mire.startsWith('--theme-elevation-400'))).toBe(
      true,
    )
  })

  it('a hairline mint mezőhatár (#d8e2eb) bukik a 3:1-en', () => {
    const gyenge = { ...hatalyos(), '--kc-admin-field-border': '#d8e2eb' }
    expect(vizsgal(parok(gyenge)).some((b) => b.mire.startsWith('--kc-admin-field-border'))).toBe(
      true,
    )
  })

  it('a dekorációs accent (#3d78aa) szövegként a tinten bukik', () => {
    // tokens.css akcent-korlát: a tinten 4,07:1, ezért visz szöveget az accent-deep.
    const gyenge = { ...hatalyos(), '--theme-elevation-500': '#3d78aa' }
    expect(vizsgal(parok(gyenge)).some((b) => b.mire.startsWith('--theme-elevation-500'))).toBe(
      true,
    )
  })
})
