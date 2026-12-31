import { billedEvery, cancelReasonOf, checkoutKeyOf, ENTITY_METADATA_KEY, idOf, millis, num, startOf, str, stringMetadata, trialEndOf } from '../http.js'
import type { ProviderProduct } from '../provider.js'
import type { ProviderOrder, OrderReason, Refund, ProviderSubscription, SubscriptionStatus } from '../records.js'

// Stripe's objects read into the package's records. The same readers serve
// a webhook's `data.object` and an API answer. Every reader answers `null`
// for an object it cannot read whole, so a webhook reads as `unreadable`
// and an API call fails (a listing too, on the object it could not read),
// and nothing half-read is ever stored.
//
// No Stripe object carries a time of its last change, so `updatedAt` is
// `null` on every record and no event has a version: each names the object
// to read instead (`refetch`), and the read is ordered by when it started.
// Stripe says the same of its events: never order by `created`, fetch the
// object. https://docs.stripe.com/webhooks#event-ordering (read 2026-12-10)

type Raw = Record<string, unknown>

/** A value read as an object, or `null`. */
export const stripeObject = (value: unknown): Raw | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : null
const raw = stripeObject
const each = (value: unknown): Raw[] => (Array.isArray(value) ? value as unknown[] : []).map(raw).filter((item): item is Raw => item !== null)
/** The objects of a Stripe list, `{ data: [...] }`. */
export const stripeListed = (value: unknown): Raw[] => each(raw(value)?.data)
const listed = stripeListed
const seconds = (value: unknown): number | null => millis(value, 'seconds')

/**
 * Stripe's subscription statuses in the package's words.
 *
 * - `canceled` and `incomplete_expired` are over for good ("this status is
 *   final and can't be updated"; an expired first payment needs a new
 *   subscription).
 * - `unpaid` is not: Stripe stops charging, leaves each new invoice a
 *   draft, and brings the subscription back to `active` when the latest
 *   one is paid. It reads as `paused`, with no period end (below).
 * - `paused` is a trial that ended with no payment method on file.
 *
 * https://docs.stripe.com/billing/subscriptions/overview#subscription-statuses (read 2026-12-10)
 */
const STATUSES: ReadonlyMap<string, SubscriptionStatus> = new Map([
  ['incomplete', 'incomplete'],
  ['incomplete_expired', 'ended'],
  ['trialing', 'trialing'],
  ['active', 'active'],
  ['past_due', 'past_due'],
  ['unpaid', 'paused'],
  ['paused', 'paused'],
  ['canceled', 'ended'],
])

/**
 * What a subscription's item bills each period, before tax: the price's
 * `unit_amount` in its own currency, or the one among its
 * `currency_options` (returned only when expanded) for a subscription
 * billed in another. `null` where the object does not say.
 */
function billedAmount(item: Raw | undefined, currency: string | null): number | null {
  const price = raw(item?.price)
  const own = str(price?.currency)?.toLowerCase()
  const unit = !currency || !own || own === currency ? num(price?.unit_amount) : num(raw(raw(price?.currency_options)?.[currency])?.unit_amount)
  return unit === null ? null : unit * (num(item?.quantity) ?? 1)
}

/**
 * The plan change a subscription's schedule holds: the first phase that
 * starts once the running one ends and bills another price. By the
 * schedule's own times, never a clock's. `null` for no schedule, one that
 * is not running, and one named by id only (a webhook's): the read of the
 * subscription, which expands it, is what says.
 */
function pendingChangeOf(schedule: unknown, price: string, periodEnd: number | null): ProviderSubscription['pendingChange'] {
  const held = raw(schedule)
  if (held?.status !== 'active') return null
  const runningEnd = num(raw(held.current_phase)?.end_date) ?? (periodEnd === null ? null : periodEnd / 1000)
  if (runningEnd === null) return null
  for (const phase of each(held.phases)) {
    const start = num(phase.start_date)
    const next = idOf(each(phase.items)[0]?.price)
    if (start !== null && start >= runningEnd && next && next !== price) return { productId: next, appliesAt: start * 1000 }
  }
  return null
}

/** What a subscription's status says of its dates. */
function termsOf(data: Raw, item: Raw | undefined, status: SubscriptionStatus, price: string): Pick<ProviderSubscription, 'cancelAtPeriodEnd' | 'currentPeriodEnd' | 'endedAt' | 'pendingChange'> {
  const periodEnd = seconds(item?.current_period_end ?? data.current_period_end)
  if (status === 'ended') return { cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: seconds(data.ended_at) ?? seconds(data.canceled_at), pendingChange: null }
  return {
    cancelAtPeriodEnd: data.cancel_at_period_end === true || num(data.cancel_at) !== null,
    // An unpaid subscription has no charge ahead and nothing paid for: with a
    // period end, `keepsPlan` would keep the plan for as long as Stripe keeps cycling it.
    currentPeriodEnd: data.status === 'unpaid' ? null : periodEnd,
    endedAt: null,
    pendingChange: pendingChangeOf(data.schedule, price, periodEnd),
  }
}

/**
 * A subscription. The product is its first item's price: the id a checkout
 * of this package is opened with. The period is on the item (API
 * `2025-03-31.basil` moved it there). The entity it claims is its own
 * `entity_id` metadata key, and no other. `deleted`: the object of
 * `customer.subscription.deleted`, which is over whatever its status says.
 */
export function stripeSubscriptionOf(value: unknown, deleted = false): ProviderSubscription | null {
  const data = raw(value)
  if (!data) return null
  const item = listed(data.items)[0]
  const id = str(data.id)
  const customerId = idOf(data.customer)
  const productId = idOf(item?.price)
  const status = deleted ? 'ended' : STATUSES.get(String(data.status))
  const currentPeriodStart = seconds(item?.current_period_start ?? data.current_period_start)
  if (!id || !customerId || !productId || !status || currentPeriodStart === null) return null
  const currency = str(data.currency)?.toLowerCase() ?? null
  return {
    id,
    customerId,
    entityId: str(stringMetadata(data.metadata)[ENTITY_METADATA_KEY]),
    ...checkoutKeyOf(data.metadata),
    productId,
    status,
    ...startOf(seconds(data.start_date)),
    currentPeriodStart,
    trialEnd: trialEndOf(data.status, seconds(data.trial_end)),
    amount: billedAmount(item, currency),
    currency,
    ...termsOf(data, item, status, productId),
    ...cancelReasonOf(raw(data.cancellation_details)?.feedback),
    // Stripe pauses the collection of an active subscription, never the subscription until a date.
    resumesAt: null,
    updatedAt: null,
  }
}

/** A subscription invoice's `billing_reason` in the package's words; one billed at a usage threshold is the period's charge, early. */
const REASONS: ReadonlyMap<string, OrderReason> = new Map([
  ['subscription_create', 'subscription_create'],
  ['subscription_cycle', 'subscription_cycle'],
  ['subscription_update', 'subscription_update'],
  ['subscription_threshold', 'subscription_cycle'],
])

/** The subscription an invoice bills (`parent.subscription_details`, since basil), `null` for an invoice of no subscription. */
const subscriptionDetails = (invoice: Raw | null): Raw | null => raw(raw(invoice?.parent)?.subscription_details)

/**
 * Whether an invoice is a subscription's charge. Managed Payments invoices
 * a one-time Checkout payment too (`billing_reason: manual`, no parent):
 * that order is its session's, under its PaymentIntent.
 */
export const stripeInvoiceOfSubscription = (value: unknown): boolean => idOf(subscriptionDetails(raw(value))?.subscription) !== null

/** The PaymentIntent that paid an invoice, where the invoice was read with its `payments`. */
export function stripeInvoicePayment(value: unknown): string | null {
  const paid = listed(raw(value)?.payments).find(payment => payment.status === 'paid')
  return idOf(raw(paid?.payment)?.payment_intent)
}

/**
 * What an invoice's lines span: their earliest start and latest end. A
 * fact of the order, for its history: a plan change's lines start on the
 * day of the change, so this is never the period a plan's grant is keyed
 * by (the subscription's own, apply.ts).
 */
function spanOf(lines: Raw[]): Pick<ProviderOrder, 'periodStart' | 'periodEnd'> {
  const starts = lines.flatMap(line => seconds(raw(line.period)?.start) ?? [])
  const ends = lines.flatMap(line => seconds(raw(line.period)?.end) ?? [])
  return { periodStart: starts.length ? Math.min(...starts) : null, periodEnd: ends.length ? Math.max(...ends) : null }
}

/**
 * The price an invoice charges for: a plan change's invoice lists the
 * unused time on the old price first, as a credit, so the first line that
 * charges something names it, else the first line (a trial's 0.00).
 */
function chargedPrice(lines: Raw[]): string | null {
  const line = lines.find(charged => (num(charged.amount) ?? 0) > 0) ?? lines[0]
  return idOf(raw(raw(line?.pricing)?.price_details)?.price)
}

/** What an invoice names beside its money: whose charge it is, and why. `null` for one with no name the package has. */
function invoiceSubject(data: Raw): Pick<ProviderOrder, 'id' | 'subscriptionId' | 'reason' | 'entityId' | 'metadata' | 'periodStart' | 'periodEnd'> | null {
  const details = subscriptionDetails(data)
  const subscriptionId = idOf(details?.subscription)
  const metadata = { ...stringMetadata(data.metadata), ...stringMetadata(details?.metadata) }
  const entityId = str(metadata[ENTITY_METADATA_KEY])
  const lines = listed(data.lines)
  if (subscriptionId) {
    const id = str(data.id)
    const reason = REASONS.get(String(data.billing_reason))
    return id && reason ? { id, subscriptionId, reason, entityId, metadata, ...spanOf(lines) } : null
  }
  // A one-time payment's invoice: the order is named by what paid it, as its session's event named it.
  const id = stripeInvoicePayment(data)
  return id ? { id, subscriptionId: null, reason: 'purchase', entityId, metadata, periodStart: null, periodEnd: null } : null
}

/**
 * A paid invoice as an order; `null` for one not paid, and for one that
 * cannot be read whole. A subscription's charge is the invoice itself
 * (`in_…`), whose entity and metadata are the subscription's as the
 * invoice kept them. A one-time payment's invoice, in a list read with
 * `payments`, is the order of its PaymentIntent: the invoice carries none
 * of the checkout's metadata, so that order names no entity and no
 * checkout here (`getOrder` reads its session, which does).
 */
export function stripeOrderOfInvoice(value: unknown): ProviderOrder | null {
  const data = raw(value)
  if (!data || data.status !== 'paid') return null
  const subject = invoiceSubject(data)
  const customerId = idOf(data.customer)
  const amount = num(data.amount_paid)
  const currency = str(data.currency)
  const paidAt = seconds(raw(data.status_transitions)?.paid_at)
  if (!subject || !customerId || amount === null || !currency || paidAt === null) return null
  return {
    ...subject,
    customerId,
    productId: chargedPrice(listed(data.lines)),
    checkoutId: null,
    amount,
    taxAmount: Array.isArray(data.total_taxes) ? each(data.total_taxes).reduce((sum, tax) => sum + (num(tax.amount) ?? 0), 0) : null,
    currency: currency.toLowerCase(),
    invoiceNumber: str(data.number),
    paidAt,
    updatedAt: null,
  }
}

/**
 * Whether a Checkout Session is a one-time purchase that went through. A
 * subscription's first charge is its invoice's (`invoice.paid`), and a
 * session paid by a delayed method completes `unpaid` and is paid later
 * (`checkout.session.async_payment_succeeded`).
 */
export function stripeSessionPaid(value: unknown): boolean {
  const data = raw(value)
  return data?.mode === 'payment' && data.status === 'complete' && (data.payment_status === 'paid' || data.payment_status === 'no_payment_required')
}

/**
 * A paid one-time Checkout Session as an order: its PaymentIntent is the
 * order's id, which a refund names (the session's own id where nothing was
 * charged, so there is none). The product is the line's price where the
 * session was read with `line_items`, else the `product_id` the checkout
 * wrote into its metadata. `paidAt` is the time of its charge, where the
 * session was read with `payment_intent.latest_charge`: a checkout stays
 * open for a day, and the 14 days of a withdrawal count from the payment.
 * With no charge it is when the session was created. Neither moves, so a
 * later read of the order is the same.
 */
export function stripeOrderOfSession(value: unknown): ProviderOrder | null {
  const data = raw(value)
  if (!data || !stripeSessionPaid(data)) return null
  const checkoutId = str(data.id)
  const customerId = idOf(data.customer)
  const amount = num(data.amount_total)
  const currency = str(data.currency)
  const paidAt = seconds(raw(raw(data.payment_intent)?.latest_charge)?.created) ?? seconds(data.created)
  if (!checkoutId || !customerId || amount === null || !currency || paidAt === null) return null
  const metadata = stringMetadata(data.metadata)
  return {
    id: idOf(data.payment_intent) ?? checkoutId,
    customerId,
    entityId: str(metadata[ENTITY_METADATA_KEY]),
    productId: idOf(listed(data.line_items)[0]?.price) ?? str(metadata.product_id),
    subscriptionId: null,
    checkoutId,
    reason: 'purchase',
    amount,
    taxAmount: num(raw(data.total_details)?.amount_tax),
    currency: currency.toLowerCase(),
    invoiceNumber: null,
    periodStart: null,
    periodEnd: null,
    paidAt,
    metadata,
    updatedAt: null,
  }
}

/** A refund's statuses: one that needs the customer's action is still open, and a canceled one took nothing. */
const REFUND_STATUSES: ReadonlyMap<string, Refund['status']> = new Map([
  ['pending', 'pending'],
  ['requires_action', 'pending'],
  ['succeeded', 'succeeded'],
  ['failed', 'failed'],
  ['canceled', 'failed'],
])

/**
 * A dispute's statuses: open (`pending`) through its inquiry, its review
 * and its appeal, `succeeded` once the money is the cardholder's (`lost`,
 * or `prevented`: resolved before it became a chargeback), `failed` once
 * it is the seller's again (`won`, or an inquiry closed with no dispute).
 * https://docs.stripe.com/api/disputes/object#dispute_object-status (read 2026-12-10)
 */
const DISPUTE_STATUSES: ReadonlyMap<string, Refund['status']> = new Map([
  ['warning_needs_response', 'pending'],
  ['warning_under_review', 'pending'],
  ['needs_response', 'pending'],
  ['under_review', 'pending'],
  ['appeal_needs_response', 'pending'],
  ['appeal_under_review', 'pending'],
  ['lost', 'succeeded'],
  ['prevented', 'succeeded'],
  ['won', 'failed'],
  ['warning_closed', 'failed'],
])

/**
 * A refund or a dispute: Stripe's two objects have these fields in common.
 * `orderId` is the PaymentIntent it names, which is a one-time order's id;
 * a subscription's order is its invoice, which only a request can tell
 * (`getRefund` makes it).
 */
function reversalOf(value: unknown, kind: Refund['kind'], statuses: ReadonlyMap<string, Refund['status']>): Refund | null {
  const data = raw(value)
  const id = str(data?.id)
  const amount = num(data?.amount)
  const currency = str(data?.currency)
  const createdAt = seconds(data?.created)
  const status = statuses.get(String(data?.status))
  if (!data || !id || amount === null || !currency || createdAt === null || !status) return null
  return { id, kind, orderId: idOf(data.payment_intent), status, amount, currency: currency.toLowerCase(), reason: str(data.reason)?.toLowerCase() ?? null, createdAt, updatedAt: null }
}

/** A refund (`re_…`). */
export const stripeRefundOf = (value: unknown): Refund | null => reversalOf(value, 'refund', REFUND_STATUSES)

/** A dispute (`dp_…`, `du_…`), as a {@link Refund} of kind `dispute`. */
export const stripeDisputeOf = (value: unknown): Refund | null => reversalOf(value, 'dispute', DISPUTE_STATUSES)

/** A price's tax treatment, where it has one of its own. */
const taxOf = (price: Raw | null): { taxBehavior?: 'inclusive' | 'exclusive' } =>
  price?.tax_behavior === 'inclusive' || price?.tax_behavior === 'exclusive' ? { taxBehavior: price.tax_behavior } : {}

/** A price's amounts: its own, and each of its `currency_options` where expanded. */
function pricesOf(price: Raw): ProviderProduct['prices'] {
  const own = str(price.currency)?.toLowerCase()
  const amount = num(price.unit_amount)
  const others = Object.entries(raw(price.currency_options) ?? {}).flatMap(([currency, option]) => {
    const unit = num(raw(option)?.unit_amount)
    return currency === own || unit === null ? [] : [{ currency, amount: unit, ...taxOf(raw(option)) }]
  })
  return [...(own && amount !== null ? [{ currency: own, amount, ...taxOf(price) }] : []), ...others]
}

/**
 * A price with its product expanded, as far as `billing check` compares it
 * with the catalog: what this package calls a product is a Stripe price.
 * The catalog key is the price's `lookup_key`.
 */
export function stripeProductOf(value: unknown): ProviderProduct | null {
  const price = raw(value)
  const product = raw(price?.product)
  const id = str(price?.id)
  const name = str(product?.name) ?? str(price?.nickname)
  if (!price || !id || !name) return null
  const recurring = raw(price.recurring)
  return {
    id,
    key: str(price.lookup_key),
    name,
    archived: price.active !== true || product?.active === false,
    ...billedEvery(str(recurring?.interval), num(recurring?.interval_count)),
    prices: pricesOf(price),
    trialDays: num(recurring?.trial_period_days),
    ...(product && 'tax_code' in product ? { taxCode: idOf(product.tax_code) } : {}),
  }
}
