import { ValidationError, type Payload, type Where } from 'payload'

import { hasStaffOrOwnerRole } from '../../access/roles'
import type { Product } from '../../payload-types'
import { lessonRefsOf, missingLessons, parentCourseIdsOf } from '../course-family'
import { logger, type Logger } from '../logger'
import { generateRequestId, getRequestId } from '../request-id'
import {
  checkUserRateLimit,
  rateLimitHeaders,
  type CheckRequestRateLimitOptions,
} from '../security/rate-limit'
import { readJsonWithCap } from '../security/request-body'
import { assertSameOrigin } from '../security/same-origin'
import {
  RESZ_LEHET_CSAK,
  leckeIdkHibaja,
  leckekHozzaadasa,
  temakurzusAzonositoi,
  tervezdTemakurzust,
  type TemakurzusAdat,
} from './terv'

/**
 * Szerkesztői végpontok a témakurzusokhoz (staff/owner):
 *
 * - `POST /api/admin/temakurzus` `{ szuloId, cim, leckeIdk }`: új, rejtett
 *   piszkozat egy meglévő kurzus kiválasztott leckéiből, a felső kurzushoz
 *   kötve (src/lib/temakurzus/terv.ts építi az adatot);
 * - `POST /api/admin/temakurzus/[id]/leckek` `{ leckeIdk }`: a felső kurzus
 *   további leckéinek hozzáadása a témakurzus legutóbbi piszkozatához.
 *
 * Sorrend, mint a többi admin-végpontnál (grant-purchase-route.ts): azonos
 * eredet, bejelentkezés (401), szerepkör (403), per-user keret (429), korlátos
 * törzs (413/400). Minden válasz JSON: hibánál `{ hiba, mezo? }`.
 */

export interface TemakurzusHandlerDeps {
  getPayload: () => Promise<Payload>
  /** Kizárólag tesztből: saját limiter vagy szabálykészlet injektálása. */
  rateLimit?: CheckRequestRateLimitOptions
}

export interface TemakurzusLeckekRouteContext {
  params: Promise<{ id: string }>
}

/** A kérés-törzs felső korlátja: egy cím és néhány száz lecke-azonosító bőven elfér. */
export const TEMAKURZUS_BODY_MAX_BYTES = 16 * 1024

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const

type AuthUser = NonNullable<Awaited<ReturnType<Payload['auth']>>['user']>

function hibaValasz(
  status: number,
  hiba: string,
  mezo?: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(mezo !== undefined ? { hiba, mezo } : { hiba }, {
    status,
    headers: { ...NO_STORE_HEADERS, ...headers },
  })
}

function pozitivEgesz(value: unknown): number | null {
  const number =
    typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null
}

function szovegLista(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null
}

function objektum(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

type Kapu =
  | { ok: true; payload: Payload; user: AuthUser; body: Record<string, unknown>; log: Logger }
  | { ok: false; response: Response }

/** A két végpont közös kapuja: eredet, bejelentkezés, szerepkör, keret, törzs. */
async function kapu(request: Request, deps: TemakurzusHandlerDeps, log: Logger): Promise<Kapu> {
  const originCheck = assertSameOrigin(request)
  if (!originCheck.ok) {
    log.warn('temakurzus: idegen eredet elutasítva')
    return { ok: false, response: hibaValasz(originCheck.status, originCheck.message) }
  }
  const payload = await deps.getPayload()
  const { user } = await payload.auth({ headers: request.headers })
  if (!user) {
    return {
      ok: false,
      response: hibaValasz(401, 'A témakurzus szerkesztéséhez bejelentkezés szükséges.'),
    }
  }
  if (!hasStaffOrOwnerRole(user)) {
    log.warn('temakurzus: jogosulatlan kísérlet (nem staff/owner szerepkör)', {
      userId: user.id,
      role: user.role ?? null,
    })
    return {
      ok: false,
      response: hibaValasz(
        403,
        'A témakurzus szerkesztéséhez munkatársi vagy tulajdonosi jogosultság kell.',
      ),
    }
  }
  const rejection = checkUserRateLimit({
    request,
    routeClass: 'temakurzus-admin',
    userId: user.id,
    ...(deps.rateLimit ? { options: deps.rateLimit } : {}),
  })
  if (rejection) {
    log.warn('temakurzus: kérés-korlát elérve', { userId: user.id })
    return {
      ok: false,
      response: hibaValasz(429, rejection.message, undefined, rateLimitHeaders(rejection)),
    }
  }
  const body = await readJsonWithCap(request, TEMAKURZUS_BODY_MAX_BYTES)
  if (!body.ok) {
    return {
      ok: false,
      response:
        body.reason === 'too-large'
          ? hibaValasz(413, 'A kérés túl nagy. Kevesebb leckét válassz ki egyszerre.')
          : hibaValasz(
              400,
              'A kérés adatai nem értelmezhetők. Frissítsd az oldalt, és próbáld újra.',
            ),
    }
  }
  return { ok: true, payload, user, body: objektum(body.value), log }
}

/** Egy kurzus fő táblás sora (piszkozat nélkül), lomtár nélkül; nincs ilyen: null. */
async function kurzusFoSora(payload: Payload, id: number): Promise<Product | null> {
  const found = await payload.find({
    collection: 'products',
    where: { id: { equals: id } },
    depth: 0,
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })
  return found.docs[0] ?? null
}

async function letezikSkuVagySlug(
  payload: Payload,
  azonositok: { sku: string; slug: string | null },
): Promise<boolean> {
  const or: Where[] = [
    { sku: { equals: azonositok.sku } },
    ...(azonositok.slug !== null ? [{ slug: { equals: azonositok.slug } }] : []),
  ]
  // A fő sor (a lomtárban lévő is foglalja az egyedi Belső azonosítót) és a
  // legutóbbi piszkozat (egy még nem közzétett átnevezés) is számít.
  for (const draft of [false, true]) {
    const found = await payload.find({
      collection: 'products',
      where: { or },
      draft,
      trash: true,
      depth: 0,
      limit: 1,
      pagination: false,
      select: { sku: true },
      overrideAccess: true,
    })
    if (found.docs.length > 0) return true
  }
  return false
}

/**
 * TILOS ZÓNA 4, emberi review kötelező. A munkatárs a `parentCourses`,
 * `unlisted` és `status` mezőt magától nem írhatja (owner-only). Itt mégis
 * `overrideAccess: true`-val írunk, mert a tulajdonos döntése szerint a
 * szerkesztő a felső kurzushoz kötött témakurzust maga is létrehozhatja. Ez
 * azért biztonságos, mert az `adat` KIZÁRÓLAG a szerver által épített
 * fehérlista (terv.ts `tervezdTemakurzust`): piszkozat, rejtett, a felső
 * kurzus leckéiből, ár nélkül, a szerver állandó szövegvázával
 * (alapszoveg.ts). A kérés törzséből csak a tisztított cím kerül bele. Az árat
 * és a közzétételt a munkatárs utána a saját, mezőszintű jogosultsággal
 * szűrt mentésével állítja (topic-course-field-access.ts). A `user` a
 * naplózáshoz kell (az audit plugin a létrehozót így rögzíti); a
 * jogosultságot itt nem ő dönti el.
 */
async function letrehozMunkatarsnak(
  payload: Payload,
  adat: TemakurzusAdat,
  user: AuthUser,
): Promise<Product> {
  return payload.create({
    collection: 'products',
    data: adat,
    draft: true,
    overrideAccess: true,
    user,
  })
}

/** A mentés-őr (course-family-guard.ts) mezőhibája a szerkesztőnek. */
function validacioValasz(error: ValidationError): Response {
  const elso = error.data.errors[0]
  return hibaValasz(
    400,
    elso?.message ?? 'A témakurzus nem menthető. Frissítsd az oldalt, és próbáld újra.',
    elso?.path,
  )
}

export function createTemakurzusHandler(
  deps: TemakurzusHandlerDeps,
): (request: Request) => Promise<Response> {
  return async function POST(request: Request): Promise<Response> {
    const requestId = getRequestId(request.headers) ?? generateRequestId()
    const log = logger.child({ requestId, route: 'admin-temakurzus' })
    try {
      const atjutott = await kapu(request, deps, log)
      if (!atjutott.ok) return atjutott.response
      const { payload, user, body } = atjutott

      const szuloId = pozitivEgesz(body.szuloId)
      if (szuloId === null) {
        return hibaValasz(
          400,
          'Válaszd ki a teljes programot, amelynek része lesz a témakurzus.',
          'szuloId',
        )
      }
      if (typeof body.cim !== 'string') {
        return hibaValasz(400, 'Add meg a témakurzus címét.', 'cim')
      }
      const leckeIdk = szovegLista(body.leckeIdk)
      if (leckeIdk === null) {
        return hibaValasz(400, 'Jelölj be legalább egy leckét.', 'leckeIdk')
      }

      const szulo = await kurzusFoSora(payload, szuloId)
      if (szulo === null) {
        return hibaValasz(404, 'A kiválasztott teljes program nem található.', 'szuloId')
      }
      const terv = tervezdTemakurzust({
        szulo,
        cim: body.cim,
        leckeIdk,
        letezoSkuVagySlug: await letezikSkuVagySlug(payload, temakurzusAzonositoi(body.cim)),
      })
      if (terv.allapot !== 'LETREHOZANDO' || terv.adat === undefined) {
        const hiba = terv.hiba
        return hibaValasz(
          hiba?.tipus === 'utkozes' ? 409 : 400,
          hiba?.uzenet ?? 'A témakurzus nem hozható létre.',
          hiba?.mezo,
        )
      }

      const letrehozott = await letrehozMunkatarsnak(payload, terv.adat, user)
      log.info('temakurzus: a témakurzus piszkozata elkészült', {
        userId: user.id,
        productId: letrehozott.id,
        parentId: szulo.id,
        leckeSzam: terv.leckeSzam,
      })
      return Response.json(
        {
          id: letrehozott.id,
          adminUrl: `/admin/collections/products/${letrehozott.id}`,
          leckeSzam: terv.leckeSzam,
          kihagyottMellekletek: terv.kihagyottMellekletek,
        },
        { status: 201, headers: NO_STORE_HEADERS },
      )
    } catch (error) {
      if (error instanceof ValidationError) return validacioValasz(error)
      log.error('temakurzus: váratlan technikai hiba a létrehozáskor', {
        error: error instanceof Error ? error.message : String(error),
      })
      return hibaValasz(
        500,
        'A témakurzus létrehozása most nem sikerült. Próbáld újra néhány perc múlva.',
      )
    }
  }
}

export function createTemakurzusLeckekHandler(
  deps: TemakurzusHandlerDeps,
): (request: Request, context: TemakurzusLeckekRouteContext) => Promise<Response> {
  return async function POST(
    request: Request,
    context: TemakurzusLeckekRouteContext,
  ): Promise<Response> {
    const requestId = getRequestId(request.headers) ?? generateRequestId()
    const log = logger.child({ requestId, route: 'admin-temakurzus-leckek' })
    try {
      const atjutott = await kapu(request, deps, log)
      if (!atjutott.ok) return atjutott.response
      const { payload, user, body } = atjutott

      const kurzusId = pozitivEgesz((await context.params).id)
      if (kurzusId === null) return hibaValasz(404, 'A témakurzus nem található.')
      const leckeIdk = szovegLista(body.leckeIdk)
      if (leckeIdk === null) {
        return hibaValasz(400, 'Jelölj be legalább egy leckét.', 'leckeIdk')
      }

      // A legutóbbi piszkozat: a szerkesztő ezt látja, és a mentés is erre épül.
      const piszkozat = await payload.find({
        collection: 'products',
        where: { id: { equals: kurzusId } },
        draft: true,
        depth: 0,
        limit: 1,
        pagination: false,
        overrideAccess: true,
      })
      const kurzus = piszkozat.docs[0]
      if (kurzus === undefined) return hibaValasz(404, 'A témakurzus nem található.')
      const szuloIdk = parentCourseIdsOf(kurzus)
      if (szuloIdk.length !== 1) {
        return hibaValasz(409, 'Ennek a kurzusnak nincs kiválasztva a teljes programja.')
      }
      const szulo = await kurzusFoSora(payload, szuloIdk[0])
      if (szulo === null) return hibaValasz(404, 'A teljes program nem található.')

      const leckeHiba = leckeIdkHibaja(szulo, leckeIdk)
      if (leckeHiba !== null) return hibaValasz(400, leckeHiba, 'leckeIdk')

      const { modulok, hozzaadva, marBenne } = leckekHozzaadasa({ kurzus, szulo, leckeIdk })
      // Ugyanaz a szabály, mint a létrehozásnál: a bővítéssel sem kerülhet a
      // témakurzusba a program minden leckéje (a közzététel úgyis megakadna,
      // de a szerkesztő itt, a pipálásnál tudja meg).
      if (missingLessons(lessonRefsOf(szulo), lessonRefsOf({ modules: modulok })).length === 0) {
        return hibaValasz(400, RESZ_LEHET_CSAK, 'leckeIdk')
      }
      if (hozzaadva > 0) {
        // Munkatársi jogosultsággal: a `modules` mezőt a staff is írhatja, így
        // owner-only mező ezen az úton nem változik.
        await payload.update({
          collection: 'products',
          id: kurzusId,
          data: { modules: modulok },
          draft: true,
          overrideAccess: false,
          user,
        })
      }
      log.info('temakurzus: leckék hozzáadva a piszkozathoz', {
        userId: user.id,
        productId: kurzusId,
        hozzaadva,
        marBenne,
      })
      return Response.json({ hozzaadva, marBenne }, { status: 200, headers: NO_STORE_HEADERS })
    } catch (error) {
      if (error instanceof ValidationError) return validacioValasz(error)
      log.error('temakurzus: váratlan technikai hiba a leckék hozzáadásakor', {
        error: error instanceof Error ? error.message : String(error),
      })
      return hibaValasz(
        500,
        'A leckék hozzáadása most nem sikerült. Próbáld újra néhány perc múlva.',
      )
    }
  }
}
