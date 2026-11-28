import type { Payload } from 'payload'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RATE_LIMIT_RULES, SlidingWindowRateLimiter } from '../lib/security/rate-limit'
import {
  TEMAKURZUS_BODY_MAX_BYTES,
  createTemakurzusHandler,
  createTemakurzusLeckekHandler,
} from '../lib/temakurzus/route'
import type { Product } from '../payload-types'

/**
 * A témakurzus szerkesztői végpontjai (src/lib/temakurzus/route.ts): a VALÓDI
 * handler fut, a Payload local API helyén csonk. A csonk csak tárol és
 * visszaad, a szabályokat (jogosultság, keret, törzskorlát, a terv
 * ellenőrzései) a handler és a terv dönti el.
 *
 * A létrehozás owner-only mezőket is ír munkatársnak (TILOS ZÓNA 4), ezért a
 * támadó törzsmezőknek (ár, közzététel, rejtettség) itt bizonyítottan nincs
 * hatásuk. A valódi mentés-őr és a láthatatlanság:
 * temakurzus-letrehozas-db.test.ts.
 */

const URL = 'http://localhost:3000/api/admin/temakurzus'

type Row = Partial<Product> & { id: number }

interface StubOptions {
  user?: { id: number; role: string } | null
  rows?: Row[]
  drafts?: Row[]
  conflict?: boolean
}

function parent(extra: Partial<Product> = {}): Row {
  return {
    id: 100,
    sku: 'Otthoni program',
    category: 5,
    modules: [
      {
        id: 'm1',
        title: 'Modul',
        lessons: [
          { id: 'l1', title: 'Első', kind: 'szoveg' },
          { id: 'l2', title: 'Második', kind: 'szoveg' },
          { id: 'l3', title: 'Harmadik', kind: 'szoveg' },
        ],
      },
    ],
    ...extra,
  }
}

function readWhere(where: unknown): Record<string, unknown> {
  return typeof where === 'object' && where !== null ? (where as Record<string, unknown>) : {}
}

function stub(options: StubOptions = {}) {
  const rows = options.rows ?? [parent()]
  const creates: Array<Record<string, unknown>> = []
  const updates: Array<Record<string, unknown>> = []
  const payload = {
    auth: vi.fn(async () => ({
      user: options.user === undefined ? { id: 7, role: 'staff' } : options.user,
    })),
    find: vi.fn(async (args: { where?: unknown; draft?: boolean }) => {
      const where = readWhere(args.where)
      if ('or' in where) {
        return { docs: options.conflict === true ? [{ id: 1 }] : [] }
      }
      const id = readWhere(where.id)
      const source = args.draft === true ? (options.drafts ?? rows) : rows
      if ('equals' in id) return { docs: source.filter((row) => row.id === id.equals) }
      if ('in' in id && Array.isArray(id.in)) {
        const ids: unknown[] = id.in
        return { docs: source.filter((row) => ids.includes(row.id)) }
      }
      throw new Error('A csonk nem ismeri ezt a lekérdezést.')
    }),
    create: vi.fn(async (args: Record<string, unknown>) => {
      creates.push(args)
      return { id: 555 }
    }),
    update: vi.fn(async (args: Record<string, unknown>) => {
      updates.push(args)
      return { id: args.id }
    }),
  }
  return { payload: payload as unknown as Payload, creates, updates }
}

function post(body: unknown, headers: Record<string, string> = {}, url = URL): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

const VALID = { szuloId: 100, cim: 'Csukló témakurzus', leckeIdk: ['l2'] }

async function create(options: StubOptions, body: unknown, headers: Record<string, string> = {}) {
  const { payload, creates } = stub(options)
  const handler = createTemakurzusHandler({
    getPayload: async () => payload,
    rateLimit: { limiter: new SlidingWindowRateLimiter() },
  })
  const response = await handler(post(body, headers))
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    creates,
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('A tesztből SOSEM mehet ki valódi hálózati hívás.')
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /api/admin/temakurzus — kapu', () => {
  it.each([
    ['nincs bejelentkezett felhasználó', { user: null }, {}, 401],
    ['vevő szerepkör', { user: { id: 8, role: 'customer' } }, {}, 403],
    ['idegen oldalról jött', {}, { Origin: 'https://tamado.example' }, 403],
  ] as const)('elutasítja, írás nélkül: %s', async (_nev, options, headers, status) => {
    const result = await create(options, VALID, headers)
    expect([result.status, typeof result.body.hiba, result.creates]).toEqual([status, 'string', []])
  })

  it('a 16 KiB-nál nagyobb törzs 413, írás nélkül', async () => {
    const result = await create({}, { ...VALID, cim: 'a'.repeat(TEMAKURZUS_BODY_MAX_BYTES) })
    expect([result.status, result.creates]).toEqual([413, []])
  })

  it('a keret után 429 Retry-After fejléccel', async () => {
    const { payload, creates } = stub()
    const handler = createTemakurzusHandler({
      getPayload: async () => payload,
      rateLimit: {
        limiter: new SlidingWindowRateLimiter(),
        rules: { ...RATE_LIMIT_RULES, 'temakurzus-admin': { limit: 1, windowMs: 60_000 } },
      },
    })
    expect((await handler(post(VALID))).status).toBe(201)
    const second = await handler(post(VALID))
    expect([second.status, second.headers.get('Retry-After') !== null, creates.length]).toEqual([
      429,
      true,
      1,
    ])
  })
})

describe('POST /api/admin/temakurzus — ellenőrzés', () => {
  // Témakurzus csak a teljes program része lehet: témakurzus alá nem készül újabb.
  const topicParent = { rows: [parent({ parentCourses: [200] }), { id: 200, parentCourses: [] }] }

  it.each([
    ['ismeretlen lecke', {}, { leckeIdk: ['l2', 'nincs'] }, 400, 'leckeIdk'],
    ['a felső kurzus összes leckéje', {}, { leckeIdk: ['l1', 'l2', 'l3'] }, 400, 'leckeIdk'],
    ['ismétlődő lecke', {}, { leckeIdk: ['l2', 'l2'] }, 400, 'leckeIdk'],
    ['nem szöveg a leckelistában', {}, { leckeIdk: [1] }, 400, 'leckeIdk'],
    ['a kiválasztott kurzus maga is témakurzus', topicParent, {}, 400, 'szuloId'],
    ['nem létező felső kurzus', {}, { szuloId: 999 }, 404, 'szuloId'],
    ['ütköző Belső azonosító vagy webcím', { conflict: true }, {}, 409, 'cim'],
  ] as const)('%s', async (_nev, options, override, status, mezo) => {
    const result = await create(options, { ...VALID, ...override })
    expect([result.status, result.body.mezo, result.creates]).toEqual([status, mezo, []])
  })

  it('a törzs ár-, közzétételi és rejtettségi mezői nem kerülnek a mentésbe', async () => {
    const result = await create(
      {},
      {
        ...VALID,
        status: 'published',
        _status: 'published',
        priceInHUF: 1,
        priceInHUFEnabled: true,
        unlisted: false,
        parentCourses: [1],
      },
    )

    expect([result.status, result.body]).toEqual([
      201,
      {
        id: 555,
        adminUrl: '/admin/collections/products/555',
        leckeSzam: 1,
        kihagyottMellekletek: [],
      },
    ])
    expect(result.creates).toHaveLength(1)
    const { data, draft, overrideAccess, user } = result.creates[0] as {
      data: Record<string, unknown>
      draft: boolean
      overrideAccess: boolean
      user: { id: number }
    }
    expect({
      draft,
      overrideAccess,
      userId: user.id,
      status: data.status,
      _status: data._status,
      unlisted: data.unlisted,
      parentCourses: data.parentCourses,
      priceKeys: Object.keys(data).filter((key) => /price|promo/i.test(key)),
    }).toEqual({
      draft: true,
      overrideAccess: true,
      userId: 7,
      status: 'draft',
      _status: 'draft',
      unlisted: true,
      parentCourses: [100],
      priceKeys: [],
    })
  })
})

describe('POST /api/admin/temakurzus/[id]/leckek', () => {
  const topic: Row = {
    id: 40,
    parentCourses: [100],
    modules: [
      { id: 'k1', title: 'Modul', lessons: [{ id: 'r1', title: 'Második', kind: 'szoveg' }] },
    ],
  }

  async function addLessons(options: StubOptions, body: unknown) {
    const { payload, updates } = stub(options)
    const handler = createTemakurzusLeckekHandler({
      getPayload: async () => payload,
      rateLimit: { limiter: new SlidingWindowRateLimiter() },
    })
    const response = await handler(post(body, {}, `${URL}/40/leckek`), {
      params: Promise.resolve({ id: '40' }),
    })
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
      updates,
    }
  }

  const elutasitott: Array<[string, Row, string[], number]> = [
    ['nincs felső kurzusa', { ...topic, parentCourses: [] }, ['l1'], 409],
    ['két felső kurzusa van', { ...topic, parentCourses: [100, 101] }, ['l1'], 409],
    ['nem a felső kurzus leckéje', topic, ['idegen'], 400],
  ]
  it.each(elutasitott)('elutasítja, írás nélkül: %s', async (_nev, draft, leckeIdk, status) => {
    const result = await addLessons({ rows: [parent(), draft], drafts: [draft] }, { leckeIdk })
    expect([result.status, result.updates]).toEqual([status, []])
  })

  it('a legutóbbi piszkozatba ír, munkatársi jogosultsággal, és csak a modulokat', async () => {
    const result = await addLessons(
      { rows: [parent(), { ...topic, modules: [] }], drafts: [topic] },
      { leckeIdk: ['l2', 'l3'] },
    )

    expect([result.status, result.body]).toEqual([200, { hozzaadva: 1, marBenne: 1 }])
    expect(result.updates).toHaveLength(1)
    const update = result.updates[0] as {
      id: number
      data: Record<string, unknown>
      draft: boolean
      overrideAccess: boolean
      user: { id: number }
    }
    expect({
      id: update.id,
      keys: Object.keys(update.data),
      draft: update.draft,
      overrideAccess: update.overrideAccess,
      userId: update.user.id,
    }).toEqual({ id: 40, keys: ['modules'], draft: true, overrideAccess: false, userId: 7 })
  })
})
