'use client'

import {
  Button,
  ConfirmationModal,
  useAuth,
  useDocumentInfo,
  useModal,
  useRouteCache,
} from '@payloadcms/ui'
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'

import { hasStaffOrOwnerRole } from '../../access/roles'
import { useConfirmationDialogNames } from './confirmation-dialog-names'
import {
  INVOICE_RETRY_BUTTON_LABEL,
  invoiceRetryAttemptsNote,
  parseInvoiceRetryResponse,
  parseInvoiceRetryView,
  type InvoiceRetryPanelView,
} from './invoice-retry-panel-model'

/**
 * Számla panel a rendelés szerkesztőnézetében (orders `type: 'ui'` mező, nem
 * tárol adatot, migráció nem kell). Megmutatja, elkészült-e a számla, és ha
 * nem, mi az oka és mi a teendő. Ha az újraküldés segíthet, a „Számla
 * újraküldése” gombbal a munkatárs fejlesztő nélkül újraindíthatja.
 *
 * A panel nem dönt: a nézetet és minden szabályt a szerver adja
 * (src/lib/szamlazz/invoice-retry.ts, GET/POST
 * /api/admin/orders/[orderNumber]/invoice-retry).
 *
 * Megjelenítés (a Visszatérítés és a Kurzus ajándékozása panel mintája):
 * - a megerősítés a Payload ConfirmationModal-ja, konkrét következménnyel
 *   (NN/g, Confirmation Dialogs: https://www.nngroup.com/articles/confirmation-dialog/);
 * - a gombnyomás eredménye élő régió: siker role="status", hiba role="alert"
 *   (WCAG 2.2 SC 4.1.3, https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html);
 *   a betöltéskor látható állapot sima szöveg;
 * - a hibaszöveg megmondja, mi történt és mi a teendő (GOV.UK Error message:
 *   https://design-system.service.gov.uk/components/error-message/).
 */

/** A szerveroldali kiállítás a Számlázz.hu-hívásokkal együtt legfeljebb ~45 s. */
const REQUEST_TIMEOUT_MS = 90_000

export const INVOICE_RETRY_CONFIRM_MODAL_SLUG = 'kineticare-szamla-ujrakuldese'

const NETWORK_ERROR =
  'Nem sikerült elérni a szervert, vagy a válasz nem érkezett meg időben. Frissítsd az oldalt, és nézd meg, elkészült-e a számla, mielőtt újra megnyomod.'
const LOAD_ERROR = 'A számla állapota most nem olvasható. Frissítsd az oldalt.'

function readOrderNumber(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null
  const value = (data as Record<string, unknown>).orderNumber
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/** A panel nézete a szervertől; hibánál null. */
async function fetchInvoiceRetryView(key: string): Promise<InvoiceRetryPanelView | null> {
  try {
    const response = await fetch(`/api/admin/orders/${encodeURIComponent(key)}/invoice-retry`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    const body: unknown = await response.json().catch(() => null)
    return response.ok ? parseInvoiceRetryView(body) : null
  } catch {
    return null
  }
}

export function InvoiceRetryPanel() {
  const { data, isInitializing } = useDocumentInfo()
  const { user } = useAuth<{ id: number | string; role?: string | null }>()
  const orderNumber = readOrderNumber(data)

  if (isInitializing || !orderNumber) {
    return null
  }
  if (!hasStaffOrOwnerRole(user)) {
    return (
      <div className="field-type" style={panelStyle}>
        <h3 style={{ marginTop: 0 }}>Számla</h3>
        <p style={noteStyle}>A számlát csak munkatárs vagy tulajdonos kezelheti.</p>
      </div>
    )
  }
  // Másik rendelés megnyitásakor a panel teljesen újraindul (friss állapot).
  return <InvoiceRetryPanelBody key={orderNumber} orderNumber={orderNumber} />
}

function InvoiceRetryPanelBody({ orderNumber }: { orderNumber: string }) {
  const { clearRouteCache } = useRouteCache()
  const { closeModal, isModalOpen, openModal } = useModal()

  const [view, setView] = useState<InvoiceRetryPanelView | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const activeOrder = useRef<string | null>(null)

  const headingId = useId()
  const bodyId = useId()
  const confirmOpen = isModalOpen(INVOICE_RETRY_CONFIRM_MODAL_SLUG)
  useConfirmationDialogNames(INVOICE_RETRY_CONFIRM_MODAL_SLUG, confirmOpen, headingId, bodyId)

  const applyView = useCallback((key: string, loaded: InvoiceRetryPanelView | null): void => {
    if (activeOrder.current !== key) return
    if (loaded === null) {
      setLoadError(LOAD_ERROR)
      return
    }
    setLoadError(null)
    setView(loaded)
  }, [])

  useEffect(() => {
    activeOrder.current = orderNumber
    void fetchInvoiceRetryView(orderNumber).then((loaded) => applyView(orderNumber, loaded))
    return () => {
      activeOrder.current = null
      closeModal(INVOICE_RETRY_CONFIRM_MODAL_SLUG)
    }
  }, [orderNumber, applyView, closeModal])

  const submitRetry = async (): Promise<void> => {
    const key = orderNumber
    if (pending) return
    setPending(true)
    setErrorMessage(null)
    setSuccessMessage(null)
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(key)}/invoice-retry`, {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      const body: unknown = await response.json().catch(() => null)
      if (activeOrder.current !== key) return
      const result = parseInvoiceRetryResponse(body, response.ok)
      if (result.view) setView(result.view)
      if (result.success) {
        setSuccessMessage(result.message)
      } else {
        setErrorMessage(result.message)
      }
      // A rendelés számlamezői (állapot, link, utolsó hiba) frissüljenek.
      clearRouteCache()
      if (result.reload) void fetchInvoiceRetryView(key).then((loaded) => applyView(key, loaded))
    } catch {
      if (activeOrder.current === key) setErrorMessage(NETWORK_ERROR)
    } finally {
      if (activeOrder.current === key) setPending(false)
    }
  }

  return (
    <div className="field-type" data-kc-panel="szamla" style={panelStyle}>
      <h3 style={{ marginTop: 0 }}>Számla</h3>
      {view === null && loadError === null ? <p style={noteStyle}>Betöltés…</p> : null}
      {loadError ? <p style={errorStyle}>{loadError}</p> : null}

      {view ? (
        <>
          <p style={{ margin: 0 }}>{view.headline}</p>
          {view.explanation ? (
            <dl style={listStyle}>
              <dt style={termStyle}>Mi történt</dt>
              <dd style={descStyle}>{view.explanation.cause}</dd>
              <dt style={termStyle}>Teendő</dt>
              <dd style={descStyle}>{view.explanation.fix}</dd>
            </dl>
          ) : null}
          {view.state === 'cooldown' && view.retryInSeconds !== null ? (
            <p style={noteStyle}>
              Újraküldeni {Math.max(1, Math.ceil(view.retryInSeconds / 60))} perc múlva lehet.
            </p>
          ) : null}
          {view.canRetry ? (
            <>
              <p style={{ ...noteStyle, marginTop: 'calc(var(--base) * 0.5)' }}>
                {invoiceRetryAttemptsNote(view.attemptsLeft)}
              </p>
              <div style={rowStyle}>
                <Button
                  buttonStyle="secondary"
                  disabled={pending}
                  onClick={() => openModal(INVOICE_RETRY_CONFIRM_MODAL_SLUG)}
                  size="medium"
                >
                  {pending
                    ? 'Küldés folyamatban, ez fél percig is tarthat…'
                    : INVOICE_RETRY_BUTTON_LABEL}
                </Button>
              </div>
            </>
          ) : null}
        </>
      ) : null}

      {errorMessage ? (
        <p data-kc-uzenet="hiba" role="alert" style={errorStyle}>
          {errorMessage}
        </p>
      ) : null}
      {successMessage ? (
        <p
          data-kc-uzenet="siker"
          role="status"
          style={{ color: 'var(--theme-success-500)', margin: 'calc(var(--base) * 0.25) 0 0' }}
        >
          {successMessage}
        </p>
      ) : null}

      <ConfirmationModal
        body={
          <div id={bodyId}>
            <p>
              A(z) {orderNumber} rendelés számláját a rendszer újra beküldi a Számlázz.hu-nak.
              Előtte megnézi, hogy nem készült-e már el, így második számla nem készül.
            </p>
            <p>Csak akkor küldd újra, ha a hiba okát már rendezted.</p>
          </div>
        }
        cancelLabel="Mégse"
        confirmLabel={INVOICE_RETRY_BUTTON_LABEL}
        heading={<h1 id={headingId}>Újraküldöd a számlát?</h1>}
        modalSlug={INVOICE_RETRY_CONFIRM_MODAL_SLUG}
        onConfirm={() => {
          void submitRetry()
        }}
      />
    </div>
  )
}

const panelStyle: CSSProperties = {
  border: '1px solid var(--theme-elevation-150)',
  borderRadius: '4px',
  marginBottom: 'var(--base)',
  padding: 'calc(var(--base) * 0.75)',
}

const noteStyle: CSSProperties = {
  color: 'var(--theme-elevation-650)',
  margin: 0,
}

const rowStyle: CSSProperties = {
  marginTop: 'calc(var(--base) * 0.5)',
}

const errorStyle: CSSProperties = {
  color: 'var(--theme-error-500)',
  margin: 'calc(var(--base) * 0.25) 0 0',
}

const listStyle: CSSProperties = {
  margin: 'calc(var(--base) * 0.5) 0 0',
}

const termStyle: CSSProperties = {
  fontWeight: 600,
}

const descStyle: CSSProperties = {
  margin: '0 0 calc(var(--base) * 0.25)',
  maxWidth: '70ch',
}

export default InvoiceRetryPanel
