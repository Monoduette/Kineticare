'use client'

import { useCollapsible, useFormFields } from '@payloadcms/ui'
import type { CollapsibleFieldLabelClientComponent } from 'payload'
import { reduceFieldsToValues } from 'payload/shared'
import type { JSX } from 'react'

import { buildCurriculum } from '../../../lib/curriculum/curriculum'
import type { Product } from '../../../payload-types'
import './kurzusszerkeszto.css'

/**
 * A kurzusszerkesztő dobozainak címsora (a névtelen collapsible `Label`-je).
 *
 * A Payload saját kinyitó gombja a fejléc fölé feszített, átlátszó szövegű
 * gomb, állapot nélkül („Kinyitás vagy összecsukás”). Helyette a WAI-ARIA
 * APG harmonika mintája: címsor, benne egy gomb a doboz nevével és az
 * `aria-expanded` állapottal (https://www.w3.org/WAI/ARIA/apg/patterns/accordion/;
 * WCAG 2.2 SC 1.3.1 és 4.1.2). A gomb a Payload saját kapcsolóját hívja
 * (useCollapsible), így a csukott/nyitott állapot ugyanúgy a felhasználó
 * beállításai közé kerül. A Payload gombját a CSS rejti el, a mi gombunk
 * egy ::after réteggel a teljes fejlécre kattintható (kurzusszerkeszto.css).
 */

function cimSzovege(label: unknown): string {
  return typeof label === 'string' ? label : ''
}

function KartyaGomb({ cim }: { cim: string }): JSX.Element {
  const { isCollapsed, toggle } = useCollapsible()
  return (
    <h2 className="kc-kartya__cim">
      <button
        aria-expanded={!isCollapsed}
        className="kc-kartya__gomb"
        data-kc-kartya={cim}
        onClick={toggle}
        type="button"
      >
        {cim}
      </button>
    </h2>
  )
}

export const KartyaCim: CollapsibleFieldLabelClientComponent = ({ field, label }) => (
  <KartyaGomb cim={cimSzovege(field?.label ?? label)} />
)

/** A tananyag összegzése a fejlécben, például „4 modul · 11 lecke”. */
export function tananyagOsszegzes(product: Pick<Product, 'modules' | 'videos'>): string {
  const tananyag = buildCurriculum(product, false)
  if (tananyag.lessons.length === 0) return 'Még nincs lecke.'
  return tananyag.legacy
    ? `${tananyag.lessons.length} lecke · korábbi videólista`
    : `${tananyag.modules.length} modul · ${tananyag.lessons.length} lecke`
}

export const TananyagKartyaCim: CollapsibleFieldLabelClientComponent = ({ field, label }) => {
  const product = useFormFields(([fields]) => fields)
  const osszegzes = tananyagOsszegzes(reduceFieldsToValues(product, true) as Partial<Product>)
  return (
    <div>
      <KartyaGomb cim={cimSzovege(field?.label ?? label)} />
      <p className="kc-kartya__osszegzes">{osszegzes}</p>
    </div>
  )
}

/**
 * Ugrás egy dobozhoz a Teendők listájából: ha csukva van, kinyitja (a saját
 * gombjával), középre görgeti és ráteszi a fókuszt. Animáció nélkül, így
 * csökkentett mozgásnál is helyes; középre, hogy a ragadós fejléc ne takarja
 * (WCAG 2.2 SC 2.4.11).
 *
 * A dobozt a hívó elem saját űrlapjában keresi: egy fiókban (drawer) nyitott
 * másik kurzus mögött ott áll az alatta lévő lap ugyanilyen nevű doboza is.
 */
export function kartyaMegnyitasa(cim: string, honnan: Element): boolean {
  const gyoker: ParentNode = honnan.closest('form') ?? honnan.ownerDocument
  const gomb = Array.from(
    gyoker.querySelectorAll<HTMLButtonElement>('button.kc-kartya__gomb'),
  ).find((elem) => elem.dataset.kcKartya === cim)
  if (!gomb) return false
  if (gomb.getAttribute('aria-expanded') === 'false') gomb.click()
  gomb.scrollIntoView({ block: 'center' })
  gomb.focus({ preventScroll: true })
  return true
}
