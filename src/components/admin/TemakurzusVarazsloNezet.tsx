import type { CSSProperties } from 'react'
import type { AdminViewServerProps } from 'payload'

import { hasStaffOrOwnerRole } from '../../access/roles'
import { logger } from '../../lib/logger'
import { AdminChrome, AdminViewFrame } from './AdminChrome'
import { ADMIN_UTAK } from './KezdolapCel'
import { TemakurzusVarazslo } from './TemakurzusVarazslo'
import {
  alapSzulo,
  NINCS_JOGOSULTSAG,
  szuloJeloltek,
  szuloParameter,
  type SzuloJeloltek,
} from './TemakurzusVarazsloLogika'

/**
 * Admin „Új témakurzus” nézet (`/admin/uj-temakurzus`, `?szulo=<id>`).
 *
 * A Payload a saját nézet útvonalát nyilvános admin-route-ként kezeli
 * (`isCustomAdminView`, lásd StatisticsView.tsx), ezért a szerepkör-kapu itt,
 * MINDEN lekérdezés előtt fut; be nem jelentkezett látogatónál az
 * AdminViewFrame a keretet is kihagyja (custom-view-auth.ts).
 *
 * A szülőjelöltek a kérés felhasználójának jogaival, a mentett fő soron
 * töltődnek (`overrideAccess: false, req, draft: false`): a létrehozó végpont
 * a lecke-azonosítókat a felsőbb kurzus fő sorához méri, így egy még nem
 * közzétett piszkozat leckéje nem kerülhet a választóba, hogy aztán 400-zal
 * bukjon. Felsőbb kurzus csak önálló kurzus lehet, a témakurzus nem
 * (`szuloJeloltek`). A kliens
 * csak a választóhoz szükséges, szerializálható adatot kapja (cím, modul,
 * lecke-azonosító, fajta, hossz, mellékletszám), lecke-szöveget nem.
 * A létrehozást a POST /api/admin/temakurzus végpont végzi.
 */

const SZULO_SELECT = {
  sku: true,
  displayTitle: true,
  parentCourses: true,
  modules: {
    title: true,
    lessons: {
      id: true,
      title: true,
      kind: true,
      durationSec: true,
      streamAssetId: true,
      attachments: { id: true },
    },
  },
} as const

/** A Videótár és a Statisztika lapmargója (--gutter-h, K50). */
const oldalStilus: CSSProperties = {
  paddingBlock: 'calc(var(--base) * 1.5)',
  paddingInline: 'var(--gutter-h)',
}

export async function TemakurzusVarazsloNezet(props: AdminViewServerProps) {
  const { req } = props.initPageResult
  const cim = ADMIN_UTAK.ujTemakurzus.felirat
  if (!hasStaffOrOwnerRole(req.user)) {
    return (
      <AdminViewFrame props={props} title={cim}>
        <div style={oldalStilus}>
          <h1 style={{ marginTop: 0 }}>{cim}</h1>
          <p>{NINCS_JOGOSULTSAG}</p>
        </div>
      </AdminViewFrame>
    )
  }

  let jeloltek: SzuloJeloltek = { jeloltek: [], uresek: [] }
  let betoltesiHiba = false
  try {
    const eredmeny = await req.payload.find({
      collection: 'products',
      draft: false,
      depth: 0,
      pagination: false,
      overrideAccess: false,
      req,
      select: SZULO_SELECT,
    })
    jeloltek = szuloJeloltek(eredmeny.docs)
  } catch (error) {
    betoltesiHiba = true
    logger.error('uj-temakurzus-nezet: a szülőjelöltek lekérdezése nem sikerült', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  const kert = szuloParameter(props.searchParams?.szulo)
  const uresKert = kert === null ? null : (jeloltek.uresek.find((k) => k.id === kert) ?? null)

  return (
    <AdminChrome props={props} title={cim}>
      <div style={oldalStilus}>
        <TemakurzusVarazslo
          alapSzuloId={alapSzulo(jeloltek.jeloltek, kert)}
          betoltesiHiba={betoltesiHiba}
          jeloltek={jeloltek.jeloltek}
          uresKert={uresKert}
        />
      </div>
    </AdminChrome>
  )
}

export default TemakurzusVarazsloNezet
