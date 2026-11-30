import type { Payload } from 'payload'

import type { Order } from '../../payload-types'
import { withSessionAdvisoryLock } from '../advisory-lock'
import { auditLogStore, writeAuditLog } from '../audit'
import { logger as rootLogger, type Logger } from '../logger'
import { getSzamlazzConfig, isSzamlazzEnabled } from './client'
import {
  INVOICE_AUTOMATION_STOPPED,
  INVOICE_MISSING_BUYER_DATA,
  INVOICE_MISSING_ORDER_NUMBER,
  INVOICE_MISSING_PRICE_SNAPSHOT,
  issueInvoiceForOrder,
  MAX_INVOICE_ATTEMPTS,
} from './invoice'
import { SzamlazzApiError, type IssueInvoiceResult } from './types'

/**
 * „Számla újraküldése”: a sikertelen számlájú rendelés számlájának újbóli
 * kiállítása az admin rendelés-oldaláról, fejlesztő nélkül.
 *
 * Háttér (2026-11-30, KH-2026-000005): a Számlázz.hu a nem létező előtag miatt
 * 202-es hibával elutasította a számlát. A beállítás javítása után a számlát
 * csak egy fejlesztő tudta újra elindítani (kézi invoice-issue job). Ez a
 * modul ugyanazt teszi, de ellenőrzötten és naplózva.
 *
 * Miért biztonságos (nincs dupla NAV-számla):
 * - a tényleges munkát a meglévő, idempotens issueInvoiceForOrder végzi: az
 *   `invoice:<orderId>` zár alatt újraolvassa a rendelést, a beküldés ELŐTT a
 *   Számlázz.hu-ban a rendelés külső azonosítójára keres, és a már létező
 *   (egyeztetett) számlát átveszi ahelyett, hogy újat küldene be;
 * - két egyidejű kattintás a záron sorba áll, a második már a kiállított
 *   számlát látja;
 * - a beküldések perzisztens plafonja (MAX_INVOICE_ATTEMPTS, a Számlázz.hu
 *   A14-es szabálya) a gombra is érvényes; a plafon után a futás csak keres;
 * - a kézi rendezésre váró leállást (INVOICE_AUTOMATION_STOPPED: a számla a
 *   Számlázz.hu-ban már létezhet) a gomb nem oldja fel;
 * - visszatérített rendelésen nem fut (K12: könyvelői döntés kell).
 *
 * Jogosultság: munkatárs vagy tulajdonos (a „Kurzus ajándékozása” panel
 * szintje). A gomb pénzt nem mozgat és hozzáférést nem ad: csak azt a
 * számlát állítja ki, amelyet a rendszernek a fizetéskor amúgy is ki kellett
 * volna állítania, a rendelésen tárolt, admin felületen nem írható vevő- és
 * tételadatokkal. A számla sorszámát a válasz csak a tulajdonosnak mutatja
 * (a rendelés „Számla sorszáma” mezője is owner-only olvasású).
 */

/** Az újraküldés műveletnapló-kódja (AuditActionCell felirata: „Számla újraküldése”). */
export const INVOICE_RETRY_AUDIT_ACTION = 'invoice-retry'

/**
 * Két újraküldés között ennyi időnek kell eltelnie a rendelés utolsó
 * módosítása óta. A dupla kattintást a zár és az idempotencia már kezeli; ez
 * a fék azt akadályozza meg, hogy a hiba okának rendezése nélkül egymás után
 * nyomott gomb elégesse az ötös beküldési keretet. A Számlázz.hu hivatalos
 * hibakezelési útmutatója szerint a sikertelen kérést nem szabad újra és újra
 * beküldeni (a-szamlazz-15).
 */
export const INVOICE_RETRY_COOLDOWN_MS = 5 * 60 * 1000

/** A panel állapota: mit mutasson, és kattintható-e a gomb. */
export type InvoiceRetryState =
  | 'issued'
  | 'not-paid'
  | 'refunded'
  | 'in-progress'
  | 'disabled'
  | 'config-error'
  | 'stopped'
  | 'needs-manual'
  | 'cooldown'
  | 'retryable'

export interface InvoiceFailureExplanation {
  /** Mi történt, a munkatárs nyelvén. */
  cause: string
  /** Mi a teendő. */
  fix: string
  /** Segíthet-e az újraküldés (a hiba okának rendezése után). */
  retryHelps: boolean
}

export interface InvoiceRetryView {
  state: InvoiceRetryState
  canRetry: boolean
  /** Rövid, egymondatos állapot (a panel címe alatt). */
  headline: string
  explanation: InvoiceFailureExplanation | null
  /** Hátralévő beküldési kísérletek (0: a gomb már csak keres). */
  attemptsLeft: number
  /** Cooldown alatt: hány másodperc múlva nyomható újra. */
  retryInSeconds: number | null
}

const MANUAL_INVOICE_STEPS =
  'Állítsd ki kézzel a Számlázz.hu-ban a 05-ös útmutató szerint, és küldd el a fejlesztőnek a számla sorszámát, hogy a rendeléshez rögzítse.'

const DEVELOPER_FIX =
  'Szólj a fejlesztőnek a rendelésszámmal. A javítás után ezen a panelen újraküldheted a számlát.'

/** A Számla Agent hibaüzenetéből a hibakódok (client.ts: „Számla Agent hiba (csatorna): kód — üzenet; …”). */
export function agentErrorCodesOf(lastError: string): string[] {
  const match = /Számla Agent hiba \([^)]*\): (.+)$/s.exec(lastError)
  if (!match?.[1]) return []
  const codes: string[] = []
  for (const part of match[1].split('; ')) {
    const code = /^(\S+) —/.exec(part.trim())?.[1]
    if (code) codes.push(code)
  }
  return codes
}

const AUTH_CODES = new Set(['3', '135', '136', '164'])
const REQUEST_FORMAT_CODES = new Set(['53', '57'])
const ROUNDING_CODES = new Set(['259', '260', '261', '262', '263', '264'])

/**
 * A rendelés `invoiceLastError` mezőjének magyarázata. A kódok osztályozása a
 * client.ts hivatalos táblájáé (docs.szamlazz.hu/hu/agent/basics/error-handling):
 * auth/fiók (3, 135, 136, 164), kérésformátum (53, 57), e-számla (54),
 * előtag (202), tétel-matematika (259–264).
 *
 * A szöveg a GOV.UK hibaüzenet-mintáját követi: mi történt, és hogyan
 * javítható (https://design-system.service.gov.uk/components/error-message/);
 * NN/g: „offer some potential remedies”
 * (https://www.nngroup.com/articles/error-message-guidelines/).
 */
export function explainInvoiceFailure(
  lastError: string | null | undefined,
  invoicePrefix: string | null,
): InvoiceFailureExplanation {
  const text = typeof lastError === 'string' ? lastError.trim() : ''
  if (text.length === 0) {
    return {
      cause: 'A hiba oka nincs rögzítve a rendelésen.',
      fix: 'Próbáld újraküldeni. Ha újra nem sikerül, szólj a fejlesztőnek a rendelésszámmal.',
      retryHelps: true,
    }
  }
  if (text.startsWith(INVOICE_AUTOMATION_STOPPED)) {
    return {
      cause: text,
      fix: `Ne küldd újra és ne állítsd ki rögtön kézzel: előbb keresd meg a Számlázz.hu-fiókban a rendelésszámra, hogy nem készült-e már el. Ha megvan, küldd el a sorszámát a fejlesztőnek, hogy a rendeléshez rögzítse. Ha nincs, ${MANUAL_INVOICE_STEPS.charAt(0).toLowerCase()}${MANUAL_INVOICE_STEPS.slice(1)}`,
      retryHelps: false,
    }
  }
  if (text.includes('71/152')) {
    return {
      cause:
        'A Számlázz.hu szerint ennek a rendelésnek a számlája már létezik, de a rendszer nem tudta átvenni a számát.',
      fix: 'Ne küldd újra, és ne állíts ki új számlát. Keresd meg a Számlázz.hu-fiókban a rendelésszámra, és küldd el a sorszámát a fejlesztőnek, hogy a rendeléshez rögzítse.',
      retryHelps: false,
    }
  }
  if (text === INVOICE_MISSING_BUYER_DATA) {
    return {
      cause:
        'A rendelésről hiányzik a vevő neve vagy a számlázási címe, ezért számla nem állítható ki.',
      fix: `Kérd el a vevőtől a hiányzó adatot. ${MANUAL_INVOICE_STEPS}`,
      retryHelps: false,
    }
  }
  if (text === INVOICE_MISSING_PRICE_SNAPSHOT || text === INVOICE_MISSING_ORDER_NUMBER) {
    return {
      cause:
        'A rendelés adatai hiányosak (tételár vagy rendelésszám), ezért számla nem állítható ki.',
      fix: 'Szólj a fejlesztőnek a rendelésszámmal. Kézzel addig ne állíts ki számlát.',
      retryHelps: false,
    }
  }

  const codes = agentErrorCodesOf(text)
  if (codes.some((code) => code === '202')) {
    const prefix = invoicePrefix ? ` A webshop most a(z) ${invoicePrefix} előtagot használja.` : ''
    return {
      cause: `A Számlázz.hu nem ismeri azt a számlaszám-előtagot, amellyel a webshop a számlát kérte (a Számlázz.hu jelzése: 202).${prefix}`,
      fix: 'A webshop előtagjának (Railway, SZAMLAZZ_INVOICE_PREFIX) egyeznie kell egy, a Számlázz.hu-fiókban már létező előtaggal. Ha egyezik, nyomd meg az újraküldést; ha nem, szólj a fejlesztőnek.',
      retryHelps: true,
    }
  }
  if (codes.some((code) => AUTH_CODES.has(code))) {
    return {
      cause: `A Számlázz.hu nem engedte be a webshopot: a Számla Agent kulcs vagy a fiók beállítása hibás (a Számlázz.hu jelzése: ${codes.join(', ')}).`,
      fix: 'A kulcsot a 12-es útmutató szerint kell ellenőrizni vagy cserélni (fejlesztő). Utána nyomd meg az újraküldést.',
      retryHelps: true,
    }
  }
  if (codes.includes('54')) {
    return {
      cause: 'A Számlázz.hu-fiókban nincs engedélyezve az e-számla (a Számlázz.hu jelzése: 54).',
      fix: 'Engedélyezd a Számlázz.hu-fiók beállításaiban, vagy szólj a fejlesztőnek. Utána nyomd meg az újraküldést.',
      retryHelps: true,
    }
  }
  if (codes.some((code) => REQUEST_FORMAT_CODES.has(code) || ROUNDING_CODES.has(code))) {
    return {
      cause: `A Számlázz.hu a számla adatait formai vagy kerekítési hiba miatt elutasította (a Számlázz.hu jelzése: ${codes.join(', ')}).`,
      fix: DEVELOPER_FIX,
      retryHelps: true,
    }
  }
  if (codes.length > 0) {
    return {
      cause: `A Számlázz.hu elutasította a számlát (a Számlázz.hu jelzése: ${codes.join(', ')}). A válasza: ${text}`,
      fix: 'Keresd meg a jelzés számát a Számlázz.hu súgójában, vagy küldd el a fejlesztőnek. A hiba okának rendezése után nyomd meg az újraküldést.',
      retryHelps: true,
    }
  }
  return {
    cause: `A számla kiállítása nem sikerült. A rendszer üzenete: ${text}`,
    fix: 'Ha a hiba oka rendeződött (például a Számlázz.hu újra elérhető), nyomd meg az újraküldést. Ha újra nem sikerül, szólj a fejlesztőnek a rendelésszámmal.',
    retryHelps: true,
  }
}

/** A Számlázz.hu-integráció állapota a panel szempontjából (sosem dob). */
export type InvoicingConfigState =
  | { kind: 'enabled'; invoicePrefix: string | null }
  | { kind: 'disabled' }
  | { kind: 'config-error' }

export function resolveInvoicingConfigState(): InvoicingConfigState {
  if (!isSzamlazzEnabled()) return { kind: 'disabled' }
  try {
    const config = getSzamlazzConfig()
    if (!config.enabled) return { kind: 'disabled' }
    return { kind: 'enabled', invoicePrefix: config.invoicePrefix ?? null }
  } catch {
    return { kind: 'config-error' }
  }
}

/** A panel nézete egy rendelésre. Tiszta függvény: a szerver dönt, a panel csak mutatja. */
export function describeInvoiceRetry(
  order: Pick<
    Order,
    'status' | 'invoiceStatus' | 'invoiceNumber' | 'invoiceAttempts' | 'invoiceLastError'
  > & { updatedAt?: string | null },
  config: InvoicingConfigState,
  nowMs: number,
): InvoiceRetryView {
  const attemptsLeft = Math.max(0, MAX_INVOICE_ATTEMPTS - (order.invoiceAttempts ?? 0))
  const view = (
    state: InvoiceRetryState,
    headline: string,
    explanation: InvoiceFailureExplanation | null = null,
    retryInSeconds: number | null = null,
  ): InvoiceRetryView => ({
    state,
    canRetry: state === 'retryable',
    headline,
    explanation,
    attemptsLeft,
    retryInSeconds,
  })

  if (order.invoiceStatus === 'issued' || order.invoiceNumber) {
    return view('issued', 'A számla elkészült.')
  }
  if (order.status === 'refunded') {
    return view(
      'refunded',
      order.invoiceStatus === 'failed'
        ? 'A rendelést a számla elkészülte előtt visszatérítették. Utólagos számláról a könyvelővel kell egyeztetni (05-ös útmutató), ezért itt nem küldhető újra.'
        : 'A rendelést visszatérítették.',
    )
  }
  if (order.status !== 'paid') {
    return view('not-paid', 'Számla csak kifizetett rendeléshez készül.')
  }
  if (order.invoiceStatus !== 'failed') {
    return view(
      'in-progress',
      'A számlát a rendszer magától kiállítja. Ha a Számlázz.hu épp nem érhető el, magától újrapróbálja, ehhez nem kell semmit tenned.',
    )
  }

  const prefix = config.kind === 'enabled' ? config.invoicePrefix : null
  const explanation = explainInvoiceFailure(order.invoiceLastError, prefix)
  const failedHeadline = 'A számla nem készült el.'
  if (!explanation.retryHelps) {
    return view(
      explanation.cause.startsWith(INVOICE_AUTOMATION_STOPPED) ? 'stopped' : 'needs-manual',
      failedHeadline,
      explanation,
    )
  }
  if (config.kind === 'disabled') {
    return view(
      'disabled',
      `${failedHeadline} A számlázás most nincs bekapcsolva a webshopban, ezért újraküldeni sem lehet. Szólj a fejlesztőnek.`,
      explanation,
    )
  }
  if (config.kind === 'config-error') {
    return view(
      'config-error',
      `${failedHeadline} A webshop számlázási beállítása hibás, ezért újraküldeni sem lehet. Szólj a fejlesztőnek.`,
      explanation,
    )
  }
  const updatedAtMs = Date.parse(order.updatedAt ?? '')
  if (Number.isFinite(updatedAtMs)) {
    const waitMs = updatedAtMs + INVOICE_RETRY_COOLDOWN_MS - nowMs
    if (waitMs > 0) {
      return view(
        'cooldown',
        `${failedHeadline} Az előző próbálkozás most történt. Előbb rendezd a hiba okát, utána küldd újra.`,
        explanation,
        Math.ceil(waitMs / 1000),
      )
    }
  }
  return view('retryable', failedHeadline, explanation)
}

/** Az újraküldés kimenete (a végpont ebből ír választ). */
export type InvoiceRetryOutcome =
  | { kind: 'issued'; message: string; invoiceNumber: string | null }
  | { kind: 'already-issued'; message: string; invoiceNumber: string | null }
  | { kind: 'failed'; message: string; view: InvoiceRetryView }
  | { kind: 'pending'; message: string }
  | { kind: 'refused'; status: number; message: string; view: InvoiceRetryView | null }

export class InvoiceRetryError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'InvoiceRetryError'
    this.status = status
  }
}

export interface InvoiceRetryActor {
  id: number | string
}

export interface RetryInvoiceDeps {
  payload: Payload
  orderNumber: string
  actor: InvoiceRetryActor
  headers?: Headers
  ipAddress?: string | null
  logger?: Logger
  /** Az idő (teszteléshez); alapból Date.now(). */
  now?: () => number
  /** A konfig-állapot (teszteléshez); alapból resolveInvoicingConfigState(). */
  configState?: () => InvoicingConfigState
  /** A tényleges kiállítás; alapból issueInvoiceForOrder (a postXml/queryByKulsoAzon varrataival együtt injektálható). */
  issue?: (args: {
    payload: Payload
    orderId: number
    logger: Logger
  }) => Promise<IssueInvoiceResult>
}

/** A rendelés a rendelésszám alapján (rendszer-olvasás: a staff a pénzügyi mezőket nem látja). */
export async function findOrderByNumber(
  payload: Payload,
  orderNumber: string,
): Promise<Order | null> {
  const result = await payload.find({
    collection: 'orders',
    where: { orderNumber: { equals: orderNumber } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return (result.docs[0] as Order | undefined) ?? null
}

/** A panel nézete a rendelésszám alapján; ismeretlen rendelésnél InvoiceRetryError(404). */
export async function readInvoiceRetryView(
  payload: Payload,
  orderNumber: string,
  options: { now?: () => number; configState?: () => InvoicingConfigState } = {},
): Promise<InvoiceRetryView> {
  const order = await findOrderByNumber(payload, orderNumber)
  if (!order) throw new InvoiceRetryError(404, 'A rendelés nem található.')
  return describeInvoiceRetry(
    order,
    (options.configState ?? resolveInvoicingConfigState)(),
    (options.now ?? Date.now)(),
  )
}

const REFUSAL_MESSAGES: Record<Exclude<InvoiceRetryState, 'retryable'>, string> = {
  issued: 'A számla már elkészült, újraküldeni nem kell.',
  'not-paid': 'Számla csak kifizetett rendeléshez küldhető.',
  refunded:
    'Visszatérített rendelés számláját itt nem lehet újraküldeni. Egyeztess a könyvelővel (05-ös útmutató).',
  'in-progress':
    'A számla még nem sikertelen: a rendszer magától kiállítja, vagy épp újrapróbálja. Nem kell újraküldeni.',
  disabled: 'A számlázás nincs bekapcsolva a webshopban. Szólj a fejlesztőnek.',
  'config-error': 'A webshop számlázási beállítása hibás. Szólj a fejlesztőnek.',
  stopped:
    'Ennél a rendelésnél a számla a Számlázz.hu-ban már létezhet, ezért a rendszer nem küldi újra. Kövesd a panelen leírt lépéseket.',
  'needs-manual': 'Ennél a hibánál az újraküldés nem segít. Kövesd a panelen leírt lépéseket.',
  cooldown:
    'Az előző próbálkozás most történt. Várj öt percet, és előbb rendezd a hiba okát, különben a Számlázz.hu ugyanazt a hibát adja.',
}

/**
 * Az újraküldés: ellenőrzés a friss rendelésen, majd az idempotens
 * issueInvoiceForOrder inline futtatása (a munkatárs azonnal látja az
 * eredményt). A kimenet és a szereplő a Műveletnaplóba kerül.
 */
export async function retryInvoiceForOrder(deps: RetryInvoiceDeps): Promise<InvoiceRetryOutcome> {
  const located = await findOrderByNumber(deps.payload, deps.orderNumber)
  if (!located) throw new InvoiceRetryError(404, 'A rendelés nem található.')
  const log = (deps.logger ?? rootLogger).child({
    module: 'szamlazz-invoice-retry',
    orderId: located.id,
    orderNumber: located.orderNumber ?? null,
  })

  // Rendelésenként egyszerre egy újraküldés (támadói átnézés, 2026-11-30): a
  // feltételek a zár ALATT, frissen olvasott rendelésen dőlnek el. Zár nélkül
  // két egyidejű kérés (két munkatárs, két fül) mind átment volna a
  // kétperces fékén, és a számlajob zárján sorban állva mindegyik elhasznált
  // volna egy beküldést az ötből. A próbálkozás nem vár: foglalt zárnál
  // azonnal elutasít.
  let entered = false
  try {
    return await withSessionAdvisoryLock(
      deps.payload,
      invoiceRetryLockKey(located.id),
      async () => {
        entered = true
        return await retryUnderLock(deps, log)
      },
      log,
      { acquireTimeoutMs: 0 },
    )
  } catch (error) {
    if (!entered) {
      log.warn('számla-újraküldés: a rendelés zárja foglalt vagy nem szerezhető meg', {
        actorId: deps.actor.id,
        error: error instanceof Error ? error.message : String(error),
      })
      throw new InvoiceRetryError(409, INVOICE_RETRY_BUSY_MESSAGE)
    }
    throw error
  }
}

/** Az újraküldés zárkulcsa; szándékosan NEM a számlajob `invoice:<id>` kulcsa (azt a kiállítás maga veszi fel). */
export function invoiceRetryLockKey(orderId: number): string {
  return `invoice-retry:${orderId}`
}

export const INVOICE_RETRY_BUSY_MESSAGE =
  'Ennél a rendelésnél épp fut egy újraküldés. Várj egy percet, frissítsd az oldalt, és nézd meg az eredményt.'

async function retryUnderLock(deps: RetryInvoiceDeps, log: Logger): Promise<InvoiceRetryOutcome> {
  const now = deps.now ?? Date.now
  const configState = deps.configState ?? resolveInvoicingConfigState
  const order = await findOrderByNumber(deps.payload, deps.orderNumber)
  if (!order) throw new InvoiceRetryError(404, 'A rendelés nem található.')

  const view = describeInvoiceRetry(order, configState(), now())
  if (!view.canRetry) {
    const status =
      view.state === 'cooldown'
        ? 429
        : view.state === 'disabled' || view.state === 'config-error'
          ? 503
          : 409
    log.info('számla-újraküldés elutasítva', { state: view.state, actorId: deps.actor.id })
    return {
      kind: 'refused',
      status,
      message: REFUSAL_MESSAGES[view.state as Exclude<InvoiceRetryState, 'retryable'>],
      view,
    }
  }

  const before = {
    invoiceStatus: order.invoiceStatus ?? null,
    invoiceAttempts: order.invoiceAttempts ?? 0,
    invoiceLastError: order.invoiceLastError ?? null,
  }
  // A hibaszöveg csak a (tulajdonosi olvasású) Műveletnaplóba kerül, a naplóba nem.
  log.info('számla-újraküldés indul (admin)', {
    actorId: deps.actor.id,
    invoiceStatus: before.invoiceStatus,
    invoiceAttempts: before.invoiceAttempts,
  })

  const issue =
    deps.issue ??
    ((args: { payload: Payload; orderId: number; logger: Logger }) =>
      issueInvoiceForOrder({ payload: args.payload, orderId: args.orderId, logger: args.logger }))

  let outcome: InvoiceRetryOutcome
  let auditResult: Record<string, unknown>
  try {
    const result = await issue({ payload: deps.payload, orderId: order.id, logger: log })
    auditResult = { outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}) }
    if (result.outcome === 'issued') {
      outcome = {
        kind: 'issued',
        message:
          'A számla elkészült. A Számlázz.hu e-mailben elküldi a vevőnek, a rendelésen pedig megjelenik a letöltési linkje.',
        invoiceNumber: result.invoiceNumber ?? null,
      }
    } else if (result.outcome === 'already-issued') {
      outcome = {
        kind: 'already-issued',
        message: 'A számla már korábban elkészült, újat a rendszer nem küldött be.',
        invoiceNumber: result.invoiceNumber ?? null,
      }
    } else {
      const fresh = await findOrderByNumber(deps.payload, deps.orderNumber)
      const freshView = describeInvoiceRetry(fresh ?? order, configState(), now())
      outcome = {
        kind: 'failed',
        message:
          result.outcome === 'disabled'
            ? REFUSAL_MESSAGES.disabled
            : 'A számla most sem készült el. Az ok és a teendő a panelen olvasható.',
        view: freshView,
      }
    }
  } catch (error) {
    if (error instanceof SzamlazzApiError && error.retryable) {
      // Az issueInvoiceForOrder a rendelést 'pending'-re tette: az order-poll
      // resweep magától újrapróbálja (lekérdezés a beküldés előtt).
      auditResult = { outcome: 'pending', reason: error.message }
      outcome = {
        kind: 'pending',
        message:
          'A Számlázz.hu most nem érhető el. A rendszer magától újrapróbálja negyedórán belül, ehhez nem kell újra megnyomnod a gombot.',
      }
    } else {
      auditResult = {
        outcome: 'error',
        reason: error instanceof Error ? error.message : String(error),
      }
      await writeRetryAudit(deps, order, before, auditResult)
      throw error
    }
  }
  await writeRetryAudit(deps, order, before, auditResult)
  log.info('számla-újraküldés lezárult', { actorId: deps.actor.id, ...auditResult })
  return outcome
}

async function writeRetryAudit(
  deps: RetryInvoiceDeps,
  order: Order,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Promise<void> {
  await writeAuditLog({
    store: auditLogStore(deps.payload),
    actor: deps.actor.id,
    action: INVOICE_RETRY_AUDIT_ACTION,
    entityType: 'orders',
    entityId: order.id,
    before: { orderNumber: order.orderNumber ?? null, ...before },
    after,
    req: deps.headers ? { headers: deps.headers } : null,
    ipAddress: deps.ipAddress ?? null,
  })
}
