import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_QUERY_BODY_BYTES } from '../lib/agent-search-query'
import type { LlmsSource } from '../lib/seo-llms'
import { absoluteUrl } from '../lib/seo'
import { middleware } from '../middleware'
import type { Post } from '../payload-types'

/**
 * Ügynöki keresés (`/.well-known/search`, Cloudflare „Search for Agents”
 * protokoll, src/lib/agent-search.ts).
 *
 * Két határ:
 * - a GET útvonal-kezelő: a nyilvános szerződés (markdown találat, a
 *   kanonikus URL-lel, a ragozott alak is talál, a rejtett Tudástár nem
 *   szivárog ki, a hibás kérdés 400);
 * - a middleware QUERY-ága: a kérdés a törzsből jön, és a továbbhívás
 *   KIZÁRÓLAG a saját loopback-címre megy, kliensfejlécek nélkül (SSRF- és
 *   munkamenet-szivárgás elleni őr), a túl nagy törzs 413.
 */

const richText = (...paragraphs: string[]) =>
  ({
    root: {
      type: 'root',
      children: paragraphs.map((text) => ({
        type: 'paragraph',
        children: [{ type: 'text', text, format: 0 }],
      })),
    },
  }) as unknown as Post['content']

const SOURCE: LlmsSource = {
  pages: [
    {
      title: 'Rólunk',
      slug: 'rolunk',
      excerpt: 'Két budapesti gyógytornász.',
      updatedAt: '2026-09-01T00:00:00.000Z',
      content: richText('A rendelőben kézterápiával foglalkozunk.'),
    },
  ],
  products: [],
  posts: [
    {
      title: 'Carpal tunnel szindróma',
      slug: 'carpal-tunnel',
      excerpt: 'Zsibbadó ujjak éjszaka.',
      publishedAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
      content: richText('Az alagútszindróma tipikus jele a zsibbadás a hüvelykujjban.'),
    },
  ],
  hubUtvonalak: {},
  tudastarLathato: true,
}

const loadLlmsSource = vi.fn<() => Promise<LlmsSource>>()
vi.mock('@/lib/llms-source', () => ({ loadLlmsSource: () => loadLlmsSource() }))

/** Friss modul minden tesztben: az index memóriabeli gyorsítótára ne vigye át az előzőt. */
async function search(query: string | null): Promise<Response> {
  vi.resetModules()
  const { GET } = await import('../app/.well-known/search/route')
  const url = new URL('https://kineticare.test/.well-known/search')
  if (query !== null) url.searchParams.set('q', query)
  return GET(new Request(url))
}

describe('GET /.well-known/search', () => {
  beforeEach(() => {
    loadLlmsSource.mockResolvedValue(SOURCE)
  })

  it('markdown találat a kanonikus URL-lel; ékezet nélkül és ragozva is talál', async () => {
    const response = await search('zsibbadasra')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(response.headers.get('x-robots-tag')).toBe('noindex')
    const body = await response.text()
    const first = body.split('\n').find((line) => line.startsWith('## '))
    expect(first).toBe(`## ${absoluteUrl('/blog/carpal-tunnel')} (score: 1.000)`)
    expect(body).toContain('Az alagútszindróma tipikus jele a zsibbadás a hüvelykujjban.')
  })

  it('kikapcsolt Tudástárnál a cikk szövege nem kereshető', async () => {
    loadLlmsSource.mockResolvedValue({ ...SOURCE, tudastarLathato: false })
    const body = await (await search('alagútszindróma zsibbadás')).text()
    expect(body).not.toContain('carpal-tunnel')
    expect(body).not.toContain('alagútszindróma tipikus')
    expect(body).toContain('Nincs találat.')
  })

  it('a visszaírt kérdés kódszakasz: nincs benne link, HTML vagy irányváltó jel', async () => {
    const body = await (
      await search('zsibbadás [itt](https://tamado.example) <img src=x> \u202Efdp.exe `x`')
    ).text()
    const heading = body.split('\n')[0]
    expect(heading).toBe(
      '# Keresési találatok: `zsibbadás [itt](https://tamado.example) <img src=x> fdp.exe x`',
    )
  })

  it('üres index (a CMS nem adott tartalmat): 503, gyorsítótárazás nélkül', async () => {
    loadLlmsSource.mockResolvedValue({ ...SOURCE, pages: [], posts: [] })
    const response = await search('zsibbadás')
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it.each([
    ['hiányzó', null],
    ['üres', '   '],
    ['túl hosszú', 'kéz '.repeat(200)],
  ])('%s kérdés: 400, gyorsítótárazás nélkül', async (_eset, query) => {
    const response = await search(query)
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})

function queryRequest(body: string, headers: Record<string, string>): NextRequest {
  return new NextRequest('https://kineticare.test/.well-known/search', {
    method: 'QUERY',
    headers: {
      host: 'tamado.example',
      cookie: 'payload-token=titkos.jwt.ertek',
      authorization: 'Bearer titkos',
      ...headers,
    },
    body,
  })
}

describe('QUERY /.well-known/search (middleware)', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(
      async () =>
        new Response('# Keresési találatok\n', {
          status: 200,
          headers: { 'content-type': 'text/markdown; charset=utf-8' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('PORT', '8080')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it.each([
    ['text/plain', 'zsibbadó ujjak'],
    ['application/json', JSON.stringify({ q: 'zsibbadó ujjak' })],
  ])(
    '%s törzs: a saját loopback GET-végpontot hívja, kliensfejlécek nélkül',
    async (type, body) => {
      const response = await middleware(queryRequest(body, { 'content-type': type }))
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('# Keresési találatok\n')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('content-location')).toBe(
        '/.well-known/search?q=zsibbad%C3%B3+ujjak',
      )
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [target, init] = fetchMock.mock.calls[0]
      // A cél a `Host` fejléctől (tamado.example) független loopback-cím.
      expect(String(target)).toBe('http://127.0.0.1:8080/.well-known/search?q=zsibbad%C3%B3+ujjak')
      const forwarded = new Headers(init?.headers)
      expect(forwarded.get('cookie')).toBeNull()
      expect(forwarded.get('authorization')).toBeNull()
      expect(forwarded.get('x-request-id')).toBe(response.headers.get('x-request-id'))
    },
  )

  it('elérhetetlen vagy lassú loopback: 503 a request ID-vel', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const response = await middleware(
      queryRequest('zsibbadás', {
        'content-type': 'text/plain',
        'x-request-id': 'keres-503-proba',
      }),
    )
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-request-id')).toBe('keres-503-proba')
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([
    ['túl nagy törzs', 'a'.repeat(MAX_QUERY_BODY_BYTES + 1), 'text/plain', 413],
    ['nem támogatott típus', '<q>kéz</q>', 'application/xml', 415],
    ['q nélküli JSON', '{"query":"kéz"}', 'application/json', 400],
    ['üres törzs', '', 'text/plain', 400],
  ])('%s: hibakód, továbbhívás nélkül', async (_eset, body, type, status) => {
    const response = await middleware(queryRequest(body, { 'content-type': type }))
    expect(response.status).toBe(status)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
