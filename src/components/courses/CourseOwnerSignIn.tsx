import Link from 'next/link'

import { ctaLabel } from '../../lib/cta-vocabulary'

/**
 * Kijelentkezett látogatónak egy témakurzus oldalán, a vásárlógomb ALATT:
 * aki a teljes programot már megvette, az belépve vásárlógomb helyett a
 * programja gombját látja (§3.2 #49). Belépés nélkül ezt csak a pénztár
 * beküldése után tudná meg (409), adatgépelés és fizetési szándék után.
 *
 * Miért: a jó terv a hibát megelőzi, nem csak jól közli (NN/g, 10 Usability
 * Heuristics, 5. Error prevention,
 * https://www.nngroup.com/articles/ten-usability-heuristics/ ). A belépés
 * NEM kötelező: a Baymard szerint a kényszerített fiók a fizetés előtt
 * kiesést okoz (https://baymard.com/blog/guest-and-account-checkout ), ezért
 * csak felajánljuk annak, akit érint, halk szöveglinkkel; a lap egyetlen
 * elsődleges cselekvése a vásárlás marad (GOV.UK Button,
 * https://design-system.service.gov.uk/components/button/ ).
 *
 * Nem orákulum: a sor minden kijelentkezett látogatónak ugyanaz, fiók- vagy
 * vásárlás-lekérdezés nincs mögötte. A link a belépés után ide tér vissza
 * (`signInHref`, src/lib/return-url.ts). A felirat a §3.2 #5 („Belépés”).
 */
export const PARENT_OWNER_SIGN_IN_NOTE =
  'Ha már megvetted a teljes programot, ez a témakurzus benne van: belépés után itt megnyithatod, nem kell újra fizetned.'

export interface CourseOwnerSignInProps {
  /** A belépő oldal címe, visszatéréssel erre a kurzusoldalra. */
  href: string
  className: string
}

export function CourseOwnerSignIn({ href, className }: CourseOwnerSignInProps) {
  return (
    <p className={className}>
      {PARENT_OWNER_SIGN_IN_NOTE} <Link href={href}>{ctaLabel('sign-in')}</Link>
    </p>
  )
}
