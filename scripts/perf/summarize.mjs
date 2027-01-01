// Csak a helyi replay JSONL mérését olvassa. A részleges futást ne lehessen késznek tekinteni.
import { readFileSync } from 'node:fs'

const rows = readFileSync(0, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const { mode, profile } = rows[0]
const health = mode === 'health'
const full = mode !== 'smoke'
const phases = rows.filter((r) => r.type === 'phase')
const http = rows.filter((r) => r.type === 'http')
const sample = rows.filter((r) => r.type === 'sample')
const replay = http.filter((r) => r.phase === 'replay')
const count = (kind) => replay.filter((r) => r.kind === kind).length
const expectedImages = profile === 'images' ? (full ? 527 : 16) : 0
const starts = Object.fromEntries(phases.map((r) => [r.phase, r.seconds]))
const took = (from, to, seconds) => starts[to] - starts[from] >= seconds - 0.1
const cold = rows.filter((r) => r.phase === 'cold')
const validDuration =
  !full ||
  (took('idle', health ? 'end' : 'normal', 900) &&
    (health || (took('replay', 'rest', 5400) && took('rest', 'end', 1800))))
// A hibás indítás és az elmaradt Sharp-kötés ne adjon nulla kódolásos sikert.
const validCold =
  health ||
  (cold.filter((r) => r.type === 'encode').length === 8 &&
    cold.filter((r) => r.type === 'http' && r.cache === 'MISS').length === 8)
const order = health
  ? 'healthcheck idle end'
  : (mode === 'timeline' ? 'healthcheck ' : '') + 'idle normal cold warm replay rest end'
if (
  !(health
    ? ['on', 'off'].includes(profile)
    : ['smoke', 'full', 'timeline'].includes(mode) && ['control', 'images'].includes(profile)) ||
  phases.map((r) => r.phase).join(' ') !== order ||
  !validDuration ||
  !validCold ||
  rows.some((r) => r.mode !== mode || r.profile !== profile || r.type === 'encodeError') ||
  http.some((r) => r.status !== 200 || !r.bytes) ||
  !sample.length ||
  (health
    ? http.length !== 1
    : count('page') !== (full ? 303 : 5) ||
      count('bot') !== expectedImages ||
      http.length !== replay.length + (mode === 'timeline' ? 23 : 22))
) {
  throw new Error('Hiányos vagy hibás futás. A nyers adatokat külön kell ellenőrizni.')
}

const mib = (bytes) => bytes / 1_048_576
const sum = (values) => values.reduce((a, b) => a + b, 0)
function distribution(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = (p) => sorted[Math.ceil(p * sorted.length) - 1]
  return {
    n: values.length,
    first: values[0],
    last: values.at(-1),
    min: sorted[0],
    mean: sum(values) / values.length,
    max: sorted.at(-1),
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
  }
}

function requests(list) {
  const size = (label) => list.filter((r) => r.cache === label).length
  return {
    ms: distribution(list.map((r) => r.ms)),
    bytes: sum(list.map((r) => r.bytes)),
    errors5xx: list.filter((r) => r.status >= 500).length,
    hit: size('HIT'),
    miss: size('MISS'),
  }
}
function summarize(phase, seconds) {
  const subset = (list) => (phase === 'total' ? list : list.filter((r) => r.phase === phase))
  const points = subset(sample)
  const cpu = (r) => (r.cpu.user + r.cpu.system) / 1e6
  const secondsCpu = points.length > 1 ? cpu(points.at(-1)) - cpu(points[0]) : null
  const stats = (key, convert = (n) => n) =>
    distribution(
      points
        .map((r) => r[key])
        .filter(Number.isFinite)
        .map(convert),
    )
  const byType = (type) => subset(rows).filter((r) => r.type === type)
  const responses = subset(http)
  return {
    seconds,
    secondsCpu,
    sampledSeconds: points.length > 1 ? points.at(-1).uptime - points[0].uptime : null,
    rss: stats('rss', mib),
    heapUsed: stats('heapUsed', mib),
    heapTotal: stats('heapTotal', mib),
    external: stats('external', mib),
    arrayBuffers: stats('arrayBuffers', mib),
    afterMajor: distribution(byType('afterMajor').map((r) => mib(r.heap))),
    sharpMiB: stats('cache'),
    queue: stats('queue'),
    instances: stats('instances'),
    crons: stats('crons'),
    connections: stats('connections'),
    waiting: stats('waiting'),
    monitor: byType('monitor').length,
    stderrChunks: byType('stderr').length,
    encodeMs: distribution(byType('encode').map((r) => r.ms)),
    http: requests(responses),
    pages: requests(responses.filter((r) => r.kind === 'page')),
    images: requests(responses.filter((r) => ['image', 'bot'].includes(r.kind))),
  }
}
// Az elhúzódó mintaközt láthatóvá tesszük. Lassú futást nem szűrünk ki.
const sampleTimes = [0, ...sample.map((r) => r.seconds), starts.end]
const maxGapSeconds = Math.max(...sampleTimes.slice(1).map((t, i) => t - sampleTimes[i]))
const results = { mode, profile, maxGapSeconds, total: summarize('total', starts.end) }
for (const [i, { phase, seconds }] of phases.slice(0, -1).entries()) {
  results[phase] = summarize(phase, phases[i + 1].seconds - seconds)
}
process.stdout.write(
  JSON.stringify(results, (_, v) => (typeof v === 'number' ? Number(v.toFixed(5)) : v), 2) + '\n',
)
