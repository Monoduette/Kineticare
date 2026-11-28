import { describe, expect, it } from 'vitest'

import { OTTHONI_COURSE_SKU, planForSku } from '../lib/curriculum/bunny-keszlet'
import { kellATemakurzusba, TEMAKURZUS_SEGEDANYAGOK } from '../lib/temakurzus/segedanyag-import'
import {
  DREAM_TEAM_CIM,
  PROGRAM_SZERKEZET,
  programAtrendezese,
  TEMAK,
  temaLeckeIdk,
  VIDEO,
} from '../lib/temakurzus/testreszek'
import type { Modul } from '../lib/temakurzus/modulok'

/**
 * A Katák táblázata szerinti átrendezés és témakurzus-terv
 * (src/lib/temakurzus/testreszek.ts).
 *
 * Mit véd: (1) az átrendezés ÉLES programot ír, és a vevők haladása a lecke
 * sor-azonosítójához kötött, tehát egyetlen azonosító sem tűnhet el vagy
 * változhat; (2) ha a program azóta eltér a táblázattól, a szkript megáll,
 * nem talál ki helyet egy ismeretlen leckének; (3) az ismételt futás nem ír;
 * (4) a témakurzusba csak a saját testrésze gyakorlatfüzete kerül.
 */

/** A mai éles program: az importterv modulsora, sor-azonosítókkal. */
function mostaniProgram(): Modul[] {
  const plan = planForSku(OTTHONI_COURSE_SKU)
  if (plan === null) throw new Error('hiányzik a program importterve')
  let n = 0
  return plan.modules.map((modul, m) => ({
    id: `m${m}`,
    title: modul.title,
    summary: modul.summary,
    lessons: modul.lessons.map((lecke) => ({
      ...lecke,
      id: `l${n++}`,
      attachments:
        lecke.streamAssetId === VIDEO.mikorForduljOrvoshoz
          ? [{ id: 'a1', label: 'Szakemberajánló', protectedFile: 91 }]
          : [],
    })),
  }))
}

const leckeIdk = (modulok: readonly Modul[]) =>
  modulok.flatMap((modul) => (modul.lessons ?? []).map((lecke) => lecke.id ?? null))

describe('programAtrendezese', () => {
  it('a táblázat moduljaiba rendez, minden lecke a saját azonosítójával marad, és jön egy új DREAM TEAM lecke', () => {
    const mostani = mostaniProgram()
    const eredmeny = programAtrendezese(mostani)
    if (eredmeny.allapot !== 'ATRENDEZENDO') throw new Error(eredmeny.uzenet)

    expect(eredmeny.modulok.map((modul) => modul.title)).toEqual(
      PROGRAM_SZERKEZET.map((terv) => terv.title),
    )
    const ujIdk = leckeIdk(eredmeny.modulok)
    expect(ujIdk.filter((id) => id !== null).sort()).toEqual((leckeIdk(mostani) as string[]).sort())
    const dreamTeam = eredmeny.modulok.at(-1)?.lessons?.at(-1)
    expect([dreamTeam?.id, dreamTeam?.title, dreamTeam?.kind]).toEqual([
      undefined,
      DREAM_TEAM_CIM,
      'szoveg',
    ])
    // A Szakemberajánló a DREAM TEAM alá is bekerül, a régi helyén is marad
    // (a program betöltője ott keresi), és a másolat új sor.
    expect(dreamTeam?.attachments).toEqual([{ label: 'Szakemberajánló', protectedFile: 91 }])
    const mikor = eredmeny.modulok
      .flatMap((modul) => modul.lessons ?? [])
      .find((lecke) => lecke.streamAssetId === VIDEO.mikorForduljOrvoshoz)
    expect(mikor?.attachments).toEqual([{ id: 'a1', label: 'Szakemberajánló', protectedFile: 91 }])
  })

  it('a már átrendezett programhoz nem nyúl', () => {
    const elso = programAtrendezese(mostaniProgram())
    if (elso.allapot !== 'ATRENDEZENDO') throw new Error(elso.uzenet)
    // A mentés után a Payload minden új sornak azonosítót ad.
    const mentett = elso.modulok.map((modul, m) => ({
      ...modul,
      id: modul.id ?? `uj-m${m}`,
      lessons: (modul.lessons ?? []).map((lecke) => ({ ...lecke, id: lecke.id ?? 'uj-lecke' })),
    }))
    expect(programAtrendezese(mentett).allapot).toBe('KESZ')
  })

  it.each([
    [
      'ismeretlen lecke',
      (modulok: Modul[]) => {
        modulok[0].lessons?.push({ id: 'x', title: 'Új lecke a Katáktól', kind: 'video' })
      },
      'A programban van egy lecke, ami nincs a táblázatban („Új lecke a Katáktól”)',
    ],
    [
      'hiányzó lecke',
      (modulok: Modul[]) => {
        modulok[0].lessons?.pop()
      },
      'A programból hiányzik 1 lecke',
    ],
  ])('%s esetén megáll, és nem ad modulokat', (_eset, rontas, uzenet) => {
    const modulok = mostaniProgram()
    rontas(modulok)
    const eredmeny = programAtrendezese(modulok)
    expect([eredmeny.allapot, eredmeny.modulok]).toEqual(['HIBA', null])
    expect(eredmeny.uzenet).toContain(uzenet)
  })
})

describe('a hat témakurzus terve', () => {
  const atrendezett = (() => {
    const eredmeny = programAtrendezese(mostaniProgram())
    if (eredmeny.allapot !== 'ATRENDEZENDO') throw new Error(eredmeny.uzenet)
    return eredmeny.modulok.map((modul) => ({
      ...modul,
      lessons: (modul.lessons ?? []).map((lecke) => ({ ...lecke, id: lecke.id ?? 'dream' })),
    }))
  })()
  const osszes = leckeIdk(atrendezett).length

  it.each(TEMAK.map((tema) => [tema.lap, tema] as const))(
    '%s: minden leckéje megvan a programban, és a program csak egy része',
    (_lap, tema) => {
      const { idk, hianyzo } = temaLeckeIdk(tema, atrendezett)
      expect(hianyzo).toEqual([])
      expect(new Set(idk).size).toBe(idk.length)
      expect(idk.length).toBeLessThan(osszes)
    },
  )

  it('a témakurzusba csak a saját testrésze gyakorlatfüzete kerül', () => {
    const cts = TEMAK.find((tema) => tema.lap === 'ÚJ_CTS')
    if (cts === undefined) throw new Error('hiányzik a CTS lap')
    const { idk } = temaLeckeIdk(cts, atrendezett)
    const kert = new Set(idk)
    const modulok = atrendezett.map((modul) => ({
      ...modul,
      lessons: (modul.lessons ?? []).filter((lecke) => kert.has(lecke.id ?? '')),
    }))
    const fajlok = TEMAKURZUS_SEGEDANYAGOK.filter((seed) => kellATemakurzusba(seed, modulok)).map(
      (seed) => seed.file,
    )
    expect(fajlok).toContain('csuklofajdalom-gyakorlatok.pdf')
    expect(fajlok).toContain('szakemberajanlo.pdf')
    expect(fajlok).toContain('kezapolas-mesterfokon.pdf')
    expect(fajlok).not.toContain('konyokfajdalom-gyakorlatok.pdf')
    expect(fajlok).not.toContain('huvelykujj-gyakorlatok.pdf')
  })
})
