import { getPayload } from 'payload'

import { createInvoiceRetryHandlers } from '../../../../../../../lib/szamlazz/invoice-retry-route'
import config from '../../../../../../../payload.config'

/**
 * GET/POST /api/admin/orders/[orderNumber]/invoice-retry — a rendelés Számla
 * paneljének állapota és a „Számla újraküldése” (munkatárs vagy tulajdonos).
 *
 * A handler a src/lib/szamlazz/invoice-retry-route.ts-ben él; itt csak a valódi
 * config bekötése történik (a visszatérítés-végpont mintájára, relatív
 * config-importtal).
 */
const handlers = createInvoiceRetryHandlers({
  getPayload: () => getPayload({ config }),
})

export const GET = handlers.GET
export const POST = handlers.POST
