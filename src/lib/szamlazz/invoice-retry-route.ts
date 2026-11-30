import type { Payload } from 'payload'

import { hasOwnerRole, hasStaffOrOwnerRole } from '../../access/roles'
import { resolveClientIp } from '../audit'
import { logger } from '../logger'
import { generateRequestId, getRequestId } from '../request-id'
import { assertSameOrigin } from '../security/same-origin'
import {
  InvoiceRetryError,
  readInvoiceRetryView,
  retryInvoiceForOrder,
  type InvoiceRetryOutcome,
  type InvoicingConfigState,
  type RetryInvoiceDeps,
} from './invoice-retry'

/**
 * GET  /api/admin/orders/[orderNumber]/invoice-retry — a Számla panel nézete.
 * POST /api/admin/orders/[orderNumber]/invoice-retry — a számla újraküldése.
 *
 * Munkatárs vagy tulajdonos (a „Kurzus ajándékozása” panel szintje); vevő 403,
 * bejelentkezés nélkül 401. A POST azonos eredetű kérést vár (CSRF), törzset
 * nem olvas: a rendelést kizárólag az útvonal rendelésszáma azonosítja, minden
 * döntés a szerveren, a frissen olvasott rendelésen születik.
 */
export interface InvoiceRetryHandlerDeps {
  getPayload: () => Promise<Payload>
  /** Teszteléshez: a kiállítás, az idő és a konfig-állapot. */
  issue?: RetryInvoiceDeps['issue']
  now?: () => number
  configState?: () => InvoicingConfigState
}

export interface InvoiceRetryRouteContext {
  params: Promise<{ orderNumber: string }>
}

const NO_STORE = { 'Cache-Control': 'no-store' }

const UNEXPECTED_ERROR =
  'Váratlan hiba történt, a számla állapota nem ismert. Frissítsd az oldalt: ha a számla nem jelent meg, ne próbáld újra, hanem szólj a fejlesztőnek a rendelésszámmal.'

type AuthResult =
  | { ok: true; payload: Payload; user: { id: number | string; role?: string | null } }
  | { ok: false; response: Response }

async function authorize(deps: InvoiceRetryHandlerDeps, request: Request): Promise<AuthResult> {
  const payload = await deps.getPayload()
  const { user } = await payload.auth({ headers: request.headers })
  if (!user) {
    return {
      ok: false,
      response: Response.json(
        { error: 'A számla kezeléséhez bejelentkezés szükséges.' },
        { status: 401, headers: NO_STORE },
      ),
    }
  }
  if (!hasStaffOrOwnerRole(user)) {
    return {
      ok: false,
      response: Response.json(
        { error: 'A számla kezeléséhez munkatársi vagy tulajdonosi jogosultság kell.' },
        { status: 403, headers: NO_STORE },
      ),
    }
  }
  return { ok: true, payload, user }
}

async function readOrderNumber(context: InvoiceRetryRouteContext): Promise<string | null> {
  const { orderNumber } = await context.params
  const trimmed = typeof orderNumber === 'string' ? orderNumber.trim() : ''
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : null
}

/** A válasz: a számla sorszáma csak a tulajdonosnak (a rendelésen is owner-only mező). */
function outcomeBody(outcome: InvoiceRetryOutcome, owner: boolean): Record<string, unknown> {
  switch (outcome.kind) {
    case 'issued':
    case 'already-issued':
      return {
        kind: outcome.kind,
        message: outcome.message,
        ...(owner && outcome.invoiceNumber ? { invoiceNumber: outcome.invoiceNumber } : {}),
      }
    case 'failed':
      return { kind: outcome.kind, message: outcome.message, view: outcome.view }
    case 'pending':
      return { kind: outcome.kind, message: outcome.message }
    case 'refused':
      return { kind: outcome.kind, error: outcome.message, view: outcome.view }
  }
}

export function createInvoiceRetryHandlers(deps: InvoiceRetryHandlerDeps) {
  async function GET(request: Request, context: InvoiceRetryRouteContext): Promise<Response> {
    const requestId = getRequestId(request.headers) ?? generateRequestId()
    const log = logger.child({ requestId, route: 'admin-invoice-retry' })
    try {
      const auth = await authorize(deps, request)
      if (!auth.ok) return auth.response
      const orderNumber = await readOrderNumber(context)
      if (!orderNumber) {
        return Response.json({ error: 'Hiányzó rendelésszám.' }, { status: 400, headers: NO_STORE })
      }
      const view = await readInvoiceRetryView(auth.payload, orderNumber, {
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.configState ? { configState: deps.configState } : {}),
      })
      return Response.json({ view }, { headers: NO_STORE })
    } catch (error) {
      if (error instanceof InvoiceRetryError) {
        return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE })
      }
      log.warn('invoice-retry: a panel állapota nem olvasható', {
        error: error instanceof Error ? error.message : String(error),
      })
      return Response.json(
        { error: 'A számla állapota most nem olvasható. Frissítsd az oldalt.' },
        { status: 500, headers: NO_STORE },
      )
    }
  }

  async function POST(request: Request, context: InvoiceRetryRouteContext): Promise<Response> {
    const requestId = getRequestId(request.headers) ?? generateRequestId()
    const log = logger.child({ requestId, route: 'admin-invoice-retry' })

    const originCheck = assertSameOrigin(request)
    if (!originCheck.ok) {
      log.warn('invoice-retry: idegen eredet elutasítva')
      return Response.json(
        { error: originCheck.message },
        { status: originCheck.status, headers: NO_STORE },
      )
    }

    try {
      const auth = await authorize(deps, request)
      if (!auth.ok) {
        log.warn('invoice-retry: jogosulatlan kísérlet', { status: auth.response.status })
        return auth.response
      }
      const orderNumber = await readOrderNumber(context)
      if (!orderNumber) {
        return Response.json({ error: 'Hiányzó rendelésszám.' }, { status: 400, headers: NO_STORE })
      }
      const outcome = await retryInvoiceForOrder({
        payload: auth.payload,
        orderNumber,
        actor: { id: auth.user.id },
        headers: request.headers,
        ipAddress: resolveClientIp(request.headers) ?? null,
        logger: log,
        ...(deps.issue ? { issue: deps.issue } : {}),
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.configState ? { configState: deps.configState } : {}),
      })
      const status = outcome.kind === 'refused' ? outcome.status : 200
      return Response.json(outcomeBody(outcome, hasOwnerRole(auth.user)), {
        status,
        headers: NO_STORE,
      })
    } catch (error) {
      if (error instanceof InvoiceRetryError) {
        return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE })
      }
      log.error('invoice-retry: váratlan hiba a számla újraküldése közben', {
        error: error instanceof Error ? error.message : String(error),
      })
      return Response.json(
        { error: UNEXPECTED_ERROR, requestId },
        { status: 500, headers: NO_STORE },
      )
    }
  }

  return { GET, POST }
}
