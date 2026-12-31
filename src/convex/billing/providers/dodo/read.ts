import { cancelReasonOf, claimOf, loggableId, millis, num, str, stringMetadata, trialEndOf } from '../http.js'
import type { ProviderProduct } from '../provider.js'
import type { ProviderEvent, ProviderOrder, OrderReason, Refund, ProviderSubscription, SubscriptionStatus } from '../records.js'

// Dodo's payloads read into the package's records. A webhook's `data` is
// the object as the API returns it (plus `payload_type`), so one reader
// serves both. Every reader answers `null` for a payload it cannot read
// whole: a webhook then reads as `unreadable` and an API call fails, a
// listing too, on the object it could not read.
//
// No subscription, refund or dispute carries a time of its own last change
// (read on the test host, 2026-12-10: none has an `updated_at`); a payment
// does, on `GET /payments/{id}` and never in the list. So `updatedAt` is
// `null` everywhere but on an order read by id.

type Raw = Record<string, unknown>

const raw = (value: unknown): Raw | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : null

/** One of a table's own words for a provider's string, or nothing: never a key the object inherits. */
const wordOf = <Word>(table: Readonly<Record<string, Word>>, value: unknown): Word | undefined => typeof value === 'string' && Object.hasOwn(table, value) ? table[value] : undefined

const DAY = 86_400_000

/**
 * Dodo's subscription statuses in the package's words
 * (docs.dodopayments.com/features/subscription, read 2026-12-10).
 * `on_hold` and `past_due` both come back to `active` once a retry or a
 * new payment method pays, so neither is an end. `paused` is a status of
 * its own. `cancelled`, `failed` (the mandate never went through) and
 * `expired` are the three the docs draw as terminal: a cancelled plan is
 * bought again as a new subscription. A trial has no status: see
 * {@link trialOf}.
 */
const STATUSES: Readonly<Record<string, SubscriptionStatus>> = {
  pending: 'incomplete',
  active: 'active',
  on_hold: 'past_due',
  past_due: 'past_due',
  paused: 'paused',
  cancelled: 'ended',
  failed: 'ended',
  expired: 'ended',
}

/** Slack between a trial's nominal end and the first charge, which Dodo dates some seconds after it. */
const TRIAL_SLACK_MS = 3_600_000

/**
 * A subscription's trial: whether it still runs, and when it ends. Dodo
 * has no trial status: a trial is the first period of an `active`
 * subscription with `trial_period_days`, which a plan change that ends the
 * trial sets to 0. It runs while the next charge is the trial's own end:
 * `trial_end`, which moves to the day the trial ended once it is over (the
 * API answers it, Dodo's reference does not name it: read on the test host
 * 2026-12-29), else `trial_period_days` after the creation. Never told by
 * `previous_billing_date`: every plan change moves that, one that charges
 * nothing and one whose charge was declined too, while the trial runs on.
 */
function trialOf(data: Raw, createdAt: number, nextBilling: number | null): { trialing: boolean, trialEnd: number | null } {
  const days = num(data.trial_period_days) ?? 0
  const named = millis(data.trial_end)
  if (days <= 0) return { trialing: false, trialEnd: trialEndOf(data.status, named) }
  const nominalEnd = createdAt + days * DAY
  const active = data.status === 'active'
  const trialing = active && nextBilling !== null && nextBilling <= (named ?? nominalEnd + TRIAL_SLACK_MS)
  // While it runs, the trial ends with the first charge, which Dodo dates itself. One charged before its day ended with that charge.
  const over = active ? Math.min(nominalEnd, millis(data.previous_billing_date) ?? nominalEnd) : nominalEnd
  return { trialing, trialEnd: trialEndOf(data.status, trialing ? nextBilling : named ?? over) }
}

/** The plan change Dodo holds for a later date: at its own date, else at the next billing date. */
function pendingChangeOf(data: Raw, nextBilling: number | null): ProviderSubscription['pendingChange'] {
  const change = raw(data.scheduled_change)
  const productId = str(change?.product_id)
  const appliesAt = millis(change?.effective_at) ?? nextBilling
  return productId && appliesAt !== null ? { productId, appliesAt } : null
}

/**
 * When a pause ends: Dodo's own `resumes_at`, read only from a
 * subscription that is paused, or set to be at its next billing date
 * (`pause_at_next_billing_date`: it stays `active` until then). `null` for
 * a pause made in Dodo's dashboard or portal without a date, which lasts
 * until a call resumes it.
 */
const resumesAtOf = (data: Raw, status: SubscriptionStatus): number | null =>
  status === 'paused' || (status === 'active' && data.pause_at_next_billing_date === true) ? millis(data.resumes_at) : null

/**
 * When the period paid for ends: at the next billing date. A pause ends it
 * the day it starts (`paused_at`): one made at once, in Dodo's dashboard,
 * keeps the days left for after it, by moving the billing date as far as
 * the pause was long (docs.dodopayments.com/features/subscription, read 2026-12-31).
 */
function periodEndOf(data: Raw, status: SubscriptionStatus, nextBilling: number | null): number | null {
  if (status === 'ended') return null
  const paused = status === 'paused' ? millis(data.paused_at) : null
  return paused !== null && nextBilling !== null ? Math.min(paused, nextBilling) : nextBilling
}

/** When a subscription that is over ended: when it was cancelled, the end of its term for one that expired, else (it never started) when it was made. */
const endedAtOf = (data: Raw, createdAt: number, nextBilling: number | null): number => millis(data.cancelled_at) ?? (data.status === 'expired' ? millis(data.expires_at) ?? nextBilling : null) ?? createdAt

/**
 * A subscription: `GET /subscriptions/{id}`, an item of the list, the
 * answer to a `PATCH`, or a `subscription.*` payload. The period is
 * `previous_billing_date` to `next_billing_date`; one never billed began
 * when it was made, and so did one in its trial, whatever plan changes
 * moved that date since.
 */
export function readDodoSubscription(value: unknown): ProviderSubscription | null {
  const data = raw(value)
  if (!data) return null
  const id = str(data.subscription_id)
  const customerId = str(raw(data.customer)?.customer_id)
  const productId = str(data.product_id)
  const word = wordOf(STATUSES, data.status)
  const createdAt = millis(data.created_at)
  const nextBilling = millis(data.next_billing_date)
  if (!id || !customerId || !productId || !word || createdAt === null) return null
  const ended = word === 'ended'
  // A subscription that runs has a next charge: without its date the period cannot be read. One pending (never charged) may have none yet.
  if (!ended && word !== 'incomplete' && nextBilling === null) return null
  const { trialing, trialEnd } = trialOf(data, createdAt, nextBilling)
  return {
    id,
    customerId,
    ...claimOf(data.metadata),
    productId,
    status: trialing ? 'trialing' : word,
    cancelAtPeriodEnd: !ended && data.cancel_at_next_billing_date === true,
    ...cancelReasonOf(data.cancellation_feedback),
    startedAt: createdAt,
    currentPeriodStart: (trialing ? null : millis(data.previous_billing_date)) ?? createdAt,
    currentPeriodEnd: periodEndOf(data, word, nextBilling),
    trialEnd,
    endedAt: ended ? endedAtOf(data, createdAt, nextBilling) : null,
    // What each renewal charges before tax, in the currency Dodo bills this buyer in.
    amount: num(data.recurring_pre_tax_amount),
    currency: str(data.currency)?.toLowerCase() ?? null,
    pendingChange: ended ? null : pendingChangeOf(data, nextBilling),
    resumesAt: resumesAtOf(data, trialing ? 'trialing' : word),
    updatedAt: null,
  }
}

/**
 * Why a payment was charged, from `charge_type`. A payment of no
 * subscription has none. A subscription's without one is the charge a new
 * payment method settles a failed renewal with (read on the test host):
 * that renewal's. `null` for a type the package has no word for.
 */
function reasonOf(data: Raw): OrderReason | null {
  if (data.charge_type === null || data.charge_type === undefined) return str(data.subscription_id) ? 'subscription_cycle' : 'purchase'
  return wordOf<OrderReason>({ new: 'subscription_create', renewal: 'subscription_cycle', plan_change: 'subscription_update', on_demand: 'subscription_cycle' }, data.charge_type) ?? null
}

/**
 * The product a payment paid for: the cart's, for a one-time purchase. A
 * subscription's charge has no cart; its line items name the product each
 * line was charged for (`items_id`), and a plan change's hold two, the
 * old plan's credit and the new plan's charge: the greatest line is the
 * plan the payment bought.
 */
function productOf(data: Raw, lineItems: unknown): string | null {
  const cart = Array.isArray(data.product_cart) ? raw(data.product_cart[0]) : null
  const lines = (Array.isArray(raw(lineItems)?.items) ? raw(lineItems)!.items as unknown[] : []).map(raw)
  // A trial's start is one line of 0: the first line stands until a greater one.
  const charged = lines.reduce<Raw | null>((most, line) => most === null || (num(line?.amount) ?? 0) > (num(most.amount) ?? 0) ? line : most, null)
  return str(cart?.product_id) ?? str(charged?.items_id)
}

/** What a payment's service periods span, for its own subscription: `null` for a one-time purchase and for a charge that opened no period. */
function periodOf(data: Raw): { periodStart: number | null, periodEnd: number | null } {
  const periods = (Array.isArray(data.service_periods) ? data.service_periods.map(raw) : []).filter(period => period?.subscription_id === data.subscription_id)
  const starts = periods.flatMap(period => millis(period?.starts_at) ?? [])
  const ends = periods.flatMap(period => millis(period?.ends_at) ?? [])
  return { periodStart: starts.length ? Math.min(...starts) : null, periodEnd: ends.length ? Math.max(...ends) : null }
}

/**
 * Whether a payment is a card saved and nothing bought: Dodo charges 0,
 * marked `is_update_payment_method`, when a customer adds a payment
 * method. It pays for no period and is no order. One that also settles a
 * failed renewal charges it, and is an order like any other.
 */
export const dodoCardUpdate = (value: unknown): boolean => raw(value)?.is_update_payment_method === true && raw(value)?.total_amount === 0

/**
 * A succeeded payment as an order: the payment's id is the order's.
 * `null` for a payment that did not succeed, for a card update
 * ({@link dodoCardUpdate}) and for one that cannot be read whole.
 * `lineItems` is the answer of `GET /payments/{id}/line-items`, where the
 * caller read it: a webhook's payload has none, so a subscription's charge
 * names no product there. `paidAt` is `created_at`, the one time of a
 * payment that never moves.
 */
export function readDodoOrder(value: unknown, lineItems?: unknown): ProviderOrder | null {
  const data = raw(value)
  if (!data || data.status !== 'succeeded' || dodoCardUpdate(data)) return null
  const id = str(data.payment_id)
  const customerId = str(raw(data.customer)?.customer_id)
  const amount = num(data.total_amount)
  const currency = str(data.currency)
  const paidAt = millis(data.created_at)
  const reason = reasonOf(data)
  if (!id || !customerId || amount === null || !currency || paidAt === null || !reason) return null
  return {
    id,
    customerId,
    ...claimOf(data.metadata),
    productId: productOf(data, lineItems),
    subscriptionId: str(data.subscription_id),
    checkoutId: str(data.checkout_session_id),
    reason,
    amount,
    taxAmount: num(data.tax),
    currency: currency.toLowerCase(),
    invoiceNumber: null,
    ...periodOf(data),
    paidAt,
    metadata: stringMetadata(data.metadata),
    updatedAt: millis(data.updated_at),
  }
}

/** A refund's statuses: `review` (the processor is checking it) is not final yet. */
const REFUND_STATUSES: Readonly<Record<string, Refund['status']>> = { pending: 'pending', review: 'pending', succeeded: 'succeeded', failed: 'failed' }

/**
 * Where a dispute stands. Open while it is opened or challenged. The
 * money is gone when it is lost, accepted (the merchant gave in) or
 * expired (no answer in time: "typically resolves against you"), and back
 * when it is won or cancelled (the cardholder withdrew it).
 * docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide, read 2026-12-10.
 */
const DISPUTE_STATUSES: Readonly<Record<string, Refund['status']>> = {
  dispute_opened: 'pending',
  dispute_challenged: 'pending',
  dispute_lost: 'succeeded',
  dispute_accepted: 'succeeded',
  dispute_expired: 'succeeded',
  dispute_won: 'failed',
  dispute_cancelled: 'failed',
}

/** An amount in the minor unit: a number, or the string of digits Dodo writes a dispute's amount as. Any other text is not read: its unit is not documented. */
function minorUnits(value: unknown): number | null {
  if (typeof value === 'string') return /^\d{1,15}$/.test(value) ? Number(value) : null
  return num(value)
}

/** What a refund and a dispute share: the payment taken back, how much of it, and since when. */
function reversalOf(data: Raw, id: string | null, status: Refund['status'] | undefined, kind: Refund['kind']): Refund | null {
  const amount = minorUnits(data.amount)
  const currency = str(data.currency)
  const createdAt = millis(data.created_at)
  if (!id || !status || amount === null || !currency || createdAt === null) return null
  return { id, kind, orderId: str(data.payment_id), status, amount, currency: currency.toLowerCase(), reason: str(data.reason)?.toLowerCase() ?? null, createdAt, updatedAt: null }
}

/** A refund, tax included: `GET /refunds/{id}`, the answer to `POST /refunds`, or a `refund.*` payload. */
export function readDodoRefund(value: unknown): Refund | null {
  const data = raw(value)
  return data ? reversalOf(data, str(data.refund_id), wordOf(REFUND_STATUSES, data.status), 'refund') : null
}

/**
 * A refund of `payment` in the currency the customer paid: one made in the
 * Dodo dashboard can be in the settlement currency, where its amount says
 * nothing beside the payment's. It counts for its share of the settlement
 * amount, to the next minor unit, so refunds of the whole come to the whole.
 */
export function inPaidCurrency(refund: Refund, payment: Raw): Refund {
  const currency = str(payment.currency)?.toLowerCase()
  const total = num(payment.total_amount)
  const settled = num(payment.settlement_amount)
  if (!currency || refund.currency === currency || refund.currency !== str(payment.settlement_currency)?.toLowerCase() || !total || !settled) return refund
  return { ...refund, currency, amount: Math.min(total, Math.ceil(refund.amount * total / settled)) }
}

/** A dispute: `GET /disputes/{id}` or a `dispute.*` payload. Never run on the test host: built from the documented schema. */
export function readDodoDispute(value: unknown): Refund | null {
  const data = raw(value)
  return data ? reversalOf(data, str(data.dispute_id), wordOf(DISPUTE_STATUSES, data.dispute_status), 'dispute') : null
}

/** A product, as far as `billing check` compares it with the catalog. The list holds its price under `price_detail`, a read by id under `price`. */
export function readDodoProduct(value: unknown): ProviderProduct | null {
  const data = raw(value)
  const id = str(data?.product_id)
  const name = str(data?.name)
  if (!data || !id || !name) return null
  const price = raw(data.price_detail) ?? raw(data.price)
  const amount = num(price?.price)
  const currency = str(price?.currency)
  const every = price?.type === 'recurring_price' && price.payment_frequency_count === 1 ? str(price.payment_frequency_interval)?.toLowerCase() : undefined
  return {
    id,
    key: stringMetadata(data.metadata).key ?? null,
    name,
    archived: false,
    interval: every === 'month' || every === 'year' ? every : null,
    prices: amount !== null && currency ? [{ currency: currency.toLowerCase(), amount }] : [],
    trialDays: num(price?.trial_period_days) || null,
  }
}

/** A billing event before it is named: each member of the union that carries an object, without the provider's name for it. */
type Reading = ProviderEvent extends infer Event ? Event extends { type: 'subscription.updated' | 'order.paid' | 'order.refunded' | 'order.disputed' } ? Omit<Event, 'providerType' | 'refetch'> : never : never

/** How one kind of Dodo object is read from an event: what the pipeline reads in its place, the field its id is in, and the reader. `'nothing'` for a payload that is whole and nothing the package keeps. */
interface Reader {
  kind: NonNullable<ProviderEvent['refetch']>['kind']
  id: string
  read: (data: Raw) => Reading | 'nothing' | null
}

// Dodo is a `refetch` provider: no event carries a version. Its envelope's
// `timestamp` is when the event occurred, and a retry "always" carries "the
// latest payload state at delivery time" (the webhooks page, read
// 2026-12-10), so that time does not date the state beside it. Every event
// names the object to read instead; the payload is read all the same, so a
// delivery nobody can read is known as one.
const subscription: Reader = {
  kind: 'subscription',
  id: 'subscription_id',
  read: (data) => {
    const read = readDodoSubscription(data)
    return read && { type: 'subscription.updated', subscription: read, version: null }
  },
}

const payment: Reader = {
  kind: 'order',
  id: 'payment_id',
  read: (data) => {
    if (dodoCardUpdate(data)) return 'nothing'
    const read = readDodoOrder(data)
    return read && { type: 'order.paid', order: read, version: null }
  },
}

const refund: Reader = {
  kind: 'refund',
  id: 'refund_id',
  read: (data) => {
    const read = readDodoRefund(data)
    return read && { type: 'order.refunded', refund: read, version: null }
  },
}

// A dispute is read back through `getRefund`, like a refund: the pipeline keeps both as reversals of an order.
const dispute: Reader = {
  kind: 'refund',
  id: 'dispute_id',
  read: (data) => {
    const read = readDodoDispute(data)
    return read && { type: 'order.disputed', refund: read, version: null }
  },
}

const READERS: Readonly<Record<string, Reader>> = {
  'payment.succeeded': payment,
  'subscription.active': subscription,
  'subscription.updated': subscription,
  'subscription.renewed': subscription,
  'subscription.plan_changed': subscription,
  'subscription.on_hold': subscription,
  'subscription.past_due': subscription,
  'subscription.paused': subscription,
  'subscription.unpaused': subscription,
  'subscription.cancelled': subscription,
  'subscription.failed': subscription,
  'subscription.expired': subscription,
  'refund.succeeded': refund,
  'refund.failed': refund,
  'dispute.opened': dispute,
  'dispute.challenged': dispute,
  'dispute.accepted': dispute,
  'dispute.cancelled': dispute,
  'dispute.expired': dispute,
  'dispute.won': dispute,
  'dispute.lost': dispute,
}

/** The events the endpoint subscribes to: every one {@link dodoEvent} reads as more than `ignored`. */
export const DODO_WEBHOOK_EVENTS: readonly string[] = Object.keys(READERS)

/**
 * A verified webhook body's event, `{ business_id, type, timestamp, data }`,
 * in the package's words under Dodo's own name for it. One the adapter
 * does not read is `ignored`, as is a card update's payment of 0; one it
 * reads and cannot read whole is `unreadable`, under the object's id.
 * Every other names the object the pipeline reads before it applies
 * anything, with no version of its own.
 */
export function dodoEvent(payload: unknown): ProviderEvent {
  const envelope = raw(payload)
  const providerType = str(envelope?.type) ?? 'unknown'
  if (!Object.hasOwn(READERS, providerType)) return { type: 'ignored', providerType }
  const reader = READERS[providerType]!
  const data = raw(envelope?.data) ?? {}
  const read = reader.read(data)
  if (read === 'nothing') return { type: 'ignored', providerType }
  const id = str(data[reader.id])
  if (read && id) return { ...read, providerType, refetch: { kind: reader.kind, id } }
  // What to read in its place: the API may answer the object where the webhook's body could not be read.
  const objectId = loggableId(id) ?? null
  return { type: 'unreadable', objectId, providerType, ...(objectId ? { refetch: { kind: reader.kind, id: objectId } } : {}) }
}
