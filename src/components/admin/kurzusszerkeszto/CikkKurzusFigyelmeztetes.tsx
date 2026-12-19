'use client'

import { ExternalLinkIcon, useConfig, useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { formatAdminURL } from 'payload/shared'
import { useEffect, useRef, type JSX } from 'react'

import {
  ajanloCelja,
  kurzusHivatkozasok,
  kurzusOldalElerheto,
  kurzusraMutat,
} from '../../../lib/admin/kurzus-hivatkozas'
import { useApiLekeres } from './api-lekeres'
import './kurzusszerkeszto.css'

/**
 * A blogbejegyzés szerkesztőjének figyelmeztetése (UI-mező, nem tárol adatot):
 * a tartalom egy linkje vagy az „Ajánlott kurzus” még nem élő kurzusra mutat
 * (a tulajdonos 2026-12-19-i döntése, „Közös cikk” terv).
 *
 * - Élőben az űrlapból: a tartalom linkjei (belső link a kurzusra, vagy a
 *   kurzusoldal címe) és az Ajánlott kurzus. A kurzusok közzétett sorát a
 *   Payload saját REST-je adja a felhasználó sütijével, overrideAccess nélkül.
 * - Hibaoldal: a kurzusoldal route-jának szabálya (kurzusOldalElerheto). Az
 *   Ajánlott kurzus doboza a nem felfedezhető kurzus helyett a kurzuslistára
 *   visz (ajanloCelja), ezt a mondat kimondja, és ott nincs hibaoldal.
 * - Már közzétett bejegyzésnél a KÖZZÉTETT tartalom linkjeit is nézi: ha az
 *   mutat a nem élő kurzusra, az olvasók most kapnak hibaoldalt, nem csak
 *   közzététel után.
 * - A szemetesben álló kurzus (`trash=true`, `deletedAt`) oldala sem nyílik
 *   meg, a rá mutató belső link pedig a kész oldalon link nélkül marad
 *   (src/components/lexical/serialize.tsx); erre is figyelmeztet.
 * - Tartós állapot, ezért `role="status"`, nem `alert` (WCAG 2.2 SC 4.1.3;
 *   MDN, alert role: csak sürgős, időérzékeny üzenethez,
 *   https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/alert_role).
 *   A stílus a .kc-admin-notice figyelmeztető változata (GOV.UK Warning text,
 *   https://design-system.service.gov.uk/components/warning-text/).
 */

interface KurzusSor {
  id: number
  torolt: boolean
  _status: unknown
  status: unknown
  unlisted: unknown
  slug: unknown
  nev: string
}

function kurzusSorok(adat: unknown): KurzusSor[] {
  const docs: unknown =
    typeof adat === 'object' && adat !== null ? (adat as { docs?: unknown }).docs : null
  if (!Array.isArray(docs)) return []
  return docs.flatMap((doc: unknown) => {
    if (typeof doc !== 'object' || doc === null) return []
    const sor = doc as Record<string, unknown>
    if (typeof sor.id !== 'number') return []
    const cim = [sor.displayTitle, sor.sku].find(
      (ertek): ertek is string => typeof ertek === 'string' && ertek.trim().length > 0,
    )
    return [
      {
        id: sor.id,
        torolt: sor.deletedAt !== null && sor.deletedAt !== undefined,
        _status: sor._status,
        status: sor.status,
        unlisted: sor.unlisted,
        slug: sor.slug,
        nev: cim ?? `#${sor.id}`,
      },
    ]
  })
}

function relacioId(ertek: unknown): number | null {
  const id = typeof ertek === 'object' && ertek !== null ? (ertek as { id?: unknown }).id : ertek
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/**
 * A bejegyzés közzétett változatának tartalma (csak ha van közzétett változat).
 * A Payload mentéskor nem tölti újra a lapot, ezért minden új mentés után újra
 * lekérjük: egy újabb közzététel kicserélheti a közzétett tartalmat.
 */
function useKozzetettTartalom(): unknown {
  const { id, collectionSlug, hasPublishedDoc, savedDocumentData } = useDocumentInfo()
  const {
    config: {
      routes: { api },
    },
  } = useConfig()
  const params = new URLSearchParams({ depth: '0', draft: 'false', 'select[content]': 'true' })
  const { allapot, frissit } = useApiLekeres(
    hasPublishedDoc && (typeof id === 'number' || typeof id === 'string')
      ? formatAdminURL({ apiRoute: api, path: `/${collectionSlug}/${id}?${params.toString()}` })
      : null,
  )
  const mentve = savedDocumentData?.updatedAt
  const elozoMentes = useRef(mentve)
  useEffect(() => {
    if (elozoMentes.current === mentve) return
    elozoMentes.current = mentve
    void frissit()
  }, [mentve, frissit])
  return allapot.tipus === 'kesz' && typeof allapot.adat === 'object' && allapot.adat !== null
    ? (allapot.adat as { content?: unknown }).content
    : null
}

export function CikkKurzusFigyelmeztetes(): JSX.Element | null {
  const content = useFormFields(([fields]) => fields?.content?.value)
  const ctaCourse = useFormFields(([fields]) => fields?.ctaCourse?.value)
  const {
    config: {
      routes: { admin, api },
    },
  } = useConfig()

  const hivatkozasok = kurzusHivatkozasok(content)
  const kozzetettHivatkozasok = kurzusHivatkozasok(useKozzetettTartalom())
  const mindegyik = [...hivatkozasok, ...kozzetettHivatkozasok]
  const ajanlottId = relacioId(ctaCourse)
  const idk = [
    ...new Set([
      ...mindegyik.flatMap((h) => (h.kind === 'id' ? [h.id] : [])),
      ...(ajanlottId === null ? [] : [ajanlottId]),
    ]),
  ].sort((a, b) => a - b)
  const slugok = [...new Set(mindegyik.flatMap((h) => (h.kind === 'slug' ? [h.slug] : [])))].sort()

  let url: string | null = null
  if (idk.length > 0 || slugok.length > 0) {
    const params = new URLSearchParams({
      depth: '0',
      draft: 'false',
      limit: '0',
      pagination: 'false',
      trash: 'true',
    })
    for (const mezo of [
      '_status',
      'status',
      'unlisted',
      'slug',
      'displayTitle',
      'sku',
      'deletedAt',
    ]) {
      params.set(`select[${mezo}]`, 'true')
    }
    idk.forEach((id, index) => params.set(`where[or][0][id][in][${index}]`, String(id)))
    slugok.forEach((slug, index) => params.set(`where[or][1][slug][in][${index}]`, slug))
    url = formatAdminURL({ apiRoute: api, path: `/products?${params.toString()}` })
  }
  const { allapot } = useApiLekeres(url)
  if (allapot.tipus !== 'kesz') return null

  const figyelmeztetesek = kurzusSorok(allapot.adat).flatMap((sor) => {
    if (!sor.torolt && kurzusOldalElerheto(sor)) return []
    const ra = { id: sor.id, slugok: [sor.slug] }
    const most = kozzetettHivatkozasok.some((h) => kurzusraMutat(h, ra))
    const linkelve = most || hivatkozasok.some((h) => kurzusraMutat(h, ra))
    // A szemetesben álló kurzust a Payload nem tölti be az ajánlóba: a doboz
    // a kurzuslistára visz.
    const ajanlo = sor.id === ajanlottId ? ajanloCelja(sor.torolt ? null : sor) : null
    if (!linkelve && ajanlo === null) return []
    return [{ sor, most, linkelve, ajanlo }]
  })
  if (figyelmeztetesek.length === 0) return null

  return (
    <>
      {figyelmeztetesek.map(({ sor, most, linkelve, ajanlo }) => {
        const hibaoldal = linkelve || ajanlo === 'hibaoldal'
        return (
          <div
            className={
              hibaoldal
                ? 'kc-admin-notice kc-admin-notice--figyelem kc-felso-uzenet'
                : 'kc-admin-notice kc-felso-uzenet'
            }
            key={sor.id}
            role="status"
          >
            <p className="kc-admin-notice__cim">
              <strong>
                {sor.torolt
                  ? `Ez a kurzus a szemetesben van: „${sor.nev}”.`
                  : `Ez a kurzus még nem élő: „${sor.nev}”.`}
              </strong>
            </p>
            {most ? (
              <p className="kc-admin-notice__szoveg">
                {sor.torolt
                  ? 'A bejegyzés már közzétett, és a tartalma erre a kurzusra mutat, ezért a link most nem működik. Állítsd vissza a kurzust, vagy vedd ki a linket.'
                  : 'A bejegyzés már közzétett, és a tartalma erre a kurzusra mutat, ezért az olvasók most hibaoldalt kapnak. Élesítsd a kurzust, vagy vedd ki a linket.'}
              </p>
            ) : linkelve ? (
              <p className="kc-admin-notice__szoveg">
                {sor.torolt
                  ? 'Ha most közzéteszed a blogbejegyzést, a tartalom linkje nem fog működni. Állítsd vissza a kurzust, vagy vedd ki a linket.'
                  : 'Ha most közzéteszed a blogbejegyzést, az olvasók hibaoldalt kapnak a tartalom linkjén.'}
              </p>
            ) : null}
            {ajanlo === 'kurzuslista' ? (
              <p className="kc-admin-notice__szoveg">
                {sor.torolt
                  ? 'Az Ajánlott kurzus doboza a kurzuslistára visz, nem erre a kurzusra.'
                  : 'Az Ajánlott kurzus doboza addig a kurzuslistára visz, nem erre a kurzusra.'}
              </p>
            ) : null}
            {ajanlo === 'hibaoldal' ? (
              <p className="kc-admin-notice__szoveg">
                Az Ajánlott kurzus doboza erre a kurzusra mutat, de a linkjén az olvasók hibaoldalt
                kapnak.
              </p>
            ) : null}
            {hibaoldal && !most && !sor.torolt ? (
              <p className="kc-admin-notice__szoveg">
                Előbb élesítsd a kurzust, vagy tedd közzé a blogbejegyzést később.
              </p>
            ) : null}
            <p className="kc-admin-notice__linkek">
              <a
                aria-label="A kurzus megnyitása (új lapon nyílik)"
                className="kc-a-link"
                href={formatAdminURL({
                  adminRoute: admin,
                  path: `/collections/products/${sor.torolt ? 'trash/' : ''}${sor.id}`,
                })}
                rel="noopener noreferrer"
                target="_blank"
              >
                A kurzus megnyitása
                <span aria-hidden="true" className="kc-allapotpanel__ikon">
                  <ExternalLinkIcon />
                </span>
              </a>
            </p>
          </div>
        )
      })}
    </>
  )
}
