import { ctaLabel } from '../../../lib/cta-vocabulary'
import { Button } from '../../ui/Button'
import { Container } from '../../ui/Container'
import { Section } from '../../ui/Section'
import { PromoPrice } from './PromoPrice'

/**
 * PromoClosingCta — záró vásárlási sáv a szakaszok után, sötét háttéren.
 *
 * A rendes kurzusoldal SZÁNDÉKOSAN nem ismétli a gombot (a ragadós doboz a
 * lap egyetlen célja). Az akciós sablonon nincs ragadós doboz, a hero gombja
 * több képernyőnyire van a GYIK végétől, ezért a lap olvasási végén — ahol a
 * döntés születik — egyszer még ott a cselekvés, UGYANAZZAL a felirattal és
 * céllal (WCAG 2.2 SC 3.2.4 Consistent Identification). Csak a `buy` ágon
 * jelenik meg: „már megvetted" vagy „nem vásárolható" mellett hamis ígéret
 * lenne (docs/ui-sztenderdek.md Á-3). A minta a kampány-sáv (CtaBanner,
 * cta-banner.css): cím + ár + egy gomb + egy sor garancia. A sötét sávon az
 * elsődleges gomb fordul (fehér alap, ink felirat: 15,63:1), mert az
 * akcent-mély kitöltés az inken belefolyna a háttérbe (ui.css levezetése).
 *
 * A sáv címe akció nélkül a kurzus címe, alatta az ár és a vásárlógomb. A
 * korábbi „Kezdd el a kurzust” betűre a §3.2 #8 felirata, ami a MÁR MEGVETT
 * kurzus megnyitását jelenti: egy szó két jelentésben sérti a C-4-et és a
 * WCAG 2.2 SC 3.2.4-et
 * (https://www.w3.org/WAI/WCAG22/Understanding/consistent-identification.html ),
 * és a „kezdd el” ígérete itt fizetést takart (NN/g, Better Link Labels,
 * „Sincere”: https://www.nngroup.com/articles/better-link-labels/ ). A cím
 * azt mondja meg, MIRŐL szól a sáv, a gomb azt, mi történik.
 * Az akciós változat („Kezdd el az akciós áron”) egyelőre marad: a szerkesztői
 * súgó (ecommerce.ts) és útmutató szó szerint idézi, azokkal együtt kell
 * átírni.
 */
export interface PromoClosingCtaProps {
  priceHuf: number
  originalPriceHuf: number | null
  /** A pénztár címe (a `buy` ág `href`-je) — a felirat a szótár #1 sora. */
  href: string
  guaranteeLabel: string | null
  /** Él-e az akció: akció nélkül a cím nem ígér akciós árat. */
  promoActive?: boolean
  /** A kurzus címe (a H1-gyel azonos): akció nélkül ez a sáv címe. */
  title: string
}

export const PROMO_CLOSING_ID = 'akcios-vasarlas'
/** A záró sáv gombjának horgonya: a ragadós sáv ezt is figyeli (nincs két gomb egyszerre). */
export const PROMO_CLOSING_CTA_ID = `${PROMO_CLOSING_ID}-gomb`

export function PromoClosingCta({
  priceHuf,
  originalPriceHuf,
  href,
  guaranteeLabel,
  promoActive = true,
  title,
}: PromoClosingCtaProps) {
  return (
    <Section
      aria-labelledby={`${PROMO_CLOSING_ID}-cim`}
      className="kc-promo-closing"
      id={PROMO_CLOSING_ID}
      variant="dark"
    >
      <Container className="kc-promo-closing__inner">
        <div className="kc-promo-closing__copy">
          <h2 className="kc-promo-closing__title" id={`${PROMO_CLOSING_ID}-cim`}>
            {promoActive ? <>Kezdd el az akciós áron</> : title}
          </h2>
          <PromoPrice
            className="kc-promo-closing__price"
            originalPriceHuf={originalPriceHuf}
            priceHuf={priceHuf}
            promoActive={promoActive}
          />
          {guaranteeLabel !== null ? (
            <p className="kc-promo-closing__guarantee">
              <span aria-hidden="true" className="kc-promo-closing__guarantee-mark">
                ✓
              </span>
              {guaranteeLabel}
            </p>
          ) : null}
        </div>
        <div className="kc-promo-closing__action">
          <span className="kc-promo-closing__cta" id={PROMO_CLOSING_CTA_ID}>
            <Button className="kc-promo-closing__button" href={href} variant="primary">
              {ctaLabel('course-buy')}
            </Button>
          </span>
        </div>
      </Container>
    </Section>
  )
}
