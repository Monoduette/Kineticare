'use client'

import { PublishButton } from '@payloadcms/ui'
import type { JSX } from 'react'

import { useKurzusAllapot } from './kurzus-allapot-adat'
import './kurzusszerkeszto.css'

/**
 * A kurzusszerkesztő lapjának teteje (`admin.components.edit`).
 *
 * - Status: a Payload „Állapot: Közzétéve” felirata csak a szerkesztői
 *   változatról szól, a bolt a közzétett sort nézi. Helyette ugyanaz az egy
 *   állapot áll itt, mint a kurzuslistában és az oldalsávban (WCAG 2.2 SC
 *   3.2.4, egy fogalom, egy név). Keskeny képernyőn az oldalsáv a mezők alá
 *   kerül, ott ez a felirat mondja ki az állapotot a lap tetején.
 * - PublishButton: a közzététel és az előnézet az oldalsáv Állapot dobozában
 *   áll, egymás mellett, ezért itt nincs második közzétételi gomb. A Payload
 *   gombja rejtve marad, mert a Ctrl+S (autosave mellett piszkozatmentés) az ő
 *   billentyűfigyelője (@payloadcms/ui dist/elements/PublishButton: useHotkey).
 * - PreviewButton: az előnézet az oldalsávban van.
 */

export function KurzusFejlecAllapot(): JSX.Element | null {
  const { allapot } = useKurzusAllapot()
  if (allapot === null) return null
  return (
    <span className={`kc-a-badge kc-a-badge--${allapot.tonus} kc-fejlec-allapot`}>
      {allapot.cimke}
    </span>
  )
}

export function KurzusMentesBillentyu(): JSX.Element {
  return (
    <div hidden>
      <PublishButton />
    </div>
  )
}

export function NincsFelsoElonezet(): null {
  return null
}
