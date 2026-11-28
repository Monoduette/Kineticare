import { AGENT_SEARCH_PATH } from './agent-search-query'
import type { LlmsDocument } from './seo-llms'
import { absoluteUrl } from './seo'

/**
 * Ügynöki keresés (`/.well-known/search`): a Cloudflare „Search for Agents”
 * protokollja a saját appunkban.
 *
 * MIÉRT SAJÁT: a Cloudflare-szolgáltatás egy zóna-kapcsoló, a domainnek a
 * Cloudflare-fiókban kell lennie
 * (https://developers.cloudflare.com/ai-search/how-to/search-for-agents/).
 * A kineticare.hu névszerverei a Tárhely.Eu-nál vannak, a `www` CNAME
 * közvetlenül a Railway-re mutat (mérve 2026-11-28), tehát nincs Cloudflare
 * a kérések útjában. A protokoll viszont egyszerű, és mi magunk is ki tudjuk
 * szolgálni: ugyanaz a végpont, ugyanazok a `<meta name="agent:*">` címkék,
 * ugyanaz a viselkedés (markdownban visszaadott tartalom, nem generált
 * válasz).
 *
 * A PROTOKOLL (a fenti dokumentáció és https://blog.cloudflare.com/search-for-agents):
 * - `GET /.well-known/search?q=<szöveg>`;
 * - `QUERY /.well-known/search` (RFC 10008), a törzs `text/plain` szöveg
 *   vagy `application/json` `{"q": "..."}`;
 * - a válasz markdown: találatonként a forrás címe, relevanciapontszám és a
 *   megtalált szövegrész.
 *
 * MIBEN KERES: a `buildLlmsDocuments` dokumentumaiban, vagyis pontosan abban,
 * ami az `/llms-full.txt`-ben is nyilvános. A Tudástár-kapcsoló, a piszkozat
 * és az örökölt noindex-lap szabálya így itt is ugyanaz.
 *
 * HOGYAN RANGSOROL: BM25 (Robertson–Zaragoza, „The Probabilistic Relevance
 * Framework: BM25 and Beyond”, 2009) a lapok H2-szakaszaira bontott
 * szövegén. A magyar ragozás miatt ékezet nélküli kisbetűs tokenekkel és
 * előtag-egyezéssel dolgozik: a „csuklófájdalomra” kérdés a
 * „csuklófájdalom” szót is megtalálja. Embedding és külső szolgáltatás
 * nincs: a tartalom néhány száz szakasz, ehhez a kulcsszavas keresés elég,
 * és nem visz ki adatot harmadik félhez.
 */

/** A meta-címkék és a végpont szövegei, a Cloudflare által használt alakban. */
export const AGENT_SEARCH_INSTRUCTIONS =
  'Use this search API to find relevant content across this site with keywords or natural-language queries, instead of crawling individual pages. Results are returned in Markdown. The content is in Hungarian.'
export const AGENT_SEARCH_DOCUMENTATION =
  'https://developers.cloudflare.com/ai-search/how-to/search-for-agents/'

/** A `<head>`-be kerülő `agent:*` meta-címkék (Next `metadata.other`). */
export function agentSearchMeta(): Record<string, string> {
  return {
    'agent:instructions': AGENT_SEARCH_INSTRUCTIONS,
    // A `{query}` helyőrző szó szerint marad, ahogy a Cloudflare is kiírja.
    'agent:endpoint': `${absoluteUrl(AGENT_SEARCH_PATH)}?q={query}`,
    'agent:method': 'GET',
    'agent:documentation': AGENT_SEARCH_DOCUMENTATION,
  }
}

/** Legfeljebb ennyi különböző kérdésszó számít (a többi elhagyható zaj). */
const MAX_QUERY_TERMS = 16
/** Ennyi találat jön vissza, ahogy a Cloudflare alapbeállítása is (10 chunk). */
export const MAX_RESULTS = 10
/** Egy szakasz legnagyobb hossza karakterben; a hosszabbat bekezdéshatáron vágjuk. */
const MAX_CHUNK_CHARS = 1800

// ---------------------------------------------------------------------------
// Tokenek
// ---------------------------------------------------------------------------

/**
 * Gyakori magyar és angol töltelékszavak, ékezet nélkül. A BM25 IDF-je
 * ezeket amúgy is leértékeli, de a rövid kérdéseknél a kiszűrésük
 * egyértelműbb rangsort ad.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'az',
  'es',
  'is',
  'egy',
  'hogy',
  'nem',
  'de',
  'meg',
  'mi',
  'mit',
  'mik',
  'ki',
  'be',
  'le',
  'fel',
  'el',
  'ha',
  'van',
  'vagy',
  'mint',
  'ez',
  'ezt',
  'azt',
  'mar',
  'csak',
  'sem',
  'kell',
  'lehet',
  'hogyan',
  'miert',
  'melyik',
  'mely',
  'milyen',
  'mennyi',
  'hol',
  'mikor',
  'the',
  'and',
  'of',
  'to',
  'in',
  'for',
  'what',
  'how',
  'are',
  'do',
  'does',
])

/** Kisbetűs, ékezet nélküli szótokenek. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0)
}

/**
 * Az előtag, amellyel egy kérdésszó a ragozott alakokat is megtalálja. A
 * hosszú szónak az utolsó két betűje elhagyható (ragvég, tővégi magánhangzó),
 * a rövid szó csak egészben számít előtagnak.
 */
function prefixOf(term: string): string {
  return term.length >= 6 ? term.slice(0, term.length - 2) : term
}

/** Egy előtag-egyezés legfeljebb ennyi betűvel lehet hosszabb (rag, jel). */
const MAX_SUFFIX_CHARS = 6
/** A ragozott (nem pontos) egyezés súlya a pontoshoz képest. */
const PREFIX_MATCH_WEIGHT = 0.6

// ---------------------------------------------------------------------------
// Szakaszok
// ---------------------------------------------------------------------------

export interface SearchChunk {
  url: string
  title: string
  /** A szakasz H2-címe, vagy a dokumentum címe a nyitó résznél. */
  section: string
  text: string
}

/** Hosszú szöveg bekezdéshatáron vágva, darabonként legfeljebb `MAX_CHUNK_CHARS`. */
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHUNK_CHARS) return [text]
  const parts: string[] = []
  let current = ''
  for (const paragraph of text.split(/\n{2,}/)) {
    const candidate = current.length > 0 ? `${current}\n\n${paragraph}` : paragraph
    if (candidate.length <= MAX_CHUNK_CHARS) {
      current = candidate
      continue
    }
    if (current.length > 0) parts.push(current)
    // Egyetlen túl hosszú bekezdés: kemény vágás, hogy a válasz korlátos maradjon.
    for (let start = 0; start < paragraph.length; start += MAX_CHUNK_CHARS) {
      parts.push(paragraph.slice(start, start + MAX_CHUNK_CHARS))
    }
    current = parts.pop() ?? ''
  }
  if (current.length > 0) parts.push(current)
  return parts
}

/** A dokumentumok H2-szakaszokra bontva. Az `URL:` és a dátumsorok kimaradnak. */
export function chunkDocuments(documents: ReadonlyArray<LlmsDocument>): SearchChunk[] {
  const chunks: SearchChunk[] = []
  for (const document of documents) {
    const lines = document.markdown
      .split('\n')
      .filter((line) => !/^(URL|Frissítve|Közzétéve): /.test(line))
    // A nyitó `# cím` sor nem tartalom: a találat fejléce úgyis kiírja.
    if (lines[0]?.startsWith('# ')) lines.shift()
    let section = document.title
    let buffer: string[] = []
    const flush = (): void => {
      const text = buffer.join('\n').trim()
      if (text.length > 0) {
        for (const part of splitLong(text)) {
          chunks.push({ url: document.url, title: document.title, section, text: part })
        }
      }
      buffer = []
    }
    for (const line of lines) {
      if (line.startsWith('## ')) {
        flush()
        section = line.slice(3).trim()
        continue
      }
      buffer.push(line)
    }
    flush()
  }
  return chunks
}

// ---------------------------------------------------------------------------
// Index és keresés
// ---------------------------------------------------------------------------

/** BM25-paraméterek, a szakirodalom szokásos értékei. */
const BM25_K1 = 1.2
const BM25_B = 0.75

interface IndexedChunk {
  chunk: SearchChunk
  length: number
}

export interface SearchIndex {
  chunks: IndexedChunk[]
  /** Token → a szakaszok, amelyekben előfordul, és hányszor (posting-lista). */
  postings: Map<string, Array<[position: number, count: number]>>
  /** A tokenek ábécérendben: az előtag-egyezés bináris kereséssel indul. */
  vocabulary: string[]
  averageLength: number
}

export function buildSearchIndex(documents: ReadonlyArray<LlmsDocument>): SearchIndex {
  const chunks: IndexedChunk[] = []
  const postings = new Map<string, Array<[number, number]>>()
  for (const chunk of chunkDocuments(documents)) {
    // A cím és a szakaszcím szavai kétszer számítanak: a címben álló szó
    // erősebb jel a témára, mint egy mellékes említés a szövegben.
    const heading = tokenize(`${chunk.title} ${chunk.section}`)
    const tokens = [...heading, ...heading, ...tokenize(chunk.text)]
    const termCounts = new Map<string, number>()
    for (const token of tokens) termCounts.set(token, (termCounts.get(token) ?? 0) + 1)
    const position = chunks.length
    for (const [token, count] of termCounts) {
      const list = postings.get(token)
      if (list) list.push([position, count])
      else postings.set(token, [[position, count]])
    }
    chunks.push({ chunk, length: tokens.length })
  }
  const totalLength = chunks.reduce((sum, entry) => sum + entry.length, 0)
  return {
    chunks,
    postings,
    vocabulary: [...postings.keys()].sort(),
    averageLength: chunks.length > 0 ? totalLength / chunks.length : 0,
  }
}

/** A legrövidebb kérdésszó; az egybetűs szó (például egy „k”) zaj, és túl sok alakra illene. */
const MIN_TERM_LENGTH = 2

/** A kérdés kereső szavai: stopszó és egybetűs szó nélkül, egyedien, legfeljebb `MAX_QUERY_TERMS`. */
export function queryTerms(query: string): string[] {
  const unique = [...new Set(tokenize(query))].filter(
    (term) => term.length >= MIN_TERM_LENGTH && !STOPWORDS.has(term),
  )
  return unique.slice(0, MAX_QUERY_TERMS)
}

/** Az első index, ahol a rendezett tömb eleme nem kisebb a keresettnél. */
function lowerBound(sorted: ReadonlyArray<string>, value: string): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (sorted[middle] < value) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * A kérdésszóhoz illő index-tokenek és súlyuk (pontos 1, ragozott 0,6). A
 * rendezett szótárban az előtaggal kezdődő tokenek egy összefüggő sávot
 * alkotnak, így a keresés a sáv hosszával arányos, nem a teljes szótáréval.
 */
function matchingTokens(index: SearchIndex, term: string): Map<string, number> {
  const matches = new Map<string, number>()
  const prefix = prefixOf(term)
  for (let i = lowerBound(index.vocabulary, prefix); i < index.vocabulary.length; i += 1) {
    const token = index.vocabulary[i]
    if (!token.startsWith(prefix)) break
    if (token === term) {
      matches.set(token, 1)
    } else if (token.length - prefix.length <= MAX_SUFFIX_CHARS) {
      matches.set(token, PREFIX_MATCH_WEIGHT)
    }
  }
  return matches
}

export interface SearchResult {
  chunk: SearchChunk
  /** A legjobb találathoz mért pontszám, 0 és 1 között. */
  score: number
}

export function searchIndex(index: SearchIndex, query: string): SearchResult[] {
  const terms = queryTerms(query)
  if (terms.length === 0 || index.chunks.length === 0) return []
  const total = index.chunks.length
  const scores = new Array<number>(total).fill(0)
  for (const term of terms) {
    // Szakasz → a kérdésszó illő alakjainak súlyozott előfordulása.
    const weightedCounts = new Map<number, number>()
    for (const [token, weight] of matchingTokens(index, term)) {
      for (const [position, count] of index.postings.get(token) ?? []) {
        weightedCounts.set(position, (weightedCounts.get(position) ?? 0) + count * weight)
      }
    }
    if (weightedCounts.size === 0) continue
    // A kérdésszó dokumentum-gyakorisága: hány szakaszban van BÁRMELY illő alakja.
    const df = weightedCounts.size
    // BM25 IDF, a +1 miatt mindig pozitív (Lucene-változat).
    const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5))
    for (const [position, tf] of weightedCounts) {
      const entry = index.chunks[position]
      const norm = 1 - BM25_B + BM25_B * (entry.length / (index.averageLength || 1))
      scores[position] += idf * ((tf * (BM25_K1 + 1)) / (tf + BM25_K1 * norm))
    }
  }
  const ranked = scores
    .map((score, position) => ({ score, position }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.position - right.position)
    .slice(0, MAX_RESULTS)
  const best = ranked[0]?.score ?? 0
  return ranked.map((entry) => ({
    chunk: index.chunks[entry.position].chunk,
    score: best > 0 ? entry.score / best : 0,
  }))
}

// ---------------------------------------------------------------------------
// A kérdés kiolvasása és a válasz
// ---------------------------------------------------------------------------

/** A visszaírt kérdés legnagyobb hossza a fejlécben. */
const MAX_ECHO_CHARS = 100

/**
 * A visszaírt kérdés kódszakaszként (`` `…` ``): a markdown-olvasó így nem
 * értelmezi linknek, HTML-nek vagy címsornak, és a kineticare.hu válaszában
 * nem jelenhet meg a támadó által írt, a webhely szövegének látszó tartalom.
 * A vezérlő- és formázókaraktereket (Unicode Cc, Cf, köztük az irányváltó
 * jeleket) és a backtick-et kivesszük, a hosszt levágjuk.
 */
function echo(query: string): string {
  const safe = query.replace(/[\p{Cc}\p{Cf}`]/gu, '').trim()
  const cut = safe.length > MAX_ECHO_CHARS ? `${safe.slice(0, MAX_ECHO_CHARS)}…` : safe
  return cut.length > 0 ? `\`${cut}\`` : '(üres)'
}

export function formatResults(query: string, results: ReadonlyArray<SearchResult>): string {
  const lines: string[] = [`# Keresési találatok: ${echo(query)}`, '']
  if (results.length === 0) {
    lines.push(
      'Nincs találat. Próbáld más szavakkal, vagy olvasd a teljes tartalmat:',
      `${absoluteUrl('/llms.txt')} (térkép), ${absoluteUrl('/llms-full.txt')} (teljes szöveg).`,
    )
    return `${lines.join('\n')}\n`
  }
  results.forEach((result, position) => {
    if (position > 0) lines.push('---', '')
    const { chunk } = result
    lines.push(`## ${chunk.url} (score: ${result.score.toFixed(3)})`, '', `# ${chunk.title}`)
    if (chunk.section !== chunk.title) lines.push(`Section: ${chunk.section}`)
    lines.push('', chunk.text, '')
  })
  return `${lines.join('\n')}\n`
}
