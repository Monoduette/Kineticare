'use client'

import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import type { JSX } from 'react'

import { FREE_COURSE_NOTICE_BODY, FREE_COURSE_NOTICE_TITLE } from '../huf-price'
import { TemakurzusVarazsloSiker } from '../TemakurzusVarazsloSiker'

/**
 * A kurzusszerkesztő bal hasábjának teteje (UI-mező, nem tárol adatot): a
 * témakurzus-varázsló sikerüzenete és az ingyenes kurzus sávja.
 *
 * Az ingyenes kurzus sávja (r2-termekor, a-cms-1): ha a „Fizetős kurzus” pipa
 * nincs bent, kimondja, hogy a kurzus ingyenes, és bárki megkapja; eddig ezt
 * csak egy pipa hiánya jelezte (NN/g, 10 Usability Heuristics, #1 Visibility
 * of System Status, https://www.nngroup.com/articles/ten-usability-heuristics/).
 * Semleges sáv, nem figyelmeztetés: az ingyenes kurzus (például az SOS) rendes
 * állapot. Tartós állapot, ezért `role="status"` (WCAG 2.2 SC 4.1.3).
 */
export function KurzusFelsoUzenetek(): JSX.Element {
  const { id } = useDocumentInfo()
  const priceInHUFEnabled = useFormFields(([fields]) => fields?.priceInHUFEnabled?.value)
  return (
    <>
      {typeof id === 'number' ? <TemakurzusVarazsloSiker docId={id} /> : null}
      {priceInHUFEnabled === false ? (
        <div className="kc-admin-notice kc-felso-uzenet" role="status">
          <p className="kc-admin-notice__cim">
            <strong>{FREE_COURSE_NOTICE_TITLE}</strong>
          </p>
          <p className="kc-admin-notice__szoveg">{FREE_COURSE_NOTICE_BODY}</p>
        </div>
      ) : null}
    </>
  )
}
