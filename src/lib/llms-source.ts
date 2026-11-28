import {
  getAllPublishedPages,
  getPosts,
  getPublishedPageSlugs,
  getPublishedProducts,
} from '@/lib/cms'
import { CTA_TERMEK_LEKERDEZES_LIMIT } from '@/lib/cta-banner-course'
import { type LlmsSource, vanElerhetoIngyenesSos } from '@/lib/seo-llms'
import { getTudastarLathato } from '@/lib/tudastar-lathatosag'
import { hubUtvonalTerkep } from '@/lib/tudastar/hub-oldalak'
import type { Post } from '@/payload-types'

/**
 * A gépi olvasás közös forrása: az `/llms.txt`, az `/llms-full.txt` és az
 * ügynöki keresés (`/.well-known/search`) ugyanazokat a publikált
 * CMS-rekordokat kapja, ugyanazzal a Tudástár-kapcsolóval. Így a három
 * kimenet nem térhet el abban, mi nyilvános.
 */
export async function loadLlmsSource(): Promise<LlmsSource> {
  // Rejtett Tudástárnál a cikkek lekérdezése sem fut; a builder a hub-oldalakat
  // és a lapok Tudástár-linkjeit is kiveszi (src/lib/seo-llms.ts).
  const tudastarLathato = await getTudastarLathato()
  const [pages, posts, products, publikaltOldalak] = await Promise.all([
    getAllPublishedPages(),
    tudastarLathato ? getPosts({ limit: 500 }) : Promise.resolve<Post[]>([]),
    getPublishedProducts(100),
    getPublishedPageSlugs(),
  ])
  const hubUtvonalak = hubUtvonalTerkep(
    posts.map((post) => post.slug).filter((slug): slug is string => typeof slug === 'string'),
    publikaltOldalak,
  )
  // Az SOS-sáv címe és a nyitó videó vég-leírása attól függ, van-e elérhető
  // ingyenes SOS-kurzus; a döntés a lapéval azonos (src/lib/seo-llms.ts). A
  // lapok az első CTA_TERMEK_LEKERDEZES_LIMIT publikált, listázható terméket
  // kérik, ugyanazzal a feltétellel és rendezéssel (getPublishedProducts),
  // ezért itt is ebből a szeletből döntünk.
  const ingyenesSos = vanElerhetoIngyenesSos(products.slice(0, CTA_TERMEK_LEKERDEZES_LIMIT))
  return { pages, posts, products, hubUtvonalak, tudastarLathato, ingyenesSos }
}
