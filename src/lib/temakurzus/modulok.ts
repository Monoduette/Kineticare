import type { Product } from '../../payload-types'

/**
 * A felső kurzus leckéinek átvétele egy témakurzusba (a csukló-minta és a
 * szerkesztői létrehozás közös szabálya).
 *
 * Az átvett lecke ugyanaz a felvétel, ugyanazzal a címmel, fajtával és
 * szöveggel, de új sor: a sor azonosítója kimarad (a Payload újat ad), és a
 * mellékletek sem jönnek át, mert azok egy kurzushoz kötött fájlok. Hogy hány
 * melléklet maradt ki, azt a hívó visszajelzi a szerkesztőnek.
 */

export type Modul = NonNullable<Product['modules']>[number]
export type Lecke = NonNullable<Modul['lessons']>[number]

export interface KihagyottMelleklet {
  lecke: string
  db: number
}

/** Egy átvett lecke: azonosító és mellékletek nélkül. */
export function atvettLecke(lecke: Lecke): Lecke {
  const masolat: Lecke = { ...lecke, attachments: [] }
  delete masolat.id
  return masolat
}

export function kihagyottMellekletekOf(leckek: readonly Lecke[]): KihagyottMelleklet[] {
  return leckek.flatMap((lecke) => {
    const db = Array.isArray(lecke.attachments) ? lecke.attachments.length : 0
    return db > 0 ? [{ lecke: lecke.title, db }] : []
  })
}

/**
 * A felső kurzus moduljaiból a kiválasztott leckék, a felső kurzus
 * sorrendjében. Üres modul kimarad; a modul összefoglalója csak akkor marad,
 * ha a modul minden leckéje átjön (különben más témákat is ígérne).
 */
export function valogatottModulok(
  modulok: Product['modules'],
  kell: (lecke: Lecke) => boolean,
): { modulok: Modul[]; atvett: Lecke[] } {
  const eredmeny: Modul[] = []
  const atvett: Lecke[] = []
  for (const modul of modulok ?? []) {
    const osszes = modul.lessons ?? []
    const leckek = osszes.filter(kell)
    if (leckek.length === 0) continue
    atvett.push(...leckek)
    eredmeny.push({
      title: modul.title,
      summary: leckek.length === osszes.length ? (modul.summary ?? null) : null,
      lessons: leckek.map(atvettLecke),
    })
  }
  return { modulok: eredmeny, atvett }
}
