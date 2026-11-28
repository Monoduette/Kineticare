'use client'

import { Button, useConfig } from '@payloadcms/ui'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'

import { elsoLeckeAzonosito, LeckeValaszto, leckeValasztoHibaAzonosito } from './LeckeValaszto'
import {
  KOZZETETT_LECKEK_SUGO,
  kivalasztasOsszegzes,
  osszesLecke,
  type SzuloKurzus,
} from './LeckeValasztoLogika'
import {
  cimHibaja,
  HALOZATI_HIBA,
  hibaTorzs,
  KERES_IDOKORLAT_MS,
  LISTA_HIBA,
  letrehozasEredmeny,
  NINCS_JELOLT,
  SIKER_CIM,
  SIKER_TEENDO,
  sikerKulcs,
  SZERVER_HIBA,
  TEMAKURZUS_VEGPONT,
  URES_SZULO,
  VARAZSLO_CIM,
  varazsloEllenorzes,
  type LetrehozasEredmeny,
  type MezoHiba,
  type UresKurzus,
  type VarazsloMezo,
} from './TemakurzusVarazsloLogika'
import './TemakurzusVarazslo.css'

/**
 * Az „Új témakurzus” admin-nézet űrlapja (a szerveroldali rész:
 * TemakurzusVarazsloNezet.tsx). Egy lap, két számozott szakasz, lépésjelző
 * nélkül (UX-követelmények 3.1.1): két, egymástól független bemenet egy
 * űrlap, nem varázsló (NN/g, Wizards,
 * https://www.nngroup.com/articles/wizards/; GOV.UK Question pages: a
 * lépésjelzőt csak akkor tedd be, ha kell,
 * https://design-system.service.gov.uk/patterns/question-pages/).
 *
 * Hibakezelés (GOV.UK Error summary,
 * https://design-system.service.gov.uk/components/error-summary/): a
 * beküldéskor talált hibák a lap tetején, összegzésben állnak, a fókusz oda
 * kerül, minden tétel a hibás mezőre visz, és a mező mellett ugyanaz a szöveg
 * áll. A hiányzó cím vagy lecke NEM tiltja le a gombot: letiltva csak mentés
 * közben van, és akkor szöveg mondja meg, miért (Carbon, Disabled states:
 * https://carbondesignsystem.com/patterns/disabled-states/; GOV.UK Button:
 * „Disabled buttons have poor contrast and can confuse some users”).
 * A beírt adat hiba után megmarad (docs/ui-sztenderdek.md 2.7).
 */

export interface TemakurzusVarazsloProps {
  jeloltek: SzuloKurzus[]
  alapSzuloId: number | null
  /** A `?szulo=` egy lecke nélküli kurzusra mutat. */
  uresKert: UresKurzus | null
  betoltesiHiba: boolean
}

interface AltalanosHiba {
  szoveg: string
  ujra: boolean
}

const MEZO_AZONOSITO: Record<Exclude<VarazsloMezo, 'leckeIdk'>, string> = {
  cim: 'kc-temakurzus-cim',
  szuloId: 'kc-temakurzus-szulo',
}
const VALASZTO = 'kc-temakurzus-leckek'
export const MENTES_OKA =
  'A témakurzus létrehozása folyamatban, a gomb addig nem nyomható meg újra.'

function szerkesztoCim(adminRoute: string, id: number): string {
  return `${adminRoute.replace(/\/+$/, '')}/collections/products/${id}`
}

function sikerMentese(eredmeny: LetrehozasEredmeny): void {
  try {
    window.sessionStorage.setItem(
      sikerKulcs(eredmeny.id),
      JSON.stringify({
        leckeSzam: eredmeny.leckeSzam,
        kihagyottMellekletek: eredmeny.kihagyottMellekletek,
      }),
    )
  } catch {
    // Privát ablakban a tároló hiányozhat: a piszkozat ettől még elkészült.
  }
}

export function TemakurzusVarazslo({
  jeloltek,
  alapSzuloId,
  uresKert,
  betoltesiHiba,
}: TemakurzusVarazsloProps) {
  const { config } = useConfig()
  const adminRoute = config.routes.admin
  const router = useRouter()
  const [szuloId, setSzuloId] = useState<number | null>(alapSzuloId)
  const [cim, setCim] = useState('')
  const [kijelolesek, setKijelolesek] = useState<Record<number, string[]>>({})
  const [hibak, setHibak] = useState<MezoHiba[]>([])
  const [altalanosHiba, setAltalanosHiba] = useState<AltalanosHiba | null>(null)
  const [mentes, setMentes] = useState(false)
  const [siker, setSiker] = useState<LetrehozasEredmeny | null>(null)
  const [hibaKor, setHibaKor] = useState(0)
  const folyamatban = useRef(false)
  const osszegzes = useRef<HTMLDivElement>(null)
  const osszegzesCim = useId()
  const cimSugo = useId()
  const cimHiba = useId()
  const szuloHiba = useId()
  const okId = useId()

  const szulo = jeloltek.find((kurzus) => kurzus.id === szuloId) ?? null
  const leckek = useMemo(() => (szulo ? osszesLecke(szulo.modulok) : []), [szulo])
  const kijelolt = useMemo(
    () => new Set(szuloId === null ? [] : (kijelolesek[szuloId] ?? [])),
    [kijelolesek, szuloId],
  )
  const piszkos = cim.trim().length > 0 || kijelolt.size > 0

  // A hibaösszegzés minden beküldés után fókuszt kap (GOV.UK Error summary).
  useEffect(() => {
    if (hibaKor > 0) osszegzes.current?.focus()
  }, [hibaKor])

  // Mentetlen bevitel mellett a böngésző a lap elhagyása előtt rákérdez.
  useEffect(() => {
    if (!piszkos || siker !== null) return undefined
    const figyelmeztet = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', figyelmeztet)
    return () => window.removeEventListener('beforeunload', figyelmeztet)
  }, [piszkos, siker])

  if (betoltesiHiba) {
    return (
      <div className="kc-temakurzus">
        <h1>{VARAZSLO_CIM}</h1>
        <p role="status">{LISTA_HIBA}</p>
        <Button buttonStyle="secondary" onClick={() => router.refresh()} size="medium">
          Újrapróbálom
        </Button>
      </div>
    )
  }

  if (uresKert !== null || jeloltek.length === 0 || szulo === null) {
    return (
      <div className="kc-temakurzus">
        <h1>{VARAZSLO_CIM}</h1>
        <p>{uresKert !== null ? URES_SZULO : NINCS_JELOLT}</p>
        {uresKert !== null ? (
          <p>
            <a className="kc-temakurzus__vissza" href={szerkesztoCim(adminRoute, uresKert.id)}>
              Vissza a kurzushoz
            </a>
          </p>
        ) : null}
      </div>
    )
  }

  const mezoHiba = (mezo: VarazsloMezo): string | null =>
    hibak.find((hiba) => hiba.mezo === mezo)?.uzenet ?? null
  const elsoLecke = elsoLeckeAzonosito(VALASZTO, szulo.modulok)
  const hibaCel = (mezo: VarazsloMezo): string =>
    mezo === 'leckeIdk' ? (elsoLecke ?? leckeValasztoHibaAzonosito(VALASZTO)) : MEZO_AZONOSITO[mezo]

  const kijelolesBeallitasa = (kovetkezo: Set<string>) => {
    setKijelolesek((elozo) => ({ ...elozo, [szulo.id]: [...kovetkezo] }))
    // A hiba azonnal eltűnik, amint a bevitel helyes (Baymard, docs/ui-sztenderdek.md 2.7).
    if (kovetkezo.size > 0 && kovetkezo.size < leckek.length) {
      setHibak((elozo) => elozo.filter((hiba) => hiba.mezo !== 'leckeIdk'))
    }
  }

  const bekuldes = async (): Promise<void> => {
    if (folyamatban.current) return
    const ellenorzes = varazsloEllenorzes(cim, kijelolt.size, leckek.length)
    if (ellenorzes.length > 0) {
      setHibak(ellenorzes)
      setAltalanosHiba(null)
      setHibaKor((kor) => kor + 1)
      return
    }
    folyamatban.current = true
    setMentes(true)
    setHibak([])
    setAltalanosHiba(null)
    let kesz = false
    try {
      const valasz = await fetch(TEMAKURZUS_VEGPONT, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          szuloId: szulo.id,
          cim: cim.trim(),
          // A szülő tananyag-sorrendjében (a végpont ebben a sorrendben másol).
          leckeIdk: leckek.filter((lecke) => kijelolt.has(lecke.id)).map((lecke) => lecke.id),
        }),
        signal: AbortSignal.timeout(KERES_IDOKORLAT_MS),
      })
      let torzs: unknown = null
      try {
        torzs = await valasz.json()
      } catch {
        torzs = null
      }
      if (valasz.ok) {
        const eredmeny = letrehozasEredmeny(torzs, adminRoute)
        if (eredmeny !== null) {
          kesz = true
          sikerMentese(eredmeny)
          setSiker(eredmeny)
          router.push(eredmeny.adminUrl)
          return
        }
        setAltalanosHiba({ szoveg: SZERVER_HIBA, ujra: true })
      } else {
        const { hiba, mezo } = hibaTorzs(torzs)
        if (hiba !== null && mezo !== null) setHibak([{ mezo, uzenet: hiba }])
        else if (hiba === null || valasz.status >= 500) {
          setAltalanosHiba({ szoveg: SZERVER_HIBA, ujra: true })
        } else setAltalanosHiba({ szoveg: hiba, ujra: valasz.status === 429 })
      }
      setHibaKor((kor) => kor + 1)
    } catch {
      setAltalanosHiba({ szoveg: HALOZATI_HIBA, ujra: true })
      setHibaKor((kor) => kor + 1)
    } finally {
      // Siker után a gomb letiltva marad: a navigáció alatt sem indulhat második létrehozás.
      if (!kesz) {
        folyamatban.current = false
        setMentes(false)
      }
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void bekuldes()
  }

  const vanOsszegzes = hibak.length > 0 || altalanosHiba !== null
  const cimHibaSzoveg = mezoHiba('cim')
  const szuloHibaSzoveg = mezoHiba('szuloId')

  return (
    <div className="kc-temakurzus">
      {vanOsszegzes ? (
        <div
          aria-labelledby={osszegzesCim}
          className="kc-temakurzus__osszegzes-hiba"
          data-kc-uzenet="hibaosszegzes"
          ref={osszegzes}
          role="alert"
          tabIndex={-1}
        >
          <h2 id={osszegzesCim}>Mielőtt létrejön a témakurzus, javítsd:</h2>
          {hibak.length > 0 ? (
            <ul>
              {hibak.map((hiba) => (
                <li key={hiba.mezo}>
                  <a
                    href={`#${hibaCel(hiba.mezo)}`}
                    onClick={(event) => {
                      event.preventDefault()
                      document.getElementById(hibaCel(hiba.mezo))?.focus()
                    }}
                  >
                    {hiba.uzenet}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          {altalanosHiba !== null ? <p>{altalanosHiba.szoveg}</p> : null}
          {altalanosHiba?.ujra ? (
            <Button
              buttonStyle="secondary"
              disabled={mentes}
              margin={false}
              onClick={() => void bekuldes()}
              size="medium"
            >
              Újrapróbálom
            </Button>
          ) : null}
        </div>
      ) : null}

      {siker !== null ? (
        <div className="kc-temakurzus__ertesito" data-kc-uzenet="siker" role="status">
          <h2>{SIKER_CIM}</h2>
          <p>{SIKER_TEENDO}</p>
          <p>
            <a href={siker.adminUrl}>Nyisd meg a piszkozatot</a>
          </p>
        </div>
      ) : null}

      <h1>{VARAZSLO_CIM}</h1>
      <p>
        A bejelölt leckékből rejtett piszkozat készül, amely a kiválasztott kurzus része lesz. A
        szövegeket a csuklós minta felépítésében előre kitölti, ezeket a témára írod át. Az árat és
        a közzétételt utána te állítod be.
      </p>

      <form noValidate onSubmit={onSubmit}>
        <div className="kc-temakurzus__szakasz">
          {jeloltek.length > 1 ? (
            <>
              <label className="kc-temakurzus__cimke" htmlFor={MEZO_AZONOSITO.szuloId}>
                Melyik kurzus része lesz?
              </label>
              {szuloHibaSzoveg ? (
                <p className="kc-temakurzus__mezohiba" id={szuloHiba}>
                  <span className="kc-temakurzus__rejtett">Hiba: </span>
                  {szuloHibaSzoveg}
                </p>
              ) : null}
              <select
                aria-describedby={szuloHibaSzoveg ? szuloHiba : undefined}
                aria-invalid={szuloHibaSzoveg ? true : undefined}
                className="kc-admin-input kc-temakurzus__input"
                disabled={mentes}
                id={MEZO_AZONOSITO.szuloId}
                onChange={(event) => {
                  setSzuloId(Number(event.target.value))
                  setHibak((elozo) =>
                    elozo.filter((hiba) => hiba.mezo !== 'szuloId' && hiba.mezo !== 'leckeIdk'),
                  )
                }}
                value={szulo.id}
              >
                {jeloltek.map((kurzus) => (
                  <option key={kurzus.id} value={kurzus.id}>
                    {kurzus.cim}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              {szuloHibaSzoveg ? (
                <p className="kc-temakurzus__mezohiba" id={szuloHiba}>
                  <span className="kc-temakurzus__rejtett">Hiba: </span>
                  {szuloHibaSzoveg}
                </p>
              ) : null}
              {/* Egy jelöltnél nincs mit választani, de a szerver szuloId-hibájának
                  összegző linkje ide visz, ezért a sor fókuszálható. */}
              <p
                aria-describedby={szuloHibaSzoveg ? szuloHiba : undefined}
                id={MEZO_AZONOSITO.szuloId}
                tabIndex={-1}
              >
                Melyik kurzus része lesz? <strong>{szulo.cim}</strong>
              </p>
            </>
          )}
        </div>

        <div className="kc-temakurzus__szakasz">
          <h2>
            <label htmlFor={MEZO_AZONOSITO.cim}>1. A témakurzus címe</label>
          </h2>
          <p className="kc-temakurzus__sugo" id={cimSugo}>
            Ez lesz a kurzus látható neve. Például: „Kéztőalagút szindróma témakurzus”.
          </p>
          {cimHibaSzoveg ? (
            <p className="kc-temakurzus__mezohiba" id={cimHiba}>
              <span className="kc-temakurzus__rejtett">Hiba: </span>
              {cimHibaSzoveg}
            </p>
          ) : null}
          <input
            aria-describedby={[cimSugo, cimHibaSzoveg ? cimHiba : null].filter(Boolean).join(' ')}
            aria-invalid={cimHibaSzoveg ? true : undefined}
            autoComplete="off"
            className="kc-admin-input kc-temakurzus__input"
            disabled={mentes}
            id={MEZO_AZONOSITO.cim}
            onChange={(event) => {
              setCim(event.target.value)
              if (cimHibaja(event.target.value) === null) {
                setHibak((elozo) => elozo.filter((hiba) => hiba.mezo !== 'cim'))
              }
            }}
            type="text"
            value={cim}
          />
        </div>

        <fieldset className="kc-temakurzus__szakasz kc-temakurzus__kulso">
          <legend>
            <h2>2. Mely leckék kerüljenek bele?</h2>
          </legend>
          <p className="kc-temakurzus__sugo">
            Jelöld be, mi kerüljön a témakurzusba. Legalább egy leckét hagyj ki: a teljes program
            nem lehet témakurzus.
          </p>
          <p className="kc-temakurzus__sugo">
            A leckék mellékletei nem jönnek át, azokat a témakurzushoz újra fel kell tölteni.{' '}
            {KOZZETETT_LECKEK_SUGO}
          </p>
          <LeckeValaszto
            azonosito={VALASZTO}
            hiba={mezoHiba('leckeIdk')}
            kijelolt={kijelolt}
            letiltva={mentes}
            modulok={szulo.modulok}
            onValtozas={kijelolesBeallitasa}
          />
        </fieldset>

        <div className="kc-temakurzus__gombsor">
          <p aria-live="polite" className="kc-temakurzus__ok" role="status">
            {kivalasztasOsszegzes(kijelolt.size, leckek.length)}
          </p>
          {kijelolt.size > 0 ? (
            <button
              className="kc-temakurzus__szoveggomb"
              disabled={mentes}
              onClick={() => kijelolesBeallitasa(new Set())}
              type="button"
            >
              Kijelölés törlése
            </button>
          ) : null}
        </div>

        <div className="kc-temakurzus__gombsor">
          <Button
            buttonStyle="primary"
            disabled={mentes}
            extraButtonProps={{
              'aria-busy': mentes ? true : undefined,
              'aria-describedby': mentes ? okId : undefined,
            }}
            margin={false}
            size="medium"
            type="submit"
          >
            {mentes ? 'Mentés…' : 'Létrehozom a témakurzust'}
          </Button>
          <a className="kc-temakurzus__vissza" href={szerkesztoCim(adminRoute, szulo.id)}>
            Vissza a kurzushoz
          </a>
        </div>
        {mentes ? (
          <p className="kc-temakurzus__ok" id={okId}>
            {MENTES_OKA}
          </p>
        ) : null}
      </form>
    </div>
  )
}
