import { loggableId, millis, num, str, stringMetadata } from '../http.js'
import { MANAGED_BY, type ProviderProduct } from '../provider.js'
import type { ProviderEvent, Order, OrderReason, Refund, ProviderSubscription, SubscriptionStatus } from '../records.js'

// Polar's payloads read into the package's records. The same readers serve
// a webhook's `data` and an API answer: Polar sends one shape for both.
// Every reader answers `null` for a payload it cannot read whole, so a
// webhook reads as `unreadable` and an API call fails (a listing too, on
// the object it could not read), and nothing half-read is ever stored.

type Raw = Record<string, unknown>

const raw = (value: unknown): Raw | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : null

/**
 * Polar's subscription statuses in the package's words. `canceled` is over
 * for good: one set to end at the period's end stays `active` with
 * `cancel_at_period_end` until then.
 */
export const POLAR_STATUSES: Readonly<Record<string, SubscriptionStatus>> = {
  incomplete: 'incomplete',
  incomplete_expired: 'ended',
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  paused: 'paused',
  canceled: 'ended',
  unpaid: 'ended',
}

/** The version of a Polar object: `modified_at`, or `created_at` while it was never modified. */
const versionOf = (data: Raw): number | null => millis(data.modified_at) ?? millis(data.created_at)

/** The plan change Polar holds for the period's end, when it names a product. */
function pendingChangeOf(value: unknown): ProviderSubscription['pendingChange'] {
  const pending = raw(value)
  const productId = str(pending?.product_id)
  const appliesAt = millis(pending?.applies_at)
  return productId && appliesAt !== null ? { productId, appliesAt } : null
}

/**
 * A subscription. The entity it claims is its customer's `external_id`,
 * the id the checkout was opened with, and no other key.
 */
export function polarSubscription(value: unknown): ProviderSubscription | null {
  const data = raw(value)
  if (!data) return null
  const id = str(data.id)
  const customerId = str(data.customer_id)
  const productId = str(data.product_id)
  const status = typeof data.status === 'string' ? POLAR_STATUSES[data.status] : undefined
  const currentPeriodStart = millis(data.current_period_start)
  const updatedAt = versionOf(data)
  if (!id || !customerId || !productId || !status || currentPeriodStart === null || updatedAt === null) return null
  const ended = status === 'ended'
  return {
    id,
    customerId,
    entityId: str(raw(data.customer)?.external_id),
    productId,
    status,
    cancelAtPeriodEnd: !ended && data.cancel_at_period_end === true,
    currentPeriodStart,
    currentPeriodEnd: ended ? null : millis(data.current_period_end),
    trialEnd: millis(data.trial_end),
    endedAt: ended ? millis(data.ended_at) ?? millis(data.ends_at) ?? updatedAt : null,
    amount: num(data.amount),
    currency: str(data.currency)?.toLowerCase() ?? null,
    pendingChange: ended ? null : pendingChangeOf(data.pending_update),
    // Polar pauses at the period's end: until then the subscription stays `active` with `pause_at_period_end`, and the date it resumes.
    resumesAt: status === 'paused' || (!ended && data.pause_at_period_end === true) ? millis(data.resumes_at) : null,
    updatedAt,
  }
}

/**
 * Polar's billing reasons in the package's words. A meter cycle
 * (`subscription_meter_cycle`) bills a running subscription's usage at the
 * end of a meter period, apart from its renewal: no renewal (revenue counts
 * those by `subscription_cycle`), so a charge inside the period, as a
 * plan change's is. It grants nothing: its event reads as history
 * ({@link order}), else the plan's credits would be granted again mid-period.
 */
const REASONS: Readonly<Record<string, OrderReason>> = {
  purchase: 'purchase',
  subscription_create: 'subscription_create',
  subscription_cycle: 'subscription_cycle',
  subscription_update: 'subscription_update',
  subscription_meter_cycle: 'subscription_update',
}

/** Whether an order bills a meter period's usage: a charge that is no news of a plan's payment. */
const meterCycle = (value: unknown): boolean => raw(value)?.billing_reason === 'subscription_meter_cycle'

/**
 * What an order's lines span: their earliest start and latest end, `null`
 * for a one-time purchase. A fact of the order, for its history: a plan
 * change's lines start on the day of the change, so this is never the
 * period a plan's grant is keyed by (the subscription's own, apply.ts).
 */
function periodOf(items: unknown): { periodStart: number | null, periodEnd: number | null } {
  const lines = Array.isArray(items) ? items.map(raw) : []
  const starts = lines.flatMap(line => millis(line?.start_timestamp) ?? [])
  const ends = lines.flatMap(line => millis(line?.end_timestamp) ?? [])
  return { periodStart: starts.length ? Math.min(...starts) : null, periodEnd: ends.length ? Math.max(...ends) : null }
}

/** Whether an order is paid: one that is not (`pending`, `draft`, `void`) is nothing the package keeps. */
export const polarOrderPaid = (value: unknown): boolean => raw(value)?.paid === true

/**
 * A paid order; `null` for one not paid yet, and for one that cannot be
 * read whole ({@link polarOrderPaid} tells the two apart).
 * `paidAt` is the order's `created_at`: Polar has no time of payment, and
 * the one time that never moves keeps a later read of the order the same.
 */
export function polarOrder(value: unknown): Order | null {
  const data = raw(value)
  if (!data || data.paid !== true) return null
  const id = str(data.id)
  const customerId = str(data.customer_id)
  const amount = num(data.total_amount)
  const currency = str(data.currency)
  const paidAt = millis(data.created_at)
  const updatedAt = versionOf(data)
  const reason = typeof data.billing_reason === 'string' && Object.hasOwn(REASONS, data.billing_reason) ? REASONS[data.billing_reason]! : null
  if (!id || !customerId || amount === null || !currency || paidAt === null || updatedAt === null || !reason) return null
  return {
    id,
    customerId,
    entityId: str(raw(data.customer)?.external_id),
    productId: str(data.product_id),
    subscriptionId: str(data.subscription_id),
    checkoutId: str(data.checkout_id),
    reason,
    amount,
    taxAmount: num(data.tax_amount),
    currency: currency.toLowerCase(),
    ...periodOf(data.items),
    paidAt,
    metadata: stringMetadata(data.metadata),
    updatedAt,
  }
}

const REFUND_STATUSES: Readonly<Record<string, Refund['status']>> = { pending: 'pending', succeeded: 'succeeded', failed: 'failed', canceled: 'failed' }

/**
 * Where a dispute stands, in Polar's `DisputeStatus`: open (`pending`)
 * through its early warning, the response it needs and its review, as
 * Stripe's inquiry and review are; `succeeded` once the money is the
 * cardholder's: `lost`, or `prevented`, which Polar settles before the
 * chargeback by refunding the order (that refund names the dispute and
 * reads as it, so the money is counted once: {@link polarRefund});
 * `failed` once it is the seller's again (`won`). Any other word is
 * unreadable, never guessed open.
 * https://polar.sh/docs/api-reference/2026-10/dispute_created (read 2026-12-11)
 */
const DISPUTE_STATUSES: Readonly<Record<string, Refund['status']>> = {
  early_warning: 'pending',
  needs_response: 'pending',
  under_review: 'pending',
  lost: 'succeeded',
  prevented: 'succeeded',
  won: 'failed',
}

/**
 * A reversal of an order, tax included (Polar reports the tax apart), of
 * `kind`, its status read through `statuses`. Its version is its own
 * `modified_at`.
 */
function polarReversal(data: Record<string, unknown>, kind: Refund['kind'], statuses: Readonly<Record<string, Refund['status']>>): Refund | null {
  const id = str(data.id)
  const amount = num(data.amount)
  const currency = str(data.currency)
  const createdAt = millis(data.created_at)
  const status = typeof data.status === 'string' && Object.hasOwn(statuses, data.status) ? statuses[data.status] : undefined
  if (!id || amount === null || !currency || createdAt === null || !status) return null
  return {
    id,
    kind,
    orderId: str(data.order_id),
    status,
    amount: amount + (num(data.tax_amount) ?? 0),
    currency: currency.toLowerCase(),
    reason: str(data.reason)?.toLowerCase() ?? null,
    createdAt,
    updatedAt: millis(data.modified_at) ?? createdAt,
  }
}

/**
 * A dispute (a chargeback) as a {@link Refund} of kind `dispute`:
 * `GET /v1/disputes/{id}`, a `dispute.*` payload, or the `dispute` a
 * refund carries.
 */
export function polarDispute(value: unknown): Refund | null {
  const data = raw(value)
  return data ? polarReversal(data, 'dispute', DISPUTE_STATUSES) : null
}

/**
 * A refund. One that carries a `dispute` is the refund Polar made to
 * prevent that chargeback: it reads as the dispute itself, under the
 * dispute's id and version, so the `dispute.*` events and the refund's own
 * are one record of one reversal, and the money is never counted twice.
 */
export function polarRefund(value: unknown): Refund | null {
  const data = raw(value)
  if (!data) return null
  if (data.dispute !== null && data.dispute !== undefined) return polarDispute(data.dispute)
  return polarReversal(data, 'refund', REFUND_STATUSES)
}

/** A product, as far as `billing sync` compares it with the catalog. */
export function polarProduct(value: unknown): ProviderProduct | null {
  const data = raw(value)
  const id = str(data?.id)
  const name = str(data?.name)
  if (!data || !id || !name) return null
  const prices = (Array.isArray(data.prices) ? data.prices.map(raw) : []).flatMap((price) => {
    const amount = num(price?.price_amount)
    const currency = str(price?.price_currency)
    return price && price.is_archived !== true && amount !== null && currency ? [{ currency: currency.toLowerCase(), amount }] : []
  })
  return {
    id,
    key: stringMetadata(data.metadata).key ?? null,
    managed: stringMetadata(data.metadata).managedBy === MANAGED_BY,
    name,
    archived: data.is_archived === true,
    interval: data.recurring_interval === 'month' || data.recurring_interval === 'year' ? data.recurring_interval : null,
    prices,
    trialDays: data.trial_interval === 'day' ? num(data.trial_interval_count) : null,
  }
}

/** A billing event before it is named: each member of the union without the provider's name for it. */
type Reading = ProviderEvent extends infer Event ? Event extends { type: 'ignored' | 'unreadable' } ? never : Omit<Event, 'providerType' | 'refetch'> : never

type Read = (data: unknown) => Reading | null

// The version of every event is its object's own `modified_at` (or
// `created_at`): the readers refuse an object without one.
const subscription: Read = (data) => {
  const read = polarSubscription(data)
  return read ? { type: 'subscription.updated', subscription: read, version: read.updatedAt } : null
}

// An order event carries its subscription too, but without the customer
// and the pending change: read as a state it would take a scheduled change
// back. The subscription's own events say what it is.
// A meter cycle's charge is paid and no news of the plan's payment: history, which grants nothing.
const order: Read = (data) => {
  const read = polarOrder(data)
  return read ? { type: 'order.paid', order: read, version: read.updatedAt, ...(meterCycle(data) ? { history: true as const } : {}) } : null
}

// The order's facts, and no news of its payment: `order.updated` is sent
// before `order.paid` for the same charge (recorded on the sandbox), and
// again for any later touch of an old order.
const orderFacts: Read = (data) => {
  const read = polarOrder(data)
  return read ? { type: 'order.paid', order: read, version: read.updatedAt, history: true } : null
}

const refund: Read = (data) => {
  const read = polarRefund(data)
  if (!read) return null
  return read.kind === 'dispute' ? { type: 'order.disputed', refund: read, version: read.updatedAt } : { type: 'order.refunded', refund: read, version: read.updatedAt }
}

// A chargeback, opened and each time its status moves. Ordered by its own
// `modified_at`, so a stale delivery never takes a later state back.
const dispute: Read = (data) => {
  const read = polarDispute(data)
  return read ? { type: 'order.disputed', refund: read, version: read.updatedAt } : null
}

const READERS: Readonly<Record<string, Read>> = {
  'subscription.created': subscription,
  'subscription.updated': subscription,
  'subscription.active': subscription,
  'subscription.canceled': subscription,
  'subscription.uncanceled': subscription,
  'subscription.past_due': subscription,
  'subscription.paused': subscription,
  'subscription.resumed': subscription,
  'subscription.revoked': subscription,
  'order.paid': order,
  // The order's facts, or corrected; `null` (ignored) while it is not paid.
  'order.updated': orderFacts,
  // The refund itself is `refund.created`'s: this one makes sure the order is known first.
  'order.refunded': orderFacts,
  'refund.created': refund,
  'refund.updated': refund,
  'dispute.created': dispute,
  'dispute.updated': dispute,
  'customer.deleted': (data) => {
    const customerId = str(raw(data)?.id)
    return customerId ? { type: 'customer.deleted', customerId } : null
  },
  'checkout.expired': (data) => {
    const checkoutId = str(raw(data)?.id)
    return checkoutId ? { type: 'checkout.expired', checkoutId } : null
  },
}

/**
 * The Polar events the billing pipeline reads, and so the events the
 * endpoint subscribes to: every one {@link polarEvent} reads as more than
 * `ignored`; every other one is logged and ignored.
 */
export const POLAR_READ_EVENTS: readonly string[] = Object.keys(READERS)

/**
 * A verified webhook body's event, `{ type, timestamp, data }`, in the
 * package's words, under Polar's own name for it. One the adapter does
 * not read is `ignored`, as is an order's event while the order is not
 * paid; one it reads and cannot read whole is `unreadable`, with the
 * object's id.
 */
export function polarEvent(payload: unknown): ProviderEvent {
  const envelope = raw(payload)
  const providerType = str(envelope?.type) ?? 'unknown'
  if (!Object.hasOwn(READERS, providerType)) return { type: 'ignored', providerType }
  const read = READERS[providerType]!(envelope?.data)
  if (read) return { ...read, providerType }
  const unpaid = providerType.startsWith('order.') && !polarOrderPaid(envelope?.data)
  if (unpaid) return { type: 'ignored', providerType }
  const objectId = loggableId(raw(envelope?.data)?.id) ?? null
  const prefix = providerType.split('.')[0]!
  const kind = Object.hasOwn(KINDS, prefix) ? KINDS[prefix] : undefined
  // What to read in its place: the API may answer the object where the webhook's body could not be read.
  return { type: 'unreadable', objectId, providerType, ...(objectId && kind ? { refetch: { kind, id: objectId } } : {}) }
}

/** The objects an event's name can be about, as a refetch names them: a dispute is read back like a refund (`getRefund`), as the pipeline keeps both as reversals of an order. */
const KINDS: Readonly<Record<string, NonNullable<ProviderEvent['refetch']>['kind']>> = { subscription: 'subscription', order: 'order', refund: 'refund', dispute: 'refund' }
