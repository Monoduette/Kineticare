import { getPayload } from 'payload'

import { createInvoiceRetryHandlers } from '../../../../../../../lib/szamlazz/invoice-retry-route'
import config from '../../../../../../../payload.config'

/** A handler: src/lib/szamlazz/invoice-retry-route.ts. */
const handlers = createInvoiceRetryHandlers({
  getPayload: () => getPayload({ config }),
})

export const GET = handlers.GET
export const POST = handlers.POST
