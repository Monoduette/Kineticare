/**
 * A Railway-őr HTTP- és naplódöntéseinek helyi visszajátszása.
 * Bemenet a docs/railway-watch.md szerinti teljes ablak, csak stdin-en.
 * A kimenet csak számláló és kategória, soha nem tartalmaz nyers naplót.
 */
import { readFileSync } from 'node:fs'

function checkedRows(rows) {
  if (!Array.isArray(rows)) throw new Error('Hiányzó adatsor')
  let previous = Infinity
  return rows.map((row) => {
    if (!Array.isArray(row) || row.length !== 4) throw new Error('Hibás oszlopszám')
    const [timestamp, ...fields] = row
    // A RailQL UTC szöveget ad zóna nélkül. A gép helyi zónája nem számíthat.
    const iso = timestamp.replace(' ', 'T') + 'Z'
    const ms = Date.parse(iso)
    if (new Date(ms).toISOString() !== iso || ms > previous) throw new Error('Hibás időrend')
    previous = ms
    return [ms, ...fields]
  })
}

// A Railway a beágyazott context mezőt JSON-szövegként is visszaadhatja.
// Csak a két ismert feladat összesítésénél értelmezzük. A nulla érvényes adat.
function paymentJobFailed(raw, retry) {
  const context = typeof raw === 'string' ? JSON.parse(raw) : raw
  const counts = [context?.failed]
  if (retry) counts.push(context?.exhausted)
  if (counts.some((count) => !Number.isSafeInteger(count) || count < 0)) {
    throw new Error('Hiányzó vagy hibás fizetési számláló')
  }
  return counts.some((count) => count > 0)
}

function evaluate({ requests, http, logs }) {
  if (!Number.isSafeInteger(requests) || requests < http.length) {
    throw new Error('Érvénytelen kérésszám')
  }
  const findings = new Set()
  const waf = []
  let serverErrors = 0
  let mediaErrors = 0
  let image502Count = 0
  for (const [ms, status, path, details] of checkedRows(http)) {
    if (
      typeof status !== 'string' ||
      typeof path !== 'string' ||
      !path.startsWith('/') ||
      (details !== null && typeof details !== 'string')
    )
      throw new Error('Hibás HTTP-sor')
    if (status === '403' && details === 'Blocked by Railway WAF') {
      waf.push(ms)
      continue
    }
    if (!/^5\d{2}$/.test(status)) throw new Error('Hibás HTTP-sor')
    serverErrors++
    if (/^\/api\/media\/file(?:\/|$)/.test(path)) mediaErrors++
    if (path === '/_next/image' && status === '502') image502Count++
    if (
      /^\/(?:api\/(?:checkout|barion|orders|stream-token|course-progress|course-files)|penztar|fizetes|kurzusaim)(?:\/|$)/.test(
        path,
      )
    ) {
      findings.add('critical-5xx')
    }
  }
  if (mediaErrors) findings.add('media-5xx')
  if (image502Count) findings.add('image-502')
  if (serverErrors >= 10 || (serverErrors >= 3 && serverErrors * 100 > requests * 2)) {
    findings.add('5xx-rate')
  }

  // A stack ugyanazon másodpercben többször is előfordulhat. Ne egyedi időpontot számoljunk.
  const pattern = ['Error: aborted', 'at ignore-listed frames {', "code: 'ECONNRESET'", '}']
  const errors = []
  for (const [ms, level, message, attrs] of checkedRows(logs)) {
    if (
      !['debug', 'info', 'warn', 'error'].includes(level) ||
      typeof message !== 'string' ||
      !attrs ||
      typeof attrs !== 'object' ||
      Array.isArray(attrs)
    ) {
      throw new Error('Hibás naplósor')
    }
    const sql = /failed query|invalid input syntax for type/i.test(message)
    const alert = attrs.alert === true || attrs.alert === 'true'
    const retry = message === 'webhook-retry task lefutott'
    const job = retry || message === 'order-poll futás kész'
    // A szűrt RailQL-lekérdezés más sorokat nem adhat vissza.
    if (level !== 'error' && !sql && !alert && !job) throw new Error('Váratlan naplósor')
    if (sql) findings.add('sql')
    if (alert) findings.add('app-alert')
    if (job && paymentJobFailed(attrs.context, retry)) findings.add('payment-job')
    if (level === 'error') errors.push({ ms, line: message.trim() })
  }

  // A RailQL a legújabb sort adja először. Egyező időbélyegnél is őrizzük a sorrendet.
  errors.reverse()
  waf.reverse()
  let resets = 0
  let matched = 0
  let next = 0
  for (let i = 0; i < errors.length; i++) {
    const { ms } = errors[i]
    if (
      !pattern.every(
        (line, j) => errors[i + j]?.line === line && Math.abs(errors[i + j].ms - ms) <= 1000,
      )
    )
      continue
    resets++
    i += pattern.length - 1
    // Csak időbeli egyezés. Egy blokkolás legfeljebb egy eseményhez rendelhető.
    while (waf[next] < ms - 1000) next++
    if (waf[next] <= ms + 1000) {
      next++
      matched++
    }
  }
  const otherErrorLines = errors.length - pattern.length * resets
  const nextOnly = errors.every(({ line }) => line.includes('Server Reference ID did not match'))
  if (!nextOnly && otherErrorLines + resets > 150) findings.add('error-volume')
  if (resets - matched >= 10) findings.add('reset-burst')
  return {
    requests,
    serverErrors,
    mediaErrors,
    image502Count,
    resets,
    matched,
    otherErrorLines,
    findings: [...findings],
  }
}

try {
  const result = evaluate(JSON.parse(readFileSync(0, 'utf8')))
  process.stdout.write(JSON.stringify(result) + '\n')
} catch {
  process.stderr.write('Hiányos vagy hibás Railway-adat. A vizsgálat nem teljes.\n')
  process.exitCode = 1
}
