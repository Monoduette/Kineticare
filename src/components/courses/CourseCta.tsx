import { resolveCourseCta, type IncludingProgram } from '../../lib/courses'
import type { Product } from '../../payload-types'
import { Button } from '../ui/Button'
import { CourseOwnerSignIn } from './CourseOwnerSignIn'

/**
 * CourseCta — a kurzus-oldal vásárlási akciója (az értékesítés motorja).
 * komponens NEM dönt, csak megjelenít:
 */
export interface CourseCtaProps {
  /**
   * A `priceInHUF` KÖTELEZŐ: a CTA az ÉRVÉNYES árat kérdezi, nem csak az
   * ár-pipát — enélkül a hiányos konfigurációjú termék megint „Megveszem"
   * gombot kapna, és a checkout 400-zal utasítaná el.
   */
  product: Pick<Product, 'id' | 'slug' | 'status' | 'priceInHUF' | 'priceInHUFEnabled'>
  /** Bejelentkezett felhasználó purchases-listája alapján (csak olvasás). */
  hasPurchased: boolean
  /** Témakurzusnál a látogató által birtokolt teljes program (§3.2 #49), különben null. */
  includedIn?: IncludingProgram | null
  /**
   * Kijelentkezett látogatónak, témakurzuson: a belépő link (visszatéréssel),
   * a vásárlógomb alatti halk sorhoz (CourseOwnerSignIn). Különben null.
   */
  ownerSignInHref?: string | null
  /**
   * A CTA-blokk horgonya. A ragadós vásárlósáv (CourseBuyBar) EZT figyeli
   * IntersectionObserverrel: a sáv pontosan akkor jelenik meg, amikor ez a
   * gomb nem látszik — bármilyen okból (kigörgött, vagy a ragadós doboz
   * belső görgetése levágta).
   */
  id?: string
}

export function CourseCta({
  product,
  hasPurchased,
  includedIn = null,
  ownerSignInHref = null,
  id,
}: CourseCtaProps) {
  const cta = resolveCourseCta(product, hasPurchased, includedIn)

  // Az `id` a ragadós vásárlósáv horgonya: az IntersectionObserver ezt a
  // CTA-blokkot figyeli, nem a teljes dobozt — így pontosan akkor gyújt,
  // amikor maga a GOMB nem látszik.
  return (
    <div className="kc-course-cta" id={id}>
      {/* A magyarázó mondat a gomb FÖLÖTT áll (§3.2 #49): előbb az ok (miért
          nincs vásárlás), aztán a cselekvés. A nem cselekvő ágakon gomb nincs,
          ott a sorrend nem számít. */}
      {cta.note !== null ? <p className="kc-course-cta__note">{cta.note}</p> : null}
      {/* A `label !== null` nem formalitás: a nem cselekvő (archivált, hiányos
          konfigurációjú) állapotoknak SZÁNDÉKOSAN nincs feliratuk (Á-3, §3.2
          #16) — letiltott „Megveszem" helyett a cselekvés eltűnik, és a
          magyarázó mondat mondja meg, miért. */}
      {cta.label !== null ? (
        <Button
          href={cta.href ?? undefined}
          variant={cta.kind === 'purchased' ? 'secondary' : 'primary'}
        >
          {cta.label}
        </Button>
      ) : null}
      {cta.kind === 'buy' && ownerSignInHref !== null ? (
        <CourseOwnerSignIn className="kc-course-cta__signin" href={ownerSignInHref} />
      ) : null}
      {/* A gomb a lejátszóra visz (§3.2 #8). A mondat kimondja a következő
          lépést, nehogy a vevő újra a pénztárat keresse.
          Forrás: NN/g, Error Message Guidelines
          https://www.nngroup.com/articles/error-message-guidelines/ ;
          WCAG 2.2 · 3.2.4 Consistent Identification
          https://www.w3.org/WAI/WCAG22/Understanding/consistent-identification.html */}
      {cta.kind === 'purchased' ? (
        <p className="kc-course-cta__note kc-course-cta__note--owned">
          Már megvetted ezt a kurzust. A lejátszóban éred el.
        </p>
      ) : null}
    </div>
  )
}
