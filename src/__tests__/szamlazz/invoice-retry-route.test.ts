import { describe, expect, it } from 'vitest'

import { createInvoiceRetryHandlers } from '../../lib/szamlazz/invoice-retry-route'
import type { InvoicingConfigState } from '../../lib/szamlazz/invoice-retry'
import type { Order } from '../../payload-types'

/**
 * A végpont jogosultsági és CSRF-szerződése (támadói nézet): a gombot csak
 * munkatárs vagy tulajdonos nyomhatja, idegen oldalról nem indítható, és a
 * számla sorszámát csak a tulajdonos kapja vissza (a rendelésen is
 * owner-only mező). Az üzleti döntések tesztgazdája az invoice-retry.test.ts.
 */

const ORDER_NUMBER = 'KH-2026-000005'
const ENABLED: InvoicingConfigState = { kind: 'enabled', invoicePrefix: 'KNTCR' }

function setup(user: { id: number; role: string } | null) {
  const order = {
    id: 5,
    orderNumber: ORDER_NUMBER,
    updatedAt: '2026-11-30T12:00:00.000Z',
    status: 'paid',
    invoiceStatus: 'failed',
    invoiceAttempts: 1,
    invoiceLastError: 'Számla Agent hiba (fejléc): 202 — nem létező előtag',
  } as unknown as Order
  let issueCalls = 0
  const payload = {
    auth: async () => ({ user }),
    find: async () => ({ docs: [order] }),
    create: async () => ({ id: 1 }),
  }
  const handlers = createInvoiceRetryHandlers({
    getPayload: async () => payload as never,
    now: () => Date.parse('2026-11-30T21:00:00.000Z'),
    configState: () => ENABLED,
    issue: async () => {
      issueCalls += 1
      return { outcome: 'issued', invoiceNumber: 'KNTCR-2026-5' }
    },
  })
  return { handlers, issueCalls: () => issueCalls }
}

const context = { params: Promise.resolve({ orderNumber: ORDER_NUMBER }) }
const url = `https://kineticare.hu/api/admin/orders/${ORDER_NUMBER}/invoice-retry`

describe('POST /api/admin/orders/[orderNumber]/invoice-retry', () => {
  it.each([
    ['bejelentkezés nélkül', null, 401],
    ['vevőként', { id: 3, role: 'customer' }, 403],
  ])('%s elutasít, és nem állít ki számlát', async (_name, user, status) => {
    const { handlers, issueCalls } = setup(user)
    const response = await handlers.POST(new Request(url, { method: 'POST' }), context)
    expect(response.status).toBe(status)
    expect(issueCalls()).toBe(0)
  })

  it('idegen oldalról érkező kérést (CSRF) a bejelentkezés vizsgálata előtt elutasít', async () => {
    const { handlers, issueCalls } = setup({ id: 1, role: 'owner' })
    const response = await handlers.POST(
      new Request(url, { method: 'POST', headers: { Origin: 'https://tamado.example' } }),
      context,
    )
    expect(response.status).toBe(403)
    expect(issueCalls()).toBe(0)
  })

  it('munkatárs újraküldheti, de a számla sorszámát nem kapja meg', async () => {
    const { handlers, issueCalls } = setup({ id: 2, role: 'staff' })
    const response = await handlers.POST(new Request(url, { method: 'POST' }), context)
    const body = (await response.json()) as Record<string, unknown>
    expect(response.status).toBe(200)
    expect(issueCalls()).toBe(1)
    expect(body.kind).toBe('issued')
    expect(body).not.toHaveProperty('invoiceNumber')
  })

  it('a tulajdonos a számla sorszámát is megkapja', async () => {
    const { handlers } = setup({ id: 1, role: 'owner' })
    const response = await handlers.POST(new Request(url, { method: 'POST' }), context)
    const body = (await response.json()) as Record<string, unknown>
    expect(body.invoiceNumber).toBe('KNTCR-2026-5')
  })
})

describe('GET /api/admin/orders/[orderNumber]/invoice-retry', () => {
  it('vevőnek nem mutatja a rendelés számlaállapotát', async () => {
    const { handlers } = setup({ id: 3, role: 'customer' })
    const response = await handlers.GET(new Request(url), context)
    expect(response.status).toBe(403)
  })
})
