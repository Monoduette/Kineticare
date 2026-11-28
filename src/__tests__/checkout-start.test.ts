import { readFileSync } from 'node:fs'

import { initI18n } from '@payloadcms/translations'
import { NextRequest } from 'next/server'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { BarionApiError } from '../lib/barion'
import type { Order, Product, User } from '../payload-types'
import { createCheckoutStartHandler } from '../lib/checkout/route-handler'
import { checkoutIncludedInOwnedCourseMessage } from '../lib/checkout/parent-course-block'
import {
  CHECKOUT_ALREADY_PURCHASED,
  CHECKOUT_PAID_UNDER_REVIEW,
  CHECKOUT_REFUNDED_PRIVILEGED,
  CHECKOUT_PAYMENT_NOT_SAVED_RETRY,
  CHECKOUT_PRICE_CHANGED_UNAVAILABLE_MESSAGE,
  CHECKOUT_REFUNDED_RETRY,
  CheckoutError,
  paymentWindowToMs,
  startCheckout,
} from '../lib/checkout/start-checkout'
import {
  CHECKOUT_PAYEE_EMAIL_ACCOUNT,
  CHECKOUT_PAYEE_EMAIL_GUEST,
  CHECKOUT_PAYMENT_CONFIG_UNAVAILABLE,
  CHECKOUT_START_REJECTED,
  CHECKOUT_TERMS_ERROR,
} from '../lib/checkout/form-submission'
import {
  CHECKOUT_PAYMENT_STATE_UNAVAILABLE,
  CHECKOUT_PAYMENT_STATE_UNVERIFIED,
} from '../lib/checkout/pending-payment'
import { resetAlertThrottle } from '../lib/alert-throttle'
import { resolveAlertCode } from '../lib/alerts/classify'
import { ALERT_RUNBOOK_PATH, buildAlertMail, summarizeAlert } from '../lib/alerts/mail'
import { formatPriceHuf } from '../lib/format-price'
import type { Logger } from '../lib/logger'
import type { PaidRejectRecoveryResult } from '../lib/order-status/recover-paid-reject'
import { barionPaymentAdapter, withoutPluginPaymentEndpoints } from '../lib/payments/barion-adapter'
import { buyerFromOrder } from '../lib/szamlazz/invoice'
import { RATE_LIMIT_RULES, SlidingWindowRateLimiter } from '../lib/security/rate-limit'
import configPromise from '../payload.config'

/**
 * T-021 checkout-start + T-063 plugin-adapter-kontroll egységtesztek —
 * mockolt Payload local API-val és mockolt fetch-csel (valódi Barion-hívás
 * nélkül), az src/__tests__/barion.test.ts mintáját követve.
 */

// DUMMY érték, egyértelműen jelölve — NEM valódi Barion POSKey.
const DUMMY_POS_KEY = 'DUMMY-POSKEY-NEM-VALODI-TITOK'
const DUMMY_PAYMENT_ID = '11111111-2222-3333-4444-555555555555'

const ORDER_NUMBER = 'KH-2026-000123'
const GATEWAY_URL = `https://secure.test.barion.com/Pay?id=${DUMMY_PAYMENT_ID}`

const mockUser = {
  id: 7,
  email: 'vevo@example.test',
  name: 'Minta Mari',
  role: 'customer',
  billingName: 'Minta Mari',
  billingZip: '1011',
  billingCity: 'Budapest',
  billingStreet: 'Fő utca 1.',
  taxNumber: null,
} as unknown as User

const publishedProduct = {
  id: 42,
  sku: 'KURZUS-ALAP',
  status: 'published',
  priceInHUF: 5000,
  priceInHUFEnabled: true,
  shortDescription: 'Alap kurzus',
} as unknown as Product

const createdOrderDoc = {
  id: 101,
  orderNumber: ORDER_NUMBER,
  totalHufSnapshot: 5000,
  items: [
    {
      product: 42,
      quantity: 1,
      titleSnapshot: 'KURZUS-ALAP',
      priceHufSnapshot: 5000,
    },
  ],
} as unknown as Order

type OrderRow = Record<string, unknown> & { id: number; status?: string }

interface MockPayloadOptions {
  product?: Product | null
  /** A duplikáció-ellenőrző find-hívások válasza (a where alapján dönthet). */
  findOrders?: (where: unknown) => { docs: unknown[]; totalDocs: number }
  orderDoc?: Order
  authUser?: User | null
  /** A Barion-azonosító mentése dobjon (persist-hiba ág). */
  persistBarionIdsFails?: boolean
  /** Ennek a státusznak az írása dobjon (adatbázis-hiba az állapotváltáskor). */
  failStatusWrite?: string
  orderRows?: OrderRow[]
}

function readConditionalWhere(where: unknown): { id?: unknown; status?: unknown } {
  const clauses = (where as { and?: Array<Record<string, { equals?: unknown }>> } | null)?.and ?? []
  const parsed: { id?: unknown; status?: unknown } = {}
  for (const clause of clauses) {
    if (clause.id?.equals !== undefined) {
      parsed.id = clause.id.equals
    }
    if (clause.status?.equals !== undefined) {
      parsed.status = clause.status.equals
    }
  }
  return parsed
}

function createMockPayload(options: MockPayloadOptions = {}) {
  const calls = {
    create: [] as Array<Record<string, unknown>>,
    update: [] as Array<{ id: number | string; data: Record<string, unknown> }>,
    find: [] as unknown[],
    findByID: [] as Array<Record<string, unknown>>,
  }
  const orderRows = new Map<number, OrderRow>((options.orderRows ?? []).map((row) => [row.id, row]))
  const payload = {
    auth: vi.fn(async () => ({
      user: options.authUser === undefined ? mockUser : options.authUser,
    })),
    findByID: vi.fn(async (args: Record<string, unknown>) => {
      calls.findByID.push(args)
      if (args.collection === 'users') {
        return {
          id: mockUser.id,
          purchases: (mockUser as { purchases?: number[] }).purchases ?? [],
          accessGrants: [],
        }
      }
      if (args.collection === 'orders') {
        const row = orderRows.get(Number(args.id))
        if (!row) {
          throw new Error('Not Found')
        }
        return row
      }
      if (options.product === null) {
        throw new Error('Not Found')
      }
      return options.product ?? publishedProduct
    }),
    find: vi.fn(async (args: { where?: unknown }) => {
      calls.find.push(args.where)
      return options.findOrders ? options.findOrders(args.where) : { docs: [], totalDocs: 0 }
    }),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      calls.create.push(data)
      // A valódi rendszerben az orderIntegrity-beforeChange hook írja felül
      // (snapshot, orderNumber) — a mock a hook-OUTPUTOT adja vissza.
      return { ...data, ...(options.orderDoc ?? createdOrderDoc), id: 101 }
    }),
    update: vi.fn(
      async (args: { id?: number | string; where?: unknown; data: Record<string, unknown> }) => {
        const { id, where, data } = args
        if (where !== undefined) {
          const condition = readConditionalWhere(where)
          calls.update.push({ id: Number(condition.id), data })
          const row = orderRows.get(Number(condition.id))
          if (!row || (condition.status !== undefined && row.status !== condition.status)) {
            return { docs: [], errors: [] }
          }
          Object.assign(row, data)
          return { docs: [row], errors: [] }
        }
        calls.update.push({ id: id as number | string, data })
        if (options.persistBarionIdsFails === true && 'barionPaymentId' in data) {
          throw new Error('db write failed')
        }
        if (options.failStatusWrite !== undefined && data.status === options.failStatusWrite) {
          throw new Error('db status write failed')
        }
        const row = orderRows.get(Number(id))
        if (row) {
          Object.assign(row, data)
        }
        return { id, ...data }
      },
    ),
  }
  return { payload: payload as unknown as Payload, calls, orderRows }
}

const fetchMock = vi.fn()
// A globális fetch-stub nem maradhat át más tesztfájlra (CLAUDE.md 15. tanulság):
// beforeEach-ben állítjuk be, az afterEach pedig visszaállítja.
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  // A riasztás-fojtás folyamat-szintű állapota nem szivároghat át tesztek között.
  resetAlertThrottle()
})

function barionStartSuccess(): Response {
  return new Response(
    JSON.stringify({
      PaymentId: DUMMY_PAYMENT_ID,
      PaymentRequestId: ORDER_NUMBER,
      Status: 'Prepared',
      GatewayUrl: GATEWAY_URL,
      Transactions: [{ TransactionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }],
      Errors: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

function lastBarionRequestBody(): Record<string, unknown> {
  const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
  return JSON.parse(String(call[1].body ?? '{}')) as Record<string, unknown>
}

async function checkoutErrorFrom(promise: Promise<unknown>): Promise<CheckoutError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof CheckoutError) {
      return error
    }
    throw error
  }
  throw new Error('TESZT: a hívás nem dobott CheckoutError-t')
}

interface CapturedLogEntry {
  message: string
  context: Record<string, unknown>
}

/** Naplót rögzítő logger: a RIASZTÁS-sorok és a kontextus ellenőrzéséhez. */
function captureLogger(): { log: Logger; errors: CapturedLogEntry[]; warns: CapturedLogEntry[] } {
  const errors: CapturedLogEntry[] = []
  const warns: CapturedLogEntry[] = []
  const nothing = (): void => undefined
  const log: Logger = {
    debug: nothing,
    info: nothing,
    warn: (message, context) => {
      warns.push({ message, context: context ?? {} })
    },
    error: (message, context) => {
      errors.push({ message, context: context ?? {} })
    },
    child: () => log,
  }
  return { log, errors, warns }
}

/**
 * A tulajdonosnak menő riasztás-levél szövege abból a naplósorból, amelyet a
 * pénztár ténylegesen írt (a sink ugyanígy képzi: kód → összefoglaló → levél).
 */
function ownerAlertMail(entry: CapturedLogEntry): { alertCode: string | null; text: string } {
  const alertCode = resolveAlertCode(entry.message, {}, entry.context)
  const summary = summarizeAlert({
    alertCode: alertCode ?? 'nincs-kod',
    msg: entry.message,
    ts: '2026-09-24T10:00:00.000Z',
    bindings: {},
    context: entry.context,
  })
  return { alertCode, text: buildAlertMail(summary, 0).text }
}

const RUNBOOK = readFileSync(new URL(`../../${ALERT_RUNBOOK_PATH}`, import.meta.url), 'utf8')

/** A runbook riasztáskód-táblázatának sora a kódhoz; a táblázaton kívüli említés nem teendő. */
function runbookRow(alertCode: string | null): string | undefined {
  return RUNBOOK.split('\n').find((line) => line.startsWith(`| \`${String(alertCode)}\` `))
}

const savedEnv: Record<string, string | undefined> = {}

beforeAll(() => {
  for (const key of [
    'BARION_API_URL',
    'BARION_PAYEE_EMAIL',
    'BARION_POSKEY_TEST',
    'NEXT_PUBLIC_SERVER_URL',
  ]) {
    savedEnv[key] = process.env[key]
  }
  process.env.BARION_API_URL = 'https://api.test.barion.com'
  process.env.BARION_PAYEE_EMAIL = 'payee@example.test'
  process.env.BARION_POSKEY_TEST = DUMMY_POS_KEY
  process.env.NEXT_PUBLIC_SERVER_URL = 'https://shop.example.test'
})

afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
})

afterEach(() => {
  fetchMock.mockReset()
})

/**
 * A `happyInput` az ÉLES kérésalak: a `billing` kötelező, profil-tartalék
 * nincs. Így minden alábbi teszt azon az alakon fut, amit a pénztár ténylegesen
 * küld — nem egy élesben elérhetetlen kódúton.
 */
const PROFILE_BILLING = {
  name: 'Minta Mari',
  zip: '1011',
  city: 'Budapest',
  street: 'Fő utca 1.',
}

const happyInput = {
  productId: 42,
  consentWithdrawalWaiver: true,
  // Az ÁSZF-elfogadás a szerveren is kötelező (a szerződés ettől jön létre,
  // ÁSZF 22. bekezdés). Az őre: src/__tests__/penztar-aszf-elfogadas.test.tsx.
  consentTerms: true,
  billing: PROFILE_BILLING,
}

/**
 * A pénztárban BEÍRT, a profiltól eltérő számlázási adatok. Az adószám
 * SZINTETIKUS, de szerkezetileg helyes (CDV + áfakód + megyekód) — nem valódi
 * cég adószáma.
 */
const CHECKOUT_BILLING = {
  name: 'Példa Kft.',
  zip: '9700',
  city: 'Szombathely',
  street: 'Fő tér 2/A',
  taxNumber: '12345676142',
}

describe('startCheckout — boldog út', () => {
  it('rendelés payment_pending + snapshot-árral, Barion Start a libből, válasz { orderNumber, gatewayUrl }', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload()

    const result = await startCheckout({ payload, user: mockUser, input: happyInput })

    expect(result).toEqual({ orderNumber: ORDER_NUMBER, gatewayUrl: GATEWAY_URL })

    // A rendelés payment_pending státusszal és waiver-timestamppel jön létre;
    // a kliens ára/snapshotja SOHA nem szerepel a create-adatban.
    const createData = calls.create[0] as Record<string, unknown>
    expect(createData.status).toBe('payment_pending')
    expect(createData.currency).toBe('HUF')
    expect(createData.customer).toBe(7)
    expect(createData.items).toEqual([{ product: 42, quantity: 1 }])
    expect(createData.consentWithdrawalWaiver).toBe(true)
    expect(typeof createData.consentWithdrawalWaiverAt).toBe('string')
    expect(createData.customerSnapshot).toMatchObject({
      id: 7,
      email: 'vevo@example.test',
      billingName: 'Minta Mari',
      billingZip: '1011',
    })
    expect(createData).not.toHaveProperty('amount')
    expect(createData).not.toHaveProperty('totalHufSnapshot')
    expect(createData).not.toHaveProperty('orderNumber')

    // A Barion Start: PaymentRequestId = orderNumber, Total = SZERVER snapshot-ár.
    const body = lastBarionRequestBody()
    expect(body.PaymentRequestId).toBe(ORDER_NUMBER)
    expect(body.PaymentType).toBe('Immediate')
    expect(body.GuestCheckOut).toBe(true)
    expect(body.CallbackUrl).toBe('https://shop.example.test/api/barion/callback')
    /**
     * B2 — a köszönőoldal a RENDELÉSSZÁMBÓL poll-ozza a státuszt. A `?order=`
     * nélkül MINDEN fizető vevő a „Hiányzik a rendelésszám" nézetet kapná
     * (src/app/(frontend)/fizetes/koszonom/page.tsx) — a RÉGI kódon ez az
     * állítás megbukik.
     */
    expect(body.RedirectUrl).toBe(
      `https://shop.example.test/fizetes/koszonom?order=${ORDER_NUMBER}`,
    )
    const transactions = body.Transactions as Array<Record<string, unknown>>
    expect(transactions[0]?.POSTransactionId).toBe(`${ORDER_NUMBER}-1`)
    expect(transactions[0]?.Total).toBe(5000)
    const items = transactions[0]?.Items as Array<Record<string, unknown>>
    expect(items[0]).toMatchObject({ UnitPrice: 5000, ItemTotal: 5000, SKU: 'KURZUS-ALAP' })

    // A PaymentId és a PaymentRequestId a rendelésre mentődik.
    expect(calls.update[0]).toMatchObject({
      id: 101,
      data: { barionPaymentId: DUMMY_PAYMENT_ID, barionPaymentRequestId: ORDER_NUMBER },
    })
    // A rendelés státusza NEM változik paid-re (az a callback-útvonal joga).
    expect(calls.update.every((call) => (call.data as { status?: string }).status !== 'paid')).toBe(
      true,
    )
  })

  /**
   * B2 — a visszairányítási URL-ből a köszönőoldal ténylegesen KI TUDJA OLVASNI
   * a rendelésszámot. Az állítás a felparszolt query-paraméterre megy, nem a
   * nyers stringre: így az esetleges kódolási hiba is kiütne.
   */
  it('a Barion RedirectUrl-jéből a köszönőoldal kiolvassa a rendelésszámot', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload } = createMockPayload()

    await startCheckout({ payload, user: mockUser, input: happyInput })

    const redirectUrl = new URL(String(lastBarionRequestBody().RedirectUrl))
    expect(redirectUrl.pathname).toBe('/fizetes/koszonom')
    expect(redirectUrl.searchParams.get('order')).toBe(ORDER_NUMBER)
  })

  it('a kliens által küldött EGYEZŐ ár elfogadható, de a végösszeg továbbra is szerver-oldali', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload()

    const result = await startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, priceHuf: 5000 },
    })

    expect(result.orderNumber).toBe(ORDER_NUMBER)
    // A create-adat továbbra sem tartalmaz kliens-árat.
    expect(calls.create[0]).not.toHaveProperty('amount')
    const transactions = lastBarionRequestBody().Transactions as Array<Record<string, unknown>>
    expect(transactions[0]?.Total).toBe(5000)
  })
})

describe('startCheckout — számlázási adatok (B)', () => {
  it('a PÉNZTÁRBAN megadott adat FELÜLÍRJA a profilból jövő előkitöltést', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload()

    await startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: CHECKOUT_BILLING },
    })

    const snapshot = (calls.create[0] as Record<string, unknown>).customerSnapshot as Record<
      string,
      unknown
    >
    // A rendelésre a pénztárban beírt adat kerül — NEM a mockUser profilja
    // (Minta Mari / 1011 / Budapest / Fő utca 1.).
    expect(snapshot).toMatchObject({
      billingName: 'Példa Kft.',
      billingZip: '9700',
      billingCity: 'Szombathely',
      billingStreet: 'Fő tér 2/A',
      // Az adószám a hivatalos 12345676-1-42 alakra normalizálva megy tovább.
      taxNumber: '12345676-1-42',
    })
    expect(snapshot.billingName).not.toBe(mockUser.billingName)
    // A számla ebből a snapshotból készül: a kötelező vevőmezők megvannak.
    expect(buyerFromOrder({ customerSnapshot: snapshot } as unknown as Order)).toMatchObject({
      nev: 'Példa Kft.',
      irsz: '9700',
      telepules: 'Szombathely',
      cim: 'Fő tér 2/A',
      adoszam: '12345676-1-42',
    })
  })

  it('billing NÉLKÜL → 400: nincs csendes visszaesés a felhasználó profiljára', async () => {
    const { payload, calls } = createMockPayload()

    // A mockUser profilja HIÁNYTALAN — korábban a szolgáltatás abból dolgozott
    // volna. Innentől a hívónak ki kell mondania, mi kerül a számlára.
    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { productId: 42, consentWithdrawalWaiver: true, consentTerms: true },
    })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/számlázási adatok hiányosak/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('HIÁNYOS pénztári adat → 400, rendelés NEM jön létre, Barion NEM hívódik', async () => {
    const { payload, calls } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: { ...CHECKOUT_BILLING, city: '   ' } },
    })

    await expect(promise).rejects.toBeInstanceOf(CheckoutError)
    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/Add meg a települést/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a részleges billing NEM egészül ki a profilból (kevert rekord tilos)', async () => {
    const { payload, calls } = createMockPayload()

    // A profilban minden megvan, a kérésben csak a név — a hiányzó mezőket a
    // szolgáltatás NEM pótolja, hanem elutasítja a kérést.
    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: { name: 'Példa Kft.' } },
    })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/irányítószám/)
    expect(calls.create).toHaveLength(0)
  })

  it('érvénytelen irányítószám → 400 (négyjegyű szám kell)', async () => {
    const { payload, calls } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: { ...CHECKOUT_BILLING, zip: '9' } },
    })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/irányítószámot/)
    expect(calls.create).toHaveLength(0)
  })

  it('A HIBA GYÖKERE: üres számlázási adat → 400 (nem jön létre számlázhatatlan rendelés)', async () => {
    const { payload, calls } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: { name: '', zip: '', city: '', street: '' } },
    })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/számlázási adatok hiányosak/)
    // Korábban itt LÉTREJÖTT a rendelés, a fizetés lement, és a számla soha
    // nem állt ki (buyerFromOrder → null → invoiceStatus 'failed', retry nélkül).
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('SZERKEZETILEG lehetetlen adószám → 400 (a Számla Agent visszautasítaná)', async () => {
    const { payload, calls } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: mockUser,
      // Csak a hossz stimmel: a CDV, az áfakód és a megyekód is hibás.
      input: { ...happyInput, billing: { ...CHECKOUT_BILLING, taxNumber: '12345678-9-99' } },
    })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/adószám/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a hibaüzenet NEM mond hiányt ott, ahol az adat ki van töltve', async () => {
    const { payload } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: { ...CHECKOUT_BILLING, taxNumber: 'HU12345676' } },
    })

    await expect(promise).rejects.toThrowError(/közösségi adószám/)
    await expect(promise).rejects.not.toThrowError(/hiányos/)
  })

  // K11 (tulajdonosi döntés, 2026-09-24): számla egyelőre csak magyarországi
  // címre. A korábbi „külföldi irányítószámmal is létrejön" viselkedést ez
  // váltja; a szerver ugyanúgy kikényszeríti, mint az űrlap (a kliens
  // megkerülhető).
  it('KÜLFÖLDI irányítószám → 400 a kapcsolati címmel, rendelés és Barion-hívás NÉLKÜL (K11)', async () => {
    const { payload, calls } = createMockPayload()

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: {
          ...happyInput,
          billing: { name: 'Kovács Béla', zip: '10115', city: 'Berlin', street: 'Torstraße 1.' },
        },
      }),
    )

    expect(error.status).toBe(400)
    expect(error.message).toContain('csak magyarországi címre')
    expect(error.message).toContain('info@kineticare.hu')
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('„Cégként vásárolok": adószám nélkül 400, adószámmal a jelölés a rendelés snapshotjába kerül', async () => {
    const missing = createMockPayload()
    const missingError = await checkoutErrorFrom(
      startCheckout({
        payload: missing.payload,
        user: mockUser,
        input: { ...happyInput, billing: { ...PROFILE_BILLING, companyPurchase: true } },
      }),
    )
    expect(missingError.status).toBe(400)
    expect(missingError.message).toContain('Céges vásárláshoz add meg a cég adószámát')
    expect(missing.calls.create).toHaveLength(0)

    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload()
    await startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, billing: { ...CHECKOUT_BILLING, companyPurchase: true } },
    })
    expect((calls.create[0] as Record<string, unknown>).customerSnapshot).toMatchObject({
      taxNumber: '12345676-1-42',
      companyPurchase: true,
    })
  })
})

describe('startCheckout — szerver-oldali ár-kikényszerítés', () => {
  /**
   * a-cms-2: a Barion kártyás minimuma 10 Ft (docs.barion.com Troubleshooting:
   * „HUF: 10 HUF or more"). Friss beírás ilyen árat már nem menthet (a plugin
   * `validatePriceInHUF`-ja és `validatePromoPriceHuf`-ja a MIN_PRICE_HUF
   * alatti új értéket elutasítja); az ág a validátorok előtt mentett, azóta
   * változatlan publikált árakért és a validációt kihagyó főrekord-írásokért
   * van. Ilyen áron a rendelés nem jöhet létre, és a tulajdonos RIASZTÁS-t kap
   * (termékenként fojtva).
   *
   * A fizetendő ár élő akcióban az akciós ár (`coursePriceHuf`), és az akciós
   * ár validátora a #283 és a #305 között 1 Ft-ot is elfogadott. Egy ilyen
   * örökölt akció a riasztást akkor is kiváltja, ha a rendes ár rendben van,
   * ezért a runbook-sornak az akciós ár mezőjét is meg kell neveznie: a rendes
   * „Ár (Ft)” javítása itt semmin nem segítene.
   */
  it.each<[string, Partial<Product>, Array<'priceInHUF' | 'promoPriceHuf' | 'promoEnabled'>]>([
    ['a rendes ár 10 Ft alatt', { priceInHUF: 5 }, ['priceInHUF']],
    [
      'élő akcióban az akciós ár 10 Ft alatt, a rendes ár rendben',
      {
        priceInHUF: 19990,
        promoEnabled: true,
        promoStart: null,
        promoEnd: '2099-12-31T00:00:00.000Z',
        promoPriceHuf: 5,
      },
      ['promoPriceHuf', 'promoEnabled'],
    ],
  ])(
    '%s → 400, rendelés és Start NÉLKÜL, RIASZTÁS (termékenként fojtva; a levél megnevezi a terméket, a runbook-sor a kiváltó ármezőhöz, a valódi admin-menübe, a kurzus címére és a közzététel gombjához visz)',
    async (_case, priceFields, fieldsToFix) => {
      const product = { ...publishedProduct, ...priceFields } as unknown as Product
      const { payload, calls } = createMockPayload({ product })
      const { log, errors } = captureLogger()

      const first = await checkoutErrorFrom(
        startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
      )
      const second = await checkoutErrorFrom(
        startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
      )

      for (const error of [first, second]) {
        expect(error.status).toBe(400)
        expect(error.message).toBe('A termékhez nem tartozik érvényes ár, így nem vásárolható meg.')
      }
      expect(calls.create).toHaveLength(0)
      expect(fetchMock).not.toHaveBeenCalled()
      const alerts = errors.filter((entry) => entry.message.startsWith('RIASZTÁS:'))
      expect(alerts).toHaveLength(1)
      expect(alerts[0]?.context).toMatchObject({ productId: 42, serverPriceHuf: 5, minimumHuf: 10 })

      // W1A-2: a levél csak a SAFE_ALERT_FIELDS mezőit mutatja; a productId nincs
      // köztük, a `source` igen.
      const mail = ownerAlertMail(alerts[0] ?? { message: '', context: {} })
      expect(mail.text).toContain('source: product-42')
      expect(mail.alertCode).toBe('a-kurzus-ara-a-barion-10-ft-os-minimuma-alatt-van-igy-nem')

      // A riasztáskódnak saját sora van a runbook táblázatában, és a sor azzal a
      // menüvel nevezi a helyet, amit a tulajdonos az admin oldalsávjában lát
      // (csoport → gyűjtemény; WCAG 2.2 SC 3.2.4). A lista az azonosítóra nem
      // keres (listSearchableFields), ezért a `product-<szám>` a kurzus admin-címén
      // át vezet a kurzushoz.
      const runbookLine = runbookRow(mail.alertCode)
      expect(runbookLine, 'a runbook táblázatában nincs sor ehhez a riasztáskódhoz').toBeDefined()
      const config = await configPromise
      const products = config.collections.find((collection) => collection.slug === 'products')
      expect(runbookLine?.replaceAll('**', '')).toContain(
        `${String(products?.admin.group)} → ${String(products?.labels.plural)}`,
      )
      expect(runbookLine).toContain(
        `${config.routes.admin}/collections/${String(products?.slug)}/<szám>`,
      )
      // A sor javító mondata (amelyik a riasztás minimumát kimondja) azt a
      // mezőt nevezi meg, amelyik a riasztást kiváltja, azzal a felirattal, amit
      // a kurzus szerkesztője mutat. A lista oszlopára utaló későbbi említés nem
      // teendő, ezért nem számít.
      const fixSentence = new RegExp(
        `[^.]*legalább ${String(alerts[0]?.context.minimumHuf)} Ft[^.]*\\.`,
      ).exec(runbookLine ?? '')?.[0]
      expect(fixSentence, 'a sor nem mondja ki, legalább mennyi legyen az ár').toBeDefined()
      for (const name of fieldsToFix) {
        const field = products?.flattenedFields.find((candidate) => candidate.name === name)
        const label =
          field !== undefined && 'label' in field && typeof field.label === 'string'
            ? field.label
            : undefined
        expect(label, `a(z) ${name} mezőnek nincs szöveges felirata`).toBeDefined()
        expect(fixSentence).toContain(`„${String(label)}”`)
      }
      // A kurzusok automatikus mentése csak piszkozatot ír (versions.drafts.autosave),
      // a pénztár viszont a fő sort olvassa (lásd a piszkozat-regresszió blokkot):
      // közzététel nélkül az átírt ár nem hat, a riasztás tovább jön (valódi
      // Payload 3.88 + Postgres mellett mérve). A sor ezért a közzététel gombját is
      // megnevezi, betűre úgy, ahogy az admin mutatja: a Payload saját fordítója a
      // config i18n-jével, ahogy az admin kérésenként (next/dist/utilities/initReq.js)
      // is hívja.
      const { t } = await initI18n({ config: config.i18n, context: 'client', language: 'hu' })
      expect(runbookLine).toContain(`„${t('version:publishChanges')}”`)
    },
  )

  it('pontosan 10 Ft-os ár még vásárolható (a Barion minimuma „10 HUF or more")', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const product = { ...publishedProduct, priceInHUF: 10 } as unknown as Product
    const { payload } = createMockPayload({
      product,
      orderDoc: {
        ...createdOrderDoc,
        totalHufSnapshot: 10,
        items: [{ product: 42, quantity: 1, titleSnapshot: 'KURZUS-ALAP', priceHufSnapshot: 10 }],
      } as unknown as Order,
    })

    const result = await startCheckout({ payload, user: mockUser, input: happyInput })
    expect(result.gatewayUrl).toBe(GATEWAY_URL)
    expect((lastBarionRequestBody().Transactions as Array<{ Total: number }>)[0]?.Total).toBe(10)
  })

  /**
   * a-checkout-16: a hook a create pillanatában újraolvassa a terméket, és AZ
   * lesz a Barion-összeg. Ha közben (akció vége, szerkesztés) az ár változott,
   * a vevő mást fizetne, mint amit a pénztárban látott.
   */
  it('a létrehozott rendelés végösszege eltér az ellenőrzött ártól → 409, a rendelés cancelled, Barion NEM hívódik', async () => {
    const row: OrderRow = { id: 101, status: 'payment_pending', orderNumber: ORDER_NUMBER }
    const { payload } = createMockPayload({
      orderRows: [row],
      orderDoc: {
        ...createdOrderDoc,
        totalHufSnapshot: 4000,
        items: [{ product: 42, quantity: 1, titleSnapshot: 'KURZUS-ALAP', priceHufSnapshot: 4000 }],
      } as unknown as Order,
    })

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(409)
    expect(error.message).toContain('Az ár közben megváltozott')
    expect(error.message).toContain(formatPriceHuf(4000))
    expect(row.status).toBe('cancelled')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  /**
   * Az ár nélküli 409 tartalmi szabályai (W1A-3, a jóváhagyott szöveg): mi
   * történt, mi lett a pénzzel, mit tegyen a vevő. Összeget nem nevez, és nem
   * ígéri, hogy az újraindítás működik: a frissített oldal mutatja, megvehető-e
   * még a kurzus.
   */
  function expectPriceFreeConflictText(message: string): void {
    expect(message).toContain('ára közben megváltozott')
    expect(message).toContain('Pénzt nem vontunk le')
    expect(message).toContain('Frissítsd az oldalt')
    expect(message).not.toContain('a mostani ár')
    expect(message).not.toMatch(/\d\s*Ft/)
    expect(message).not.toMatch(/indítsd újra|próbáld újra|újraind/i)
  }

  /**
   * W1A-3: a hook a törölt vagy kikapcsolt árat 0 Ft-ként snapshotolja
   * (order-integrity.ts, `coursePriceHuf(product) ?? 0`). Ilyen árat nem
   * nevezhetünk „mostani árnak", és az újraindítás sem működne. Az 5 Ft új
   * értékként már nem menthető (validatePriceInHUF), itt a szerződés határát
   * rögzíti: csak a Barion-minimumot elérő ár nevezhető meg.
   */
  it.each([[0], [5]])(
    'a rendelés végösszege közben %i Ft lett → 409 ár és újraindítási ígéret nélküli szöveggel, a rendelés cancelled, Barion NEM hívódik',
    async (snapshotHuf) => {
      const row: OrderRow = { id: 101, status: 'payment_pending', orderNumber: ORDER_NUMBER }
      const { payload } = createMockPayload({
        orderRows: [row],
        orderDoc: {
          ...createdOrderDoc,
          totalHufSnapshot: snapshotHuf,
          items: [
            {
              product: 42,
              quantity: 1,
              titleSnapshot: 'KURZUS-ALAP',
              priceHufSnapshot: snapshotHuf,
            },
          ],
        } as unknown as Order,
      })

      const error = await checkoutErrorFrom(
        startCheckout({ payload, user: mockUser, input: happyInput }),
      )

      expect(error.status).toBe(409)
      expect(error.message).not.toContain(formatPriceHuf(snapshotHuf))
      expect(error.message).toBe(CHECKOUT_PRICE_CHANGED_UNAVAILABLE_MESSAGE)
      expectPriceFreeConflictText(error.message)
      expect(row.status).toBe('cancelled')
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('a közben 10 Ft-ra (a Barion-minimumra) változott ár még megnevezhető', async () => {
    const row: OrderRow = { id: 101, status: 'payment_pending', orderNumber: ORDER_NUMBER }
    const { payload } = createMockPayload({
      orderRows: [row],
      orderDoc: {
        ...createdOrderDoc,
        totalHufSnapshot: 10,
        items: [{ product: 42, quantity: 1, titleSnapshot: 'KURZUS-ALAP', priceHufSnapshot: 10 }],
      } as unknown as Order,
    })

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(409)
    expect(error.message).toContain(`a mostani ár ${formatPriceHuf(10)}`)
    expect(row.status).toBe('cancelled')
  })

  it('a lezárás írása dob (0 Ft-os végösszegnél) → a hiba naplózva, a vevő mégis az ár nélküli 409-et kapja', async () => {
    const { payload } = createMockPayload({
      orderDoc: {
        ...createdOrderDoc,
        totalHufSnapshot: 0,
        items: [{ product: 42, quantity: 1, titleSnapshot: 'KURZUS-ALAP', priceHufSnapshot: 0 }],
      } as unknown as Order,
    })
    vi.mocked(payload.update).mockRejectedValueOnce(new Error('db down'))
    const { log, errors } = captureLogger()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
    )

    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PRICE_CHANGED_UNAVAILABLE_MESSAGE)
    expectPriceFreeConflictText(error.message)
    expect(errors.map((entry) => entry.message)).toContain(
      'checkout-start: az árváltozás miatti lezárás sikertelen',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('eltérő kliens-ár → 400, rendelés NEM jön létre, Barion NEM hívódik', async () => {
    const { payload, calls } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, priceHuf: 1 },
    })

    await expect(promise).rejects.toBeInstanceOf(CheckoutError)
    await expect(promise).rejects.toMatchObject({ status: 400 })
    // a-checkout-12/6: a vevő a mostani árat is megkapja, és azt is, hogy a
    // frissítés után a beírt adatokat újra meg kell adnia.
    await expect(promise).rejects.toThrowError(/ára időközben megváltozott/)
    await expect(promise).rejects.toThrowError(`a mostani ár ${formatPriceHuf(5000)}.`)
    await expect(promise).rejects.toThrowError(/beírt adatokat újra meg kell adnod/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('startCheckout — duplavásárlás-blokk', () => {
  const whereMentions = (where: unknown, needle: string): boolean =>
    JSON.stringify(where ?? {}).includes(needle)

  it('meglévő paid rendelés → 409, magyar üzenettel', async () => {
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, '"paid"')
          ? { docs: [{ id: 55, status: 'paid' }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })

    const promise = startCheckout({ payload, user: mockUser, input: happyInput })
    await expect(promise).rejects.toMatchObject({ status: 409 })
    await expect(promise).rejects.toThrowError(CHECKOUT_ALREADY_PURCHASED)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('témakurzus: a teljes program birtokosa 409-et kap, rendelés és Barion-hívás nélkül', async () => {
    // A kapu szabályait a temakurzus-db.test.ts méri valódi sorokon; ez a
    // teszt azt bizonyítja, hogy a pénztár a rendelés létrehozása előtt
    // ténylegesen meghívja.
    const programOwner = { ...mockUser, purchases: [9] } as unknown as User
    const { payload, calls } = createMockPayload({
      product: { ...publishedProduct, parentCourses: [9] } as unknown as Product,
      findOrders: (where) =>
        whereMentions(where, '"id":{"in":[9]}')
          ? { docs: [{ id: 9, sku: 'Teljes program', accessDurationDays: null }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })

    const promise = startCheckout({ payload, user: programOwner, input: happyInput })
    await expect(promise).rejects.toMatchObject({
      status: 409,
      message: checkoutIncludedInOwnedCourseMessage('Teljes program'),
    })
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aktív (nem lejárt) payment_pending → 409', async () => {
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? { docs: [{ id: 56, status: 'payment_pending' }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })

    const promise = startCheckout({ payload, user: mockUser, input: happyInput })
    await expect(promise).rejects.toMatchObject({ status: 409 })
    await expect(promise).rejects.toThrowError(/nemrég már indult egy fizetés/)
    // Ismeretlen létrehozási idő: a teljes fizetési ablakot mondjuk (a-checkout-12/1).
    await expect(promise).rejects.toThrowError(/30 perc múlva/)
    expect(calls.create).toHaveLength(0)
  })

  it('PaymentId nélküli függő sor: a 409 a HÁTRALÉVŐ perceket mondja', async () => {
    const now = new Date('2026-09-24T10:30:00.000Z')
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? {
              docs: [
                {
                  id: 57,
                  status: 'payment_pending',
                  barionPaymentId: null,
                  createdAt: '2026-09-24T10:21:14.000Z',
                },
              ],
              totalDocs: 1,
            }
          : { docs: [], totalDocs: 0 },
    })

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput, now }),
    )
    expect(error.status).toBe(409)
    // 10:21:14 + 30 perc = 10:51:14 → 10:30-kor 21 perc 14 mp, felfelé kerekítve 22.
    expect(error.message).toContain('22 perc múlva')
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('bejelentkezve, korábbi vendég payment_pending ugyanarra az e-mailre → 409, nincs második rendelés', async () => {
    const { payload, calls } = createMockPayload({
      findOrders: (where) => {
        const text = JSON.stringify(where ?? {})
        // A customer-hatókörű ellenőrzés NEM látja a vendég-rendelést
        // (customer: null). Csak az e-mail-hatókörű találja meg.
        if (text.includes('"customerEmail"') && text.includes('payment_pending')) {
          return {
            docs: [
              {
                id: 88,
                status: 'payment_pending',
                customer: null,
                customerEmail: mockUser.email,
              },
            ],
            totalDocs: 1,
          }
        }
        return { docs: [], totalDocs: 0 }
      },
    })

    const promise = startCheckout({ payload, user: mockUser, input: happyInput })
    await expect(promise).rejects.toMatchObject({ status: 409 })
    await expect(promise).rejects.toThrowError(/nemrég már indult egy fizetés/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()

    const asText = calls.find.map((where) => JSON.stringify(where ?? {})).join('\n')
    expect(asText).toContain('"customerEmail"')
    expect(asText).toContain(mockUser.email)
    expect(asText).toContain('"customer"')
  })

  const stalePendingSetup = (rowStatus: string) => {
    const snapshot = {
      id: 77,
      status: 'payment_pending',
      createdAt: new Date(Date.now() - paymentWindowToMs() - 60_000).toISOString(),
      barionPaymentId: null,
      orderNumber: 'KH-REGI',
    }
    const row: OrderRow = { id: 77, status: rowStatus, orderNumber: 'KH-REGI' }
    return {
      ...createMockPayload({
        orderRows: [row],
        findOrders: (where) =>
          whereMentions(where, 'payment_pending')
            ? { docs: [snapshot], totalDocs: 1 }
            : { docs: [], totalDocs: 0 },
      }),
      row,
    }
  }

  it('lejárt payment_pending PaymentId nélkül: helyi cancelled, új Start mehet', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls, row } = stalePendingSetup('payment_pending')

    const result = await startCheckout({ payload, user: mockUser, input: happyInput })

    expect(calls.update.some((entry) => entry.data.status === 'cancelled')).toBe(true)
    expect(row.status).toBe('cancelled')
    expect(calls.create).toHaveLength(1)
    expect(result.orderNumber).toBe(ORDER_NUMBER)
  })

  it('a lezárás FELTÉTELES: a sor csak payment_pending állapotból vált cancelled-re', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = stalePendingSetup('payment_pending')

    await startCheckout({ payload, user: mockUser, input: happyInput })

    const conditional = calls.update.find((entry) => entry.data.status === 'cancelled')
    expect(conditional).toBeDefined()
    expect(payload.findByID).toHaveBeenCalledWith({
      collection: 'orders',
      id: 77,
      depth: 0,
      overrideAccess: true,
    })
    expect(payload.update).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'orders',
        id: 77,
        data: { status: 'cancelled' },
      }),
    )
  })

  it('verseny: a sor közben PAID lett → nincs felülírás, 409 az already-paid üzenettel', async () => {
    const { payload, calls, row } = stalePendingSetup('paid')

    const promise = startCheckout({ payload, user: mockUser, input: happyInput })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_ALREADY_PURCHASED)
    expect(row.status).toBe('paid')
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('verseny: a sor közben refunded lett → új rendelés indulhat (nincs élő fizetés)', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls, row } = stalePendingSetup('refunded')

    const result = await startCheckout({ payload, user: mockUser, input: happyInput })

    expect(row.status).toBe('refunded')
    expect(calls.create).toHaveLength(1)
    expect(result.orderNumber).toBe(ORDER_NUMBER)
  })

  it('verseny: a sor közben payment_failed lett → új rendelés indulhat', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = stalePendingSetup('payment_failed')

    const result = await startCheckout({ payload, user: mockUser, input: happyInput })

    expect(calls.create).toHaveLength(1)
    expect(result.orderNumber).toBe(ORDER_NUMBER)
  })

  /**
   * A függő rendelés ár- és vevő-snapshotja, ahogy a `happyInput` és a
   * `mockUser` (5000 Ft, profil-számlázás) mellett keletkezett volna.
   */
  const matchingPendingSnapshot = {
    totalHufSnapshot: 5000,
    customerSnapshot: {
      id: 7,
      email: 'vevo@example.test',
      name: 'Minta Mari',
      billingName: 'Minta Mari',
      billingZip: '1011',
      billingCity: 'Budapest',
      billingStreet: 'Fő utca 1.',
      taxNumber: null,
    },
  }

  it('nyitott Barion-fizetés: ugyanarra a Pay-URL-re visz, második Start nincs', async () => {
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? {
              docs: [
                {
                  id: 88,
                  status: 'payment_pending',
                  createdAt: new Date().toISOString(),
                  barionPaymentId: 'pay-open',
                  orderNumber: 'KH-NYITOTT',
                  ...matchingPendingSnapshot,
                },
              ],
              totalDocs: 1,
            }
          : { docs: [], totalDocs: 0 },
    })

    const result = await startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Started' }) as never,
      barionEnvironment: 'test',
    })

    expect(result).toEqual({
      orderNumber: 'KH-NYITOTT',
      gatewayUrl: 'https://secure.test.barion.com/Pay?id=pay-open',
    })
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  const openPendingWith = (overrides: Record<string, unknown>) => {
    const row: OrderRow = { id: 90, status: 'payment_pending', orderNumber: 'KH-ELTERO' }
    return {
      ...createMockPayload({
        orderRows: [row],
        findOrders: (where) =>
          whereMentions(where, 'payment_pending')
            ? {
                docs: [
                  {
                    id: 90,
                    status: 'payment_pending',
                    createdAt: new Date().toISOString(),
                    barionPaymentId: 'pay-eltero',
                    orderNumber: 'KH-ELTERO',
                    ...matchingPendingSnapshot,
                    ...overrides,
                  },
                ],
                totalDocs: 1,
              }
            : { docs: [], totalDocs: 0 },
      }),
      row,
    }
  }

  it('nyitott fizetés MÁS árral (akció indult vagy lejárt): a régi lezárul, új fizetés indul', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls, row } = openPendingWith({ totalHufSnapshot: 3900 })

    const result = await startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Started' }) as never,
      barionEnvironment: 'test',
    })

    expect(row.status).toBe('cancelled')
    expect(calls.create).toHaveLength(1)
    expect(result.orderNumber).toBe(ORDER_NUMBER)
    expect(result.gatewayUrl).not.toContain('pay-eltero')
  })

  it('nyitott fizetés MÁS számlázási adatokkal (idegen vendégrendelés): nem folytatjuk', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls, row } = openPendingWith({
      customerSnapshot: {
        ...matchingPendingSnapshot.customerSnapshot,
        id: null,
        name: 'Idegen Ember',
        billingName: 'Idegen Ember',
        billingStreet: 'Másik utca 9.',
      },
    })

    const result = await startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Started' }) as never,
      barionEnvironment: 'test',
    })

    expect(row.status).toBe('cancelled')
    expect(calls.create).toHaveLength(1)
    expect(result.gatewayUrl).not.toContain('pay-eltero')
  })

  it('snapshot nélküli függő sor sem folytatható vakon', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls, row } = openPendingWith({ customerSnapshot: null })

    await startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Started' }) as never,
      barionEnvironment: 'test',
    })

    expect(row.status).toBe('cancelled')
    expect(calls.create).toHaveLength(1)
  })

  it('GetPaymentState hiba → 503, második Start tilos', async () => {
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? {
              docs: [
                {
                  id: 89,
                  status: 'payment_pending',
                  createdAt: new Date().toISOString(),
                  barionPaymentId: 'pay-err',
                  orderNumber: 'KH-HIBA',
                },
              ],
              totalDocs: 1,
            }
          : { docs: [], totalDocs: 0 },
    })

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => {
        throw new Error('barion timeout')
      },
    })
    await expect(promise).rejects.toMatchObject({ status: 503 })
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  const unknownPendingSetup = (createdAt: string) => {
    const row: OrderRow = { id: 78, status: 'payment_pending', orderNumber: 'KH-ISMERETLEN' }
    return {
      ...createMockPayload({
        orderRows: [row],
        findOrders: (where) =>
          whereMentions(where, 'payment_pending')
            ? {
                docs: [
                  {
                    id: 78,
                    status: 'payment_pending',
                    createdAt,
                    barionPaymentId: 'pay-ismeretlen',
                    orderNumber: 'KH-ISMERETLEN',
                  },
                ],
                totalDocs: 1,
              }
            : { docs: [], totalDocs: 0 },
      }),
      row,
    }
  }

  const paymentNotFound = () =>
    new BarionApiError({
      message: 'DUMMY payment not found',
      kind: 'http',
      endpoint: 'GET /v4/Payment/{id}/PaymentState',
      httpStatus: 404,
      providerErrors: [
        { ErrorCode: 'PaymentNotFound', Title: 'DUMMY not found', Description: 'DUMMY' },
      ],
    })

  it('a Barion kifejezetten nem ismeri a függő fizetést, az ablak lejárt: a sor cancelled, új Start mehet', async () => {
    // Cáfolható állítás: a not-found eddig „unavailable"-ként 503-at adott, és a
    // vevő erre a termékre örökre kizárta magát (pl. teszt-környezetben indított
    // fizetés az éles kulcs alatt).
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls, row } = unknownPendingSetup(
      new Date(Date.now() - paymentWindowToMs() - 60_000).toISOString(),
    )

    const result = await startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => {
        throw paymentNotFound()
      },
    })

    expect(row.status).toBe('cancelled')
    expect(calls.update.some((entry) => entry.data.status === 'cancelled')).toBe(true)
    expect(calls.create).toHaveLength(1)
    expect(result.orderNumber).toBe(ORDER_NUMBER)
  })

  /**
   * Cáfolható állítás (a-callback-5): a „nem ismerem" válasz eddig életkortól
   * függetlenül lezárta a sort, és egy frissen indított (akár élő) fizetés
   * mellé második Start indult.
   */
  it('a Barion kifejezetten nem ismeri a FRISS függő fizetést: 409 várakozás, nincs lezárás, nincs Start', async () => {
    const { payload, calls, row } = unknownPendingSetup(new Date().toISOString())

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: happyInput,
        fetchPaymentState: async () => {
          throw paymentNotFound()
        },
      }),
    )

    expect(error.status).toBe(409)
    expect(error.message).toMatch(/perc múlva/)
    expect(row.status).toBe('payment_pending')
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  /**
   * Cáfolható állítás (a-checkout-10): a puszta 404 (útvonal-eltérés, Errors
   * tömb nélkül) eddig „nincs ilyen fizetés" volt: a függő sor azonnal
   * lezárult, és egy élő fizetés mellé második Start indult. Most 503
   * fail-closed + RIASZTÁS, még a fizetési ablakon túl is.
   */
  it('puszta 404 (Barion-hibajelzés nélkül): 503, RIASZTÁS, nincs lezárás, nincs Start', async () => {
    const { payload, calls, row } = unknownPendingSetup(
      new Date(Date.now() - 3 * paymentWindowToMs()).toISOString(),
    )
    const { log, errors } = captureLogger()

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: happyInput,
        logger: log,
        fetchPaymentState: async () => {
          throw new BarionApiError({
            message: 'Barion API hiba (HTTP 404, GET /v4/Payment/…/PaymentState).',
            kind: 'http',
            endpoint: 'GET /v4/Payment/{id}/PaymentState',
            httpStatus: 404,
          })
        },
      }),
    )

    expect(error.status).toBe(503)
    // fix-404 (H0): itt az „egy perc múlva" újrapróbálás nem segít, ezért a
    // saját, őszinte szöveg jár (meddig tart, hová írhat a vevő).
    expect(error.message).toBe(CHECKOUT_PAYMENT_STATE_UNVERIFIED)
    expect(row.status).toBe('payment_pending')
    expect(calls.update.some((entry) => entry.data.status === 'cancelled')).toBe(false)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(
      errors.some((entry) => entry.message.startsWith('RIASZTÁS') && entry.message.includes('404')),
    ).toBe(true)
  })

  /**
   * fix-404 (H0): a Barion egyetlen dokumentált „ismeretlen fizetés" kódja a
   * NotExistingPaymentId. Eddig ez puszta 404-ként 503-at adott, életkortól
   * függetlenül, minden próbálkozásra: a 30 napos, a másik Barion-környezetből
   * maradt függő sor a vevőt erre a kurzusra örökre kizárta.
   */
  const notExistingPaymentId = (httpStatus: number) =>
    new BarionApiError({
      message: `Barion API hiba (HTTP ${httpStatus}): NotExistingPaymentId`,
      kind: 'http',
      endpoint: 'GET /v4/Payment/{id}/PaymentState',
      httpStatus,
      providerErrors: [
        {
          ErrorCode: 'NotExistingPaymentId',
          Title: 'DUMMY The given payment id is invalid',
          Description: 'DUMMY',
        },
      ],
    })

  const bareNotFound = () =>
    new BarionApiError({
      message: 'Barion API hiba (HTTP 404, GET /v4/Payment/…/PaymentState).',
      kind: 'http',
      endpoint: 'GET /v4/Payment/{id}/PaymentState',
      httpStatus: 404,
    })

  const thirtyDaysAgo = () => new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

  it.each([404, 400])(
    '30 napos függő sor + HTTP %i NotExistingPaymentId: a sor cancelled, új Start indul (nincs örökös 503)',
    async (httpStatus) => {
      fetchMock.mockResolvedValueOnce(barionStartSuccess())
      const { payload, calls, row } = unknownPendingSetup(thirtyDaysAgo())

      const result = await startCheckout({
        payload,
        user: mockUser,
        input: happyInput,
        fetchPaymentState: async () => {
          throw notExistingPaymentId(httpStatus)
        },
      })

      expect(row.status).toBe('cancelled')
      expect(calls.create).toHaveLength(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(result.orderNumber).toBe(ORDER_NUMBER)
    },
  )

  /**
   * fix-404 rev2 (X4): hitelesítési hiba mellett a not-found kód nem
   * bizonyíték (az order-poll ugyanezt „auth"-nak veszi és megszakít). Eddig
   * a pénztár a 401/403 + NotExistingPaymentId-re lezárta a sort és új Startot
   * indított, a 404 + AuthenticationFailed-re pedig az „egy napon belül"
   * szöveget adta: egy elutasított kulcsnál egyik sem igaz.
   */
  it.each([
    ['HTTP 401 + NotExistingPaymentId', () => notExistingPaymentId(401)],
    ['HTTP 403 + NotExistingPaymentId', () => notExistingPaymentId(403)],
    [
      'HTTP 404 + AuthenticationFailed',
      () =>
        new BarionApiError({
          message: 'Barion API hiba (HTTP 404): AuthenticationFailed',
          kind: 'http',
          endpoint: 'GET /v4/Payment/{id}/PaymentState',
          httpStatus: 404,
          providerErrors: [
            { ErrorCode: 'AuthenticationFailed', Title: 'DUMMY', Description: 'DUMMY' },
          ],
        }),
    ],
  ] as const)(
    '30 napos függő sor + %s: átmeneti 503, nincs lezárás, nincs Start',
    async (_label, failure) => {
      const { payload, calls, row } = unknownPendingSetup(thirtyDaysAgo())

      const error = await checkoutErrorFrom(
        startCheckout({
          payload,
          user: mockUser,
          input: happyInput,
          fetchPaymentState: async () => {
            throw failure()
          },
        }),
      )

      expect(error.status).toBe(503)
      expect(error.message).toBe(CHECKOUT_PAYMENT_STATE_UNAVAILABLE)
      expect(row.status).toBe('payment_pending')
      expect(calls.update.some((entry) => entry.data.status === 'cancelled')).toBe(false)
      expect(calls.create).toHaveLength(0)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('FRISS függő sor + 404 NotExistingPaymentId: 409 várakozás, nincs lezárás, nincs Start', async () => {
    const { payload, calls, row } = unknownPendingSetup(new Date().toISOString())

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: happyInput,
        fetchPaymentState: async () => {
          throw notExistingPaymentId(404)
        },
      }),
    )

    expect(error.status).toBe(409)
    expect(error.message).toMatch(/perc múlva indíthatsz/)
    expect(row.status).toBe('payment_pending')
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('puszta 404: a vevői szöveg nem ígér „egy perc múlva" megoldást, és megadja a kapcsolati címet', async () => {
    const { payload } = unknownPendingSetup(thirtyDaysAgo())

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: happyInput,
        fetchPaymentState: async () => {
          throw bareNotFound()
        },
      }),
    )

    expect(error.status).toBe(503)
    expect(error.message).not.toContain('egy perc múlva')
    expect(error.message).toContain('legfeljebb egy nap')
    expect(error.message).toContain('info@kineticare.hu')
  })

  it('átmeneti GetState-hiba (timeout): a régi szöveg marad, ott az egy perc múlva újrapróbálás értelmes', async () => {
    const { payload } = unknownPendingSetup(thirtyDaysAgo())

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: happyInput,
        fetchPaymentState: async () => {
          throw new BarionApiError({ message: 'timeout', kind: 'timeout', endpoint: 'GET x' })
        },
      }),
    )

    expect(error.status).toBe(503)
    expect(error.message).toBe(CHECKOUT_PAYMENT_STATE_UNAVAILABLE)
  })

  it('puszta 404: a RIASZTÁS rendelésenként fojtott, az ismétlés warn-sor marad', async () => {
    const { payload } = unknownPendingSetup(thirtyDaysAgo())
    const { log, errors, warns } = captureLogger()

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const error = await checkoutErrorFrom(
        startCheckout({
          payload,
          user: mockUser,
          input: happyInput,
          logger: log,
          fetchPaymentState: async () => {
            throw bareNotFound()
          },
        }),
      )
      expect(error.status).toBe(503)
    }

    const alerts = errors.filter((entry) => entry.message.startsWith('RIASZTÁS'))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.context).toMatchObject({ orderId: 78, httpStatus: 404 })
    const repeats = warns.filter((entry) => entry.message.includes('fojtva'))
    expect(repeats).toHaveLength(2)
    expect(repeats[0]?.context).toMatchObject({ orderId: 78 })
  })

  it('Succeeded függő rendelés: paid-átmenet, új Start 409', async () => {
    const pendingOrder = {
      id: 90,
      status: 'payment_pending',
      createdAt: new Date().toISOString(),
      barionPaymentId: 'pay-ok',
      orderNumber: 'KH-SIKER',
    }
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? { docs: [pendingOrder], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })
    const onOrderPaid = vi.fn()

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Succeeded' }) as never,
      applyBarionStateTransition: async () => ({
        action: 'paid',
        transitionedToPaid: true,
        customer: {
          userId: 7,
          created: false,
          alreadyLinked: false,
          passwordSetupPending: true,
          email: 'vevo@example.test',
          name: 'Minta Mari',
        },
      }),
      onOrderPaid,
      barionEnvironment: 'test',
    })
    await expect(promise).rejects.toMatchObject({ status: 409 })
    expect(onOrderPaid).toHaveBeenCalledTimes(1)
    expect(onOrderPaid).toHaveBeenCalledWith(
      expect.objectContaining({
        account: expect.objectContaining({
          passwordSetupPending: true,
          email: 'vevo@example.test',
        }),
      }),
    )
    expect(calls.create).toHaveLength(0)
  })

  it('RF-4: Succeeded + paid-reject + recover failed → 409, source checkout-start', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const pendingOrder = {
      id: 91,
      status: 'payment_pending',
      createdAt: new Date().toISOString(),
      barionPaymentId: 'pay-reject',
      orderNumber: 'KH-REJECT',
    }
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? { docs: [pendingOrder], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })
    const recoverRejectedPaid = vi.fn(async (input: { source?: string }) => {
      expect(input.source).toBe('checkout-start')
      return { action: 'failed' as const, detail: 'barion-refund-error' }
    })

    const promise = startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Succeeded' }) as never,
      applyBarionStateTransition: async () => ({
        action: 'rejected',
        reason: 'duplicate-paid-order',
      }),
      recoverRejectedPaid,
      barionEnvironment: 'test',
    })
    await expect(promise).rejects.toMatchObject({ status: 409 })
    expect(recoverRejectedPaid).toHaveBeenCalledTimes(1)
    expect(calls.create).toHaveLength(0)
    expect(logSpy.mock.calls.map((call) => call.join(' ')).join('\n')).toContain('RIASZT')
    logSpy.mockRestore()
  })

  /**
   * P1 — a sikeres auto-refund UTÁN a „már megvásároltad" hazugság: a vevő
   * total-mismatch vagy privilegizált-kötés miatt NEM kapta meg a kurzust, a
   * pénze visszament. A 409 marad, de a szövegnek a visszatérítésről és a
   * következő lépésről kell szólnia. duplicate-paid-order esetén viszont VAN
   * élő hozzáférés, ott az already-paid üzenet igaz és marad.
   */
  function paidRejectRecoverySetup(
    reason: string,
    recovery: PaidRejectRecoveryResult = { action: 'refunded' },
  ) {
    const pendingOrder = {
      id: 92,
      status: 'payment_pending',
      createdAt: new Date().toISOString(),
      barionPaymentId: 'pay-refund',
      orderNumber: 'KH-REFUND',
    }
    const { payload, calls } = createMockPayload({
      findOrders: (where) =>
        whereMentions(where, 'payment_pending')
          ? { docs: [pendingOrder], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })
    const promise = startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      fetchPaymentState: async () => ({ Status: 'Succeeded' }) as never,
      applyBarionStateTransition: async () => ({ action: 'rejected', reason }),
      recoverRejectedPaid: vi.fn(async () => recovery),
      barionEnvironment: 'test',
    })
    return { promise, calls }
  }

  it('total-mismatch reject + sikeres refund → 409, PONTOSAN a retry-üzenettel', async () => {
    const { promise } = paidRejectRecoverySetup('total-mismatch')
    // A b1 mutációs próba igazolta: a laza (toContain) assert a felcserélt
    // üzeneteket is átengedte — ezért az ok→üzenet párosítás pontos egyezéssel
    // van leszögezve.
    await expect(promise).rejects.toMatchObject({ status: 409, message: CHECKOUT_REFUNDED_RETRY })
    expect(CHECKOUT_REFUNDED_RETRY).not.toBe(CHECKOUT_ALREADY_PURCHASED)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('guest-bind-privileged reject + sikeres refund → 409, PONTOSAN a belépős üzenettel', async () => {
    const { promise } = paidRejectRecoverySetup('guest-bind-privileged-account')
    await expect(promise).rejects.toMatchObject({
      status: 409,
      message: CHECKOUT_REFUNDED_PRIVILEGED,
    })
    expect(CHECKOUT_REFUNDED_PRIVILEGED).not.toBe(CHECKOUT_ALREADY_PURCHASED)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('duplicate-paid reject + sikeres refund → marad az already-paid 409 (van hozzáférés)', async () => {
    const { promise } = paidRejectRecoverySetup('duplicate-paid-order')
    await expect(promise).rejects.toMatchObject({
      status: 409,
      message: CHECKOUT_ALREADY_PURCHASED,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('total-mismatch + SIKERTELEN refund → 409 a felülvizsgálat-üzenettel (nem „már megvetted")', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { promise, calls } = paidRejectRecoverySetup('total-mismatch', {
      action: 'failed',
      detail: 'barion-refund-error',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
    expect(error.message).not.toBe(CHECKOUT_ALREADY_PURCHASED)
    expect(error.message).not.toBe(CHECKOUT_REFUNDED_RETRY)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(logSpy.mock.calls.map((call) => call.join(' ')).join('\n')).toContain('RIASZT')
    logSpy.mockRestore()
  })

  it('total-mismatch + skip (nincs visszatéríthető tranzakció) → 409 a felülvizsgálat-üzenettel', async () => {
    const { promise } = paidRejectRecoverySetup('total-mismatch', {
      action: 'skipped',
      detail: 'no-refundable-transaction',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('total-mismatch + régi skip jelzés → 409 ellenőrzés, nincs igazolatlan refundígéret', async () => {
    const { promise } = paidRejectRecoverySetup('total-mismatch', {
      action: 'skipped',
      detail: 'already-refunded',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('privilegizált kötés + régi skip jelzés → 409 ellenőrzés szükséges', async () => {
    const { promise } = paidRejectRecoverySetup('guest-bind-privileged-account', {
      action: 'skipped',
      detail: 'already-refunded',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
  })

  it('total-mismatch + régi helyi nyom skip → ellenőrzés szükséges', async () => {
    const { promise } = paidRejectRecoverySetup('total-mismatch', {
      action: 'skipped',
      detail: 'already-recorded',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['failed', CHECKOUT_PAID_UNDER_REVIEW],
    ['skipped', CHECKOUT_PAID_UNDER_REVIEW],
    ['refunded', CHECKOUT_REFUNDED_RETRY],
  ] as const)(
    'aktív refund reconciliation %s eredménye nem állíthat már megvett hozzáférést',
    async (action, message) => {
      const { promise, calls } = paidRejectRecoverySetup('refund-pending-reconciliation', {
        action,
        detail: 'refund-pending-reconciliation',
      })
      await expect(promise).rejects.toMatchObject({ status: 409, message })
      expect(message).not.toBe(CHECKOUT_ALREADY_PURCHASED)
      expect(calls.create).toHaveLength(0)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('refund-recorded reject (rögzített refund-nyomú függő rendelés) → felülvizsgálat-üzenet', async () => {
    const { promise } = paidRejectRecoverySetup('refund-recorded', {
      action: 'skipped',
      detail: 'reason-not-refundable',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
    expect(error.message).not.toBe(CHECKOUT_ALREADY_PURCHASED)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('privilegizált kötés + részleges Barion-refund skip → 409 a felülvizsgálat-üzenettel', async () => {
    const { promise } = paidRejectRecoverySetup('guest-bind-privileged-account', {
      action: 'skipped',
      detail: 'barion-partially-refunded',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAID_UNDER_REVIEW)
    expect(error.message).not.toBe(CHECKOUT_REFUNDED_PRIVILEGED)
  })

  it('duplicate-paid + SIKERTELEN refund → az already-paid üzenet marad (van élő hozzáférés)', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { promise } = paidRejectRecoverySetup('duplicate-paid-order', {
      action: 'failed',
      detail: 'barion-refund-error',
    })

    const error = await checkoutErrorFrom(promise)
    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_ALREADY_PURCHASED)
    expect(error.message).not.toBe(CHECKOUT_PAID_UNDER_REVIEW)
    logSpy.mockRestore()
  })

  it('lejárt időkorlátos hozzáférés: bejelentkezve újravásárolható', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload({
      product: { ...publishedProduct, accessDurationDays: 365 } as Product,
      findOrders: (where) =>
        whereMentions(where, '"paid"')
          ? { docs: [{ id: 55, status: 'paid' }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })

    const result = await startCheckout({
      payload,
      user: mockUser,
      input: happyInput,
      resolveSingleCourseAccess: async () => ({
        hasAccess: false,
        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
        reason: 'expired',
      }),
    })

    expect(calls.create).toHaveLength(1)
    expect(result.orderNumber).toBe(ORDER_NUMBER)
  })

  it('korlátlan SKU tulajdonlás (purchases): 409, hasAccess fail-open nem számít', async () => {
    const owner = { ...mockUser, purchases: [42] } as unknown as User
    const { payload, calls } = createMockPayload()

    const promise = startCheckout({
      payload,
      user: owner,
      input: happyInput,
      resolveSingleCourseAccess: async () => ({
        hasAccess: true,
        expiresAt: null,
        reason: 'unlimited',
      }),
    })
    await expect(promise).rejects.toMatchObject({ status: 409 })
    expect(calls.create).toHaveLength(0)
  })
})

describe('startCheckout — termék- és inputellenőrzés', () => {
  it('archived termék → 400, magyar üzenettel', async () => {
    const { payload, calls } = createMockPayload({
      product: { ...publishedProduct, status: 'archived' } as Product,
    })
    const promise = startCheckout({ payload, user: mockUser, input: happyInput })
    await expect(promise).rejects.toMatchObject({ status: 400 })
    // a-checkout-12/5: az „(archivált)" belső szakszó volt; a pénztár
    // archivált kurzusnál ugyanezt a mondatot mutatja.
    await expect(promise).rejects.toThrowError('Ez a kurzus jelenleg nem vásárolható meg.')
    await expect(promise).rejects.not.toThrowError(/archivált/)
    expect(calls.create).toHaveLength(0)
  })

  it('draft termék → 400', async () => {
    const { payload } = createMockPayload({
      product: { ...publishedProduct, status: 'draft' } as Product,
    })
    const promise = startCheckout({ payload, user: mockUser, input: happyInput })
    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/jelenleg nem megvásárolható/)
  })

  /**
   * ÁR-KAPU (latens hiba, gomb-inventár mérés): a `priceInHUFEnabled: true` +
   * `priceInHUF: 0` páros korábban ÁTMENT a kapun, és VALÓDI Barion-fizetés
   * indult volna 0 Ft-ról — a Barion vagy hibázik (a vevő 502-t kap), vagy
   * létrejön egy 0 forintos rendelés és számla, amit kézzel kell takarítani.
   *
   * Az ingyenességet az ár-pipa `false` értéke fejezi ki (külön, Barion nélküli
   * út), NEM a 0 Ft — ezért a nulla és minden nem pozitív érték ugyanazon az
   * ágon bukik, mint a hiányzó ár.
   *
   * A fetch-mock itt HANGOSAN DOB: ha a kapu mégis átengedné, nem csendes
   * mellékhatás lesz belőle, hanem néven nevezett tesztbukás (és valódi
   * hálózati hívás így sem indulhat — CLAUDE.md 15. tanulság).
   */
  it.each([
    ['0 Ft', 0],
    ['negatív ár', -1],
    ['NaN ár (typeof number, de értelmezhetetlen)', Number.NaN],
  ])(
    'érvénytelen ár (%s) → 400, rendelés NEM jön létre, Barion NEM hívódik',
    async (_label, price) => {
      fetchMock.mockImplementation(() => {
        throw new Error('TESZT: érvénytelen árú terméknél NEM indulhat Barion-hívás')
      })
      const { payload, calls } = createMockPayload({
        product: { ...publishedProduct, priceInHUFEnabled: true, priceInHUF: price } as Product,
      })

      const promise = startCheckout({ payload, user: mockUser, input: happyInput })

      await expect(promise).rejects.toBeInstanceOf(CheckoutError)
      await expect(promise).rejects.toMatchObject({ status: 400 })
      await expect(promise).rejects.toThrowError(/nem tartozik érvényes ár/)
      expect(calls.create).toHaveLength(0)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('hiányzó ár (priceInHUF: null) → változatlanul 400, ugyanazzal az üzenettel', async () => {
    const { payload, calls } = createMockPayload({
      product: { ...publishedProduct, priceInHUFEnabled: true, priceInHUF: null } as Product,
    })

    const promise = startCheckout({ payload, user: mockUser, input: happyInput })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/nem tartozik érvényes ár/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('kikapcsolt ár-pipa (ingyenes kurzus) → 400: a fizetős úton nem indul Barion-hívás', async () => {
    const { payload, calls } = createMockPayload({
      product: { ...publishedProduct, priceInHUFEnabled: false, priceInHUF: 5000 } as Product,
    })

    const promise = startCheckout({ payload, user: mockUser, input: happyInput })

    await expect(promise).rejects.toMatchObject({ status: 400 })
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('nem létező termék → 404', async () => {
    const { payload } = createMockPayload({ product: null })
    const promise = startCheckout({ payload, user: mockUser, input: happyInput })
    await expect(promise).rejects.toMatchObject({ status: 404 })
    await expect(promise).rejects.toThrowError(/nem található/)
  })

  it('hiányzó waiver → 400 (a mező rögzítése kötelező)', async () => {
    const { payload, calls } = createMockPayload()
    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { productId: 42, consentWithdrawalWaiver: false, consentTerms: true },
    })
    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/elállási jog/)
    // a-checkout-12/4: API-mezőnév nem kerülhet a vevő elé.
    await expect(promise).rejects.not.toThrowError(/consent/)
    expect(calls.create).toHaveLength(0)
  })

  it('hiányzó ÁSZF-elfogadás → 400, ugyanazzal a mondattal, mint a pénztár kliensoldali hibája', async () => {
    const { payload, calls } = createMockPayload()
    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: mockUser,
        input: { ...happyInput, consentTerms: false },
      }),
    )
    expect(error.status).toBe(400)
    expect(error.message).toBe(CHECKOUT_TERMS_ERROR)
    expect(error.message).not.toMatch(/consent/)
    expect(calls.create).toHaveLength(0)
  })

  it('érvénytelen productId → 400', async () => {
    const { payload } = createMockPayload()
    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { productId: 'abc', consentWithdrawalWaiver: true, consentTerms: true },
    })
    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/kurzus azonosítója/)
  })

  it('quantity 2 → 400: digitális kurzusból csak 1 példány vásárolható', async () => {
    const { payload, calls } = createMockPayload()
    const promise = startCheckout({
      payload,
      user: mockUser,
      input: { ...happyInput, quantity: 2 },
    })
    await expect(promise).rejects.toBeInstanceOf(CheckoutError)
    await expect(promise).rejects.toMatchObject({ status: 400 })
    await expect(promise).rejects.toThrowError(/egy példány/)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('startCheckout — piszkozat-regresszió (átadás-doksi 3. szakasz 3. sor)', () => {
  it('a terméket a PUBLIKÁLT sorral olvassa: a products findByID draft: true NÉLKÜL hívódik', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload()

    await startCheckout({ payload, user: mockUser, input: happyInput })

    const productLookup = calls.findByID.find((args) => args.collection === 'products')
    expect(productLookup).toBeDefined()
    // A piszkozat-verzió (autosave) sosem lehet a vásárolhatóság forrása:
    // a draft kulcs vagy hiányzik az argsból, vagy kifejezetten false.
    expect(productLookup!.draft ?? false).toBe(false)
    // A belső olvasás továbbra is access-felülírással fut.
    expect(productLookup!.overrideAccess).toBe(true)
  })
})

describe('startCheckout — Barion-hibaág', () => {
  const jsonResponse = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  /**
   * Állapottartó rendelés-tár: a függő-rendelés keresés a tárolt sorok
   * MOSTANI státuszát látja, így a második kérés azt kapja, amit az első
   * hagyott maga után (mint az éles adatbázisban).
   */
  const statefulSetup = (
    options: Pick<MockPayloadOptions, 'failStatusWrite' | 'persistBarionIdsFails'> = {},
  ) => {
    // A sor a create-tel születik (előtte nincs függő rendelés).
    const row: OrderRow = { id: 101, status: 'nincs-meg', orderNumber: ORDER_NUMBER }
    const mock = createMockPayload({
      ...options,
      orderRows: [row],
      findOrders: (where) =>
        JSON.stringify(where ?? {}).includes('payment_pending') && row.status === 'payment_pending'
          ? { docs: [{ ...row }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })
    const payloadWithCreate = mock.payload as unknown as {
      create: (args: { data: Record<string, unknown> }) => Promise<unknown>
    }
    const originalCreate = payloadWithCreate.create
    payloadWithCreate.create = async (args) => {
      Object.assign(row, {
        status: 'payment_pending',
        createdAt: new Date().toISOString(),
        barionPaymentId: null,
      })
      return originalCreate(args)
    }
    return { ...mock, row }
  }

  /**
   * Cáfolható állítás (a-checkout-2, élesben 2026-09-24 10:21:14Z, KH-2026-000003):
   * a 401 AuthenticationFailed után a rendelés payment_pending maradt, és a
   * vevő újrapróbálkozása 30 percig hamis „folyamatban van egy fizetés" 409-et
   * kapott, pedig Barion-fizetés nem jött létre.
   */
  it('401 AuthenticationFailed: a rendelés payment_failed, 502, RIASZTÁS, és az újrapróbálás azonnal mehet', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, {
        Errors: [
          {
            ErrorCode: 'AuthenticationFailed',
            Title: 'User authentication failed.',
            Description: 'x',
          },
        ],
      }),
    )
    const { payload, calls, row } = statefulSetup()
    const { log, errors } = captureLogger()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
    )

    expect(error.status).toBe(502)
    expect(error.message).toBe(CHECKOUT_START_REJECTED)
    expect(row.status).toBe('payment_failed')
    const alert = errors.find((entry) => entry.message.startsWith('RIASZTÁS'))
    expect(alert?.context).toMatchObject({
      orderId: 101,
      httpStatus: 401,
      providerErrorCodes: ['AuthenticationFailed'],
    })
    expect(String(alert?.context.operatorHint)).toContain('POSKey')

    // Az újrapróbálás (javított kulccsal) nem ütközik a 30 perces várakoztatásba.
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const retry = await startCheckout({ payload, user: mockUser, input: happyInput })
    expect(retry).toEqual({ orderNumber: ORDER_NUMBER, gatewayUrl: GATEWAY_URL })
    expect(calls.create).toHaveLength(2)
  })

  /**
   * fix-404 (ismert review-tétel): a Start-elutasítás konfigurációs hiba, ami
   * minden vevőt érint; egy rossz POSKey mellett minden próbálkozás új
   * RIASZTÁS-sort írt. Most hibakódonként fojtott, az ismétlés warn-sor.
   */
  it('elutasított Start: a RIASZTÁS hibakódonként fojtott, új kód újra riaszt', async () => {
    const { log, errors, warns } = captureLogger()
    const rejectOnce = (errorCode: string): void => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(401, { Errors: [{ ErrorCode: errorCode, Title: 'x', Description: 'x' }] }),
      )
    }

    for (const errorCode of ['AuthenticationFailed', 'AuthenticationFailed', 'ShopIsClosed']) {
      rejectOnce(errorCode)
      const { payload, row } = statefulSetup()
      const error = await checkoutErrorFrom(
        startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
      )
      expect(error.status).toBe(502)
      expect(error.message).toBe(CHECKOUT_START_REJECTED)
      expect(row.status).toBe('payment_failed')
    }

    const alerts = errors.filter((entry) => entry.message.startsWith('RIASZTÁS'))
    expect(alerts.map((entry) => entry.context.providerErrorCodes)).toEqual([
      ['AuthenticationFailed'],
      ['ShopIsClosed'],
    ])
    const repeats = warns.filter((entry) => entry.message.includes('fojtva'))
    expect(repeats).toHaveLength(1)
    expect(repeats[0]?.context).toMatchObject({
      orderId: 101,
      providerErrorCodes: ['AuthenticationFailed'],
    })
  })

  /**
   * fix-404 rev1: az elutasított Start „az eladás áll" állapot. Az
   * alapértelmezett 6 órás fojtás mellett egy megoldott, majd pár órán belül
   * visszatérő ugyanilyen hiba csak warn-sort kapott; a fojtás ezért egy óra.
   */
  it('elutasított Start: ugyanaz a hibakód egy óra után újra riaszt', async () => {
    const { log, errors } = captureLogger()
    const t0 = Date.parse('2026-09-24T10:00:00Z')

    for (const offsetMinutes of [0, 59, 61]) {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(401, {
          Errors: [{ ErrorCode: 'AuthenticationFailed', Title: 'x', Description: 'x' }],
        }),
      )
      const { payload } = statefulSetup()
      await checkoutErrorFrom(
        startCheckout({
          payload,
          user: mockUser,
          input: happyInput,
          logger: log,
          now: new Date(t0 + offsetMinutes * 60_000),
        }),
      )
    }

    const alerts = errors.filter((entry) => entry.message.startsWith('RIASZTÁS'))
    expect(alerts).toHaveLength(2)
  })

  it.each([
    [
      'HTTP 400 ModelValidationError',
      400,
      [{ ErrorCode: 'ModelValidationError', Title: 'x', Description: 'x' }],
    ],
    ['HTTP 403', 403, [{ ErrorCode: 'Forbidden', Title: 'x', Description: 'x' }]],
    ['HTTP 422 InvalidUser', 422, [{ ErrorCode: 'InvalidUser', Title: 'x', Description: 'x' }]],
    [
      'HTTP 200 + Errors (UserCantReceiveEMoney)',
      200,
      [{ ErrorCode: 'UserCantReceiveEMoney', Title: 'x', Description: 'x' }],
    ],
  ])('%s → végleges elutasítás: payment_failed, 502', async (_label, status, providerErrors) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(status, { Errors: providerErrors }))
    const { payload, row } = statefulSetup()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(502)
    expect(error.message).toBe(CHECKOUT_START_REJECTED)
    expect(row.status).toBe('payment_failed')
  })

  /**
   * Bizonytalan kimenet: a Barion létrehozhatta a fizetést. A fail-closed
   * várakozás marad, de a vevő megtudja, hány percig (a-checkout-2).
   */
  it.each([
    ['HTTP 503 Errors nélkül', () => jsonResponse(503, { Errors: [] })],
    ['HTTP 400 Errors nélkül (közbülső réteg)', () => jsonResponse(400, {})],
    ['értelmezhetetlen válasz', () => new Response('<html>502</html>', { status: 502 })],
  ])('%s → payment_pending marad, 502 a várakozási idővel', async (_label, response) => {
    fetchMock.mockResolvedValueOnce(response())
    const { payload, row } = statefulSetup()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(502)
    expect(error.message).toContain('pénzt nem vontunk le')
    expect(error.message).toContain('30 perc múlva')
    expect(row.status).toBe('payment_pending')

    // A második próbálkozás a fizetési ablakon belül 409, Start nélkül.
    fetchMock.mockClear()
    const second = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )
    expect(second.status).toBe(409)
    expect(second.message).toMatch(/perc múlva indíthatsz/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('timeout → payment_pending marad, 502 a várakozási idővel', async () => {
    fetchMock.mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    )
    const { payload, row } = statefulSetup()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(502)
    expect(error.message).toContain('30 perc múlva')
    expect(row.status).toBe('payment_pending')
  })

  it('bizonytalan kimenet (timeout) → RIASZTÁS az elsőnél, a további azonos hiba óránként fojtva (a-riasztas-3)', async () => {
    fetchMock.mockImplementation(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    const { log, errors } = captureLogger()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { payload } = statefulSetup()
      const error = await checkoutErrorFrom(
        startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
      )
      expect(error.status).toBe(502)
    }

    const alerts = errors.filter((entry) => entry.message.startsWith('RIASZTÁS:'))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.message).toContain('bizonytalan')
    expect(alerts[0]?.context).toMatchObject({ orderNumber: ORDER_NUMBER })
  })

  it('elutasított Start, de a payment_failed írása elbukik → a vevő a várakozási időt kapja', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, {
        Errors: [{ ErrorCode: 'AuthenticationFailed', Title: 'x', Description: 'x' }],
      }),
    )
    const { payload, row } = statefulSetup({ failStatusWrite: 'payment_failed' })

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(502)
    expect(error.message).toContain('nem fogadta el')
    expect(error.message).toContain('30 perc múlva')
    expect(row.status).toBe('payment_pending')
  })

  /**
   * a-callback-9 (fail-closed): ha a PaymentId nem kerül a rendelésre, a
   * fizetés csak a callbackből volna párosítható, és egy elveszett callback
   * után az order-poll 24 óra múlva GetState nélkül lezárná a kifizetett
   * rendelést. Ezért a fizetési oldal NEM mehet ki. Korábban a gatewayUrl
   * visszament (a régi teszt ezt állította), és csak egy error-sor jelezte.
   */
  it('Barion Start siker + persist-hiba: 503, NINCS gateway URL, RIASZTÁS, a rendelés payment_failed, az újrapróbálás nem vár', async () => {
    fetchMock.mockImplementation(async () => barionStartSuccess())
    const { payload, row } = statefulSetup({ persistBarionIdsFails: true })
    const { log, errors } = captureLogger()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
    )

    expect(error.status).toBe(503)
    expect(error.message).toBe(CHECKOUT_PAYMENT_NOT_SAVED_RETRY)
    expect(error.message).not.toContain('Pay?id=')
    expect(row.status).toBe('payment_failed')
    const alert = errors.find((entry) => entry.message.startsWith('RIASZTÁS:'))
    expect(alert?.message).toContain('azonosítóját nem tudtuk a rendelésre menteni')
    expect(alert?.context).toMatchObject({ orderNumber: ORDER_NUMBER, markedFailed: true })

    // A vevő új próbálkozását nem fogja meg a „már indult egy fizetés"
    // várakoztatás: a Start újra lefut.
    const retry = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
    )
    expect(retry.status).toBe(503)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('persist-hiba, és a payment_failed írása is elbukik: 503 a várakozási idővel, gateway URL nélkül', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, row } = statefulSetup({
      persistBarionIdsFails: true,
      failStatusWrite: 'payment_failed',
    })

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: mockUser, input: happyInput }),
    )

    expect(error.status).toBe(503)
    expect(error.message).toContain('nem tudtuk rögzíteni a fizetést')
    expect(error.message).toContain('30 perc múlva')
    expect(row.status).toBe('payment_pending')
  })
})

/**
 * a-checkout-8 / r-barion-12: a Barion a saját boltban fizetést nem enged
 * (Troubleshooting: „You cannot pay in your own shop."). A tulajdonosi
 * próbavásárlás a kedvezményezett címével eddig rendelést hozott létre, és a
 * Barion-oldalon hasalt el.
 */
describe('startCheckout — a vevő címe nem lehet a Barion-kedvezményezetté', () => {
  it('vendég a kedvezményezett címével (kis-nagybetű mindegy) → 400, rendelés és Start NÉLKÜL', async () => {
    const { payload, calls } = createMockPayload({ authUser: null })

    const error = await checkoutErrorFrom(
      startCheckout({
        payload,
        user: null,
        input: { ...happyInput, guest: { email: 'Payee@Example.TEST', name: 'Bolt Tulajdonos' } },
      }),
    )

    expect(error.status).toBe(400)
    expect(error.message).toBe(CHECKOUT_PAYEE_EMAIL_GUEST)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('bejelentkezett fiók a kedvezményezett címével → 409 a kijelentkezés útjával', async () => {
    const owner = { ...mockUser, email: 'PAYEE@example.test' } as User
    const { payload, calls } = createMockPayload()

    const error = await checkoutErrorFrom(
      startCheckout({ payload, user: owner, input: happyInput }),
    )

    expect(error.status).toBe(409)
    expect(error.message).toBe(CHECKOUT_PAYEE_EMAIL_ACCOUNT)
    expect(calls.create).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('más cím → a fizetés normálisan indul (az őr nem túl tág)', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload } = createMockPayload({ authUser: null })

    const result = await startCheckout({
      payload,
      user: null,
      input: { ...happyInput, guest: { email: 'payee.baratja@example.test', name: 'Vendég Vevő' } },
    })

    expect(result.orderNumber).toBe(ORDER_NUMBER)
  })
})

/**
 * a-checkout-12/3: a hibás Barion-konfiguráció eddig a „fizetés állapotát
 * nem tudtuk ellenőrizni" 503-at adta minden vevőnek, és csak warn-ként
 * látszott. Most saját üzenet, RIASZTÁS, és rendelés sem jön létre.
 */
describe('startCheckout — hibás Barion-konfiguráció', () => {
  it('hiányzó BARION_API_URL → 503 saját üzenettel, RIASZTÁS, rendelés és Start NÉLKÜL', async () => {
    const saved = process.env.BARION_API_URL
    delete process.env.BARION_API_URL
    try {
      const { payload, calls } = createMockPayload()
      const { log, errors } = captureLogger()

      const error = await checkoutErrorFrom(
        startCheckout({ payload, user: mockUser, input: happyInput, logger: log }),
      )

      expect(error.status).toBe(503)
      expect(error.message).toBe(CHECKOUT_PAYMENT_CONFIG_UNAVAILABLE)
      expect(error.message).not.toBe(CHECKOUT_PAYMENT_STATE_UNAVAILABLE)
      expect(calls.create).toHaveLength(0)
      expect(fetchMock).not.toHaveBeenCalled()
      const alert = errors.find((entry) => entry.message.startsWith('RIASZTÁS'))
      expect(String(alert?.context.error)).toContain('BARION_API_URL')
      // A naplóba kulcs nem kerülhet.
      expect(JSON.stringify(errors)).not.toContain(DUMMY_POS_KEY)
    } finally {
      process.env.BARION_API_URL = saved
    }
  })
})

describe('POST /api/checkout/start route-handler', () => {
  const makeRequest = (body: unknown, ip = '203.0.113.20'): NextRequest =>
    new NextRequest('https://shop.example.test/api/checkout/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })

  /**
   * A handler A2 óta IP-alapú kérés-korlátozón megy át. Minden teszt SAJÁT,
   * üres számlálót kap, hogy a tesztek se egymást, se a közös (folyamaton
   * belüli) számlálót ne befolyásolják.
   */
  const makeHandler = (getPayload: () => Promise<Payload>) =>
    createCheckoutStartHandler({
      getPayload,
      rateLimit: { limiter: new SlidingWindowRateLimiter() },
    })

  it('bejelentkezés nélkül, vendég-adat NÉLKÜL → 400, magyar üzenettel (a 401 megszűnt)', async () => {
    // VENDÉG-VÁSÁRLÁS: a végpont már nem követel munkamenetet — de az
    // azonosító adatok (e-mail + név) hiánya bemeneti hiba (400), nem
    // jogosultsági (401). A fizetés semmiképp nem indul el.
    const { payload } = createMockPayload({ authUser: null })
    const POST = makeHandler(async () => payload)

    const response = await POST(makeRequest(happyInput))

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: string }
    expect(body.error).toContain('add meg az e-mail-címed és a neved')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('bejelentkezés nélkül, TELJES vendég-adattal → 200 (a rendelés fiók nélkül, e-maillel jön létre)', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload({ authUser: null })
    const POST = makeHandler(async () => payload)

    const response = await POST(
      makeRequest({
        ...happyInput,
        guest: { email: 'Vendeg.Vevo@Example.TEST', name: 'Vendég Vevő' },
      }),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ orderNumber: ORDER_NUMBER, gatewayUrl: GATEWAY_URL })
    const created = calls.create[0] as Record<string, unknown>
    // Fiók MÉG nincs — a kapocs kizárólag a (kisbetűsített) e-mail-cím.
    expect(created.customer).toBeUndefined()
    expect(created.customerEmail).toBe('vendeg.vevo@example.test')
  })

  it('bejelentkezett vevő → 200 { orderNumber, gatewayUrl }', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload } = createMockPayload()
    const POST = makeHandler(async () => payload)

    const response = await POST(makeRequest(happyInput))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ orderNumber: ORDER_NUMBER, gatewayUrl: GATEWAY_URL })
  })

  it('üzleti hiba (pl. duplavásárlás) → a CheckoutError státusza és magyar üzenete', async () => {
    const { payload } = createMockPayload({
      findOrders: (where) =>
        JSON.stringify(where ?? {}).includes('"paid"')
          ? { docs: [{ id: 55 }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 },
    })
    const POST = makeHandler(async () => payload)

    const response = await POST(makeRequest(happyInput))

    expect(response.status).toBe(409)
    const body = (await response.json()) as { error: string }
    expect(body.error).toBe(CHECKOUT_ALREADY_PURCHASED)
  })

  it('a KLIENS MEGKERÜLHETŐ: hiányos számlázási adattal küldött kérés → 400, magyar üzenettel', async () => {
    const { payload } = createMockPayload()
    const POST = makeHandler(async () => payload)

    const response = await POST(
      makeRequest({ ...happyInput, billing: { ...CHECKOUT_BILLING, street: '' } }),
    )

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: string }
    expect(body.error).toContain('Add meg az utcát és a házszámot.')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('teljes számlázási adattal → 200, és a snapshotba a KÉRÉSBEN küldött adat kerül', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload, calls } = createMockPayload()
    const POST = makeHandler(async () => payload)

    const response = await POST(makeRequest({ ...happyInput, billing: CHECKOUT_BILLING }))

    expect(response.status).toBe(200)
    expect((calls.create[0] as Record<string, unknown>).customerSnapshot).toMatchObject({
      billingCity: 'Szombathely',
      billingStreet: 'Fő tér 2/A',
    })
  })

  it('nem-JSON törzs → 400', async () => {
    const { payload } = createMockPayload()
    const POST = makeHandler(async () => payload)

    const response = await POST(makeRequest('ez nem json {'))

    expect(response.status).toBe(400)
    expect((await response.json()) as { error: string }).toHaveProperty('error')
  })

  it('SEC-008: a méret-plafont túllépő törzs → 400, Barion NEM hívódik', async () => {
    const { payload } = createMockPayload()
    const POST = makeHandler(async () => payload)

    const response = await POST(makeRequest({ ...happyInput, pad: 'x'.repeat(70_000) }))

    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('váratlan technikai hiba → 500, általános magyar üzenettel (a részletek csak a naplóba)', async () => {
    const POST = makeHandler(async () => {
      throw new Error('DB-kapcsolat megszakadt')
    })

    const response = await POST(makeRequest(happyInput))

    expect(response.status).toBe(500)
    const body = (await response.json()) as { error: string }
    // §2.7: a helyzet + a teendő, technikai részlet nélkül.
    expect(body.error).toContain('A fizetés indítása most nem sikerült')
    expect(body.error).not.toContain('DB-kapcsolat')
  })

  it('A2 — az IP-nkénti keret felett 429, magyar üzenettel; Payload és Barion NEM hívódik', async () => {
    const limiter = new SlidingWindowRateLimiter()
    let payloadLoads = 0
    const { payload } = createMockPayload()
    const POST = createCheckoutStartHandler({
      getPayload: async () => {
        payloadLoads += 1
        return payload
      },
      rateLimit: { limiter },
    })

    const allowed = RATE_LIMIT_RULES['checkout-start'].limit
    for (let index = 0; index < allowed; index += 1) {
      fetchMock.mockResolvedValueOnce(barionStartSuccess())
      expect((await POST(makeRequest(happyInput, '203.0.113.30'))).status).toBe(200)
    }

    const throttled = await POST(makeRequest(happyInput, '203.0.113.30'))

    expect(throttled.status).toBe(429)
    expect(Number(throttled.headers.get('Retry-After'))).toBeGreaterThan(0)
    const body = (await throttled.json()) as { error: string }
    expect(body.error).toContain('Túl sok próbálkozás')
    // A korlát a DRÁGA lépések előtt fog: nincs újabb Payload-betöltés és Barion-hívás.
    expect(payloadLoads).toBe(allowed)
    expect(fetchMock).toHaveBeenCalledTimes(allowed)

    // Másik IP kerete érintetlen.
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    expect((await POST(makeRequest(happyInput, '203.0.113.31'))).status).toBe(200)
  })
})

describe('T-063 — plugin-adapter-kontroll', () => {
  it('a végleges config NEM tartalmaz plugin /payments/* végpontot (confirmOrder-útvonal nem létezik)', async () => {
    const config = await configPromise
    const paths = (config.endpoints ?? []).map((endpoint) => endpoint.path)
    const paymentPaths = paths.filter((path) => path.startsWith('/payments/'))
    expect(paymentPaths).toEqual([])
  })

  it('az adapter confirmOrder-je SOHA nem fut le sikeresen (paid csak a Barion-callback-útvonalon)', async () => {
    const update = vi.fn()
    const fakeReq = {
      payload: { update },
      user: mockUser,
    }
    // A plugin 3.90-től a rendelés véglegesítését (tranzakció-zár, rendelés,
    // kosár- és készletmozgás) a `finalizeOrder` hívással adja át az
    // adapternek; ennek sem szabad lefutnia.
    const finalizeOrder = vi.fn()

    await expect(
      barionPaymentAdapter.confirmOrder({
        data: { paymentID: 'x' },
        finalizeOrder,
        req: fakeReq as never,
      }),
    ).rejects.toThrowError(/confirmOrder nem ellenőrzi a fizetés tényleges státuszát/)

    // Bizonyíték: semmilyen rendelés-módosítás (paid-re állítás) nem történt.
    expect(update).not.toHaveBeenCalled()
    expect(finalizeOrder).not.toHaveBeenCalled()
  })

  it('a withoutPluginPaymentEndpoints szűrő eltávolítja a plugin payment-végpontjait', () => {
    const endpoints = [
      { path: '/payments/barion/initiate', method: 'post', handler: vi.fn() },
      { path: '/payments/barion/confirm-order', method: 'post', handler: vi.fn() },
      { path: '/egyeb', method: 'get', handler: vi.fn() },
    ] as never[]

    const kept = withoutPluginPaymentEndpoints(endpoints)

    expect(kept.map((endpoint) => endpoint.path)).toEqual(['/egyeb'])
  })

  it('az adapter initiatePayment-je a checkout-szolgáltatásra épül (startPayment a libből)', async () => {
    fetchMock.mockResolvedValueOnce(barionStartSuccess())
    const { payload } = createMockPayload()
    const req = { payload, user: mockUser }

    const result = (await barionPaymentAdapter.initiatePayment({
      data: {
        cart: { items: [{ product: 42, quantity: 1 }] },
        currency: 'HUF',
        consentWithdrawalWaiver: true,
        consentTerms: true,
      } as never,
      req: req as never,
      transactionsSlug: 'transactions',
    })) as { message: string; orderNumber: string; gatewayUrl: string }

    expect(result.orderNumber).toBe(ORDER_NUMBER)
    expect(result.gatewayUrl).toBe(GATEWAY_URL)
    expect(lastBarionRequestBody().PaymentRequestId).toBe(ORDER_NUMBER)
  })

  it('az adapter név/címke bekötve (barion)', () => {
    expect(barionPaymentAdapter.name).toBe('barion')
    expect(barionPaymentAdapter.label).toContain('Barion')
  })
})
