/**
 * A Számla panel (InvoiceRetryPanel) kliensoldali modellje: a végpont
 * válaszainak szűkítése és a panel szövegei. React nélkül, hogy a böngészőből
 * érkező adat feldolgozása külön tesztelhető legyen.
 */

/** A gomb és a megerősítés felirata: a riasztó e-mail és a kézikönyv is így nevezi (WCAG 2.2 SC 3.2.4). */
export const INVOICE_RETRY_BUTTON_LABEL = 'Számla újraküldése'

export interface InvoiceRetryPanelView {
  state: string
  canRetry: boolean
  headline: string
  explanation: { cause: string; fix: string } | null
  attemptsLeft: number
  retryInSeconds: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readView(value: unknown): InvoiceRetryPanelView | null {
  if (!isRecord(value)) return null
  const { state, canRetry, headline, explanation, attemptsLeft, retryInSeconds } = value
  if (typeof state !== 'string' || typeof headline !== 'string' || typeof canRetry !== 'boolean') {
    return null
  }
  const parsedExplanation =
    isRecord(explanation) &&
    typeof explanation.cause === 'string' &&
    typeof explanation.fix === 'string'
      ? { cause: explanation.cause, fix: explanation.fix }
      : null
  return {
    state,
    canRetry,
    headline,
    explanation: parsedExplanation,
    attemptsLeft: typeof attemptsLeft === 'number' && attemptsLeft >= 0 ? attemptsLeft : 0,
    retryInSeconds:
      typeof retryInSeconds === 'number' && retryInSeconds > 0 ? retryInSeconds : null,
  }
}

/** A GET válasza: `{ view }`. */
export function parseInvoiceRetryView(body: unknown): InvoiceRetryPanelView | null {
  return isRecord(body) ? readView(body.view) : null
}

export interface InvoiceRetryPanelResult {
  success: boolean
  message: string
  view: InvoiceRetryPanelView | null
  /** A nézetet újra kell olvasni (a válasz nem hozott friss nézetet). */
  reload: boolean
}

const UNKNOWN_RESULT =
  'A válasz nem értelmezhető. Frissítsd az oldalt, és nézd meg, elkészült-e a számla, mielőtt újra megnyomod.'

/** A POST válasza (siker, sikertelen kiállítás, elutasítás vagy hiba). */
export function parseInvoiceRetryResponse(body: unknown, ok: boolean): InvoiceRetryPanelResult {
  if (!isRecord(body)) {
    return { success: false, message: UNKNOWN_RESULT, view: null, reload: true }
  }
  const view = readView(body.view)
  const kind = body.kind
  if (ok && (kind === 'issued' || kind === 'already-issued' || kind === 'pending')) {
    const base = typeof body.message === 'string' ? body.message : 'A kérés lefutott.'
    const number =
      typeof body.invoiceNumber === 'string' && body.invoiceNumber.length > 0
        ? ` A számla sorszáma: ${body.invoiceNumber}.`
        : ''
    return { success: true, message: `${base}${number}`, view, reload: view === null }
  }
  const message =
    typeof body.message === 'string' && kind === 'failed'
      ? body.message
      : typeof body.error === 'string'
        ? body.error
        : UNKNOWN_RESULT
  return { success: false, message, view, reload: view === null }
}

/** A gomb fölötti tájékoztatás a hátralévő beküldésekről (A14: legfeljebb öt). */
export function invoiceRetryAttemptsNote(attemptsLeft: number): string {
  const check =
    'A gomb előbb megnézi a Számlázz.hu-ban, hogy a számla nem készült-e már el, és csak akkor küld be újat, ha nincs.'
  if (attemptsLeft <= 0) {
    return `${check} A rendszer ezt a számlát már ötször beküldte, ezért a gomb most csak keres: ha nem talál számlát, a panel megírja a kézi teendőt.`
  }
  return `${check} Még ${String(attemptsLeft)} beküldés lehetséges, utána kézzel kell rendezni.`
}
