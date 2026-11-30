import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { resolveAlertCode } from '../../lib/alerts/classify'
import {
  buildAlertMail,
  INVOICE_FINAL_FAILURE_ALERT_CODE,
  summarizeAlert,
} from '../../lib/alerts/mail'
import type { Logger } from '../../lib/logger'
import { getSzamlazzConfig, parseAgentResponse } from '../../lib/szamlazz/client'
import { issueInvoiceForOrder } from '../../lib/szamlazz/invoice'
import {
  describeInvoiceRetry,
  explainInvoiceFailure,
  INVOICE_RETRY_AUDIT_ACTION,
  INVOICE_RETRY_COOLDOWN_MS,
  retryInvoiceForOrder,
  type InvoicingConfigState,
} from '../../lib/szamlazz/invoice-retry'
import type { InvoiceLookupResult } from '../../lib/szamlazz/pdf'
import { SzamlazzApiError, type SzamlazzClientConfig } from '../../lib/szamlazz/types'
import type { Order } from '../../payload-types'

/**
 * A „Számla újraküldése” gazdahatára (retryInvoiceForOrder) a VALÓDI
 * issueInvoiceForOrder-rel: a gomb csak annyira biztonságos, amennyire a
 * kiállítás idempotens. A Számlázz.hu-hívók injektáltak (CLAUDE.md 15.), a
 * lekérdezés és a beküldés sorrendje rögzítve.
 */

const DUMMY_AGENT_KEY = 'DUMMY-AGENT-KULCS-NEM-VALODI-TITOK'
const ORDER_NUMBER = 'KH-2026-000005'
const ORDER_TOTAL_HUF = 19990
const NOW_MS = Date.parse('2026-11-30T21:00:00.000Z')
const LONG_AGO = '2026-11-30T12:00:00.000Z'

const CONFIG: SzamlazzClientConfig = getSzamlazzConfig({
  SZAMLAZZ_AGENT_KEY: DUMMY_AGENT_KEY,
  SZAMLAZZ_AFAKULCS: '27',
  SZAMLAZZ_INVOICE_PREFIX: 'KNTCR',
})
const ENABLED: InvoicingConfigState = { kind: 'enabled', invoicePrefix: 'KNTCR' }

/** A Számlázz.hu valódi 202-es elutasítása, a kliens saját értelmezőjén át. */
/** A valódi client.ts hibája a 202-re; a Számlázz.hu fejlécben vagy csak a törzsben jelezhet. */
function prefix202Error(channel: 'fejléc' | 'törzs' = 'fejléc'): SzamlazzApiError {
  try {
    if (channel === 'fejléc') {
      parseAgentResponse(
        '',
        new Headers({
          szlahu_error_code: '202',
          szlahu_error: 'A+megadott+sz%C3%A1mlasz%C3%A1m+el%C5%91tag+nem+l%C3%A9tezik',
        }),
      )
    } else {
      parseAgentResponse(
        '<xmlszamlavalasz><sikeres>false</sikeres><hibakod>202</hibakod><hibauzenet>A megadott számlaszám előtag nem létezik</hibauzenet></xmlszamlavalasz>',
        new Headers(),
      )
    }
  } catch (error) {
    if (error instanceof SzamlazzApiError) return error
    throw error
  }
  throw new Error('TESZT-HIBA: a 202-es válasz nem dobott')
}

function failedOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 5,
    orderNumber: ORDER_NUMBER,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: LONG_AGO,
    status: 'paid',
    invoiceStatus: 'failed',
    invoiceAttempts: 1,
    invoiceLastError: prefix202Error().message,
    customerEmail: 'vevo@example.test',
    totalHufSnapshot: ORDER_TOTAL_HUF,
    items: [
      { product: 42, quantity: 1, titleSnapshot: 'Kézrehab', priceHufSnapshot: ORDER_TOTAL_HUF },
    ],
    customerSnapshot: {
      name: 'Teszt Vevő',
      email: 'vevo@example.test',
      billingName: 'Teszt Vevő',
      billingZip: '1111',
      billingCity: 'Budapest',
      billingStreet: 'Példa utca 1.',
    },
    ...overrides,
  } as unknown as Order
}

function mockPayload(order: Order) {
  const audits: Array<Record<string, unknown>> = []
  const payload = {
    find: async ({ where }: { where: { orderNumber?: { equals?: string } } }) => ({
      docs: where.orderNumber?.equals === order.orderNumber ? [order] : [],
    }),
    findByID: async () => order,
    update: async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(order, data)
      return order
    },
    create: async ({ collection, data }: { collection: string; data: Record<string, unknown> }) => {
      if (collection === 'audit-logs') audits.push(data)
      return { id: audits.length }
    },
  }
  return { payload: payload as never, audits }
}

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
}

function realIssue(calls: string[], lookup: () => Promise<InvoiceLookupResult | null>) {
  return ({ payload, orderId }: { payload: Payload; orderId: number }) =>
    issueInvoiceForOrder({
      payload,
      orderId,
      config: CONFIG,
      logger: silentLogger,
      issueDate: '2026-11-30',
      resolvePaidMoment: async () => ({
        paidAt: new Date('2026-11-30T10:05:00.000Z'),
        paidDate: '2026-11-30',
      }),
      queryByKulsoAzon: async () => {
        calls.push('lookup')
        return lookup()
      },
      postXml: async () => {
        calls.push('post')
        return { szamlaszam: 'KNTCR-2026-5', szamlabrutto: ORDER_TOTAL_HUF }
      },
    })
}

const loudIssue = async (): Promise<never> => {
  throw new Error('TESZT-HIBA: ezen az ágon a kiállítás nem futhat')
}

describe('retryInvoiceForOrder (a „Számla újraküldése” gomb)', () => {
  it('a 202-es elutasítás után előbb keres, aztán beküld; a számla elkészül, a Műveletnaplóba a szereplő és a kimenet kerül', async () => {
    const order = failedOrder()
    const { payload, audits } = mockPayload(order)
    const calls: string[] = []

    const outcome = await retryInvoiceForOrder({
      payload,
      orderNumber: ORDER_NUMBER,
      actor: { id: 7 },
      now: () => NOW_MS,
      configState: () => ENABLED,
      issue: realIssue(calls, async () => null),
    })

    expect(outcome).toMatchObject({ kind: 'issued', invoiceNumber: 'KNTCR-2026-5' })
    // Korábbi beküldés után a régi kulcson is keres (invoiceLookupKeys); a
    // beküldés csak az összes lekérdezés után, egyszer megy ki.
    expect(calls.filter((call) => call === 'post')).toHaveLength(1)
    expect(calls.at(-1)).toBe('post')
    expect(calls[0]).toBe('lookup')
    expect(order.invoiceStatus).toBe('issued')
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      action: INVOICE_RETRY_AUDIT_ACTION,
      actor: 7,
      entityType: 'orders',
      entityId: '5',
      before: { orderNumber: ORDER_NUMBER, invoiceStatus: 'failed', invoiceAttempts: 1 },
      after: { outcome: 'issued' },
    })
  })

  it('ha a számla közben elkészült a Számlázz.hu-ban, átveszi, és második számlát nem küld be', async () => {
    const order = failedOrder()
    const { payload } = mockPayload(order)
    const calls: string[] = []

    const outcome = await retryInvoiceForOrder({
      payload,
      orderNumber: ORDER_NUMBER,
      actor: { id: 7 },
      now: () => NOW_MS,
      configState: () => ENABLED,
      issue: realIssue(calls, async () => ({
        szamlaszam: 'KNTCR-2026-4',
        szamlabrutto: ORDER_TOTAL_HUF,
      })),
    })

    expect(calls).not.toContain('post')
    expect(outcome.kind === 'issued' || outcome.kind === 'already-issued').toBe(true)
    expect(order.invoiceNumber).toBe('KNTCR-2026-4')
  })

  it('kézi rendezésre váró leállásnál (a számla már létezhet) nem indul el, és nem naplóz újraküldést', async () => {
    const order = failedOrder({
      invoiceLastError:
        'A számla automatikus kiállítása leállt: a Számlázz.hu bizonylat-lekérdezése 24 alkalommal egymás után sikertelen volt.',
    })
    const { payload, audits } = mockPayload(order)

    const outcome = await retryInvoiceForOrder({
      payload,
      orderNumber: ORDER_NUMBER,
      actor: { id: 7 },
      now: () => NOW_MS,
      configState: () => ENABLED,
      issue: loudIssue,
    })

    expect(outcome).toMatchObject({ kind: 'refused', status: 409 })
    expect(audits).toEqual([])
  })

  it('ha ugyanarra a rendelésre már fut egy újraküldés, a második kérés azonnal elutasul, és nem használ el beküldést', async () => {
    const order = failedOrder()
    const { payload } = mockPayload(order)
    const released: unknown[] = []
    // Foglalt zár: a pg_try_advisory_lock hamisat ad (egy másik kérés tartja).
    const busyClient = {
      query: async () => ({ rows: [{ locked: false }] }),
      on: () => undefined,
      removeListener: () => undefined,
      release: (reason?: unknown) => released.push(reason),
    }
    const withPool = Object.assign(payload as object, {
      db: { pool: { connect: async () => busyClient } },
    }) as never

    await expect(
      retryInvoiceForOrder({
        payload: withPool,
        orderNumber: ORDER_NUMBER,
        actor: { id: 7 },
        now: () => NOW_MS,
        configState: () => ENABLED,
        issue: loudIssue,
      }),
    ).rejects.toMatchObject({ status: 409 })
    expect(released).toHaveLength(1)
  })

  it('az előző próbálkozás után öt percig nem küld újra (az ötös beküldési keret védelme)', async () => {
    const order = failedOrder({ updatedAt: new Date(NOW_MS - 30_000).toISOString() })
    const { payload } = mockPayload(order)

    const outcome = await retryInvoiceForOrder({
      payload,
      orderNumber: ORDER_NUMBER,
      actor: { id: 7 },
      now: () => NOW_MS,
      configState: () => ENABLED,
      issue: loudIssue,
    })

    expect(outcome).toMatchObject({ kind: 'refused', status: 429 })
    if (outcome.kind === 'refused') {
      expect(outcome.view?.retryInSeconds).toBe(
        Math.ceil((INVOICE_RETRY_COOLDOWN_MS - 30_000) / 1000),
      )
    }
  })

  it('ha a Számlázz.hu nem érhető el, a számla függőben marad, és a válasz szerint a rendszer magától újrapróbálja', async () => {
    const order = failedOrder()
    const { payload, audits } = mockPayload(order)

    const outcome = await retryInvoiceForOrder({
      payload,
      orderNumber: ORDER_NUMBER,
      actor: { id: 7 },
      now: () => NOW_MS,
      configState: () => ENABLED,
      issue: ({ payload: p, orderId }) =>
        issueInvoiceForOrder({
          payload: p,
          orderId,
          config: CONFIG,
          logger: silentLogger,
          issueDate: '2026-11-30',
          resolvePaidMoment: async () => null,
          queryByKulsoAzon: async () => null,
          postXml: async () => {
            throw new SzamlazzApiError({
              message: 'A Számlázz.hu nem válaszolt időben.',
              kind: 'timeout',
              retryable: true,
            })
          },
        }),
    })

    expect(outcome.kind).toBe('pending')
    expect(order.invoiceStatus).toBe('pending')
    expect(audits[0]).toMatchObject({ after: { outcome: 'pending' } })
  })
})

describe('describeInvoiceRetry (a panel nézete)', () => {
  it.each<[string, Partial<Order>, InvoicingConfigState, string, boolean]>([
    [
      'kiállított számla',
      { invoiceStatus: 'issued', invoiceNumber: 'KNTCR-2026-5' },
      ENABLED,
      'issued',
      false,
    ],
    ['visszatérített rendelés (K12)', { status: 'refunded' }, ENABLED, 'refunded', false],
    [
      'nem kifizetett rendelés',
      { status: 'payment_pending' as Order['status'] },
      ENABLED,
      'not-paid',
      false,
    ],
    [
      'függő számla: a rendszer magától próbálkozik',
      { invoiceStatus: 'pending' },
      ENABLED,
      'in-progress',
      false,
    ],
    [
      'hiányos vevőadat: az újraküldés nem segít',
      { invoiceLastError: 'hiányos vevő-számlázási adatok' },
      ENABLED,
      'needs-manual',
      false,
    ],
    [
      'a Számlázz.hu szerint a számla már létezik (71/152): ne küldje újra',
      {
        invoiceLastError:
          'a Számlázz.hu duplikátumot jelzett (71/152), de a szamlaKulsoAzon-lekérdezés nem talál bizonylatot — kézi egyeztetés szükséges',
      },
      ENABLED,
      'needs-manual',
      false,
    ],
    ['kikapcsolt számlázás', {}, { kind: 'disabled' }, 'disabled', false],
    [
      'kikapcsolt számlázás, még ki nem állított számla: nem ígér magától kiállítást',
      { invoiceStatus: 'pending' },
      { kind: 'disabled' },
      'disabled',
      false,
    ],
    ['hibás számlázási beállítás', {}, { kind: 'config-error' }, 'config-error', false],
    ['végleges agent-hiba, rendezhető ok', {}, ENABLED, 'retryable', true],
  ])('%s', (_name, overrides, config, state, canRetry) => {
    const view = describeInvoiceRetry(failedOrder(overrides), config, NOW_MS)
    expect(view.state).toBe(state)
    expect(view.canRetry).toBe(canRetry)
  })

  it.each(['fejléc', 'törzs'] as const)(
    'a 202-es hibát (%s) a munkatárs nyelvén magyarázza, a használt előtaggal',
    (channel) => {
      const explanation = explainInvoiceFailure(prefix202Error(channel).message, 'KNTCR')
      expect(explanation.cause).toContain('számlaszám-előtag')
      expect(explanation.cause).toContain('202')
      expect(explanation.cause).toContain('KNTCR')
      expect(explanation.retryHelps).toBe(true)
    },
  )
})

describe('a 202-es riasztás levele a Számla panelre visz', () => {
  it('a végleges számlahiba riasztáskódja az ismert kód, a levélben ott a rendelés linkje és a gomb neve', async () => {
    const order = failedOrder({ invoiceStatus: 'none', invoiceAttempts: 0, invoiceLastError: null })
    const { payload } = mockPayload(order)
    const errors: Array<{ message: string; context?: Record<string, unknown> }> = []
    const capture: Logger = {
      ...silentLogger,
      error: (message, context) => errors.push({ message, ...(context ? { context } : {}) }),
      child: () => capture,
    }

    const result = await issueInvoiceForOrder({
      payload,
      orderId: 5,
      config: CONFIG,
      logger: capture,
      issueDate: '2026-11-30',
      resolvePaidMoment: async () => null,
      queryByKulsoAzon: async () => null,
      postXml: async () => {
        throw prefix202Error()
      },
    })
    expect(result.outcome).toBe('failed')

    const alert = errors.find(
      (entry) => resolveAlertCode(entry.message, {}, entry.context) !== null,
    )
    expect(alert).toBeDefined()
    const code = resolveAlertCode(alert?.message ?? '', {}, alert?.context)
    expect(code).toBe(INVOICE_FINAL_FAILURE_ALERT_CODE)

    // A valódi loggerben az orderId a modul child-kötéséből jön (invoice.ts).
    const summary = summarizeAlert({
      alertCode: code ?? '',
      msg: alert?.message ?? '',
      ts: new Date(NOW_MS).toISOString(),
      bindings: { orderId: 5 },
      context: alert?.context,
    })
    const mail = buildAlertMail(summary, 0, { serverUrl: 'https://kineticare.hu/' })
    expect(mail.text).toContain('https://kineticare.hu/admin/collections/orders/5')
    expect(mail.text).toContain('„Számla újraküldése”')
    expect(mail.html).toContain('href="https://kineticare.hu/admin/collections/orders/5"')
  })
})
