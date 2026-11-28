import { getPayload } from 'payload'

import { createTemakurzusHandler } from '../../../../../lib/temakurzus/route'
import config from '../../../../../payload.config'

/**
 * POST /api/admin/temakurzus — rejtett témakurzus-piszkozat egy meglévő kurzus
 * leckéiből (staff/owner). A handler a src/lib/temakurzus/route.ts-ben él
 * (függőség-injekcióval, egységtesztelhetően); itt csak a config bekötése
 * történik. Relatív config-import: a vitest nem oldja fel a `@payload-config`
 * aliast (grant-purchase route-minta).
 */
export const POST = createTemakurzusHandler({
  getPayload: () => getPayload({ config }),
})
