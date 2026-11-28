import type { Payload, Where } from 'payload'

import type { Order } from '../../payload-types'
import { parentCourseIdsOf } from '../course-family'
import { findCourseAncestorIds } from '../course-family-ancestors'
import { resolveCourseAccessForUser } from '../course-access-lookup'
import { courseTitle } from '../courses'
import type { Logger } from '../logger'
import { CHECKOUT_GUEST_FINISH_AFTER_LOGIN } from './form-submission'
import { minutesLeftInWindow } from './pending-payment'

/**
 * Témakurzus pénztár-kapuja (src/lib/course-family.ts): aki egy kurzust már
 * birtokol, az abban foglalt kurzusért ne fizessen még egyszer. Többszintű
 * láncnál (program, témakurzus, a témakurzus része) bármelyik felmenő számít,
 * nem csak a közvetlen felső kurzus (findCourseAncestorIds).
 *
 * A kapu a vevőnkénti pénztár-zárban, a duplavásárlás-ellenőrzés ELŐTT fut,
 * így a felső kurzus fizetése és a benne foglalt kurzus fizetése ugyanannál a
 * vevőnél sorba áll. Hozzáférést SOHA nem ad, csak elutasít.
 *
 * Döntés:
 * - van bármelyik felmenőre szóló, 24 óránál frissebb `payment_pending` (fiók
 *   vagy e-mail szerint) → 409, várjon az eredményre. Nem csak a fizetési
 *   ablakon belül: elveszett callback és késő order-poll mellett a Barionnál
 *   sikeres fizetés az ablak után is `payment_pending` maradhat (CLAUDE.md
 *   26.), és addig ez a kurzus második terhelés lenne. A lezáratlan sort az
 *   order-poll legkésőbb egy nap alatt lezárja;
 * - a vevő birtokol egy felmenőt (fióknál a purchases lista, mint a
 *   kurzusoldalon; fiók nélküli e-mailnél a paid rendelés), és a hozzáférése
 *   él → 409 a legközelebbi ilyen kurzus címével (bejelentkezve megmondjuk,
 *   vendégnek nem: W4);
 * - lejárt időkorlátos felmenő, visszatérített (nem paid) rendelés → mehet.
 *
 * Bizonytalanságnál zárva marad: lekérdezési hiba (a felmenők bejárása is) →
 * 503, a hozzáférés-számítás hibája → „birtokolja” (a resolver
 * alapértelmezett, nem `denyOnLookupFailure` módja). Egy elmaradt eladás
 * javítható, egy kétszer levont összeg csak kézi visszatérítéssel.
 *
 * Az üzenetek a hibaüzenet-irányelvek szerint megmondják, mi történt, és mit
 * tegyen a vevő (NN/g, Error-Message Guidelines:
 * https://www.nngroup.com/articles/error-message-guidelines/; GOV.UK Design
 * System, Error message: https://design-system.service.gov.uk/components/error-message/).
 * A birtokolt kurzus címe kettőspont után áll, így a névelő nem függ tőle.
 */

export function checkoutIncludedInOwnedCourseMessage(ownedCourseTitle: string): string {
  return `Ez a kurzus benne van egy általad már megvett kurzusban: ${ownedCourseTitle}. Nem kell külön megvenned, a Kurzusaim oldalon ott éred el a leckéit.`
}

export const CHECKOUT_PROGRAM_CHECK_UNAVAILABLE =
  'Most nem tudtuk ellenőrizni, hogy ez a kurzus benne van-e egy már megvett kurzusodban. Hogy ne fizess kétszer, próbáld újra néhány perc múlva.'

/** Ennyi ideig tilt a felmenőre szóló, még lezáratlan fizetés (az order-poll ennyi alatt lezárja). */
export const PROGRAM_PENDING_BLOCK_MS = 24 * 60 * 60 * 1000

export const CHECKOUT_PROGRAM_PAYMENT_UNRESOLVED =
  'Egy olyan kurzusra, amelyben ez a kurzus is benne van, korábban fizetés indult, és az eredményét még ellenőrizzük. Hogy ne fizess kétszer, ezt a kurzust addig nem lehet megvenni. Ez általában legfeljebb egy napig tart.'

export function checkoutProgramPaymentInProgressMessage(minutesLeft: number): string {
  return (
    'Nemrég fizetés indult egy olyan kurzusra, amelyben ez a kurzus is benne van, és az eredményét még nem látjuk. ' +
    'Ha a fizetés sikerül, ezt a kurzust nem kell külön megvenned. ' +
    `Ha nem sikerül, ${minutesLeft} perc múlva itt is fizethetsz.`
  )
}

export class ParentCourseBlockError extends Error {
  constructor(
    readonly status: 409 | 503,
    message: string,
  ) {
    super(message)
    this.name = 'ParentCourseBlockError'
  }
}

export interface ParentCourseBlockInput {
  payload: Payload
  product: { id: number; parentCourses?: unknown }
  /** A munkamenet felhasználója; vendégnél null. */
  loggedIn: boolean
  /** Bejelentkezve a felhasználó, vendégnél az e-mailhez tartozó meglévő fiók. */
  accountId: number | null
  /** A fiók `purchases` listája, ha a hívó már ismeri (bejelentkezett vevő). */
  accountPurchases?: unknown
  email: string
  nowMs: number
  paymentWindowMs: number
  log: Logger
}

function purchaseIdSet(purchases: unknown): Set<number> {
  const ids = new Set<number>()
  if (!Array.isArray(purchases)) return ids
  for (const entry of purchases) {
    const id = typeof entry === 'object' && entry !== null ? (entry as { id?: unknown }).id : entry
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ids.add(id)
  }
  return ids
}

function buyerScope(accountId: number | null, email: string): Where {
  const byEmail: Where = { customerEmail: { equals: email } }
  return accountId === null ? byEmail : { or: [{ customer: { equals: accountId } }, byEmail] }
}

async function failClosed<T>(log: Logger, step: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ParentCourseBlockError) throw error
    log.error('checkout-start: a felmenő kurzusok ellenőrzése sikertelen (503)', {
      step,
      error: error instanceof Error ? error.message : String(error),
    })
    throw new ParentCourseBlockError(503, CHECKOUT_PROGRAM_CHECK_UNAVAILABLE)
  }
}

export async function assertNotIncludedInOwnedProgram(
  input: ParentCourseBlockInput,
): Promise<void> {
  if (parentCourseIdsOf(input.product).length === 0) return

  const { payload, accountId, email, log } = input
  const ancestorIds = await failClosed(log, 'ancestors', () =>
    findCourseAncestorIds({ payload, product: input.product }),
  )
  if (ancestorIds.length === 0) return
  const scope = buyerScope(accountId, email)
  const orderWhere = (status: Order['status'], extra: Where[] = []): Where => ({
    and: [
      scope,
      { 'items.product': { in: ancestorIds } },
      { status: { equals: status } },
      ...extra,
    ],
  })

  const pending = await failClosed(log, 'pending', () =>
    payload.find({
      collection: 'orders',
      where: orderWhere('payment_pending', [
        {
          createdAt: {
            greater_than_equal: new Date(input.nowMs - PROGRAM_PENDING_BLOCK_MS).toISOString(),
          },
        },
      ]),
      sort: '-createdAt',
      limit: 1,
      depth: 0,
      pagination: false,
      overrideAccess: true,
    }),
  )
  const livePending = pending.docs[0]
  if (livePending !== undefined) {
    log.info('checkout-start: egy felmenő kurzusra élő fizetés fut, a témakurzus vár', {
      productId: input.product.id,
      parentOrderId: livePending.id,
    })
    // Vendégnél a jellegzetes üzenet elárulná, hogy erre a címre nemrég
    // programfizetés indult: ugyanazt a semleges szöveget kapja, mint a
    // birtokolt programnál (W4).
    if (!input.loggedIn) throw new ParentCourseBlockError(409, CHECKOUT_GUEST_FINISH_AFTER_LOGIN)
    const createdMs = Date.parse(livePending.createdAt)
    const insideWindow =
      Number.isFinite(createdMs) && input.nowMs - createdMs < input.paymentWindowMs
    throw new ParentCourseBlockError(
      409,
      insideWindow
        ? checkoutProgramPaymentInProgressMessage(
            minutesLeftInWindow(livePending.createdAt, input.nowMs, input.paymentWindowMs),
          )
        : CHECKOUT_PROGRAM_PAYMENT_UNRESOLVED,
    )
  }

  // Fiókos vevőnél a birtoklás a `purchases` listából dől el, ugyanúgy, mint a
  // kurzusoldalon (course-family-owned.ts). Így a két felület nem mond mást:
  // ahol az oldal vásárlógombot mutat, ott a pénztár sem állítja, hogy a
  // program már a vevőé. A paid rendelés csak fiók nélküli e-mailnél számít.
  const ownedParentIds = new Set<number>()
  if (accountId !== null) {
    const purchases =
      input.accountPurchases !== undefined
        ? input.accountPurchases
        : (
            await failClosed(log, 'purchases', () =>
              payload.findByID({
                collection: 'users',
                id: accountId,
                depth: 0,
                select: { purchases: true },
                overrideAccess: true,
              }),
            )
          )?.purchases
    for (const id of purchaseIdSet(purchases)) {
      if (ancestorIds.includes(id)) ownedParentIds.add(id)
    }
  } else {
    const paid = await failClosed(log, 'paid', () =>
      payload.find({
        collection: 'orders',
        where: orderWhere('paid'),
        limit: 100,
        depth: 0,
        pagination: false,
        overrideAccess: true,
      }),
    )
    for (const order of paid.docs) {
      for (const item of order.items ?? []) {
        const raw: unknown = item?.product
        const id = typeof raw === 'object' && raw !== null ? (raw as { id?: unknown }).id : raw
        if (typeof id === 'number' && ancestorIds.includes(id)) ownedParentIds.add(id)
      }
    }
  }

  if (ownedParentIds.size === 0) return

  if (accountId === null) {
    // Fiók nélküli e-mail paid felmenővel: nem mondjuk meg, mi van a címen (W4).
    throw new ParentCourseBlockError(409, CHECKOUT_GUEST_FINISH_AFTER_LOGIN)
  }

  const parents = await failClosed(log, 'parents', () =>
    payload.find({
      collection: 'products',
      where: { id: { in: [...ownedParentIds] } },
      depth: 0,
      limit: ownedParentIds.size,
      pagination: false,
      select: { sku: true, displayTitle: true, accessDurationDays: true },
      overrideAccess: true,
    }),
  )
  // Törölt felmenőhöz nincs mit megnyitni: a kurzusoldal sem ajánlja fel
  // (course-family-owned.ts), ezért itt sem tilt.
  if (parents.docs.length === 0) return

  const states = await failClosed(log, 'access', () =>
    resolveCourseAccessForUser({
      payload,
      userId: accountId,
      products: parents.docs.map((doc) => ({
        id: doc.id,
        accessDurationDays: doc.accessDurationDays ?? null,
      })),
      now: new Date(input.nowMs),
      logger: log,
    }),
  )
  // A legközelebbi birtokolt, élő felmenő: a vevő ezt nyitja meg.
  const liveParent = ancestorIds
    .map((id) => parents.docs.find((doc) => doc.id === id))
    .find((doc) => doc !== undefined && states.get(doc.id)?.hasAccess !== false)
  if (liveParent === undefined) return

  log.info('checkout-start: a vevő birtokol egy felmenő kurzust, a témakurzus elutasítva', {
    productId: input.product.id,
    parentId: liveParent.id,
    loggedIn: input.loggedIn,
  })
  throw new ParentCourseBlockError(
    409,
    input.loggedIn
      ? checkoutIncludedInOwnedCourseMessage(courseTitle(liveParent))
      : CHECKOUT_GUEST_FINISH_AFTER_LOGIN,
  )
}
