'use client'

import { ExternalLinkIcon, useConfig, useFormFields } from '@payloadcms/ui'
import { formatAdminURL } from 'payload/shared'
import type { JSX } from 'react'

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
 * - Tartós állapot, ezért `role="status"`, nem `alert` (WCAG 2.2 SC 4.1.3;
 *   MDN, alert role: csak sürgős, időérzékeny üzenethez,
 *   https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/alert_role).
 *   A stílus a .kc-admin-notice figyelmeztető változata (GOV.UK Warning text,
 *   https://design-system.service.gov.uk/components/warning-text/).
 */

interface KurzusSor {
  id: number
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

export function CikkKurzusFigyelmeztetes(): JSX.Element | null {
  const content = useFormFields(([fields]) => fields?.content?.value)
  const ctaCourse = useFormFields(([fields]) => fields?.ctaCourse?.value)
  const {
    config: {
      routes: { admin, api },
    },
  } = useConfig()

  const hivatkozasok = kurzusHivatkozasok(content)
  const ajanlottId = relacioId(ctaCourse)
  const idk = [
    ...new Set([
      ...hivatkozasok.flatMap((h) => (h.kind === 'id' ? [h.id] : [])),
      ...(ajanlottId === null ? [] : [ajanlottId]),
    ]),
  ].sort((a, b) => a - b)
  const slugok = [
    ...new Set(hivatkozasok.flatMap((h) => (h.kind === 'slug' ? [h.slug] : []))),
  ].sort()

  let url: string | null = null
  if (idk.length > 0 || slugok.length > 0) {
    const params = new URLSearchParams({
      depth: '0',
      draft: 'false',
      limit: '0',
      pagination: 'false',
    })
    for (const mezo of ['_status', 'status', 'unlisted', 'slug', 'displayTitle', 'sku']) {
      params.set(`select[${mezo}]`, 'true')
    }
    idk.forEach((id, index) => params.set(`where[or][0][id][in][${index}]`, String(id)))
    slugok.forEach((slug, index) => params.set(`where[or][1][slug][in][${index}]`, slug))
    url = formatAdminURL({ apiRoute: api, path: `/products?${params.toString()}` })
  }
  const { allapot } = useApiLekeres(url)
  if (allapot.tipus !== 'kesz') return null

  const figyelmeztetesek = kurzusSorok(allapot.adat).flatMap((sor) => {
    if (kurzusOldalElerheto(sor)) return []
    const linkelve = hivatkozasok.some((h) => kurzusraMutat(h, { id: sor.id, slugok: [sor.slug] }))
    const ajanlo = sor.id === ajanlottId ? ajanloCelja(sor) : null
    if (!linkelve && ajanlo === null) return []
    return [{ sor, linkelve, ajanlo }]
  })
  if (figyelmeztetesek.length === 0) return null

  return (
    <>
      {figyelmeztetesek.map(({ sor, linkelve, ajanlo }) => {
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
              <strong>Ez a kurzus még nem élő: „{sor.nev}”.</strong>
            </p>
            {linkelve ? (
              <p className="kc-admin-notice__szoveg">
                Ha most közzéteszed a blogbejegyzést, az olvasók hibaoldalt kapnak a tartalom
                linkjén.
              </p>
            ) : null}
            {ajanlo === 'kurzuslista' ? (
              <p className="kc-admin-notice__szoveg">
                Az Ajánlott kurzus doboza addig a kurzuslistára visz, nem erre a kurzusra.
              </p>
            ) : null}
            {ajanlo === 'hibaoldal' ? (
              <p className="kc-admin-notice__szoveg">
                Az Ajánlott kurzus doboza erre a kurzusra mutat, de a linkjén az olvasók hibaoldalt
                kapnak.
              </p>
            ) : null}
            {hibaoldal ? (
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
                  path: `/collections/products/${sor.id}`,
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
