'use client'

import { Button } from '@payloadcms/ui'
import { useCallback, useEffect, useId, useRef, useSyncExternalStore } from 'react'

import { SIKER_CIM, SIKER_TEENDO, sikerAdatOlvasasa, sikerKulcs } from './TemakurzusVarazsloLogika'
import './TemakurzusVarazslo.css'

/**
 * A varázsló sikerüzenete a frissen létrehozott piszkozat szerkesztőjében
 * (a kurzusszerkeszto/KurzusFelsoUzenetek rajzolja, a dobozok fölött). A varázsló a
 * létrehozás után a sessionStorage-ba írja, hány lecke került át, és mely
 * leckék mellékleteit kell újra feltölteni; ez a doboz ezt mutatja, amíg a
 * szerkesztő be nem zárja.
 *
 * GOV.UK Notification banner, success változat: a várt esemény megtörténtét
 * erősíti meg, egy darab a lapon, a fókusz betöltéskor rá kerül
 * (https://design-system.service.gov.uk/components/notification-banner/).
 * A teendő a mellékletek listája, mert azokat a végpont nem másolja (a
 * védett kurzusfájl a forrás kurzushoz kötött). NN/g 1. heurisztika: a
 * rendszer mondja ki, mi történt (https://www.nngroup.com/articles/ten-usability-heuristics/).
 */

const figyelok = new Set<() => void>()

function feliratkozas(ertesit: () => void): () => void {
  figyelok.add(ertesit)
  return () => figyelok.delete(ertesit)
}

function nyersOlvasas(kulcs: string): string | null {
  try {
    return window.sessionStorage.getItem(kulcs)
  } catch {
    return null
  }
}

export function TemakurzusVarazsloSiker({ docId }: { docId: number }) {
  const kulcs = sikerKulcs(docId)
  const nyers = useSyncExternalStore(
    feliratkozas,
    () => nyersOlvasas(kulcs),
    () => null,
  )
  const adat = sikerAdatOlvasasa(nyers)
  const doboz = useRef<HTMLDivElement>(null)
  const cimId = useId()
  const van = adat !== null

  useEffect(() => {
    if (van) doboz.current?.focus()
  }, [van])

  const bezaras = useCallback(() => {
    try {
      window.sessionStorage.removeItem(kulcs)
    } catch {
      // A tároló hiányában az üzenet a következő betöltéskor magától eltűnik.
    }
    figyelok.forEach((ertesit) => ertesit())
  }, [kulcs])

  if (adat === null) return null

  return (
    <div
      aria-labelledby={cimId}
      className="kc-temakurzus__ertesito"
      data-kc-uzenet="temakurzus-letrehozva"
      ref={doboz}
      role="alert"
      tabIndex={-1}
    >
      <h3 id={cimId}>{SIKER_CIM}</h3>
      <p>
        {adat.leckeSzam} lecke került bele. {SIKER_TEENDO}
      </p>
      {adat.kihagyottMellekletek.length > 0 ? (
        <>
          <p>
            Ezeknek a leckéknek a mellékletei nem jöttek át. A Tananyag dobozban töltsd fel őket
            újra:
          </p>
          <ul>
            {adat.kihagyottMellekletek.map((sor) => (
              <li key={sor.lecke}>
                {sor.lecke} ({sor.db} melléklet)
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <Button buttonStyle="secondary" margin={false} onClick={bezaras} size="small">
        Bezárás
      </Button>
    </div>
  )
}
