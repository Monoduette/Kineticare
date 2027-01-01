import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

const at = '2026-12-29 08:01:28.900'
const waf = [at, '403', '/', 'Blocked by Railway WAF']
const reset = ['}', "  code: 'ECONNRESET'", '    at ignore-listed frames {', 'Error: aborted'].map(
  (line) => [at, 'error', line, {}],
)

function run(logs: unknown[], http: unknown[] = [], requests = 1180) {
  return spawnSync(process.execPath, ['scripts/railway-watch.mjs'], {
    input: JSON.stringify({ requests, logs, http }),
    encoding: 'utf8',
  })
}

function replay(logs: unknown[], http: unknown[] = [], requests = 1180) {
  const result = run(logs, http, requests)
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as Record<string, unknown>
}

it('L01 – 160 sorból 40 megszakítás, az időben közeli WAF-találatok egyszer használhatók', () => {
  const logs = Array(40).fill(reset).flat()
  expect(replay(logs, Array(40).fill(waf))).toMatchObject({
    resets: 40,
    matched: 40,
    otherErrorLines: 0,
    findings: [],
  })
  const boundary = ['2026-12-29 08:01:27.900', ...waf.slice(1)]
  const distant = ['2026-12-29 08:01:27.899', ...waf.slice(1)]
  expect(replay(Array(11).fill(reset).flat(), [boundary, distant])).toMatchObject({
    matched: 1,
    findings: ['reset-burst'],
  })
  expect(replay(Array(9).fill(reset).flat()).findings).toEqual([])
})

it('L02 – az info szintű SQL-hiba és a média 500 a WAF mellett sem vész el', () => {
  const sql = [at, 'info', '[08:01:17] ERROR: Failed query: DUMMY', {}]
  const cause = [at, 'info', 'caused by: invalid input syntax for type integer', {}]
  const output = replay([...reset, sql, cause], [waf, [at, '500', '/api/media/file/', '']])
  expect(output).toMatchObject({ serverErrors: 1, mediaErrors: 1, matched: 1 })
  expect(output.findings).toEqual(expect.arrayContaining(['media-5xx', 'sql']))
  expect(JSON.stringify(output)).not.toContain('DUMMY')
  expect(replay([sql]).findings).toEqual(['sql'])
  expect(replay([cause]).findings).toEqual(['sql'])
})

it('a pénztári 5xx és a fizetési feladat hibája önálló jelzés', () => {
  expect(replay([], [[at, '503', '/api/checkout/start', '']]).findings).toEqual(['critical-5xx'])
  const job = [at, 'info', 'webhook-retry task lefutott', { context: { failed: 0, exhausted: 1 } }]
  expect(replay([job]).findings).toEqual(['payment-job'])
})

it('a JSON-szövegben érkező fizetési hibajelzések is számítanak', () => {
  const poll = [at, 'info', 'order-poll futás kész', { context: '{"failed":1}' }]
  const retry = [
    at,
    'info',
    'webhook-retry task lefutott',
    { context: '{"failed":0,"exhausted":1}' },
  ]
  expect(replay([poll]).findings).toEqual(['payment-job'])
  expect(replay([retry]).findings).toEqual(['payment-job'])
})

it('a nullás összesítések mellett az SQL-hibát és az alkalmazás riasztását is megőrzi', () => {
  const poll = [at, 'info', 'order-poll futás kész', { context: '{"failed":0}' }]
  const retry = [
    at,
    'info',
    'webhook-retry task lefutott',
    { context: { failed: 0, exhausted: 0 } },
  ]
  const unrelated = [at, 'info', 'Failed query', { alert: true, context: 'DUMMY' }]
  expect(replay([poll, retry]).findings).toEqual([])
  expect(replay([poll, retry, unrelated]).findings).toEqual(['sql', 'app-alert'])
})

it('a hagyományos küszöböknél a hiányos stack és a nem kritikus útvonal is számít', () => {
  const incomplete = Array(151).fill(reset[0])
  expect(replay(incomplete).findings).toEqual(['error-volume'])
  const http = Array(3).fill([at, '500', '/blog', ''])
  expect(replay([], http, 150).findings).toEqual([])
  expect(replay([], http, 149).findings).toEqual(['5xx-rate'])
  expect(replay([], Array(10).fill(http[0])).findings).toEqual(['5xx-rate'])
})

it('a fájlnévvel kért média hibáját sem hallgatja el', () => {
  expect(replay([], [[at, '500', '/api/media/file/kep.jpg', '']]).findings).toEqual(['media-5xx'])
})

it('a képoptimalizáló egyetlen 502-es hibáját is jelzi a válaszrészletek nélkül', () => {
  const output = replay([], [[at, '502', '/_next/image', 'DUMMY upstream dial timeout']])
  expect(output).toMatchObject({
    serverErrors: 1,
    mediaErrors: 0,
    image502Count: 1,
    findings: ['image-502'],
  })
  expect(JSON.stringify(output)).not.toContain('DUMMY')
})

it('csak a pontos képútvonal 502-es hibáit összesíti, az összes 5xx továbbra is számít', () => {
  const image = [at, '502', '/_next/image', null]
  const http = [
    image,
    image,
    [at, '503', '/_next/image', null],
    [at, '502', '/_next/images', null],
    [at, '502', '/_next/image/extra', null],
  ]
  const output = replay([], http, 200)
  expect(output).toMatchObject({ serverErrors: 5, image502Count: 2 })
  expect(output.findings).toEqual(expect.arrayContaining(['image-502', '5xx-rate']))
  expect(output.findings).toHaveLength(2)
})

it('a Next referenciaüzenet önmagában zaj, az alkalmazás riasztását nem fedi el', () => {
  const noise = Array(151).fill([at, 'error', 'Server Reference ID did not match', {}])
  expect(replay(noise).findings).toEqual([])
  expect(replay([...noise, [at, 'info', 'RIASZTÁS', { alert: true }]]).findings).toEqual([
    'app-alert',
  ])
  const poll = [at, 'info', 'order-poll futás kész', { context: { failed: 1 } }]
  expect(replay([poll]).findings).toEqual(['payment-job'])
})

it.each([
  { name: 'hibás darabszám', logs: [], http: [waf], requests: 0 },
  { name: 'hibás időrend', logs: [], http: [['2026-12-29 08:01:24.000', ...waf.slice(1)], waf] },
  { name: 'hibás időpont', logs: [['hibás', 'info', 'Failed query', {}]] },
  { name: 'hiányos sor', logs: [[at, 'info']] },
  { name: 'felcserélt oszlopok', logs: [[at, 'Error: aborted', 'error', {}]] },
  {
    name: 'hibás számláló',
    logs: [
      [
        at,
        'info',
        'webhook-retry task lefutott',
        { context: { failed: 'ismeretlen', exhausted: 0 } },
      ],
    ],
  },
  {
    name: 'hibás számláló pozitív számláló mellett',
    logs: [[at, 'info', 'webhook-retry task lefutott', { context: { failed: 1, exhausted: -1 } }]],
  },
  {
    name: 'hiányzó exhausted',
    logs: [[at, 'info', 'webhook-retry task lefutott', { context: { failed: 1 } }]],
  },
  {
    name: 'érvénytelen JSON a fizetési feladat összesítésében',
    logs: [[at, 'info', 'order-poll futás kész', { context: 'DUMMY' }]],
  },
  { name: 'hiányzó számláló', logs: [[at, 'info', 'order-poll futás kész', { context: {} }]] },
])('$name esetén nem adhat zöld állapotot', ({ logs, http, requests }) => {
  const result = run(logs, http, requests)
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
})
