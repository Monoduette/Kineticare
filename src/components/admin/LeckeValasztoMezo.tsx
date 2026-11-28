'use client'

import {
  Button,
  useConfig,
  useDocumentInfo,
  useFormFields,
  useFormModified,
  useRouteCache,
} from '@payloadcms/ui'
import { reduceFieldsToValues } from 'payload/shared'
import { useCallback, useId, useMemo, useState } from 'react'

import { parentCourseIdsOf } from '../../lib/course-family'
import { ADMIN_UTAK, adminCim } from './KezdolapCel'
import { elsoLeckeAzonosito, LeckeValaszto } from './LeckeValaszto'
import {
  KOZZETETT_LECKEK_SUGO,
  kivalasztasOsszegzes,
  marBenneLevoLeckek,
  osszesLecke,
  szuloKurzusDokbol,
  type SzuloKurzus,
} from './LeckeValasztoLogika'
import {
  HALOZATI_HIBA,
  hibaTorzs,
  KERES_IDOKORLAT_MS,
  LECKE_HIANYZIK,
  leckekVegpont,
  LISTA_HIBA,
  MENTES_ELOTT,
  mindBekerulneUzenet,
  SZERVER_HIBA,
  SZULO_MIN_LECKE,
} from './TemakurzusVarazsloLogika'
import './TemakurzusVarazslo.css'

/**
 * A kurzusszerkesztő Tananyag fülének témakurzus-mezője (UI-mező, nem tárol
 * adatot), a modulok fölött.
 *
 * - Témakurzuson (van felsőbb kurzusa): „Lecke hozzáadása a felsőbb
 *   kurzusból”. A választó a felsőbb kurzus leckéit mutatja, a már bent
 *   lévőket bejelölve és letiltva („Már benne van”). A hozzáadás a POST
 *   /api/admin/temakurzus/<id>/leckek végponton fut, utána a dokumentum
 *   újratöltődik, és az eredmény élő régióban hangzik el (WCAG 2.2 SC 4.1.3).
 *   Mentetlen módosítás mellett a gomb letiltva áll, és mellette a szöveg
 *   mondja meg, miért (Carbon, Disabled states: a letiltás okát és a
 *   feloldás módját ki kell mondani,
 *   https://carbondesignsystem.com/patterns/disabled-states/), mert a
 *   végpont a mentett változatot bővíti, a mentetlen bevitel elveszne.
 * - Felsőbb kurzus nélküli, leckés kurzuson: a varázsló belépője, a kiinduló
 *   kurzus előre kiválasztva. Itt is áll, nem csak az „Ár és hozzáférés”
 *   fülön, mert a szerkesztő a leckéket a Tananyag fülön keresi
 *   (UX-követelmények 4.3, S1/1; NN/g üres állapot, „direct pathways”,
 *   https://nngroup.com/articles/empty-state-interface-design).
 *
 * A választót egy gomb nyitja meg (fokozatos feltárás, NN/g Progressive
 * disclosure, https://www.nngroup.com/articles/progressive-disclosure/):
 * a hosszú leckelista ne tolja le a modulokat, amíg nincs rá szükség.
 */

const VALASZTO = 'kc-temakurzus-hozzaadas'

type Betoltes =
  | { allapot: 'zarva' }
  | { allapot: 'tolt' }
  | { allapot: 'hiba' }
  | { allapot: 'kesz'; szulo: SzuloKurzus; szuloModulok: unknown }

function szuloLekeresCime(id: number): string {
  const query = new URLSearchParams({
    depth: '0',
    // A hozzáadás végpontja a felsőbb kurzus fő sorához méri a leckéket.
    draft: 'false',
    'select[sku]': 'true',
    'select[displayTitle]': 'true',
    'select[modules][title]': 'true',
    'select[modules][lessons][id]': 'true',
    'select[modules][lessons][title]': 'true',
    'select[modules][lessons][kind]': 'true',
    'select[modules][lessons][durationSec]': 'true',
    'select[modules][lessons][streamAssetId]': 'true',
    // A „Már benne van” a végpont szabálya szerint a szöveget és a linket is
    // egyezteti (lib/temakurzus/terv `marBenneLevoSzuloLeckek`).
    'select[modules][lessons][content]': 'true',
    'select[modules][lessons][url]': 'true',
    'select[modules][lessons][attachments][id]': 'true',
  })
  return `/api/products/${id}?${query.toString()}`
}

export function hozzaadasEredmenye(hozzaadva: number, marBenne: number): string {
  const elso =
    hozzaadva === 0 ? 'Nem került be új lecke.' : `${hozzaadva} lecke bekerült a témakurzusba.`
  return marBenne > 0 ? `${elso} ${marBenne} már benne volt.` : elso
}

function szamMezo(body: unknown, kulcs: string): number {
  const ertek =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[kulcs] : null
  return typeof ertek === 'number' && Number.isFinite(ertek) ? ertek : 0
}

export function LeckeValasztoMezo() {
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const { clearRouteCache } = useRouteCache()
  const modositva = useFormModified()
  const fields = useFormFields(([mezok]) => mezok)
  const ertekek = useMemo(
    () => reduceFieldsToValues(fields, true) as Record<string, unknown>,
    [fields],
  )
  const docId = typeof id === 'number' ? id : null
  const szuloId = parentCourseIdsOf({ parentCourses: ertekek.parentCourses })[0] ?? null
  const sajatLeckeSzam = Array.isArray(ertekek.modules)
    ? ertekek.modules.reduce<number>((osszeg, modul: unknown) => {
        const leckek = (modul as { lessons?: unknown } | null)?.lessons
        return osszeg + (Array.isArray(leckek) ? leckek.length : 0)
      }, 0)
    : 0

  const [betoltes, setBetoltes] = useState<Betoltes>({ allapot: 'zarva' })
  const [kijelolt, setKijelolt] = useState<Set<string>>(new Set())
  const [mentes, setMentes] = useState(false)
  const [hiba, setHiba] = useState<string | null>(null)
  const [mezoHiba, setMezoHiba] = useState<string | null>(null)
  const [eredmeny, setEredmeny] = useState<string | null>(null)
  const okId = useId()
  const cimId = useId()

  const szuloBetoltese = useCallback(async (): Promise<void> => {
    if (szuloId === null) return
    setBetoltes({ allapot: 'tolt' })
    try {
      const valasz = await fetch(szuloLekeresCime(szuloId), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(KERES_IDOKORLAT_MS),
      })
      if (!valasz.ok) throw new Error(String(valasz.status))
      const doc: unknown = await valasz.json()
      const szulo = szuloKurzusDokbol(doc)
      setBetoltes(
        szulo === null
          ? { allapot: 'hiba' }
          : { allapot: 'kesz', szulo, szuloModulok: (doc as { modules?: unknown }).modules },
      )
    } catch {
      setBetoltes({ allapot: 'hiba' })
    }
  }, [szuloId])

  const marBenne = useMemo(
    () =>
      betoltes.allapot === 'kesz'
        ? marBenneLevoLeckek(betoltes.szuloModulok, ertekek.modules)
        : new Set<string>(),
    [betoltes, ertekek.modules],
  )

  if (docId === null) return null

  if (szuloId === null) {
    // Egy leckéből nem lehet részt választani (SZULO_MIN_LECKE).
    if (sajatLeckeSzam < SZULO_MIN_LECKE) return null
    return (
      <section
        aria-labelledby={cimId}
        className="kc-temakurzus"
        style={{ marginBottom: 'var(--base)' }}
      >
        <h3 id={cimId}>Témakurzus ebből a kurzusból</h3>
        <p>
          A kurzus leckéi közül kiválaszthatod, melyek kerüljenek egy új témakurzusba. Rejtett, ár
          nélküli piszkozat készül, az árát és a közzétételt utána te állítod be.
        </p>
        <Button
          buttonStyle="secondary"
          el="anchor"
          margin={false}
          size="medium"
          url={`${adminCim(config.routes.admin, ADMIN_UTAK.ujTemakurzus.utvonal)}?szulo=${docId}`}
        >
          Készíts új témakurzust
        </Button>
      </section>
    )
  }

  const szulo = betoltes.allapot === 'kesz' ? betoltes.szulo : null
  const valaszthato = szulo
    ? osszesLecke(szulo.modulok).filter((lecke) => !marBenne.has(lecke.id))
    : []
  const tiltott = mentes || modositva

  const hozzaadas = async (): Promise<void> => {
    if (tiltott || szulo === null) return
    const osszes = osszesLecke(szulo.modulok).length
    const uzenet =
      kijelolt.size === 0
        ? LECKE_HIANYZIK
        : marBenne.size + kijelolt.size >= osszes
          ? mindBekerulneUzenet(osszes)
          : null
    if (uzenet !== null) {
      setMezoHiba(uzenet)
      setEredmeny(null)
      const elso = elsoLeckeAzonosito(VALASZTO, szulo.modulok, marBenne)
      if (elso) document.getElementById(elso)?.focus()
      return
    }
    setMentes(true)
    setHiba(null)
    setMezoHiba(null)
    setEredmeny(null)
    try {
      const valasz = await fetch(leckekVegpont(docId), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          leckeIdk: valaszthato.filter((lecke) => kijelolt.has(lecke.id)).map((l) => l.id),
        }),
        signal: AbortSignal.timeout(KERES_IDOKORLAT_MS),
      })
      let torzs: unknown = null
      try {
        torzs = await valasz.json()
      } catch {
        torzs = null
      }
      if (!valasz.ok) {
        const { hiba: szerverHiba } = hibaTorzs(torzs)
        setHiba(valasz.status >= 500 || szerverHiba === null ? SZERVER_HIBA : szerverHiba)
        return
      }
      setEredmeny(hozzaadasEredmenye(szamMezo(torzs, 'hozzaadva'), szamMezo(torzs, 'marBenne')))
      setKijelolt(new Set())
      setBetoltes({ allapot: 'zarva' })
      // A szerkesztő a mentett változatot tölti újra (router.refresh), így a
      // modulok listája a bekerült leckékkel együtt látszik.
      clearRouteCache()
    } catch {
      setHiba(HALOZATI_HIBA)
    } finally {
      setMentes(false)
    }
  }

  return (
    <section
      aria-labelledby={cimId}
      className="kc-temakurzus"
      style={{ marginBottom: 'var(--base)' }}
    >
      <h3 id={cimId}>Lecke hozzáadása a felsőbb kurzusból</h3>
      <p aria-live="polite" className="kc-temakurzus__ok" role="status">
        {eredmeny ?? ''}
      </p>
      {betoltes.allapot === 'zarva' ? (
        <>
          <p>
            A felsőbb kurzus leckéi közül választhatsz. Ami már benne van ebben a témakurzusban, azt
            bejelölve látod. {KOZZETETT_LECKEK_SUGO}
          </p>
          <Button
            buttonStyle="secondary"
            margin={false}
            onClick={() => void szuloBetoltese()}
            size="medium"
          >
            Válaszd ki a leckéket
          </Button>
        </>
      ) : null}
      {betoltes.allapot === 'tolt' ? <p role="status">Betöltés…</p> : null}
      {betoltes.allapot === 'hiba' ? (
        <>
          <p role="status">{LISTA_HIBA}</p>
          <Button
            buttonStyle="secondary"
            margin={false}
            onClick={() => void szuloBetoltese()}
            size="medium"
          >
            Újrapróbálom
          </Button>
        </>
      ) : null}
      {szulo !== null ? (
        <>
          <p>
            Felsőbb kurzus: <strong>{szulo.cim}</strong>
          </p>
          <LeckeValaszto
            azonosito={VALASZTO}
            hiba={mezoHiba}
            kijelolt={kijelolt}
            letiltva={mentes}
            marBenne={marBenne}
            modulok={szulo.modulok}
            onValtozas={(kovetkezo) => {
              setKijelolt(kovetkezo)
              if (kovetkezo.size > 0) setMezoHiba(null)
            }}
          />
          <p aria-live="polite" className="kc-temakurzus__ok" role="status">
            {kivalasztasOsszegzes(kijelolt.size, valaszthato.length)}
          </p>
          {hiba !== null ? (
            <p className="kc-temakurzus__mezohiba" role="alert">
              {hiba}
            </p>
          ) : null}
          <div className="kc-temakurzus__gombsor">
            <Button
              buttonStyle="primary"
              disabled={tiltott}
              extraButtonProps={{
                'aria-busy': mentes ? true : undefined,
                'aria-describedby': tiltott ? okId : undefined,
              }}
              margin={false}
              onClick={() => void hozzaadas()}
              size="medium"
            >
              {mentes ? 'Mentés…' : 'Hozzáadom a leckéket'}
            </Button>
            <Button
              buttonStyle="secondary"
              disabled={mentes}
              margin={false}
              onClick={() => {
                setBetoltes({ allapot: 'zarva' })
                setMezoHiba(null)
                setHiba(null)
              }}
              size="medium"
            >
              Bezárás
            </Button>
          </div>
          {tiltott ? (
            <p className="kc-temakurzus__ok" id={okId}>
              {mentes ? 'A leckék hozzáadása folyamatban.' : MENTES_ELOTT}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

export default LeckeValasztoMezo
