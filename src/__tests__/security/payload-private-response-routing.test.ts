import { beforeEach, describe, expect, it, vi } from 'vitest'

import { RouteMatcher } from './helpers/next-route-matcher'

const fake = vi.hoisted(() => ({ rest: vi.fn(), getPayload: vi.fn() }))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('../../payload.config', () => ({ default: {} }))
vi.mock('payload', () => ({ getPayload: fake.getPayload }))
vi.mock('@payloadcms/next/routes', () =>
  Object.fromEntries(
    ['GET', 'POST', 'DELETE', 'PATCH', 'PUT', 'OPTIONS'].map((method) => [
      `REST_${method}`,
      () => fake.rest,
    ]),
  ),
)

import * as route from '../../app/(payload)/api/[...slug]/route'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Médiafájl nélküli GET és HEAD', () => {
  const matcher = new RouteMatcher({ pathname: '/api/[...slug]' })

  it.each([
    ['GET', '/api/media/file/'],
    ['HEAD', '/api/media/file'],
    ['GET', '/api/media/%66ile?filename=kep.png'],
    ['HEAD', '/api/media/FILE/'],
  ] as const)('%s %s esetén a Payload azonosítókeresése előtt 404-et ad', async (method, url) => {
    const request = new Request(new URL(url, 'https://example.test'), { method })
    const slug = matcher.test(new URL(request.url).pathname)?.params.slug
    if (!Array.isArray(slug)) throw new Error('Nem catch-all tesztútvonal')
    fake.rest.mockRejectedValue(new Error('Fájlnév nélkül elérte a Payload REST-kezelőt'))
    const response = await route[method](request, { params: Promise.resolve({ slug }) })
    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.body).toBeNull()
    expect(fake.rest).not.toHaveBeenCalled()
  })

  it.each(['X-Payload-HTTP-Method-Override', 'X-HTTP-Method-Override'])(
    'a %s fejlécen kért GET is ellenőrzi a fájlnevet a POST korlátai után',
    async (header) => {
      const args = { params: Promise.resolve({ slug: ['media', 'file'] }) }
      const makeRequest = (body: string) =>
        new Request('https://example.test/api/media/file/', {
          method: 'POST',
          headers: { [header]: 'GET', 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        })
      fake.rest.mockRejectedValue(new Error('A fájlnév nélküli GET elérte a Payloadot'))
      expect((await route.POST(makeRequest('x'.repeat(2 * 1024 * 1024 + 1)), args)).status).toBe(
        413,
      )
      expect((await route.POST(makeRequest('limit=1'), args)).status).toBe(404)
      expect(fake.rest).not.toHaveBeenCalled()
    },
  )
})

describe('a tényleges Next route exportok a private API teljes válaszát védik', () => {
  it.each(['GET', 'POST', 'DELETE', 'PATCH', 'PUT', 'OPTIONS', 'HEAD'] as const)(
    '%s private meta/error soha nem shared-cache',
    async (method) => {
      fake.rest.mockResolvedValue(
        Response.json(
          { error: 'Fixture forbidden' },
          {
            status: 403,
            headers: { 'Cache-Control': 'public, max-age=1000', Vary: 'Accept-Encoding' },
          },
        ),
      )
      const response = await route[method](
        new Request('https://example.test/api/course-files/71', { method }),
        { params: Promise.resolve({ slug: ['course-files', '71'] }) },
      )
      expect(response.status).toBe(403)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(response.headers.get('Vary')).toBe('Accept-Encoding, Cookie, Authorization')
      expect(fake.rest.mock.calls[0]?.[0].method).toBe(method === 'HEAD' ? 'GET' : method)
      if (method === 'HEAD') expect(await response.text()).toBe('')
    },
  )
  it('a HEAD GET-párja megtartja az URL-t, a Range/Authorization fejlécet és a megszakítást', async () => {
    fake.rest.mockResolvedValue(new Response('részlet', { status: 206 }))
    const controller = new AbortController()
    const response = await route.HEAD(
      new Request('https://example.test/api/course-files/file/lecke.pdf?download=1', {
        method: 'HEAD',
        headers: { authorization: 'DUMMY-42', range: 'bytes=0-9' },
        signal: controller.signal,
      }),
      { params: Promise.resolve({ slug: ['course-files', 'file', 'lecke.pdf'] }) },
    )
    const forwarded: Request | undefined = fake.rest.mock.calls[0]?.[0]
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('')
    expect(forwarded?.method).toBe('GET')
    expect(forwarded?.url).toBe('https://example.test/api/course-files/file/lecke.pdf?download=1')
    expect(forwarded?.headers.get('authorization')).toBe('DUMMY-42')
    expect(forwarded?.headers.get('range')).toBe('bytes=0-9')
    expect(forwarded?.signal.aborted).toBe(false)
    controller.abort()
    expect(forwarded?.signal.aborted).toBe(true)
  })
  it('a public Media response identitása/cache fejléce változatlan', async () => {
    const original = new Response('Public image', {
      headers: { 'Cache-Control': 'public, max-age=600' },
    })
    fake.rest.mockResolvedValue(original)
    const response = await route.GET(
      new Request('https://example.test/api/media/file/public.png'),
      { params: Promise.resolve({ slug: ['media', 'file', 'public.png'] }) },
    )
    expect(response).toBe(original)
  })
})
