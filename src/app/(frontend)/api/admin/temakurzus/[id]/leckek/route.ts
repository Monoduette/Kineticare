import { getPayload } from 'payload'

import { createTemakurzusLeckekHandler } from '../../../../../../../lib/temakurzus/route'
import config from '../../../../../../../payload.config'

/**
 * POST /api/admin/temakurzus/[id]/leckek — a felső kurzus további leckéinek
 * hozzáadása a témakurzus legutóbbi piszkozatához (staff/owner). A handler a
 * src/lib/temakurzus/route.ts-ben él; itt csak a config bekötése történik.
 */
export const POST = createTemakurzusLeckekHandler({
  getPayload: () => getPayload({ config }),
})
