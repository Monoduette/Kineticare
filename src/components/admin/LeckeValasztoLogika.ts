/**
 * A témakurzus leckeválasztójának tiszta logikája (nincs React, hálózat,
 * böngésző-API). A varázsló (TemakurzusVarazslo.tsx), a szerveroldali nézet
 * (TemakurzusVarazsloNezet.tsx) és a meglévő témakurzus „Lecke hozzáadása”
 * mezője (LeckeValasztoMezo.tsx) ugyanezt használja, így a három helyen
 * ugyanaz a sorrend, ugyanaz a számlálás és ugyanaz a szöveg áll
 * (WCAG 2.2 SC 3.2.4 Consistent Identification).
 *
 * A számlálók ragozás nélküli szerkezetet használnak („2 lecke kiválasztva,
 * összesen 4”), mert a szám utáni rag számfüggő („4-ből”, „23-ból”);
 * UX-követelmények 3.1.3 (/mnt/project-files/temakurzus/ux-kovetelmenyek.md).
 */

export type LeckeFajta = 'video' | 'szoveg' | 'link'

/** Egy lecke a választóban: a szülő kurzus `modules[].lessons[]` sora, szűkítve. */
export interface LeckeAdat {
  /** A szülő kurzus leckesorának azonosítója (`modules[].lessons[].id`). */
  id: string
  cim: string
  kind: LeckeFajta
  /** A lecke mellékleteinek száma: ezek nem jönnek át, újra fel kell tölteni. */
  mellekletDb: number
  /** A lecke hossza másodpercben, ha ismert. */
  hosszMp: number | null
  /** A videó azonosítója; ez alapján ismerjük fel, ha a lecke már benne van. */
  videoAzonosito: string | null
}

export interface ModulAdat {
  cim: string
  leckek: LeckeAdat[]
}

/** Egy szülőnek választható kurzus, szerializálható alakban (szerver → kliens). */
export interface SzuloKurzus {
  id: number
  cim: string
  /** Van-e már maga is felsőbb kurzusa (témakurzus-e). */
  temakurzus: boolean
  modulok: ModulAdat[]
}

export type ModulAllapot = 'ures' | 'reszben' | 'teljes'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function szoveg(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** A kurzus látható neve: a cím, ennek hiányában a belső azonosító, végül `#id`. */
export function kurzusCime(doc: Record<string, unknown>): string {
  return szoveg(doc.displayTitle) ?? szoveg(doc.sku) ?? `#${String(doc.id)}`
}

function leckeFajta(value: unknown): LeckeFajta {
  return value === 'szoveg' || value === 'link' ? value : 'video'
}

function leckeAdat(row: unknown): LeckeAdat | null {
  if (!isRecord(row)) return null
  const id = szoveg(row.id)
  if (id === null) return null
  const hossz = row.durationSec
  return {
    id,
    cim: szoveg(row.title) ?? 'Cím nélküli lecke',
    kind: leckeFajta(row.kind),
    mellekletDb: Array.isArray(row.attachments) ? row.attachments.length : 0,
    hosszMp: typeof hossz === 'number' && Number.isFinite(hossz) && hossz > 0 ? hossz : null,
    videoAzonosito: szoveg(row.streamAssetId),
  }
}

/** A kurzus moduljai a tananyag sorrendjében; a lecke nélküli modul kimarad. */
export function modulokDokbol(doc: Record<string, unknown>): ModulAdat[] {
  if (!Array.isArray(doc.modules)) return []
  const modulok: ModulAdat[] = []
  doc.modules.forEach((modul: unknown, index: number) => {
    if (!isRecord(modul) || !Array.isArray(modul.lessons)) return
    const leckek = modul.lessons.map(leckeAdat).filter((lecke) => lecke !== null)
    if (leckek.length === 0) return
    modulok.push({ cim: szoveg(modul.title) ?? `${index + 1}. modul`, leckek })
  })
  return modulok
}

/** Egy products-dokumentum (Local API vagy REST) szülőként; érvénytelen alakra `null`. */
export function szuloKurzusDokbol(doc: unknown): SzuloKurzus | null {
  if (!isRecord(doc) || typeof doc.id !== 'number') return null
  return {
    id: doc.id,
    cim: kurzusCime(doc),
    temakurzus: Array.isArray(doc.parentCourses) && doc.parentCourses.length > 0,
    modulok: modulokDokbol(doc),
  }
}

export function osszesLecke(modulok: readonly ModulAdat[]): LeckeAdat[] {
  return modulok.flatMap((modul) => modul.leckek)
}

/**
 * A modul négyzetének állapota. A „már benne van” lecke bejelöltnek számít
 * (a választóban bejelölve és letiltva áll), ezért a modul teljes lehet úgy
 * is, hogy egyetlen új lecke sincs kijelölve.
 */
export function modulAllapota(
  modul: ModulAdat,
  kijelolt: ReadonlySet<string>,
  marBenne: ReadonlySet<string> = new Set(),
): ModulAllapot {
  const bejelolt = modul.leckek.filter((l) => kijelolt.has(l.id) || marBenne.has(l.id)).length
  if (bejelolt === 0) return 'ures'
  return bejelolt === modul.leckek.length ? 'teljes' : 'reszben'
}

/**
 * A modul négyzetének kattintása. Üres és vegyes állapotból a modul minden
 * választható leckéje bekerül, teljesből mind kikerül (WAI-ARIA APG,
 * Checkbox pattern: a vegyes állapotú csoport-négyzet a csoport összes
 * elemét kijelöli, https://www.w3.org/WAI/ARIA/apg/patterns/checkbox/).
 * A „már benne van” lecke érintetlen marad.
 */
export function modulValtasa(
  modul: ModulAdat,
  kijelolt: ReadonlySet<string>,
  marBenne: ReadonlySet<string> = new Set(),
): Set<string> {
  const kovetkezo = new Set(kijelolt)
  const valaszthato = modul.leckek.filter((lecke) => !marBenne.has(lecke.id))
  const mindBe = modulAllapota(modul, kijelolt, marBenne) !== 'teljes'
  for (const lecke of valaszthato) {
    if (mindBe) kovetkezo.add(lecke.id)
    else kovetkezo.delete(lecke.id)
  }
  return kovetkezo
}

/**
 * A modul számlálója a legend után: „2 lecke kiválasztva, összesen 4”. Ha a
 * modulból már van lecke a kurzusban, külön mondja, hogy az alsó összegzéssel
 * (amely csak az újakat számolja) ne mondjon ellent: „1 már benne van, 1 új
 * kiválasztva (4 leckéből)”.
 */
export function modulSzamlalo(
  modul: ModulAdat,
  kijelolt: ReadonlySet<string>,
  marBenne: ReadonlySet<string> = new Set(),
): string {
  const bent = modul.leckek.filter((l) => marBenne.has(l.id)).length
  const uj = modul.leckek.filter((l) => !marBenne.has(l.id) && kijelolt.has(l.id)).length
  if (bent === 0) return `${uj} lecke kiválasztva, összesen ${modul.leckek.length}`
  return `${bent} már benne van, ${uj} új kiválasztva (${modul.leckek.length} leckéből)`
}

/** Az összegzés élő régiójának szövege (WCAG 2.2 SC 4.1.3 Status Messages). */
export function kivalasztasOsszegzes(kivalasztott: number, osszes: number): string {
  return `Kiválasztva: ${kivalasztott} lecke, összesen ${osszes}.`
}

const FAJTA_FELIRAT: Record<LeckeFajta, string | null> = {
  video: null,
  szoveg: 'szöveges lecke',
  link: 'külső link',
}

/**
 * A lecke sorának kiegészítő adatai: a hossz („6 perc”), a fajta, ha nem
 * videó, és a mellékletek száma. A felhasználó így felismeri a leckét, nem
 * kell emlékeznie rá (NN/g 6. heurisztika, Recognition rather than recall,
 * https://www.nngroup.com/articles/ten-usability-heuristics/).
 */
export function leckeReszletek(lecke: LeckeAdat): string {
  const reszek: string[] = []
  if (lecke.hosszMp !== null) reszek.push(`${Math.max(1, Math.round(lecke.hosszMp / 60))} perc`)
  const fajta = FAJTA_FELIRAT[lecke.kind]
  if (fajta !== null) reszek.push(fajta)
  if (lecke.mellekletDb > 0) reszek.push(`${lecke.mellekletDb} melléklet`)
  return reszek.join(', ')
}

function cimKulcs(fajta: unknown, cim: unknown): string | null {
  const tisztaCim = szoveg(cim)
  return tisztaCim === null
    ? null
    : `${leckeFajta(fajta)}|${tisztaCim.replace(/\s+/gu, ' ').toLocaleLowerCase('hu')}`
}

/**
 * A szülő azon leckéi, amelyek a témakurzusban már benne vannak. Videós
 * leckénél a videó azonosítója dönt, videó nélkül a fajta és a normalizált
 * cím (szóközök összevonva, kisbetűsen), a saját kurzus bármelyik leckéjéhez
 * mérve. Ugyanez a „része” szabály, amellyel a hozzáadás végpontja a már bent
 * lévőt kihagyja (lib/course-family `lessonIndexOf`), így a választó azt
 * jelöli „Már benne van”-nak, amit a szerver sem venne fel újra.
 */
export function marBenneLevoLeckek(
  szuloModulok: readonly ModulAdat[],
  sajatModulok: unknown,
): Set<string> {
  const videok = new Set<string>()
  const cimek = new Set<string>()
  if (Array.isArray(sajatModulok)) {
    for (const modul of sajatModulok) {
      if (!isRecord(modul) || !Array.isArray(modul.lessons)) continue
      for (const lecke of modul.lessons) {
        if (!isRecord(lecke)) continue
        const video = szoveg(lecke.streamAssetId)
        if (video !== null) videok.add(video)
        const kulcs = cimKulcs(lecke.kind, lecke.title)
        if (kulcs !== null) cimek.add(kulcs)
      }
    }
  }
  const benne = new Set<string>()
  for (const lecke of osszesLecke(szuloModulok)) {
    if (lecke.videoAzonosito !== null) {
      if (videok.has(lecke.videoAzonosito)) benne.add(lecke.id)
      continue
    }
    const kulcs = cimKulcs(lecke.kind, lecke.cim)
    if (kulcs !== null && cimek.has(kulcs)) benne.add(lecke.id)
  }
  return benne
}

/**
 * A választók a felsőbb kurzus fő sorát töltik (draft: false), mert a két
 * végpont is ahhoz méri a lecke-azonosítókat. A sugó ezt kimondja, hogy a
 * frissen, csak piszkozatként felvett lecke hiánya ne tűnjön hibának.
 */
export const KOZZETETT_LECKEK_SUGO =
  'Itt csak a kurzus közzétett leckéi látszanak. Az új lecke a kurzus következő közzététele után jelenik meg.'
