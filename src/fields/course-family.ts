import type { Field, FieldHook } from 'payload'

import { isOwnerFieldAccess } from '../access'

/**
 * Témakurzus-mezők a products collectionön (src/lib/course-family.ts a szabály).
 *
 * `parentCourses` („Melyik kurzus része”): owner-only írás, mert ugyanolyan
 * súlyú döntés, mint az ár vagy a rejtettség: eldönti, hogy egy vevőnek
 * fizetnie kell-e, vagy a pénztár elutasítja (TILOS ZÓNA 4, emberi review).
 * `maxDepth: 0`: a kapcsolt kurzus SOHA nem töltődik be populate-olva, így a
 * felső kurzus tananyaga (lecke-szöveg, Bunny-azonosító) semmilyen `depth`
 * mellett nem kerülhet a témakurzus válaszába; a megjelenítéshez kell adatot
 * a hívó külön, szűk `select`-tel kéri le.
 *
 * Duplikáláskor üres: a másolatot a tulajdonos köti újra, így a duplikált
 * teljes program nem válik véletlenül témakurzussá, és fordítva.
 */

const clearOnDuplicate: FieldHook = () => []

export const parentCoursesField: Field = {
  name: 'parentCourses',
  type: 'relationship',
  relationTo: 'products',
  hasMany: true,
  maxDepth: 0,
  label: 'Melyik kurzus része',
  access: {
    create: isOwnerFieldAccess,
    update: isOwnerFieldAccess,
  },
  // A választólista csak önmagát nem kínálja. A szintek számát, a körbeérést
  // és a leckék egyezését a szerver dönti el a mentés-őrben
  // (course-family-guard.ts), mert az a teljes láncot látja.
  filterOptions: ({ id }) => (typeof id === 'number' ? { id: { not_equals: id } } : true),
  hooks: { beforeDuplicate: [clearOnDuplicate] },
  admin: {
    description:
      'Csak témakurzusnál töltsd ki: azt a kurzust válaszd, amelyben ennek a kurzusnak minden leckéje megvan. Ez lehet a teljes program vagy egy másik témakurzus, összesen legfeljebb három szinten. Aki a felső kurzusok bármelyikét megvette, ezen az oldalon nem vásárlógombot lát, hanem a saját kurzusa linkjét, és a pénztár sem engedi újra fizetni. Csak a tulajdonos állíthatja.',
  },
}

/**
 * A kurzusoldal elrendezése. A „Fotós fejléc” az akciós sablonból általánosított
 * landing-elrendezés (src/components/courses/promo/PromoCourseView.tsx), az
 * „Oldalsó vásárlódoboz” a mai rendes kurzusoldal. Megjelenési döntés, nem ár:
 * a munkatárs is állíthatja. Élő akció idején a kurzusoldal mindig a fotós
 * fejlécet kapja (a mai viselkedés).
 */
export const pageLayoutField: Field = {
  name: 'pageLayout',
  type: 'select',
  label: 'Kurzusoldal kinézete',
  defaultValue: 'standard',
  options: [
    { label: 'Oldalsó vásárlódoboz', value: 'standard' },
    { label: 'Fotós fejléc', value: 'landing' },
  ],
  admin: {
    description:
      'A „Fotós fejléc” teljes szélességű fejlécet ad a borítóképpel (kép nélkül sötét háttérrel), alatta a kurzus szakaszaival és az árral. Témakurzushoz ezt ajánljuk. Élő akció idején a kurzusoldal mindig a fotós fejlécet kapja.',
  },
}
