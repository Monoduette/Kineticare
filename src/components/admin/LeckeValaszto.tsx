'use client'

import {
  leckeReszletek,
  modulAllapota,
  modulSzamlalo,
  modulValtasa,
  type ModulAdat,
} from './LeckeValasztoLogika'
import './TemakurzusVarazslo.css'

/**
 * Leckeválasztó: a szülő kurzus leckéi modulonként, a tananyag sorrendjében.
 * Az „Új témakurzus” varázsló és a meglévő témakurzus „Lecke hozzáadása”
 * mezője közös választója.
 *
 * Döntések és forrásaik (UX-követelmények 3.1.2–3.1.3):
 * - Minden modul egy `fieldset`, a `legend` a modul címe (GOV.UK Checkboxes,
 *   https://design-system.service.gov.uk/components/checkboxes/; a fieldset
 *   a WAI-ARIA APG csoport-mintájának natív megfelelője, `group` szerep és
 *   név a legendből).
 * - A modul négyzete háromállapotú. A vegyes állapotot a natív
 *   `indeterminate` tulajdonság adja, nem `aria-checked`: az ARIA in HTML
 *   4.2 szerint natív jelölőnégyzeten „Use the indeterminate IDL attribute to
 *   indicate the "mixed" state”, és az `aria-checked` ott tilos
 *   (https://www.w3.org/TR/html-aria/#att-checked). A böngésző ezt
 *   „mixed” állapotként adja át a képernyőolvasónak; a Space natívan vált
 *   (WAI-ARIA APG, Checkbox pattern, https://www.w3.org/WAI/ARIA/apg/patterns/checkbox/).
 *   A szülő négyzet a gyerekeket kapcsolja, a részleges kijelölést a köztes
 *   állapot jelzi (IBM Carbon, Checkbox usage,
 *   https://carbondesignsystem.com/components/checkbox/usage/).
 * - Nincs „mindet kijelölöm”: a teljes kijelölés a tiltott állapot, egy ilyen
 *   vezérlő egy kattintással hibát okozna (NN/g 5. heurisztika, Error
 *   prevention, https://www.nngroup.com/articles/ten-usability-heuristics/).
 * - A már bent lévő lecke bejelölve és letiltva áll, a sorában szöveggel:
 *   „Már benne van” (WCAG 2.2 SC 1.4.1: az állapot nem csak a jelölésből
 *   derül ki).
 * - Célméret: 24 × 24 px-es négyzet, a címke is kattintható, a sor legalább
 *   44 px (WCAG 2.2 SC 2.5.8; TemakurzusVarazslo.css).
 */

export interface LeckeValasztoProps {
  /** A DOM-azonosítók előtagja (egy lapon több választó is lehet). */
  azonosito: string
  modulok: readonly ModulAdat[]
  kijelolt: ReadonlySet<string>
  marBenne?: ReadonlySet<string>
  onValtozas: (kovetkezo: Set<string>) => void
  letiltva?: boolean
  /** A modulok közös mezőhibája (GOV.UK Error message: a mezők előtt áll). */
  hiba?: string | null
}

export const MAR_BENNE_FELIRAT = 'Már benne van'

/** Az első választható lecke négyzetének azonosítója (a hibaösszegzés linkje ide visz). */
export function elsoLeckeAzonosito(
  azonosito: string,
  modulok: readonly ModulAdat[],
  marBenne: ReadonlySet<string> = new Set(),
): string | null {
  for (const modul of modulok) {
    const lecke = modul.leckek.find((l) => !marBenne.has(l.id))
    if (lecke) return leckeNegyzetAzonosito(azonosito, lecke.id)
  }
  return null
}

export function leckeNegyzetAzonosito(azonosito: string, leckeId: string): string {
  return `${azonosito}-lecke-${leckeId}`
}

export function leckeValasztoHibaAzonosito(azonosito: string): string {
  return `${azonosito}-hiba`
}

function modulLegend(cim: string, index: number): string {
  return /^\d+\./.test(cim) ? cim : `${index + 1}. ${cim}`
}

export function LeckeValaszto({
  azonosito,
  modulok,
  kijelolt,
  marBenne = new Set<string>(),
  onValtozas,
  letiltva = false,
  hiba = null,
}: LeckeValasztoProps) {
  const hibaId = leckeValasztoHibaAzonosito(azonosito)
  return (
    <div className="kc-lecke-valaszto">
      {hiba ? (
        <p className="kc-temakurzus__mezohiba" id={hibaId}>
          <span className="kc-temakurzus__rejtett">Hiba: </span>
          {hiba}
        </p>
      ) : null}
      {modulok.map((modul, modulIndex) => {
        const allapot = modulAllapota(modul, kijelolt, marBenne)
        const mindBenne = modul.leckek.every((lecke) => marBenne.has(lecke.id))
        const modulNegyzet = `${azonosito}-modul-${modulIndex}`
        const szamlaloId = `${azonosito}-modul-${modulIndex}-szamlalo`
        return (
          <fieldset
            aria-describedby={[hiba ? hibaId : null, szamlaloId].filter(Boolean).join(' ')}
            aria-invalid={hiba ? true : undefined}
            className="kc-lecke-valaszto__modul"
            key={`${modulIndex}-${modul.cim}`}
          >
            <legend>{modulLegend(modul.cim, modulIndex)}</legend>
            <div className="kc-lecke-valaszto__sor kc-lecke-valaszto__sor--modul">
              <input
                checked={allapot === 'teljes'}
                data-kc-modul-allapot={allapot}
                disabled={letiltva || mindBenne}
                id={modulNegyzet}
                onChange={() => onValtozas(modulValtasa(modul, kijelolt, marBenne))}
                ref={(elem) => {
                  // A vegyes állapot csak IDL-tulajdonságként létezik (nincs
                  // HTML-attribútuma), ezért minden renderelés után beállítjuk.
                  if (elem) elem.indeterminate = allapot === 'reszben'
                }}
                type="checkbox"
              />
              <label htmlFor={modulNegyzet}>Az egész modul</label>
            </div>
            <ul className="kc-lecke-valaszto__lista">
              {modul.leckek.map((lecke) => {
                const negyzet = leckeNegyzetAzonosito(azonosito, lecke.id)
                const bent = marBenne.has(lecke.id)
                const reszlet = leckeReszletek(lecke)
                return (
                  <li className="kc-lecke-valaszto__sor" key={lecke.id}>
                    <input
                      checked={bent || kijelolt.has(lecke.id)}
                      disabled={letiltva || bent}
                      id={negyzet}
                      onChange={(event) => {
                        const kovetkezo = new Set(kijelolt)
                        if (event.target.checked) kovetkezo.add(lecke.id)
                        else kovetkezo.delete(lecke.id)
                        onValtozas(kovetkezo)
                      }}
                      type="checkbox"
                    />
                    <label htmlFor={negyzet}>
                      {lecke.cim}
                      {reszlet ? (
                        <span className="kc-lecke-valaszto__reszlet">{reszlet}</span>
                      ) : null}
                      {bent ? (
                        <span className="kc-lecke-valaszto__mar-benne">{MAR_BENNE_FELIRAT}</span>
                      ) : null}
                    </label>
                  </li>
                )
              })}
            </ul>
            <p className="kc-lecke-valaszto__szamlalo" id={szamlaloId}>
              {modulSzamlalo(modul, kijelolt, marBenne)}
            </p>
          </fieldset>
        )
      })}
    </div>
  )
}
