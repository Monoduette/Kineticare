/**
 * A Next SSR képet a valódi MediaImage hidratálja. A teljes forgalmat a
 * Playwright válaszolja meg, nincs alkalmazásszerver vagy külső kérés.
 * NODE_ENV=production node src/__tests__/public-image-retry.browser.mjs <playwright/index.mjs>
 */
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import imageModule from 'next/image.js'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

const { chromium } = await import(pathToFileURL(process.argv[2]).href)
const media = { url: '/media/team/teszt.webp', alt: 'Csapat', width: 320, height: 80 }
const html = renderToString(
  createElement(imageModule.default, { ...media, src: media.url, url: undefined, sizes: '100vw' }),
)
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { hydrateRoot } from 'react-dom/client'
      import { MediaImage } from './src/components/content/MediaImage'
      hydrateRoot(document.querySelector('main'), <MediaImage media={${JSON.stringify(media)}} sizes="100vw" />)
    `,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  plugins: [
    {
      name: 'next-image-cjs',
      setup(builder) {
        builder.onResolve({ filter: /^next\/image$/ }, () => ({ path: 'image', namespace: 'next' }))
        builder.onLoad({ filter: /.*/, namespace: 'next' }, () => ({
          resolveDir: process.cwd(),
          contents: 'export default require("next/image.js").default',
        }))
      },
    },
  ],
})
const bundle = outputFiles[0]
const browser = await chromium.launch({ executablePath: process.env.KC_BROWSER_EXECUTABLE })
try {
  process.stdout.write(
    `${browser.version()} · ${bundle.contents.length} B · gzip ${gzipSync(bundle.contents).length} B\n`,
  )
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } })
  const requests = []
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'http://127.0.0.1:3400') throw new Error('Idegen kérés')
    if (url.pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<body style="margin:0"><main>${html}</main>`,
      })
    }
    assert.equal(url.pathname, '/_next/image')
    assert.equal(url.searchParams.get('url'), media.url)
    requests.push(url.href)
    return route.fulfill(
      requests.length === 1
        ? { status: 502, contentType: 'text/plain', body: 'Bad Gateway' }
        : {
            status: 200,
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80"/>',
          },
    )
  })
  await page.goto('http://127.0.0.1:3400')
  const image = page.locator('img')
  await page.waitForFunction(() => document.images[0].complete)
  assert.equal(
    await image.evaluate(
      (img) => performance.getEntriesByName(img.currentSrc, 'resource').at(-1).responseStatus,
    ),
    502,
  )
  const before = await image.evaluate((img) => [
    img.currentSrc,
    img.srcset,
    img.sizes,
    img.alt,
    img.width,
    img.height,
  ])
  await page.addScriptTag({ content: bundle.text })
  await page.waitForTimeout(2000)
  assert.deepEqual(errors, [])
  assert.equal(
    await image.evaluate((img) => img.naturalWidth > 0),
    true,
    'Az 502 után a kép nem állt helyre',
  )
  assert.deepEqual(requests, [before[0], before[0]])
  assert.deepEqual(
    await image.evaluate((img) => [
      img.currentSrc,
      img.srcset,
      img.sizes,
      img.alt,
      img.width,
      img.height,
    ]),
    before,
  )
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
} finally {
  await browser.close()
}
