// The names and the errors every provider adapter shares: which merchants
// of record the package sells through, and how an adapter refuses a call
// (provider.ts holds the contract, records.ts the shapes it answers in).
//
// Runtime-neutral: `fetch` and Web Crypto only, no Node built-ins and no SDK,
// so every adapter runs in the Convex isolate as well as under Node.

/** The merchants of record the package sells through. */
export type BillingProviderName = 'polar' | 'stripe' | 'dodo' | 'creem'

/** Every provider, in the order the docs list them. */
export const BILLING_PROVIDER_NAMES: readonly BillingProviderName[] = ['polar', 'stripe', 'dodo', 'creem']

/** The provider's environment: its sandbox (test mode) or production (live mode). */
export type ProviderEnvironment = 'sandbox' | 'production'

/** What one provider can do through its API, for the doctor, the docs and a refusal that names what is missing. */
export interface ProviderCapabilities {
  /** One-time purchases (a comic issue, a credit pack). */
  oneTime: boolean
  /** Renewing subscriptions. */
  subscriptions: boolean
  /** A hosted page where customers manage payment methods, invoices and cancellation. */
  customerPortal: boolean
  /** Moving a subscription to another product, with proration. */
  changePlan: boolean
  /** Cancelling at period end, and taking that back before it ends. */
  cancelAtPeriodEnd: boolean
  /** Taking a scheduled cancellation back through the API. */
  uncancel: boolean
  /** Pausing and resuming a subscription. */
  pause: boolean
  /** Refunding an order through the API (every provider refunds from its dashboard). */
  refundApi: boolean
  /** A link to, or the bytes of, an order's invoice or receipt. */
  invoices: boolean
  /** Discount or promotion codes at checkout. */
  discountCodes: boolean
  /** The provider signs the query it appends to the success URL, so the success page can trust its ids. */
  signedRedirect: boolean
  /** The provider sells as merchant of record: it is the seller, and files and remits sales tax and VAT. */
  merchantOfRecord: boolean
  /** The provider emails receipts and invoices itself. */
  sendsReceipts: boolean
}

/**
 * A call a provider's API does not offer: the app shows the dashboard or the portal instead.
 *
 * @experimental
 */
export class ProviderUnsupportedError extends Error {
  override readonly name = 'ProviderUnsupportedError'
  readonly provider: BillingProviderName
  readonly operation: string
  constructor(provider: BillingProviderName, operation: string, hint: string) {
    super(`[nuxt-backend] ${provider} offers no API to ${operation}: ${hint}`)
    this.provider = provider
    this.operation = operation
  }
}

/**
 * A provider's HTTP answer that was not a success. `statusCode` is read by
 * provider-failure.ts to tell a provider having trouble (408, 429, 5xx) from
 * one refusing the request. The body is never kept: it echoes the request.
 *
 * @experimental
 */
export class ProviderHttpError extends Error {
  override readonly name = 'ProviderHttpError'
  readonly provider: BillingProviderName
  readonly operation: string
  readonly statusCode: number
  readonly code: string | undefined
  /**
   * Whether the same request may pass later: no answer at all (`statusCode`
   * 0: the connection failed or the request timed out), 408, 429 or a 5xx.
   * `false` is the provider refusing the request itself, which no retry changes.
   *
   * It never says the request is safe to repeat. A write that got no
   * answer may have been carried out: a refund's POST that timed out on a
   * provider with no idempotency key (Polar, Creem) is not sent again, and
   * the pipeline learns what happened from the provider's delivery.
   */
  readonly retryable: boolean
  constructor(provider: BillingProviderName, operation: string, statusCode: number, code?: string) {
    super(`[nuxt-backend] ${provider} refused ${operation} (HTTP ${statusCode}${code ? `, ${code}` : ''}).`)
    this.provider = provider
    this.operation = operation
    this.statusCode = statusCode
    this.code = code
    this.retryable = statusCode === 0 || statusCode === 408 || statusCode === 429 || statusCode >= 500
  }
}

/**
 * A provider's successful answer the adapter cannot use: a body that is
 * not JSON, an object with a field missing or a status the package has no
 * word for, a URL that is not a plain `https:` one. A `ProviderHttpError`
 * with the answer's status and the code `unreadable_answer`, never
 * retryable; nothing of the body is kept. `objectId` names the object when
 * the answer was read that far, so a listing that fails says on which.
 */
export class ProviderAnswerError extends ProviderHttpError {
  readonly objectId: string | undefined
  constructor(provider: BillingProviderName, operation: string, statusCode = 200, objectId?: string) {
    super(provider, operation, statusCode, 'unreadable_answer')
    this.objectId = objectId
    this.message = `[nuxt-backend] ${provider} answered ${operation} with ${objectId ? `an object the adapter cannot read (${objectId})` : 'a body the adapter cannot read'}.`
  }
}
