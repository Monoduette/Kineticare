'use client'

import { PublishButton } from '@payloadcms/ui'
import type { JSX, MouseEvent } from 'react'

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
 * - „Állapot és élesítés” link: keskeny képernyőn (a Payload mid-break,
 *   1024 px alatt) az oldalsáv a mezők alá kerül, 320 px-en több ezer
 *   pixellel lejjebb. A link az Állapot doboz címére ugrik, és oda viszi a
 *   fókuszt is (WCAG 2.2 SC 2.4.1 és 2.4.3; navigáció, ezért link: NN/g,
 *   Buttons vs. Links, https://www.nngroup.com/articles/clickable-elements/;
 *   GOV.UK, Skip link, https://design-system.service.gov.uk/components/skip-link/).
 *   A célt a saját űrlapjában keresi, így fiókban nyitott kurzusnál sem a
 *   mögötte álló lapra ugrik; középre görget, hogy a ragadós felső sáv ne
 *   takarja (WCAG 2.2 SC 2.4.11).
 */

export const ALLAPOT_CEL = 'kc-allapot'

function allapotraUgras(event: MouseEvent<HTMLAnchorElement>): void {
  const cel = event.currentTarget.closest('form')?.querySelector<HTMLElement>(`#${ALLAPOT_CEL}`)
  if (!cel) return
  event.preventDefault()
  cel.scrollIntoView({ block: 'center' })
  cel.focus({ preventScroll: true })
}

export function KurzusFejlecAllapot(): JSX.Element | null {
  const { allapot } = useKurzusAllapot()
  if (allapot === null) return null
  return (
    <span className="kc-fejlec-allapot">
      <span className={`kc-a-badge kc-a-badge--${allapot.tonus}`}>{allapot.cimke}</span>
      <a
        className="kc-a-link kc-fejlec-allapot__ugras"
        href={`#${ALLAPOT_CEL}`}
        onClick={allapotraUgras}
      >
        Állapot és élesítés
      </a>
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
