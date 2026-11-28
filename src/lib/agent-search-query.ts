/**
 * A `QUERY /.well-known/search` kérés (RFC 10008,
 * https://www.rfc-editor.org/rfc/rfc10008.html) a middleware-ben.
 *
 * MIÉRT ITT: a Next útvonal-kezelője csak a GET, HEAD, OPTIONS, POST, PUT,
 * DELETE és PATCH metódust exportálhatja; minden más metódusra 400-at ad
 * (`resolveHandler`, next/dist/server/route-modules/app-route/module.js). A
 * middleware viszont minden metódust megkap. Itt olvassuk ki a kérdést a
 * törzsből, és a GET-végpont válaszát adjuk vissza: a QUERY biztonságos és
 * idempotens (RFC 10008, 2. szakasz), ugyanazt kell kapnia, mint a `?q=` GET-nek.
 *
 * HOGYAN: a middleware a saját szerverét hívja a loopback címen
 * (`127.0.0.1:<PORT>`), soha nem a kérés `Host` fejlécén: azt a kliens
 * írja, és egy arra épülő hívás bárhová elvihetné a kérést (SSRF). A
 * továbbított kérés csak a `?q=` paramétert és a request ID-t viszi; süti,
 * `Authorization` és más kliensfejléc nem megy tovább.
 */

/*
 * Ez a modul import nélküli: a middleware (Edge-futtatás) is betölti, ezért
 * nem húzhat be CMS-, env- vagy SEO-modult.
 */

export const AGENT_SEARCH_PATH = '/.well-known/search'
/** A kérdés legnagyobb hossza karakterben, összevont szóközökkel. */
export const MAX_QUERY_LENGTH = 500
/** A QUERY-törzs legnagyobb mérete bájtban. */
export const MAX_QUERY_BODY_BYTES = 4096
/** A loopback GET legfeljebb ennyi ideig tarthat; egy keresés néhány ezredmásodperc. */
export const AGENT_SEARCH_LOOPBACK_TIMEOUT_MS = 10_000
export const AGENT_SEARCH_UNAVAILABLE_MESSAGE =
  'A keresés átmenetileg nem érhető el. (Search is temporarily unavailable.)'

export type ParsedQuery =
  { ok: true; query: string } | { ok: false; status: number; message: string }

/** A kérdés összevont szóközökkel, a hosszkorlát ellenőrzésével. */
export function normalizeQuery(raw: string | null | undefined): ParsedQuery {
  const query = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (query.length === 0) {
    return { ok: false, status: 400, message: USAGE_MESSAGE }
  }
  if (query.length > MAX_QUERY_LENGTH) {
    return {
      ok: false,
      status: 400,
      message: `A kérdés legfeljebb ${MAX_QUERY_LENGTH} karakter lehet. (The query is limited to ${MAX_QUERY_LENGTH} characters.)`,
    }
  }
  return { ok: true, query }
}

/**
 * A QUERY-kérés törzséből a kérdés: `application/json` esetén a `q` mező,
 * egyébként (`text/plain` vagy fejléc nélkül) a teljes törzs szövege.
 */
export function queryFromBody(contentType: string | null, body: string): ParsedQuery {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase()
  if (type === 'application/json') {
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return { ok: false, status: 400, message: 'A JSON-törzs hibás. (Invalid JSON body.)' }
    }
    const q =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).q
        : undefined
    if (typeof q !== 'string') {
      return {
        ok: false,
        status: 400,
        message:
          'A JSON-törzsben szöveges `q` mező kell. (The JSON body needs a string `q` field.)',
      }
    }
    return normalizeQuery(q)
  }
  if (type === '' || type === 'text/plain') {
    return normalizeQuery(body)
  }
  return {
    ok: false,
    status: 415,
    message:
      'A törzs `text/plain` vagy `application/json` lehet. (Use a text/plain or application/json body.)',
  }
}

export const USAGE_MESSAGE = [
  '# Kineticare: keresés AI-ügynököknek',
  '',
  `Használat: \`GET ${AGENT_SEARCH_PATH}?q=<kérdés>\`, vagy \`QUERY ${AGENT_SEARCH_PATH}\` szöveges (\`text/plain\`) vagy JSON (\`{"q": "..."}\`) törzzsel.`,
  '',
  `Usage: \`GET ${AGENT_SEARCH_PATH}?q=<query>\`, or \`QUERY ${AGENT_SEARCH_PATH}\` with a text/plain or JSON (\`{"q": "..."}\`) body. The content is in Hungarian.`,
].join('\n')

/** A törzs legfeljebb `MAX_QUERY_BODY_BYTES` bájtig; a nagyobb 413. */
async function readLimitedBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_QUERY_BODY_BYTES) return null
  if (request.body === null) return ''
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_QUERY_BODY_BYTES) {
      await reader.cancel()
      return null
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

/** A QUERY-törzsből kiolvasott kérdés, vagy a hiba státusza és üzenete. */
export async function parseQueryRequest(request: Request): Promise<ParsedQuery> {
  const body = await readLimitedBody(request)
  if (body === null) {
    return {
      ok: false,
      status: 413,
      message: `A törzs legfeljebb ${MAX_QUERY_BODY_BYTES} bájt lehet. (The body is limited to ${MAX_QUERY_BODY_BYTES} bytes.)`,
    }
  }
  return queryFromBody(request.headers.get('content-type'), body)
}

/** A saját szerver loopback-címe a GET-végponthoz, a kérdéssel. */
export function loopbackSearchUrl(query: string, port: string | undefined): string {
  const safePort = port !== undefined && /^\d{1,5}$/.test(port) ? port : '3000'
  const url = new URL(`http://127.0.0.1:${safePort}${AGENT_SEARCH_PATH}`)
  url.searchParams.set('q', query)
  return url.toString()
}

/** A QUERY-kéréssel egyenértékű GET-cím, relatív alakban (RFC 10008, 2.3). */
export function equivalentGetPath(query: string): string {
  return `${AGENT_SEARCH_PATH}?${new URLSearchParams({ q: query }).toString()}`
}

export function isAgentSearchQuery(method: string, pathname: string): boolean {
  return method.toUpperCase() === 'QUERY' && pathname === AGENT_SEARCH_PATH
}
