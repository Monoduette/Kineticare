'use client'

import {
  ExternalLinkIcon,
  useAuth,
  useConfig,
  useDocumentInfo,
  useForm,
  useFormFields,
  useFormModified,
} from '@payloadcms/ui'
import type { SanitizedDocumentPermissions } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { useEffect, useId, useState, type JSX } from 'react'

import { hasOwnerRole } from '../../../access/roles'
import {
  kurzusHivatkozasok,
  kurzusOldalElerheto,
  kurzusraMutat,
} from '../../../lib/admin/kurzus-hivatkozas'
import { courseHref } from '../../../lib/course-url'
import { hungarianDefiniteArticle } from '../../../lib/courses'
import { OWNER_PENDING_LABEL, type EditorialCheck } from '../course-editorial-checklist'
import { ElonezetGomb } from '../ElonezetGomb'
import { readAdminOrigin } from '../MenuUnlistedLink'
import { gyujtemenyMezoi, mezoHelye } from '../../editor/admin/SzekcioMegnyito'
import { useApiLekeres } from './api-lekeres'
import { kartyaMegnyitasa } from './KartyaCim'
import { eloSor, useKurzusAllapot, useProgramNevek, type KozzetettSor } from './kurzus-allapot-adat'
import './kurzusszerkeszto.css'

/**
 * A kurzusszerkesztő oldalsávjának teteje (UI-mező, nem tárol adatot): az
 * állapot és a két fő gomb egymás mellett, a teendők, a figyelmeztetés a már
 * ide mutató blogbejegyzésekről, és hogy hol látszik a kurzus (a tulajdonos
 * 2026-12-19-i döntése, „B” terv).
 *
 * - Az állapot a KÖZZÉTETT sorból jön, a teendők a piszkozat-űrlapból
 *   (kurzus-allapot-adat.ts). NN/g, Visibility of System Status
 *   (https://www.nngroup.com/articles/visibility-system-status/).
 * - Az „Élesítem a boltban” egy lépésben teszi közzé a változatot és állítja a
 *   „Megjelenés a weboldalon” mezőt, a Payload PublishButtonjának mintájára
 *   (@payloadcms/ui dist/elements/PublishButton: submit `_status: 'published'`
 *   felülírással, majd a DocumentInfo számlálói). A jogot a szerver dönti el
 *   (a `status` mező field accesse); a felület csak tükrözi a docPermissions
 *   alapján, és a letiltott gomb mellett mindig ott a szöveges ok (GOV.UK,
 *   Button, disabled: „explain why”, https://design-system.service.gov.uk/components/button/;
 *   Carbon, Disabled states, https://carbondesignsystem.com/patterns/disabled-states/).
 *   A letiltás `aria-disabled`, így a gomb fókuszálható és az ok felolvasható
 *   (WAI-ARIA APG, Focusability of disabled controls,
 *   https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/#focusabilityofdisabledcontrols).
 * - Folyamat közben `aria-busy`, és a második kattintás nem indít új kérést
 *   (NN/g, Error Prevention, https://www.nngroup.com/articles/ten-usability-heuristics/).
 */

const ELESITES_FELIRAT = 'Élesítem a boltban'
const KOZZETETEL_FELIRAT = 'Módosítások közzététele'
const TULAJDONOS_ELESITI = 'Ezt a kurzust a tulajdonos élesíti.'
const TULAJDONOS_TESZI_KOZZE = 'Ezt a kurzust a tulajdonos teszi közzé.'

/** Írhatja-e a felhasználó a mezőt (a Payload sanitizált docPermissions alakja). */
export function mezoIrhato(
  jogok: SanitizedDocumentPermissions | undefined,
  mezo: string,
  muvelet: 'create' | 'update',
): boolean {
  const mezok: unknown = jogok?.fields
  if (mezok === true) return true
  if (typeof mezok !== 'object' || mezok === null) return false
  const jog: unknown = (mezok as Record<string, unknown>)[mezo]
  if (jog === true) return true
  return (
    typeof jog === 'object' && jog !== null && (jog as Record<string, unknown>)[muvelet] === true
  )
}

function nagyKezdo(szo: string): string {
  return szo.charAt(0).toLocaleUpperCase('hu') + szo.slice(1)
}

function KeszIkon(): JSX.Element {
  return (
    <svg aria-hidden="true" className="kc-teendo__ikon" focusable="false" viewBox="0 0 20 20">
      <circle cx="10" cy="10" fill="currentColor" r="9" />
      <path
        d="M6 10.5l2.5 2.5 5.5-6"
        fill="none"
        strokeWidth="2"
        style={{ stroke: 'var(--kc-a-surface)' }}
      />
    </svg>
  )
}

function NyitottIkon(): JSX.Element {
  return (
    <svg aria-hidden="true" className="kc-teendo__ikon" focusable="false" viewBox="0 0 20 20">
      <circle cx="10" cy="10" fill="none" r="8" stroke="currentColor" strokeWidth="2" />
    </svg>
  )
}

function Teendo({ item, isOwner }: { item: EditorialCheck; isOwner: boolean }): JSX.Element {
  const javithato = item.owner === 'munkatars' || isOwner
  const art = item.card ? hungarianDefiniteArticle(item.card) : null
  return (
    <li className={item.ready ? 'kc-teendo kc-teendo--kesz' : 'kc-teendo'}>
      {item.ready ? <KeszIkon /> : <NyitottIkon />}
      <span className="kc-teendo__szoveg">
        <span>
          <span className="kc-rejtett">{item.ready ? 'Kész: ' : 'Nyitott: '}</span>
          {item.label}
        </span>
        {item.ready ? null : (
          <span className="kc-teendo__reszlet">
            {javithato ? item.detail : OWNER_PENDING_LABEL}
          </span>
        )}
        {!item.ready && javithato && item.card ? (
          <button
            className="kc-a-link kc-teendo__ugras"
            onClick={() => kartyaMegnyitasa(item.card ?? '')}
            type="button"
          >
            Ugrás {art ? `${art} ` : ''}„{item.card}” dobozhoz
          </button>
        ) : null}
      </span>
    </li>
  )
}

/** A már ide mutató, közzétett blogbejegyzések (csak nem élő kurzusnál kérdezi le). */
function BlogFigyelmeztetes({
  id,
  slugok,
}: {
  id: number
  slugok: readonly unknown[]
}): JSX.Element | null {
  const {
    config: {
      routes: { admin, api },
    },
  } = useConfig()
  const params = new URLSearchParams({
    depth: '0',
    limit: '0',
    pagination: 'false',
    'where[_status][equals]': 'published',
    'select[title]': 'true',
    'select[content]': 'true',
  })
  const { allapot } = useApiLekeres(
    formatAdminURL({ apiRoute: api, path: `/posts?${params.toString()}` }),
  )
  if (allapot.tipus !== 'kesz') return null
  const docs: unknown[] =
    typeof allapot.adat === 'object' &&
    allapot.adat !== null &&
    Array.isArray((allapot.adat as { docs?: unknown }).docs)
      ? (allapot.adat as { docs: unknown[] }).docs
      : []
  const talalatok = docs.flatMap((doc) => {
    if (typeof doc !== 'object' || doc === null) return []
    const post = doc as { id?: unknown; title?: unknown; content?: unknown }
    if (typeof post.id !== 'number') return []
    const mutat = kurzusHivatkozasok(post.content).some((hivatkozas) =>
      kurzusraMutat(hivatkozas, { id, slugok }),
    )
    return mutat
      ? [{ id: post.id, cim: typeof post.title === 'string' ? post.title : `#${post.id}` }]
      : []
  })
  if (talalatok.length === 0) return null
  return (
    <section className="kc-allapotpanel__figyelem">
      <h2 className="kc-allapotpanel__cim">
        {talalatok.length} közzétett blogbejegyzés már ide mutat
      </h2>
      <p>Amíg nem élesíted, az olvasók hibaoldalt kapnak a linken.</p>
      <ul className="kc-allapotpanel__linkek">
        {talalatok.map((post) => (
          <li key={post.id}>
            <a
              aria-label={`${post.cim} (új lapon nyílik)`}
              className="kc-a-link"
              href={formatAdminURL({ adminRoute: admin, path: `/collections/posts/${post.id}` })}
              rel="noopener noreferrer"
              target="_blank"
            >
              {post.cim}
              <span aria-hidden="true" className="kc-allapotpanel__ikon">
                <ExternalLinkIcon />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}

function HolLatszik({
  sor,
  id,
  slug,
}: {
  sor: KozzetettSor | null
  id: number
  slug: unknown
}): JSX.Element {
  const elo = eloSor(sor)
  const lathato =
    elo?.status === 'published'
      ? elo.unlisted === true
        ? 'Csak linkkel érhető el.'
        : 'Látszik a kurzuslistában.'
      : elo?.status === 'archived'
        ? 'Sehol nem látszik, archiválva.'
        : 'Még sehol nem látszik.'
  const program = useProgramNevek(sor?.programIdk ?? []).join(' és ')
  const art = program ? hungarianDefiniteArticle(program) : null
  const webcim = `${readAdminOrigin() ?? ''}${courseHref({
    id,
    slug: elo?.status === 'published' ? elo.slug : typeof slug === 'string' ? slug : null,
  })}`
  return (
    <section aria-labelledby={`kc-hol-${id}`} className="kc-a-card kc-allapotpanel__doboz">
      <h2 className="kc-allapotpanel__cim" id={`kc-hol-${id}`}>
        Hol látszik
      </h2>
      <p>
        {lathato}
        {program
          ? art
            ? ` ${nagyKezdo(art)} ${program} témakurzusa.`
            : ` Ennek a programnak a témakurzusa: ${program}.`
          : null}
      </p>
      <p className="kc-allapotpanel__webcim">{webcim}</p>
    </section>
  )
}

export function KurzusAllapotPanel(): JSX.Element {
  const {
    id,
    collectionSlug,
    docPermissions,
    hasPublishPermission,
    savedDocumentData,
    setHasPublishedDoc,
    setMostRecentVersionIsAutosaved,
    setUnpublishedVersionCount,
    unpublishedVersionCount,
    uploadStatus,
  } = useDocumentInfo()
  const {
    config: {
      collections,
      routes: { api },
    },
  } = useConfig()
  const { submit } = useForm()
  const modified = useFormModified()
  const { user } = useAuth<{ id: number | string; role?: string | null }>()
  const { kozzetett, frissit, allapot, teendok, product } = useKurzusAllapot()
  const [folyamatban, setFolyamatban] = useState(false)
  // A sikertelen közzététel üzenete („Nem sikerült élesíteni.”), null, ha nincs.
  const [hiba, setHiba] = useState<string | null>(null)
  const hibasMezo = useFormFields(
    ([mezok]) => Object.entries(mezok).find(([, mezo]) => mezo.valid === false)?.[0] ?? null,
  )
  const okId = useId()
  const cimId = useId()
  const isOwner = hasOwnerRole(user)
  const docId = typeof id === 'number' ? id : null

  const kozzetesz = async (elesit: boolean): Promise<void> => {
    if (folyamatban || uploadStatus === 'uploading') return
    setFolyamatban(true)
    setHiba(null)
    try {
      const eredmeny = await submit({
        action: formatAdminURL({
          apiRoute: api,
          path: `/${collectionSlug}${docId === null ? '' : `/${docId}`}?depth=0`,
        }),
        overrides: elesit
          ? { _status: 'published', status: 'published' }
          : { _status: 'published' },
      })
      if (eredmeny && eredmeny.res.status < 400) {
        setUnpublishedVersionCount(0)
        setMostRecentVersionIsAutosaved(false)
        setHasPublishedDoc(true)
        frissit()
      } else {
        setHiba(elesit ? 'Nem sikerült élesíteni.' : 'Nem sikerült közzétenni.')
      }
    } finally {
      setFolyamatban(false)
    }
  }

  // A Payload a hibát a mező alatt írja ki, de a csukott doboz tartalmát nem
  // rajzolja ki: az első hibás mező dobozát kinyitjuk és odagörgetünk.
  const mezok = collectionSlug ? gyujtemenyMezoi(collections, collectionSlug) : null
  const hibaDoboz =
    hiba !== null && hibasMezo !== null && mezok !== null
      ? ((mezoHelye(mezok, hibasMezo) ?? mezoHelye(mezok, hibasMezo.split('.')[0]))?.dobozok[0] ??
        null)
      : null
  useEffect(() => {
    if (hiba !== null && hibaDoboz !== null) kartyaMegnyitasa(hibaDoboz)
  }, [hiba, hibaDoboz])

  const sor = kozzetett.tipus === 'kesz' ? kozzetett.sor : null
  const elo = eloSor(sor)?.status === 'published'
  // A Payload számlálója a munkameneten belül nem mindig nő: az autosave csak
  // az első automatikus mentésnél lépteti, a Ctrl+S piszkozat-mentése soha
  // (@payloadcms/ui Autosave és PublishButton). A legutóbb mentett változat
  // állapota viszont minden mentés után frissül (EditView onSave → setData).
  const vanModositas =
    modified || unpublishedVersionCount > 0 || savedDocumentData?._status === 'draft'
  const nyitott = allapot?.nyitott.length ?? 0
  const statusIrhato = mezoIrhato(docPermissions, 'status', docId === null ? 'create' : 'update')

  // Melyik elsődleges gomb áll a sorban, és ha le van tiltva, miért.
  const elsodleges: { felirat: string; elesit: boolean; ok: string | null } | null =
    kozzetett.tipus === 'betoltes'
      ? null
      : kozzetett.tipus === 'hiba' || elo
        ? vanModositas || kozzetett.tipus === 'hiba'
          ? {
              felirat: KOZZETETEL_FELIRAT,
              elesit: false,
              ok: hasPublishPermission ? null : TULAJDONOS_TESZI_KOZZE,
            }
          : null
        : {
            felirat: ELESITES_FELIRAT,
            elesit: true,
            ok:
              !statusIrhato || !hasPublishPermission
                ? TULAJDONOS_ELESITI
                : nyitott > 0
                  ? `Előbb a teendők: még ${nyitott} nyitott.`
                  : null,
          }

  const kesz = teendok.filter((item) => item.ready).length
  const webhely =
    elo && !vanModositas && docId !== null
      ? `${readAdminOrigin() ?? ''}${courseHref({ id: docId, slug: sor?.slug ?? null })}`
      : null

  return (
    <div className="kc-allapotpanel">
      <section aria-labelledby={cimId} className="kc-a-card kc-allapotpanel__doboz">
        <h2 className="kc-allapotpanel__felirat" id={cimId}>
          Állapot
        </h2>
        {kozzetett.tipus === 'betoltes' ? (
          <p>Az állapot betöltése folyamatban.</p>
        ) : kozzetett.tipus === 'hiba' ? (
          <p>Az állapotot nem sikerült betölteni. Töltsd újra az oldalt.</p>
        ) : allapot ? (
          <>
            <p>
              <span className={`kc-a-badge kc-a-badge--${allapot.tonus}`}>{allapot.cimke}</span>
            </p>
            <p>{allapot.mondat}</p>
          </>
        ) : null}
        <div className="kc-allapotpanel__gombok">
          {elsodleges ? (
            <button
              aria-busy={folyamatban || undefined}
              aria-describedby={elsodleges.ok ? okId : undefined}
              aria-disabled={elsodleges.ok !== null || undefined}
              className="kc-a-button kc-a-button--primary"
              onClick={() => {
                if (elsodleges.ok === null) void kozzetesz(elsodleges.elesit)
              }}
              type="button"
            >
              {folyamatban
                ? elsodleges.elesit
                  ? 'Élesítés folyamatban…'
                  : 'Közzététel folyamatban…'
                : elsodleges.felirat}
            </button>
          ) : null}
          <ElonezetGomb />
          {webhely ? (
            <a
              aria-label="Megnyitom a weboldalon (új lapon nyílik)"
              className="kc-a-button kc-a-button--ghost"
              href={webhely}
              rel="noopener noreferrer"
              target="_blank"
            >
              Megnyitom a weboldalon
              <span aria-hidden="true" className="kc-allapotpanel__ikon">
                <ExternalLinkIcon />
              </span>
            </a>
          ) : null}
        </div>
        {elsodleges?.ok ? (
          <p className="kc-allapotpanel__ok" id={okId}>
            {elsodleges.ok}
          </p>
        ) : null}
        {hiba ? (
          <p className="kc-allapotpanel__ok" role="alert">
            {hiba}{' '}
            {hibaDoboz
              ? `A hibát ${hungarianDefiniteArticle(hibaDoboz) ?? 'a'} „${hibaDoboz}” dobozban, a pirossal jelölt mezőnél írtuk ki.`
              : 'Próbáld újra, vagy töltsd újra az oldalt.'}
          </p>
        ) : null}
        {elsodleges?.elesit && elsodleges.ok !== TULAJDONOS_ELESITI ? (
          <p className="kc-allapotpanel__kicsi">Később bármikor elrejtheted.</p>
        ) : null}
      </section>

      <section aria-labelledby={`${cimId}-teendok`} className="kc-a-card kc-allapotpanel__doboz">
        <div className="kc-allapotpanel__fej">
          <h2 className="kc-allapotpanel__cim" id={`${cimId}-teendok`}>
            Teendők
          </h2>
          <span
            className={
              kesz === teendok.length
                ? 'kc-allapotpanel__szamlalo kc-allapotpanel__szamlalo--kesz'
                : 'kc-allapotpanel__szamlalo'
            }
          >
            {kesz}/{teendok.length} kész
          </span>
        </div>
        <ul className="kc-teendok">
          {teendok.map((item) => (
            <Teendo isOwner={isOwner} item={item} key={item.key} />
          ))}
        </ul>
      </section>

      {docId !== null && kozzetett.tipus === 'kesz' && !kurzusOldalElerheto(sor) ? (
        <BlogFigyelmeztetes id={docId} slugok={[sor?.slug, product.slug]} />
      ) : null}

      {docId !== null && kozzetett.tipus === 'kesz' ? (
        <HolLatszik id={docId} slug={product.slug} sor={sor} />
      ) : null}
    </div>
  )
}
