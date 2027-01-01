// Kizárólag helyi, üres képgyorsítótárral induló, egyszer használatos tesztpéldány.
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [profile, mode] = process.argv.slice(2)
if (
  !(mode === 'health'
    ? ['off', 'on'].includes(profile)
    : ['images', 'control'].includes(profile) && ['full', 'smoke', 'timeline'].includes(mode)) ||
  process.version !== 'v24.20.0' ||
  !existsSync('.next/BUILD_ID') ||
  existsSync('.next/cache/images') ||
  readdirSync('.').some((name) => name.startsWith('.env') && name !== '.env.example')
) {
  throw new Error('A helyi próba előfeltételei hiányoznak. Lásd docs/performance-optimization.md.')
}

// Idősoron csak darabszám adható meg. A cél és a lehetséges URL-ek rögzítettek.
function readMinutes() {
  const values = JSON.parse(readFileSync(0, 'utf8'))
  if (
    !Array.isArray(values) ||
    values.length !== 90 ||
    !values.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((n) => Number.isInteger(n) && n >= 0 && n <= 60),
    ) ||
    values.reduce((n, pair) => n + pair[0], 0) !== 303 ||
    values.reduce((n, pair) => n + pair[1], 0) !== 527
  )
    throw new Error('Érvénytelen percenkénti darabszám.')
  return values
}
const minutes = mode === 'timeline' ? readMinutes() : null
const full = mode !== 'smoke'
const origin = 'http://127.0.0.1:3400'
const server = fork('node_modules/next/dist/bin/next', ['start', '-H', '127.0.0.1', '-p', '3400'], {
  execArgv: ['--import', resolve('scripts/perf/probe.mjs')],
  silent: true,
  env: {
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_SERVER_URL: origin,
    ENABLE_MEMORY_MONITOR: profile === 'off' ? 'false' : 'true',
    ENABLE_JOB_WORKERS: 'true',
    DATABASE_URI: 'postgresql://kineticare_ci@127.0.0.1:56481/kc_seed',
    PAYLOAD_SECRET: randomBytes(32).toString('hex'),
    BARION_ENVIRONMENT: 'test',
    BARION_PAYEE_EMAIL: 'ci@example.test',
    BARION_API_URL: 'https://api.test.barion.com',
    BARION_POSKEY_TEST: randomBytes(16).toString('hex'),
    LD_PRELOAD: process.env.LD_PRELOAD,
    PATH: process.env.PATH,
  },
})

const controller = new AbortController()
const { signal } = controller
const sleep = (ms) => delay(ms, undefined, { signal })
const start = performance.now()
let phase = 'start'
const record = (data) =>
  process.stdout.write(
    JSON.stringify({
      profile,
      mode,
      phase,
      seconds: (performance.now() - start) / 1000,
      ...data,
    }) + '\n',
  )
server.on('message', (message) => {
  if (['sample', 'afterMajor', 'encode', 'encodeError'].includes(message?.type)) record(message)
})
server.stderr.on('data', () => record({ type: 'stderr' }))
const stopped = new Promise((done) => {
  function stop() {
    controller.abort()
    done(false)
  }
  server.once('exit', stop)
  server.once('error', stop)
})
// Szakításkor a másik kérésfolyam se kereshesse az időközben felszabadult portot.
for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort())
const ready = new Promise((done) => {
  server.stdout.on('data', (data) => {
    if (data.includes('server_start')) done(true)
    if (data.includes('runtime_memory_snapshot')) record({ type: 'monitor' })
  })
})

const pages = [
  '/',
  '/kurzusok',
  '/kurzusok/demo-kezrehab-001',
  '/blog',
  '/blog/kezrehabilitacio-alapok',
]
const sources = [
  'team/founders-intro-white-1600.webp',
  'team/course-montage-rolunk-1600.webp',
  'team/founders-working-laptop-1600.webp',
  'team/hand-treatment-detail-1600.webp',
  'sos/sos-band-stretch-1600.webp',
  'sos/sos-ball-squeeze-1600.webp',
  'help-rail/help-otthoni-video.jpg',
  'film/one-hand-header-v1-poster.webp',
]
const widths = [384, 640, 750, 828, 1080, 1200, 1920, 2048]
function imageUrl(i) {
  const url = '/media/' + sources[i % sources.length]
  return (
    '/_next/image?' +
    new URLSearchParams({
      url,
      w: String(widths[Math.floor(i / sources.length) % widths.length]),
      q: '75',
    })
  )
}
async function request(path, kind) {
  const before = performance.now()
  const res = await fetch(origin + path, {
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    headers: {
      accept: kind === 'page' ? 'text/html' : 'image/webp',
      'accept-encoding': 'identity',
      'user-agent': kind === 'bot' ? 'meta-webindexer/1.1' : 'Kineticare-local-perf',
    },
  })
  const bytes = (await res.arrayBuffer()).byteLength
  const mime = res.headers.get('content-type')?.split(';')[0]
  record({
    type: 'http',
    mime,
    kind,
    ms: performance.now() - before,
    status: res.status,
    bytes,
    cache: res.headers.get('x-nextjs-cache'),
  })
  if (res.status !== 200 || !bytes || mime !== (kind === 'page' ? 'text/html' : 'image/webp')) {
    throw new Error('Hibás tesztválasz, a próba érvénytelen.')
  }
}
function begin(name) {
  phase = name
  record({ type: 'phase' })
  return performance.now()
}

try {
  if (!(await Promise.race([ready, stopped, delay(30_000, false, { ref: false, signal })]))) {
    throw new Error('A helyi szerver nem indult el.')
  }
  if (mode === 'health' || minutes) {
    begin('healthcheck')
    await request('/admin', 'page')
  }
  begin('idle')
  await sleep(full ? 900_000 : 1000)
  if (mode !== 'health') {
    begin('normal')
    for (const path of [...pages, '/media/' + sources[0]]) {
      await request(path, path.startsWith('/media/') ? 'raw' : 'page')
      await sleep(full ? 2000 : 100)
    }
    for (const name of ['cold', 'warm']) {
      begin(name)
      for (let i = 0; i < 8; i += 2) {
        await Promise.all([request(imageUrl(i), 'image'), request(imageUrl(i + 1), 'image')])
      }
      await sleep(full ? 5000 : 1000)
    }
    const epoch = begin('replay')
    const duration = full ? 5_400_000 : 12_000
    const count = full ? 527 : 16
    const pageCount = full ? 303 : 5
    async function series(column, send) {
      const buckets = minutes
        ? minutes.map((pair) => pair[column])
        : [column === 0 ? pageCount : count]
      const length = duration / buckets.length
      let index = 0
      for (const [bucket, n] of buckets.entries()) {
        for (let i = 0; i < n; i++) {
          const due = epoch + (bucket + (i + 0.5) / n) * length
          await sleep(Math.max(0, due - performance.now()))
          await send(index++)
        }
      }
    }
    await Promise.all([
      series(0, (i) => request(pages[i % pages.length], 'page')),
      ...(profile === 'images' ? [series(1, (i) => request(imageUrl(i), 'bot'))] : []),
    ])
    await sleep(Math.max(0, epoch + duration - performance.now()))
    begin('rest')
    await sleep(full ? 1_800_000 : 5500)
  }
  if (server.exitCode !== null || server.signalCode !== null) throw new Error('Korai leállás.')
  begin('end')
} finally {
  controller.abort()
  if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM')
  await stopped
}
