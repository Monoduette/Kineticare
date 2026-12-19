import type { EditorialCheck } from '../../components/admin/course-editorial-checklist'
import {
  lessonRefsOf,
  lessonRowCount,
  missingLessons,
  topicCoversProgram,
  topicCoversProgramMessage,
  topicHasAllLessonsMessage,
} from '../course-family'
import { courseTitle } from '../courses'
import type { Product } from '../../payload-types'

/**
 * Egy kurzus EGYETLEN, szerkesztőnek szóló állapota: a Kurzusok lista pöttye
 * és felirata, a szerkesztő fejléce és oldalsávja is ezt mondja ki (WCAG 2.2
 * SC 3.2.4, egy fogalom, egy név).
 *
 * Miért kell: a lapon ma két „állapot” él. A Payload `_status` mezője („Állapot:
 * Közzétéve”) csak a szerkesztői változatról szól, a bolt viszont a KÖZZÉTETT
 * sor `status` mezőjét nézi (src/lib/courses.ts). Így fordulhatott elő, hogy
 * egy kurzus „Közzétéve” feliratot mutatott, a vásárlók mégsem látták, és egy blogbejegyzés
 * már rá mutatott. Ez a függvény a vásárló szemszögéből dönt: az `elo` bemenet a
 * KÖZZÉTETT sor, nem az űrlap piszkozata.
 *
 * Források: NN/g, Visibility of System Status
 * (https://www.nngroup.com/articles/visibility-system-status/); GOV.UK Task
 * list, a feladat állapota szöveggel
 * (https://design-system.service.gov.uk/components/task-list/).
 */

export type KurzusAllapotKod =
  'elo' | 'elo-linkkel' | 'archivalt' | 'elesitesre-kesz' | 'hianyzik' | 'ures'

/** A jelölés tónusa: a szín mellett a felirat is hordozza a jelentést (WCAG 1.4.1). */
export type KurzusAllapotTonus = 'siker' | 'info' | 'figyelem' | 'semleges'

export interface KurzusAllapot {
  kod: KurzusAllapotKod
  /** Rövid felirat a pötty vagy a címke mellé, például „Élő, csak linkkel”. */
  cimke: string
  /** Egy mondat arról, mit lát most a vásárló. */
  mondat: string
  tonus: KurzusAllapotTonus
  /** A még nyitott teendők, a „publish” sor nélkül (az maga az élesítés). */
  nyitott: EditorialCheck[]
}

export interface KurzusAllapotBemenet {
  /** A KÖZZÉTETT sor `status` és `unlisted` mezője; `null`, ha nincs közzétett sor. */
  elo: { status: unknown; unlisted: unknown } | null
  /** A courseEditorialChecklist(...).items a legutóbbi (piszkozat) változatra. */
  teendok: readonly EditorialCheck[]
  /** Igaz, ha a sor cím nélküli, üres piszkozat (például a félbehagyott „Új kurzus”). */
  ures: boolean
}

/**
 * A fő sor csak `_status: 'published'` mellett élő változat: a még soha közzé
 * nem tett, illetve a szemetesből visszaállított sor `_status: 'draft'`-tal áll
 * a fő táblában, és a bolt olvasási joga (src/access/adminOrPublishedStatus.ts)
 * ezt nem adja ki a vásárlónak. A lista és a szerkesztő ezért ugyanezzel a
 * szabállyal dönti el, van-e élő sor.
 */
export function vasarloiSor<T extends { _status?: unknown }>(sor: T | null | undefined): T | null {
  return sor != null && sor._status === 'published' ? sor : null
}

/** Az élesítés maga nem teendő: a „publish” sor kimarad a nyitott listából. */
const ELESITES_KULCS = 'publish'

export function kurzusAllapot({ elo, teendok, ures }: KurzusAllapotBemenet): KurzusAllapot {
  const nyitott = teendok.filter((item) => !item.ready && item.key !== ELESITES_KULCS)

  if (elo?.status === 'published') {
    return elo.unlisted === true
      ? {
          kod: 'elo-linkkel',
          cimke: 'Élő, csak linkkel',
          mondat: 'A vásárlók linkkel megnyitják és megvehetik, a kurzuslistában nem látszik.',
          tonus: 'siker',
          nyitott,
        }
      : {
          kod: 'elo',
          cimke: 'Élő',
          mondat: 'A vásárlók látják a kurzuslistában, és megvehetik.',
          tonus: 'siker',
          nyitott,
        }
  }

  // Archivált: a kurzuslistából kimarad, nem vehető meg, a meglévő vásárló
  // tovább nézi, és linkkel az oldala vásárlógomb nélkül megnyílik
  // (src/lib/courses.ts ARCHIVED_COURSE_NOTE, src/access/courseContentRead.ts,
  // src/app/(frontend)/kurzusok/[slug]/page.tsx).
  if (elo?.status === 'archived') {
    return {
      kod: 'archivalt',
      cimke: 'Archivált',
      mondat:
        'A meglévő vásárlók tovább nézik. Új vásárló nem veheti meg, és a kurzuslistában sem látszik.',
      tonus: 'semleges',
      nyitott,
    }
  }

  if (ures) {
    return {
      kod: 'ures',
      cimke: 'Üres piszkozat',
      mondat: 'Még nincs benne semmi, a vásárlók nem látják.',
      tonus: 'semleges',
      nyitott,
    }
  }

  if (nyitott.length === 0) {
    return {
      kod: 'elesitesre-kesz',
      cimke: 'Élesítésre kész',
      mondat: 'Minden megvan, de a vásárlók még nem látják.',
      tonus: 'info',
      nyitott,
    }
  }

  // „Teendő: …”, nem „Hiányzik: …”: a sor lehet olyan is, amit ki kell venni
  // (másolat-jelölés, kézzel írt ár, a teljes program minden leckéje).
  return {
    kod: 'hianyzik',
    cimke: `Teendő: ${nyitott[0].label.toLocaleLowerCase('hu')}`,
    mondat: `A vásárlók még nem látják. Még ${nyitott.length} teendő van hátra.`,
    tonus: 'figyelem',
    nyitott,
  }
}

/** A teljes program fő sora, ahogy a témakurzus élesítése összeméri vele. */
export type ProgramSor = Pick<Product, 'id' | 'sku' | 'displayTitle' | 'modules' | 'videos'>

/**
 * Lefedi-e a témakurzus a teljes programot: ugyanaz a két szabály, ugyanazzal
 * a sorrenddel és üzenettel, mint a közzététel szerveroldali őréé
 * (src/lib/course-family-guard.ts, `courseFamilyGuard`, az `if (live)` ág).
 * Ha lefedi, a szerver üzenetét adja (a teendő részletszövege is ez), különben
 * null. A szerkesztő és a Kurzusok lista így ugyanazt mondja, amit a szerver
 * élesítéskor eldönt; a kettő egyezését a kurzus-allapot teszt a valódi őrrel
 * méri.
 *
 * `szulok`: a témakurzus teljes programjainak fő sora (nem a piszkozatuk).
 */
export function temakurzusProgramLefedese(
  temakurzus: Pick<Product, 'modules' | 'videos'>,
  szulok: readonly ProgramSor[],
): string | null {
  const sorok = lessonRowCount(temakurzus)
  const programSorai = topicCoversProgram({
    topicLessons: sorok,
    parentLessons: szulok.map((szulo) => lessonRowCount(szulo)),
  })
  if (programSorai !== null) return topicCoversProgramMessage(sorok, programSorai)
  const leckek = lessonRefsOf(temakurzus)
  const teljes = szulok.find((szulo) => {
    const programLeckei = lessonRefsOf(szulo)
    return programLeckei.length > 0 && missingLessons(programLeckei, leckek).length === 0
  })
  return teljes === undefined ? null : topicHasAllLessonsMessage(courseTitle(teljes))
}
