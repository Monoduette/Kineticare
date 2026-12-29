import config from '@payload-config'
import {
  REST_DELETE,
  REST_GET,
  REST_OPTIONS,
  REST_PATCH,
  REST_POST,
  REST_PUT,
} from '@payloadcms/next/routes'
import { getPayload } from 'payload'

import { withPrivateCourseFileResponse } from '@/access/privateResponse'
import { withPayloadRestBodyLimit } from '@/lib/security/payload-rest-body-limit'
import { createProtectedPayloadPost } from '@/lib/security/payload-rest-post'
import { resolveEffectiveHttpMethod } from '@/lib/security/rate-limit'

/**
 * A reset aliasai a konkrét útvonallal közös védett handlerre mennek: a
 * Next case-sensitive routingja nem kerülheti meg a Payload case-insensitive
 * reset endpointjára szánt védelmet. A login eredetellenőrzése a korlátozó előtt fut, így az
 * elutasított kérés nem jut el klónozásig, törzsolvasásig vagy Payloadig.
 * Utána minden POST az IP-alapú kérés-korlátozón megy át (A2). Ez a catch-all
 * szolgálja ki a regisztrációt (`/api/users`), a jelszó-emlékeztetőt
 * (`/api/users/forgot-password`) és a kapcsolat-űrlap beküldését
 * (`/api/form-submissions`) — ezeknek nincs saját route-handlerük, így a korlát
 * ide kerül. A védett útvonalak és keretek listája az
 * `src/lib/security/rate-limit.ts`-ben él; minden más POST és minden GET
 * CSRF-viselkedése változatlan.
 *
 * A POST/PATCH/PUT Payload-levele előtt törzsméret-korlát áll: a Payload a
 * JSON-törzset a jogosultság-ellenőrzés előtt, korlát nélkül olvasná be
 * (memória-DoS), ezért a nem-multipart törzs 2 MiB fölött 413-at kap
 * (`src/lib/security/payload-rest-body-limit.ts`). POST-nál a CSRF- és a
 * korlátozó réteg MÖGÉ kerül, hogy az idegen eredetű kérés törzsolvasás
 * nélkül bukjon el.
 */
function withMediaFilename(handler: ReturnType<typeof REST_GET>): ReturnType<typeof REST_GET> {
  return async (request, args) => {
    // A Next már dekódolta a szegmenseket. Név nélkül a Payload a „file”
    // részt numerikus rekordazonosítóként próbálja használni.
    const { slug } = await args.params
    if (slug?.[0] === 'media' && slug[1]?.toLowerCase() === 'file' && !slug[2]) {
      // A Payload mindkét fejlécet elfogadja GET-ként. A POST ellenőrzései
      // és a törzsméret-korlát ekkor is a külső rétegben maradnak.
      const method = resolveEffectiveHttpMethod(request.method, request.headers)
      if (method === 'GET' || method === 'HEAD') {
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }
    }
    return handler(request, args)
  }
}

export const GET = withPrivateCourseFileResponse(withMediaFilename(REST_GET(config)))
export const HEAD = GET
export const POST = withPrivateCourseFileResponse(
  createProtectedPayloadPost({
    getPayload: () => getPayload({ config }),
    payloadPost: withPayloadRestBodyLimit(withMediaFilename(REST_POST(config))),
  }),
)
export const DELETE = withPrivateCourseFileResponse(REST_DELETE(config))
export const PATCH = withPrivateCourseFileResponse(withPayloadRestBodyLimit(REST_PATCH(config)))
export const PUT = withPrivateCourseFileResponse(withPayloadRestBodyLimit(REST_PUT(config)))
export const OPTIONS = withPrivateCourseFileResponse(REST_OPTIONS(config))
