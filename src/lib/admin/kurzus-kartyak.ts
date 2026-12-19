/**
 * A Kurzusok szerkesztőjének dobozai (csukható kártyák), egy helyen: a config
 * (src/plugins/ecommerce.ts `courseEditorCards`), a Teendők ugrása és a
 * kurzusoldal szerkesztői szalagja is ezt a feliratot írja ki (WCAG 2.2
 * SC 3.2.4, egy fogalom, egy név).
 */
export const KURZUS_KARTYA = {
  alapadatok: 'Alapadatok',
  ar: 'Ár és hozzáférés',
  kurzusoldal: 'Kurzusoldal',
  tananyag: 'Tananyag',
  ritkan: 'Ritkán kell',
} as const

export type KurzusKartya = (typeof KURZUS_KARTYA)[keyof typeof KURZUS_KARTYA]
