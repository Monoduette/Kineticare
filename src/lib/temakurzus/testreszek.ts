import { normalizeLessonTitle } from '../course-materials-import'
import type { Product } from '../../payload-types'
import type { Lecke, Modul } from './modulok'

/**
 * A Katák „Kézrehab kurzus struktúra” táblázata (Google Táblázat, 2026-11-28)
 * kódban: a teljes program új szerkezete és a hat testrész-témakurzus.
 *
 * Tulajdonosi döntés (Norbi, 2026-11-28 21:28, döntési kártya): egy szkript
 * rendezze át a programot a táblázat szerint, hozza létre a hat témakurzust
 * rejtett piszkozatként, és tegye mellé a PDF-eket. A Katák a szöveget, az
 * árat és a közzétételt intézik.
 *
 * A leckéket a Bunny-videó azonosítója köti a táblázat soraihoz
 * (src/lib/curriculum/bunny-keszlet.ts). A program átrendezése csak MOZGAT:
 * minden lecke a saját sor-azonosítójával marad, mert a vevők haladása ahhoz
 * kötött (src/collections/CourseProgress.ts, `videoRef`).
 *
 * Amit a táblázat nyitva hagy, és itt alapértelmezés:
 * - „Mi az a hipermobilitás”: a Katák még döntenek („ezt nézzük meg, kell-e”),
 *   ezért a témakurzusokba nem kerül be; a Tananyag fülön egy kattintással
 *   hozzáadható.
 * - Kinesiotape: a témakurzusba a „csak a CTS” vágás kell, ami még nincs kész.
 *   Addig a teljes videó kerül be, a vágás a leckén cserélhető.
 *
 * TISZTA modul: nem olvas adatbázist és nem ír.
 */

export const VIDEO = {
  fontosTudnivalok: '25f6f5f0-418c-42ef-a9f1-b9f9adabcae5',
  ismerdMegAKezed: '3be4f7dd-e2c2-4089-8a3d-6cda9fdd9f6b',
  tevhitek: '4bdf9c82-35a5-4d68-8f40-21acb56824f7',
  mikorForduljOrvoshoz: '9bf411f5-93d5-4c3b-a8d1-7d3a86e2ba0e',
  konyokKialakulasa: '447d9256-7a7f-4792-8f1b-a92a98d58298',
  keztoalagutKialakulasa: 'b52fd6fe-7b9d-4ab0-b9ab-e0331b3d49a1',
  inhuvelyKialakulasa: 'c54c2057-5fa7-4723-b200-cee4d0f53fd8',
  pattanoUjjKialakulasa: 'c33b2925-168c-460f-8c7a-21ef5709fca9',
  zsibbadasKialakulasa: '92eaf0f6-e926-4af0-a581-6d0132153b37',
  hipermobilitas: 'a17e0a4e-2333-4daa-8dd4-0632ba327825',
  igyCsinaldAGyakorlatokat: 'ce882fed-1dd4-4638-8632-c9238ef4c875',
  konyokGyakorlatok: 'a2da207d-c216-4315-9993-90cd84837fc5',
  csukloGyakorlatok: '64bef377-ef24-4060-951e-bb2e4dac3bc1',
  huvelykujjGyakorlatok: '4da9e58c-a584-4776-976d-7ea9196075fd',
  pattanoUjjGyakorlatok: '5ca5d80f-d1b6-4de7-bdda-dc3be983db21',
  zsibbadoUjjGyakorlatok: 'a861f2fa-2b41-46a8-aa82-0e8fe356262d',
  kiujulas: 'b1ff827f-bb5c-4b56-85e2-d4e12dae400f',
  mobilizalo: 'bec0fad1-93a9-4991-98b9-9051555d14fd',
  eszkozok: 'f33a3a1e-39b7-4fac-a8ae-5cfdd0264c39',
  rogzitok: 'af73719f-ef52-41e1-9832-c8eb765de9bf',
  kinesiotape: '5ed4ee2d-d25d-4ac0-a814-ccb7d0bcf17e',
  kismamaTippek: 'd23b792c-2d2f-4609-bb66-c59769820aa6',
  sport: '6484ba64-149c-4ad3-b803-890881aaab49',
} as const

type VideoKulcs = keyof typeof VIDEO

/** A szöveges „DREAM TEAM” lecke jele a lecke-listákban. */
export const DREAM_TEAM = 'dreamTeam' as const
type LeckeKulcs = VideoKulcs | typeof DREAM_TEAM

export const DREAM_TEAM_CIM = 'DREAM TEAM: Szakemberajánló'
const DREAM_TEAM_CIM_KULCS = 'szakemberajanlo'
const DREAM_TEAM_SZOVEG =
  'Partnereink listája: szakemberek, akikhez bizalommal fordulhatsz, sokuknál kedvezménnyel. A listát a lecke alatt töltheted le.'
/** A program meglévő melléklete, amely a DREAM TEAM lecke alá is bekerül. */
const SZAKEMBERAJANLO_MELLEKLET = 'Szakemberajánló'

interface ModulTerv {
  title: string
  summary: string
  leckek: readonly LeckeKulcs[]
}

/** A teljes program új szerkezete, a táblázat „Kurzus struktúra” lapja szerint. */
export const PROGRAM_SZERKEZET: readonly ModulTerv[] = [
  {
    title: '1. Alapok',
    summary: 'Így kezdj neki.',
    leckek: ['fontosTudnivalok', 'ismerdMegAKezed', 'tevhitek'],
  },
  {
    title: '2. Miért fáj?',
    summary: 'Mi tud elromlani, és hogyan?',
    leckek: [
      'mikorForduljOrvoshoz',
      'konyokKialakulasa',
      'keztoalagutKialakulasa',
      'inhuvelyKialakulasa',
      'pattanoUjjKialakulasa',
      'zsibbadasKialakulasa',
    ],
  },
  {
    title: '3. Gyakorlatok',
    summary: 'Így lehet megjavítani a kezed.',
    leckek: [
      'hipermobilitas',
      'igyCsinaldAGyakorlatokat',
      'konyokGyakorlatok',
      'csukloGyakorlatok',
      'huvelykujjGyakorlatok',
      'pattanoUjjGyakorlatok',
      'zsibbadoUjjGyakorlatok',
    ],
  },
  {
    title: '4. Előzd meg a bajt',
    summary: 'Megelőzés, és hogy tünetmentes maradj.',
    leckek: ['kiujulas', 'mobilizalo', 'eszkozok', 'rogzitok'],
  },
  {
    title: 'Bónuszok',
    summary: 'Tape-elés, tippek kisbabás anyukáknak, sport és szakemberajánló.',
    leckek: ['kinesiotape', 'kismamaTippek', 'sport', DREAM_TEAM],
  },
]

export interface TemaTerv {
  /** A táblázat lapja, a naplóhoz. */
  lap: string
  cim: string
  /** A program leckéi, amelyek a témakurzusba kerülnek. */
  leckek: readonly LeckeKulcs[]
}

const MINDEN_TEMABAN: readonly LeckeKulcs[] = [
  'fontosTudnivalok',
  'ismerdMegAKezed',
  'tevhitek',
  'mikorForduljOrvoshoz',
  'igyCsinaldAGyakorlatokat',
  'kiujulas',
  'mobilizalo',
  'eszkozok',
  'rogzitok',
  'kinesiotape',
  DREAM_TEAM,
]

/** A hat témakurzus. A cím a vevő szava; a Katák az adminban átírhatják. */
export const TEMAK: readonly TemaTerv[] = [
  {
    lap: 'ÚJ_KISMAMA',
    cim: 'Kézfájdalom kismamáknak',
    leckek: [
      ...MINDEN_TEMABAN,
      'keztoalagutKialakulasa',
      'inhuvelyKialakulasa',
      'csukloGyakorlatok',
      'huvelykujjGyakorlatok',
      'kismamaTippek',
    ],
  },
  {
    lap: 'ÚJ_ZSIBBADÁS',
    cim: 'Zsibbadó ujjak',
    leckek: [...MINDEN_TEMABAN, 'zsibbadasKialakulasa', 'zsibbadoUjjGyakorlatok', 'sport'],
  },
  {
    lap: 'ÚJ_DEQ',
    cim: 'Hüvelykujjfájdalom (ínhüvelygyulladás)',
    leckek: [...MINDEN_TEMABAN, 'inhuvelyKialakulasa', 'huvelykujjGyakorlatok', 'sport'],
  },
  {
    lap: 'ÚJ_KÖNYÖK',
    cim: 'Könyökfájdalom (tenisz- és golfkönyök)',
    leckek: [...MINDEN_TEMABAN, 'konyokKialakulasa', 'konyokGyakorlatok', 'sport'],
  },
  {
    lap: 'ÚJ_PATTANÓ',
    cim: 'Pattanó ujj',
    leckek: [...MINDEN_TEMABAN, 'pattanoUjjKialakulasa', 'pattanoUjjGyakorlatok', 'sport'],
  },
  {
    lap: 'ÚJ_CTS',
    cim: 'Csuklófájdalom és kéztőalagút-szindróma',
    leckek: [...MINDEN_TEMABAN, 'keztoalagutKialakulasa', 'csukloGyakorlatok', 'sport'],
  },
]

function bekezdes(szoveg: string) {
  return {
    type: 'paragraph',
    version: 1,
    direction: 'ltr' as const,
    format: '' as const,
    indent: 0,
    textFormat: 0,
    children: [
      { type: 'text', version: 1, text: szoveg, format: 0, style: '', mode: 'normal', detail: 0 },
    ],
  }
}

function dreamTeamTartalom(): NonNullable<Lecke['content']> {
  return {
    root: {
      type: 'root',
      version: 1,
      direction: 'ltr',
      format: '',
      indent: 0,
      children: [bekezdes(DREAM_TEAM_SZOVEG)],
    },
  }
}

function isDreamTeam(lecke: Lecke): boolean {
  return lecke.kind === 'szoveg' && normalizeLessonTitle(lecke.title).includes(DREAM_TEAM_CIM_KULCS)
}

/** A lecke kulcsa a táblázatban, vagy `null`, ha nem a táblázat leckéje. */
function leckeKulcsa(lecke: Lecke): LeckeKulcs | null {
  if (isDreamTeam(lecke)) return DREAM_TEAM
  const kulcs = (Object.keys(VIDEO) as VideoKulcs[]).find(
    (k) => lecke.kind !== 'szoveg' && lecke.kind !== 'link' && VIDEO[k] === lecke.streamAssetId,
  )
  return kulcs ?? null
}

export type ProgramAtrendezes =
  | { allapot: 'KESZ'; modulok: Modul[]; uzenet: string }
  | { allapot: 'ATRENDEZENDO'; modulok: Modul[]; uzenet: string }
  | { allapot: 'HIBA'; modulok: null; uzenet: string }

function leckeAzonositok(modulok: readonly Modul[]): string[] {
  return modulok.flatMap((modul) => (modul.lessons ?? []).map((lecke) => lecke.id ?? ''))
}

function azonosSzerkezet(a: readonly Modul[], b: readonly Modul[]): boolean {
  if (a.length !== b.length) return false
  return a.every((modul, i) => {
    const masik = b[i]
    const ezek = (modul.lessons ?? []).map((lecke) => lecke.id ?? '')
    const azok = (masik.lessons ?? []).map((lecke) => lecke.id ?? '')
    return (
      modul.title === masik.title &&
      (modul.summary ?? null) === (masik.summary ?? null) &&
      ezek.length === azok.length &&
      ezek.every((id, j) => id !== '' && id === azok[j])
    )
  })
}

function vanSzakemberajanlo(lecke: Lecke): boolean {
  return (lecke.attachments ?? []).some((sor) => sor.label === SZAKEMBERAJANLO_MELLEKLET)
}

/**
 * A program új modulsora a mostani leckékből. Minden lecke a saját sorával és
 * azonosítójával kerül az új helyére. A DREAM TEAM szöveges lecke, ha még
 * nincs, új sor; alá bekerül a program „Szakemberajánló” melléklete is (a
 * „Mikor fordulj orvoshoz” leckénél is megmarad, mert a betöltő ott keresi:
 * src/lib/course-materials-import.ts).
 *
 * Megáll (HIBA), ha egy táblázatbeli videó hiányzik vagy kétszer szerepel,
 * vagy ha a programban olyan lecke van, ami nincs a táblázatban: ilyenkor a
 * Katák azóta változtattak a programon, és azt kézzel kell összevetni.
 */
export function programAtrendezese(modulok: Product['modules']): ProgramAtrendezes {
  const mostani = (modulok ?? []) as Modul[]
  const talalt = new Map<LeckeKulcs, Lecke>()
  for (const modul of mostani) {
    for (const lecke of modul.lessons ?? []) {
      const kulcs = leckeKulcsa(lecke)
      if (kulcs === null) {
        return {
          allapot: 'HIBA',
          modulok: null,
          uzenet: `A programban van egy lecke, ami nincs a táblázatban („${lecke.title}”). Nem rendezek át; nézd meg, hova tartozik.`,
        }
      }
      if (talalt.has(kulcs)) {
        return {
          allapot: 'HIBA',
          modulok: null,
          uzenet: `A programban kétszer szerepel ugyanaz a lecke („${lecke.title}”). Nem rendezek át.`,
        }
      }
      talalt.set(kulcs, lecke)
    }
  }
  const hianyzo = (Object.keys(VIDEO) as VideoKulcs[]).filter((kulcs) => !talalt.has(kulcs))
  if (hianyzo.length > 0) {
    return {
      allapot: 'HIBA',
      modulok: null,
      uzenet: `A programból hiányzik ${hianyzo.length} lecke a táblázatból (${hianyzo.join(', ')}). Nem rendezek át.`,
    }
  }

  const szakemberajanlo = [...talalt.values()]
    .flatMap((lecke) => lecke.attachments ?? [])
    .filter((sor) => sor.label === SZAKEMBERAJANLO_MELLEKLET)
    .map((sor) => {
      const masolat = { ...sor }
      delete masolat.id
      return masolat
    })
    .slice(0, 1)
  const meglevoDreamTeam = talalt.get(DREAM_TEAM)
  const dreamTeam: Lecke =
    meglevoDreamTeam !== undefined
      ? vanSzakemberajanlo(meglevoDreamTeam) || szakemberajanlo.length === 0
        ? meglevoDreamTeam
        : {
            ...meglevoDreamTeam,
            attachments: [...(meglevoDreamTeam.attachments ?? []), ...szakemberajanlo],
          }
      : {
          title: DREAM_TEAM_CIM,
          kind: 'szoveg',
          content: dreamTeamTartalom(),
          attachments: szakemberajanlo,
        }

  const uj: Modul[] = PROGRAM_SZERKEZET.map((terv, i) => {
    const regi = mostani[i]
    return {
      ...(regi !== undefined && regi.title === terv.title && regi.id ? { id: regi.id } : {}),
      title: terv.title,
      summary: terv.summary,
      lessons: terv.leckek.map((kulcs) =>
        kulcs === DREAM_TEAM ? dreamTeam : (talalt.get(kulcs) as Lecke),
      ),
    }
  })

  const regiIdk = leckeAzonositok(mostani).sort()
  const ujIdk = leckeAzonositok(uj)
    .filter((id) => id !== '')
    .sort()
  if (regiIdk.length !== ujIdk.length || regiIdk.some((id, i) => id !== ujIdk[i])) {
    return {
      allapot: 'HIBA',
      modulok: null,
      uzenet:
        'Az átrendezés megváltoztatná a leckék azonosítóit, és a vevők haladása elveszne. Nem rendezek át.',
    }
  }

  const leckeSzam = uj.reduce((osszeg, modul) => osszeg + (modul.lessons?.length ?? 0), 0)
  if (
    meglevoDreamTeam !== undefined &&
    dreamTeam === meglevoDreamTeam &&
    azonosSzerkezet(mostani, uj)
  ) {
    return {
      allapot: 'KESZ',
      modulok: uj,
      uzenet: `A program már a táblázat szerinti szerkezetben áll (${uj.length} modul, ${leckeSzam} lecke).`,
    }
  }
  return {
    allapot: 'ATRENDEZENDO',
    modulok: uj,
    uzenet: `A program átrendezendő: ${uj.length} modul, ${leckeSzam} lecke${meglevoDreamTeam === undefined ? ', benne az új DREAM TEAM szöveges lecke' : ''}. A leckék azonosítója nem változik.`,
  }
}

/**
 * A témakurzus leckéinek sor-azonosítói a (már átrendezett) programban, a
 * varázsló végpontjának bemenete (src/lib/temakurzus/terv.ts
 * `tervezdTemakurzust`). `null`, ha valamelyik lecke nincs meg.
 */
export function temaLeckeIdk(
  tema: TemaTerv,
  programModulok: Product['modules'],
): { idk: string[]; hianyzo: string[] } {
  const idk: string[] = []
  const hianyzo: string[] = []
  const leckek = ((programModulok ?? []) as Modul[]).flatMap((modul) => modul.lessons ?? [])
  for (const kulcs of tema.leckek) {
    const lecke = leckek.find((l) => leckeKulcsa(l) === kulcs)
    if (lecke?.id) idk.push(lecke.id)
    else hianyzo.push(kulcs)
  }
  return { idk, hianyzo }
}
