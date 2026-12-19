import { DefaultListView, ExternalLinkIcon, SetStepNav } from '@payloadcms/ui'
import type { ListViewClientProps, ListViewServerProps } from 'payload'
import { formatAdminURL } from 'payload/shared'

import {
  kurzusAllapot,
  vasarloiSor,
  type KurzusAllapot,
  type ProgramSor,
} from '../../../lib/admin/kurzus-allapot'
import {
  kurzusHivatkozasok,
  kurzusOldalElerheto,
  kurzusraMutat,
} from '../../../lib/admin/kurzus-hivatkozas'
import { isTopicCourse, parentCourseIdsOf } from '../../../lib/course-family'
import { coursePriceBadgeKind, coursePriceLabel, courseTitle } from '../../../lib/courses'
import type { CourseRouteParam } from '../../../lib/course-url'
import { logger } from '../../../lib/logger'
import { buildAdminPreviewUrl } from '../../../lib/preview/preview-target'
import type { Product } from '../../../payload-types'
import { courseEditorialChecklist } from '../course-editorial-checklist'
import { ADMIN_UTAK, adminCim } from '../KezdolapCel'
import { FiokbanAlapLista } from './FiokbanAlapLista'
import {
  csoportositas,
  darabszamok,
  kivalasztottSor,
  kurzusParameter,
  webcimParameter,
  PANEL_ZARVA,
  SZUROK,
  szuroParameter,
  szurtSorok,
  type KurzusSzuro,
  type ListaSorAlap,
} from './kurzuslista-logika'
import './kurzuslista.css'

/**
 * A Kurzusok lista a „C” változat szerint (tulajdonosi döntés, 2026-12-19:
 * „ahogy bejössz a kurzusok oldalra, akkor a C-nek tetszik a listanézete”):
 * állapotpötty felirattal, a teljes program alatt a témakurzusai, jobbra a
 * kiválasztott kurzus panelje. Szerverkomponens, kliens-JS csak a fiók
 * felismeréséhez kell (FiokbanAlapLista).
 *
 * Adat: a lekérdezések a bejelentkezett felhasználó jogaival futnak
 * (`overrideAccess: false`), tehát a munkatárs ugyanazt látja, mint a Payload
 * alap listájában. A cím, a teendők és az ár a legutóbbi (piszkozat)
 * változatból jön, az állapot a fő sor `_status`, `status` és `unlisted`
 * mezőjéből, ahogy a bolt is (vasarloiSor: a bolt olvasási joga csak a
 * `_status: 'published'` sort adja ki; DISCOVERABLE_COURSES_WHERE). A `?szuro=` és a `?kurzus=` csak a már
 * jogosultsággal lekért sorok közül választ, lekérdezésbe nem kerül.
 *
 * Ha legalább egy kurzusoldal nem nyílik meg az olvasónak, egy további
 * lekérdezés olvassa a közzétett blogbejegyzések szövegét (csak a `content`
 * mezőt): a panel mondata kimondja, hány bejegyzés mutat már a kurzusra. A
 * szabály ugyanaz, mint a szerkesztő Állapot dobozáé (kurzus-hivatkozas.ts).
 *
 * A szemetes nézete és a kapcsolatválasztó fiók ugyanezt a komponenst kapná
 * (renderListView), ott a Payload alap listája marad.
 *
 * Források: NN/g, Data Tables (https://www.nngroup.com/articles/data-tables/);
 * Vercel Geist, Status Dot: „Color is not the only signal”
 * (https://vercel.com/geist/status-dot); WCAG 2.2 SC 1.4.1, 2.4.7, 2.5.8.
 */

/** A Payload alap listájának kliens-propjai (a szerver-propok nélkül). */
function alapListaProps(props: ListViewServerProps): ListViewClientProps {
  const {
    AfterList,
    AfterListTable,
    beforeActions,
    BeforeList,
    BeforeListTable,
    collectionSlug,
    columnState,
    Description,
    disableBulkDelete,
    disableBulkEdit,
    disableQueryPresets,
    enableRowSelections,
    hasCreatePermission,
    hasDeletePermission,
    hasTrashPermission,
    listMenuItems,
    newDocumentURL,
    queryPreset,
    queryPresetPermissions,
    renderedFilters,
    resolvedFilterOptions,
    Table,
    viewType,
  } = props
  return {
    AfterList,
    AfterListTable,
    beforeActions,
    BeforeList,
    BeforeListTable,
    collectionSlug,
    columnState,
    Description,
    disableBulkDelete,
    disableBulkEdit,
    disableQueryPresets,
    enableRowSelections,
    hasCreatePermission,
    hasDeletePermission,
    hasTrashPermission,
    listMenuItems,
    newDocumentURL,
    queryPreset,
    queryPresetPermissions,
    renderedFilters,
    resolvedFilterOptions,
    Table,
    viewType,
  }
}

interface Sor extends ListaSorAlap {
  cim: string
  allapot: KurzusAllapot
  /** A kurzusra mutató közzétett blogbejegyzések száma, ha az oldala nem nyílik meg. */
  blogDarab: number
  meta: string
  ar: string
  lathatosag: string
  leckek: number
  tananyag: string
  kesz: number
  osszes: number
  modositva: Date
  szerkesztes: string
  elonezet: string | null
  slug: string | null
}

const PANEL_ID = 'kurzus-panel'

const nap = new Intl.DateTimeFormat('hu-HU', {
  month: 'short',
  day: 'numeric',
  timeZone: 'Europe/Budapest',
})
const napEvvel = new Intl.DateTimeFormat('hu-HU', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'Europe/Budapest',
})
const ora = new Intl.DateTimeFormat('hu-HU', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Budapest',
})
const ev = new Intl.DateTimeFormat('hu-HU', { year: 'numeric', timeZone: 'Europe/Budapest' })

/** „dec. 19.”, más évben „2025. dec. 19.”. */
function rovidDatum(datum: Date, most: Date): string {
  return ev.format(datum) === ev.format(most) ? nap.format(datum) : napEvvel.format(datum)
}

function arSzoveg(product: Product, most: Date): string | null {
  const fajta = coursePriceBadgeKind(product, most)
  if (fajta === 'free') return 'Ingyenes'
  return fajta === 'price' ? coursePriceLabel(product, most) : null
}

function lathatosag(elo: Pick<Product, 'status' | 'unlisted'> | undefined): string {
  if (elo?.status !== 'published') return 'Nem látszik'
  return elo.unlisted === true ? 'Csak linkkel' : 'Kurzuslistában'
}

type FoSor = Pick<Product, '_status' | 'status' | 'unlisted' | 'slug'>

/** Megnyílik-e a kurzusoldal az olvasónak (a fő sor szerint, mint a route). */
function oldalNyilik(sor: FoSor | undefined): boolean {
  return kurzusOldalElerheto(
    sor ? { _status: sor._status, status: sor.status, unlisted: sor.unlisted } : null,
  )
}

function sorokat(
  legutobbi: Product[],
  foSorok: Map<number, FoSor>,
  /** A közzétett blogbejegyzések kurzushivatkozásai, bejegyzésenként. */
  bejegyzesek: readonly CourseRouteParam[][],
  /** A témakurzusok teljes programjainak fő sora: a lefedettség-teendőhöz (mint a szerkesztőben). */
  programok: Map<number, ProgramSor>,
  adminRoute: string,
  most: Date,
): Sor[] {
  const programIdk = new Set(legutobbi.flatMap((product) => parentCourseIdsOf(product)))
  return legutobbi.map((product) => {
    const szulok = isTopicCourse(product)
      ? parentCourseIdsOf(product).flatMap((id) => programok.get(id) ?? [])
      : undefined
    const ellenorzo = courseEditorialChecklist(product, most, szulok)
    const teendok = ellenorzo.items.filter((item) => item.key !== 'publish')
    const ures = ![product.displayTitle, product.sku].some(
      (ertek) => typeof ertek === 'string' && ertek.trim().length > 0,
    )
    const fo = foSorok.get(product.id)
    const elo = vasarloiSor(fo) ?? undefined
    const kurzus = { id: product.id, slugok: [fo?.slug, product.slug] }
    const allapot = kurzusAllapot({
      elo: elo ? { status: elo.status, unlisted: elo.unlisted } : null,
      teendok: ellenorzo.items,
      ures,
    })
    const tipus = isTopicCourse(product)
      ? 'Témakurzus'
      : programIdk.has(product.id)
        ? 'Teljes program'
        : 'Különálló kurzus'
    const ar = arSzoveg(product, most)
    const tananyag = ellenorzo.items.find((item) => item.key === 'lessons')?.detail ?? ''
    return {
      id: product.id,
      kod: allapot.kod,
      szulok: parentCourseIdsOf(product),
      cim: ures ? `Cím nélküli kurzus (#${product.id})` : courseTitle(product),
      allapot,
      blogDarab: oldalNyilik(fo)
        ? 0
        : bejegyzesek.filter((hivatkozasok) =>
            hivatkozasok.some((hivatkozas) => kurzusraMutat(hivatkozas, kurzus)),
          ).length,
      meta: `${tipus} · ${ar ?? 'nincs ár'}`,
      ar: ar ?? 'Nincs ár',
      lathatosag: lathatosag(elo),
      leckek: ellenorzo.lessonCount,
      tananyag: tananyag.replace(/\.$/, ''),
      kesz: teendok.filter((item) => item.ready).length,
      osszes: teendok.length,
      modositva: new Date(product.updatedAt),
      szerkesztes: formatAdminURL({ adminRoute, path: `/collections/products/${product.id}` }),
      elonezet: buildAdminPreviewUrl('products', product.slug),
      slug: product.slug ?? null,
    }
  })
}

function hivatkozas(szuro: KurzusSzuro, kurzus: string | null, horgony = false): string {
  const parameterek = new URLSearchParams({ szuro })
  if (kurzus !== null) parameterek.set('kurzus', kurzus)
  return `?${parameterek.toString()}${horgony ? `#${PANEL_ID}` : ''}`
}

function ChevronIkon() {
  return (
    <svg aria-hidden="true" className="kc-kl-chevron" focusable="false" viewBox="0 0 24 24">
      <path d="m6 9.5 6 6 6-6" />
    </svg>
  )
}

function SorElem({
  sor,
  gyermek,
  kivalasztva,
  szuro,
  most,
}: {
  sor: Sor
  gyermek: boolean
  kivalasztva: boolean
  szuro: KurzusSzuro
  most: Date
}) {
  const osztaly = [
    'kc-kl-sor',
    gyermek ? 'kc-kl-sor--gyermek' : null,
    kivalasztva ? 'kc-kl-sor--kivalasztva' : null,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <li className={osztaly}>
      <span className="kc-kl-allapot">
        <span aria-hidden="true" className={`kc-a-dot kc-a-dot--${sor.allapot.tonus}`} />
        {sor.allapot.cimke}
      </span>
      <span className="kc-kl-cimoszlop">
        <a
          aria-current={kivalasztva ? 'true' : undefined}
          className="kc-a-link kc-kl-cim"
          href={hivatkozas(szuro, String(sor.id), true)}
        >
          {sor.cim}
        </a>
        <span className="kc-kl-halk kc-kl-meta">{sor.meta}</span>
      </span>
      <span className="kc-kl-halk">{sor.leckek} lecke</span>
      <span className="kc-kl-halk">
        <span className="kc-rejtett">Módosítva: </span>
        {rovidDatum(sor.modositva, most)}
      </span>
    </li>
  )
}

function Panel({ sor, szuro, most }: { sor: Sor; szuro: KurzusSzuro; most: Date }) {
  const szazalek = sor.osszes === 0 ? 100 : Math.round((sor.kesz / sor.osszes) * 100)
  const tulajdonsagok: Array<[string, string]> = [
    ['Ár', sor.ar],
    ['Láthatóság', sor.lathatosag],
    ['Tananyag', sor.tananyag],
    ['Módosítva', `${rovidDatum(sor.modositva, most)}, ${ora.format(sor.modositva)}`],
  ]
  return (
    <aside aria-label="Kiválasztott kurzus" className="kc-a-card kc-kl-panel" id={PANEL_ID}>
      <div className="kc-kl-panel-fej">
        <h2 className="kc-kl-panel-cim">{sor.cim}</h2>
        <a
          aria-label="Panel bezárása"
          className="kc-kl-bezar"
          href={hivatkozas(szuro, PANEL_ZARVA)}
        >
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </a>
      </div>
      <div>
        <span className={`kc-a-badge kc-a-badge--${sor.allapot.tonus}`}>{sor.allapot.cimke}</span>
      </div>
      <p className="kc-kl-mondat">
        {sor.allapot.mondat}
        {sor.blogDarab > 0 ? ` ${sor.blogDarab} közzétett blogbejegyzés már ide mutat.` : null}
      </p>
      <div className="kc-kl-ellenorzo">
        <span className="kc-kl-ellenorzo-fej">
          <strong>Teendők</strong>
          <span>
            {sor.kesz}/{sor.osszes}
          </span>
        </span>
        <div
          aria-label="Teendők"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={szazalek}
          aria-valuetext={`${sor.osszes} teendőből ${sor.kesz} kész`}
          className="kc-kl-sav"
          role="progressbar"
        >
          <span className="kc-kl-sav-kitoltes" style={{ inlineSize: `${szazalek}%` }} />
        </div>
      </div>
      <dl className="kc-kl-tulajdonsagok">
        {tulajdonsagok.map(([nev, ertek]) => (
          <div key={nev}>
            <dt>{nev}</dt>
            <dd>{ertek}</dd>
          </div>
        ))}
      </dl>
      <div className="kc-kl-gombok">
        <a className="kc-a-button kc-a-button--primary" href={sor.szerkesztes}>
          Szerkesztés
        </a>
        {sor.elonezet ? (
          <a
            aria-label="Előnézet (új lapon nyílik)"
            className="kc-a-button kc-a-button--secondary"
            href={sor.elonezet}
            rel="noopener noreferrer"
            target="_blank"
            title="Új lapon nyílik"
          >
            Előnézet
            <ExternalLinkIcon />
          </a>
        ) : null}
      </div>
    </aside>
  )
}

function CsoportFej({ nev, darab }: { nev: string; darab: number }) {
  return (
    <summary className="kc-kl-csoportfej">
      <ChevronIkon />
      <span className="kc-kl-csoportnev">{nev}</span>
      <span className="kc-kl-halk">{darab} kurzus</span>
    </summary>
  )
}

export async function KurzuslistaNezet(props: ListViewServerProps) {
  const { payload, searchParams, user, viewType } = props
  const alap = <DefaultListView {...alapListaProps(props)} />
  if (viewType !== 'list') return alap

  const adminRoute = payload.config.routes.admin
  const most = new Date()
  let sorok: Sor[] = []
  let betoltesiHiba = false
  try {
    const kozos = {
      collection: 'products',
      depth: 0,
      overrideAccess: false,
      pagination: false,
      user,
    } as const
    const [legutobbi, foSorok] = await Promise.all([
      payload.find({ ...kozos, draft: true, sort: 'createdAt' }),
      payload.find({
        ...kozos,
        draft: false,
        select: { _status: true, status: true, unlisted: true, slug: true },
      }),
    ])
    const fo = new Map(foSorok.docs.map((doc) => [doc.id, doc]))
    const vanZartOldal = legutobbi.docs.some((product) => !oldalNyilik(fo.get(product.id)))
    const bejegyzesek = vanZartOldal
      ? await payload.find({
          collection: 'posts',
          depth: 0,
          overrideAccess: false,
          pagination: false,
          select: { content: true },
          user,
          where: { _status: { equals: 'published' } },
        })
      : null
    const szuloIdk = [
      ...new Set(
        legutobbi.docs.filter(isTopicCourse).flatMap((product) => parentCourseIdsOf(product)),
      ),
    ]
    const programok =
      szuloIdk.length > 0
        ? await payload.find({
            ...kozos,
            draft: false,
            select: { sku: true, displayTitle: true, modules: true, videos: true },
            where: { id: { in: szuloIdk } },
          })
        : null
    sorok = sorokat(
      legutobbi.docs,
      fo,
      (bejegyzesek?.docs ?? []).map((post) => kurzusHivatkozasok(post.content)),
      new Map((programok?.docs ?? []).map((doc) => [doc.id, doc])),
      adminRoute,
      most,
    )
  } catch (error) {
    betoltesiHiba = true
    logger.error('kurzuslista: a kurzusok lekérdezése nem sikerült', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  const szuro = szuroParameter(searchParams?.szuro)
  // A régi mélylinkek (`?where[slug][equals]=…`, például a kezdőlap szekció-súgójából)
  // a Payload alaplistáját szűrték: itt ugyanaz a kurzus nyílik meg a panelen.
  const kertSlug = webcimParameter(searchParams)
  const kertKurzus =
    kurzusParameter(searchParams?.kurzus) ??
    (kertSlug === null ? null : (sorok.find((sor) => sor.slug === kertSlug)?.id ?? null))
  const kurzusErtek = kertKurzus === null ? null : String(kertKurzus)
  const darab = darabszamok(sorok)
  const csoportok = csoportositas(sorok, szurtSorok(sorok, szuro))
  const kivalasztott = kivalasztottSor(csoportok.sorrend, kertKurzus)

  const sorLista = (lista: Sor[], programId: number | null) => (
    <ul className="kc-kl-lista">
      {lista.map((sor) => (
        <SorElem
          gyermek={programId !== null && sor.id !== programId}
          key={sor.id}
          kivalasztva={sor.id === kivalasztott?.id}
          most={most}
          sor={sor}
          szuro={szuro}
        />
      ))}
    </ul>
  )

  return (
    <FiokbanAlapLista alap={alap}>
      <SetStepNav nav={[{ label: 'Kurzusok' }]} />
      <div className="kc-kl">
        <div className="kc-kl-fejlec">
          <h1 className="kc-kl-h1">Kurzusok</h1>
          <div className="kc-kl-gombok">
            {props.collectionConfig.trash ? (
              <a
                className="kc-a-button kc-a-button--ghost"
                href={formatAdminURL({ adminRoute, path: '/collections/products/trash' })}
              >
                Szemetes
              </a>
            ) : null}
            {props.hasCreatePermission ? (
              <a className="kc-a-button kc-a-button--ghost" href={props.newDocumentURL}>
                Új kurzus
              </a>
            ) : null}
            <a
              className="kc-a-button kc-a-button--secondary"
              href={adminCim(adminRoute, ADMIN_UTAK.ujTemakurzus.utvonal)}
            >
              {ADMIN_UTAK.ujTemakurzus.felirat}
            </a>
          </div>
        </div>
        <nav aria-label="Szűrés" className="kc-kl-fulek">
          {SZUROK.map((ful) => (
            <a
              aria-current={ful.kod === szuro ? 'page' : undefined}
              className="kc-kl-ful"
              href={hivatkozas(ful.kod, kurzusErtek)}
              key={ful.kod}
            >
              {ful.felirat} ({darab[ful.kod]})
            </a>
          ))}
        </nav>
        {betoltesiHiba ? (
          <p role="alert">
            A kurzusok betöltése nem sikerült. Frissítsd az oldalt, vagy próbáld újra később.
          </p>
        ) : (
          <div className="kc-kl-elrendezes">
            <div className="kc-kl-listaoszlop">
              {csoportok.sorrend.length === 0 ? (
                <p className="kc-kl-halk">
                  {sorok.length === 0 ? 'Még nincs kurzus.' : 'Ebben a nézetben nincs kurzus.'}
                </p>
              ) : null}
              {csoportok.programok.map(({ program, sorok: csoportSorai }) => (
                <details className="kc-kl-csoport" key={program.id} open>
                  <CsoportFej darab={csoportSorai.length} nev={program.cim} />
                  {sorLista(csoportSorai, program.id)}
                </details>
              ))}
              {csoportok.kulonallok.length > 0 ? (
                <details className="kc-kl-csoport" open>
                  <CsoportFej darab={csoportok.kulonallok.length} nev="Különálló kurzusok" />
                  {sorLista(csoportok.kulonallok, null)}
                </details>
              ) : null}
              {csoportok.uresek.length > 0 ? (
                <details
                  className="kc-kl-csoport"
                  open={csoportok.uresek.some((sor) => sor.id === kivalasztott?.id)}
                >
                  <summary className="kc-kl-csoportfej">
                    <ChevronIkon />
                    <span className="kc-kl-csoportnev">
                      Üres piszkozatok ({csoportok.uresek.length})
                    </span>
                  </summary>
                  {sorLista(csoportok.uresek, null)}
                </details>
              ) : null}
            </div>
            {kivalasztott ? <Panel most={most} sor={kivalasztott} szuro={szuro} /> : null}
          </div>
        )}
      </div>
    </FiokbanAlapLista>
  )
}

export default KurzuslistaNezet
