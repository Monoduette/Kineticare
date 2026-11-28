import { buildSearchIndex, formatResults, type SearchIndex, searchIndex } from '@/lib/agent-search'
import {
  AGENT_SEARCH_UNAVAILABLE_MESSAGE,
  normalizeQuery,
  type ParsedQuery,
} from '@/lib/agent-search-query'
import { loadLlmsSource } from '@/lib/llms-source'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'
import { buildLlmsDocuments } from '@/lib/seo-llms'

/**
 * `/.well-known/search` — keresés AI-ügynököknek (Cloudflare „Search for
 * Agents” protokoll). A protokoll, a rangsor és a korlátok leírása:
 * src/lib/agent-search.ts. A `QUERY` metódust a Next útvonal-kezelője nem
 * ismeri (csak a GET, HEAD, OPTIONS, POST, PUT, DELETE, PATCH exportálható,
 * next/dist/server/web/http.js), ezért azt a middleware alakítja ide szóló
 * GET-té: src/lib/agent-search-query.ts.
 */
export const dynamic = 'force-dynamic'

/**
 * Az index legfeljebb 5 percig él a memóriában, ugyanannyi ideig, ameddig
 * az `/llms-full.txt` a megosztott gyorsítótárban friss marad (lásd az ottani
 * `CACHE_CONTROL` indoklását: a Tudástár-kapcsoló átkapcsolása után legfeljebb
 * néhány percig látszhat a régi tartalom). Így egy kérdés nem jár
 * adatbázis-lekérdezéssel, és a sok különböző kérdéssel érkező kérés sem
 * terheli a Postgrest.
 */
const INDEX_TTL_MS = 5 * 60 * 1000

/** A válasz megosztott gyorsítótárban is legfeljebb 5+5 percig él, mint az llms-fájloké. */
const CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=300'

let cachedIndex: { index: SearchIndex; expiresAt: number } | null = null
let pendingIndex: Promise<SearchIndex> | null = null

async function buildIndex(): Promise<SearchIndex> {
  const index = buildSearchIndex(buildLlmsDocuments(await loadLlmsSource()))
  // Üres index (például egy átmeneti adatbázis-hiba, amit a cms.ts lekérdezései
  // üres listává nyelnek) nem kerül gyorsítótárba: a következő kérés újrapróbál.
  if (index.chunks.length > 0) {
    cachedIndex = { index, expiresAt: Date.now() + INDEX_TTL_MS }
  }
  return index
}

/** A friss index; egyszerre csak egy építés fut (a többi kérés ugyanarra vár). */
function currentIndex(): Promise<SearchIndex> {
  if (cachedIndex !== null && cachedIndex.expiresAt > Date.now()) {
    return Promise.resolve(cachedIndex.index)
  }
  pendingIndex ??= buildIndex().finally(() => {
    pendingIndex = null
  })
  return pendingIndex
}

function markdown(body: string, status: number, cacheControl: string): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': cacheControl,
      // A találati lista gépi olvasásra szól: a keresők ne indexeljék
      // (különben a lapok tartalma duplikátumként, szétszórva jelenne meg).
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function GET(request: Request): Promise<Response> {
  const parsed: ParsedQuery = normalizeQuery(new URL(request.url).searchParams.get('q'))
  if (!parsed.ok) {
    return markdown(`${parsed.message}\n`, parsed.status, 'no-store')
  }
  try {
    const index = await currentIndex()
    // Üres index: a CMS-lekérdezések hibát üres listává nyelnek, tehát ez
    // átmeneti kiesés, nem „nincs találat”. Gyorsítótárba nem kerülhet.
    if (index.chunks.length === 0) {
      throw new Error('üres index: a CMS nem adott nyilvános tartalmat')
    }
    const results = searchIndex(index, parsed.query)
    return markdown(formatResults(parsed.query, results), 200, CACHE_CONTROL)
  } catch (error) {
    logger.error('Az ügynöki keresés indexe nem épült fel', {
      requestId: getRequestId(request.headers),
      error: error instanceof Error ? error.message : String(error),
    })
    return markdown(`${AGENT_SEARCH_UNAVAILABLE_MESSAGE}\n`, 503, 'no-store')
  }
}
