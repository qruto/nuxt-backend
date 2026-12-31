import { CONSENT_METADATA_KEYS, EMAIL_OPT_OUT_METADATA } from '../../consent.js'
import { claimOf, idOf, loggableId, millis, num, startOf, str, stringMetadata } from '../http.js'
import type { ProviderProduct } from '../provider.js'
import type { ProviderEvent, ProviderOrder, OrderReason, Refund, ProviderSubscription, SubscriptionStatus } from '../records.js'

// Creem's payloads read into the package's records. A webhook's `object`
// and an API answer are one shape, so one reader serves both. Every reader
// answers `null` for a payload it cannot read whole: a webhook then reads
// as `unreadable`, an API call fails, and nothing half-read is stored.

type Raw = Record<string, unknown>

const raw = (value: unknown): Raw | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : null

/**
 * A Creem time in Unix milliseconds. A subscription, an order and a product
 * carry ISO strings; a transaction, a refund, a dispute and an event's
 * envelope carry the milliseconds themselves.
 */
export const creemTime = (value: unknown): number | null => num(value) ?? millis(value)

/**
 * Creem's subscription statuses in the package's words. Only `canceled` is
 * over for good: Creem's docs say of `subscription.expired` that payment
 * retries may still follow and that "the subscription status will be
 * terminal only when status is changed to `canceled`", and tell `unpaid`
 * to be treated like `past_due`. `scheduled_cancel` is an active
 * subscription set to end with its period.
 */
const STATUSES: Readonly<Record<string, SubscriptionStatus>> = {
  incomplete: 'incomplete',
  trialing: 'trialing',
  active: 'active',
  scheduled_cancel: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  expired: 'past_due',
  paused: 'paused',
  canceled: 'ended',
}

/** A word looked up in one of the tables here, or nothing: never a key of the object's prototype. */
const wordOf = <T>(table: Readonly<Record<string, T>>, word: unknown): T | undefined => typeof word === 'string' && Object.hasOwn(table, word) ? table[word] : undefined

/**
 * What a renewal charges before tax: the product's price for each unit.
 * Creem's subscription carries no amount of its own, so this is read from
 * the product it embeds, and is `null` where the payload names the product
 * by id alone.
 */
function priceOf(data: Raw): Pick<ProviderSubscription, 'amount' | 'currency'> {
  const product = raw(data.product)
  const price = num(product?.price)
  const units = num(raw(Array.isArray(data.items) ? data.items[0] : null)?.units) ?? 1
  return { amount: price === null ? null : price * units, currency: str(product?.currency)?.toLowerCase() ?? null }
}

/**
 * The metadata key of a subscription that its buyer took again in Creem's
 * portal, which names the ended one. Creem copies all of that one's metadata
 * beside it (test store, 2026-12-29).
 */
const RESUBSCRIBED_KEY = 'resubscribed_from_subscription_id'

/** What the boxes under the app's own checkout said: the consent to start at once, and the objection to emails. */
const BOX_KEYS: ReadonlySet<string> = new Set([CONSENT_METADATA_KEYS.at, CONSENT_METADATA_KEYS.version, EMAIL_OPT_OUT_METADATA])

/** The metadata a subscription's order keeps. A copy ({@link RESUBSCRIBED_KEY}) says nothing of the boxes: Creem's portal showed the buyer none. */
function orderMetadata(value: unknown): Record<string, string> {
  const metadata = stringMetadata(value)
  return metadata[RESUBSCRIBED_KEY] ? Object.fromEntries(Object.entries(metadata).filter(([key]) => !BOX_KEYS.has(key))) : metadata
}

/**
 * A subscription. Creem has no field for a trial's end: a trial is the
 * subscription's current period (the sandbox's one-day trial ran from
 * `current_period_start_date` for a day), so `trialEnd` is the period's end
 * while the status is `trialing`. It schedules no plan change and a pause
 * has no date.
 */
export function readCreemSubscription(value: unknown): ProviderSubscription | null {
  const data = raw(value)
  if (!data) return null
  const resubscribedFrom = stringMetadata(data.metadata)[RESUBSCRIBED_KEY]
  const id = str(data.id)
  const customerId = idOf(data.customer)
  const productId = idOf(data.product)
  const status = wordOf(STATUSES, data.status)
  // One that never charged (a checkout left at its payment) may have no period yet: it starts when it was made.
  const currentPeriodStart = creemTime(data.current_period_start_date) ?? (status === 'incomplete' ? creemTime(data.created_at) : null)
  const updatedAt = creemTime(data.updated_at)
  if (!id || !customerId || !productId || !status || currentPeriodStart === null || updatedAt === null) return null
  const ended = status === 'ended'
  const periodEnd = creemTime(data.current_period_end_date)
  return {
    id,
    customerId,
    ...claimOf(data.metadata),
    ...(resubscribedFrom ? { resubscribedFrom } : {}),
    productId,
    status,
    cancelAtPeriodEnd: data.status === 'scheduled_cancel',
    ...startOf(creemTime(data.created_at)),
    currentPeriodStart,
    currentPeriodEnd: ended ? null : periodEnd,
    trialEnd: status === 'trialing' ? periodEnd : null,
    endedAt: ended ? creemTime(data.canceled_at) ?? updatedAt : null,
    ...priceOf(data),
    pendingChange: null,
    resumesAt: null,
    updatedAt,
  }
}

/** A transaction's statuses that say it was paid: one refunded or charged back since was paid first. */
const PAID: ReadonlySet<unknown> = new Set(['paid', 'refunded', 'partialRefund', 'chargedBack', 'chargeback'])
/** The statuses of a transaction that was never paid: nothing the package keeps. */
const UNPAID: ReadonlySet<unknown> = new Set(['pending', 'uncollectible', 'declined', 'canceled', 'void'])

/** Whether a transaction is one the package keeps: any but one Creem says was never paid. */
export const creemTransactionKept = (value: unknown): boolean => !UNPAID.has(raw(value)?.status)

/**
 * Why a subscription's transaction was charged, as far as Creem says: the
 * first one's period starts just before the subscription's own
 * `created_at` (a second or so on the sandbox's three), any later one
 * after it. Creem does not tell a renewal from a plan change's charge.
 */
function reasonOf(subscriptionId: string | null, periodStart: number | null, subscription: Raw | null): OrderReason {
  if (!subscriptionId) return 'purchase'
  const created = creemTime(subscription?.created_at)
  return created !== null && periodStart !== null && periodStart <= created ? 'subscription_create' : 'subscription_cycle'
}

/**
 * How far a charge's period and its subscription's may differ and still be
 * one: the two were the same to the millisecond on every charge of the
 * sandbox's that changed no interval.
 */
const PERIOD_SKEW_MS = 60 * 60_000

/**
 * Whether a subscription, as it was read, has not caught up with its latest
 * charge. A change between a monthly and a yearly price starts a new period
 * and charges it first: Creem sends that `subscription.paid` with the plan and
 * the period the subscription is leaving, and moves it two to four seconds
 * later (sandbox, 2026-12-29). The plan it names is then not the one paid for.
 */
export function creemBehindCharge(of: unknown, charge: unknown = raw(of)?.last_transaction): boolean {
  const [subscription, transaction] = [raw(of), raw(charge)]
  const [start, end] = [creemTime(transaction?.period_start), creemTime(transaction?.period_end)]
  const [heldStart, heldEnd] = [creemTime(subscription?.current_period_start_date), creemTime(subscription?.current_period_end_date)]
  if (start === null || heldStart === null) return false
  if (start > heldStart + PERIOD_SKEW_MS) return true
  // Changed within the hour it was bought in: the starts are close, and the ends tell. A charge of an earlier period is no news.
  return start >= heldStart - PERIOD_SKEW_MS && end !== null && heldEnd !== null && Math.abs(end - heldEnd) > PERIOD_SKEW_MS
}

/**
 * A paid transaction as an order: what Creem charges a subscription with,
 * and what a refund names. `amount_paid` includes the tax, `amount` is
 * before it. `of` is the subscription the transaction paid for, when the
 * caller holds it whole: a transaction names neither a product nor the
 * checkout's metadata, so the entity and the metadata come from the
 * subscription, and the product too when this is its latest charge (an
 * older one may have paid for another plan) and the subscription has caught
 * up with it ({@link creemBehindCharge}). A transaction has no
 * `updated_at`: its event is versioned by the subscription it comes in.
 */
export function creemOrder(value: unknown, of: unknown = null): ProviderOrder | null {
  const data = raw(value)
  if (!data || !PAID.has(data.status)) return null
  const subscription = raw(of)
  const id = str(data.id)
  const customerId = idOf(data.customer) ?? idOf(subscription?.customer)
  const amount = num(data.amount_paid)
  const currency = str(data.currency)
  const paidAt = creemTime(data.created_at)
  if (!id || !customerId || amount === null || !currency || paidAt === null) return null
  const subscriptionId = str(subscription?.id) ?? idOf(data.subscription)
  const periodStart = creemTime(data.period_start)
  const latest = (str(subscription?.last_transaction_id) ?? idOf(subscription?.last_transaction)) === id
  return {
    id,
    customerId,
    ...claimOf(subscription?.metadata),
    productId: latest && !creemBehindCharge(subscription, data) ? idOf(subscription?.product) : null,
    subscriptionId,
    checkoutId: null,
    reason: reasonOf(subscriptionId, periodStart, subscription),
    amount,
    taxAmount: num(data.tax_amount),
    currency: currency.toLowerCase(),
    invoiceNumber: null,
    periodStart,
    periodEnd: creemTime(data.period_end),
    paidAt,
    metadata: orderMetadata(subscription?.metadata),
    updatedAt: null,
  }
}

/**
 * What the buyer of a one-time checkout was charged. Paid in another
 * currency than the product's price, Creem's order holds the charge in its
 * `fx_*` fields, and its other amounts in the product's currency (since
 * 2026-12-16). The transaction and its refunds are in the buyer's, so the
 * package's order is too: a refund is measured against it.
 */
function chargeOf(order: Raw): { amount: number | null, taxAmount: number | null, currency: string | null } {
  const currency = str(order.fx_currency)
  const amount = num(order.fx_amount_paid) ?? num(order.fx_amount_due)
  if (currency && amount !== null) return { amount, taxAmount: num(order.fx_tax_amount), currency: currency.toLowerCase() }
  return { amount: num(order.amount_paid) ?? num(order.amount_due), taxAmount: num(order.tax_amount), currency: str(order.currency)?.toLowerCase() ?? null }
}

/**
 * The order of a one-time checkout, under its transaction's id: the id a
 * refund names and `listOrders` answers. Creem's order carries its own
 * times; `updated_at` is when its payment landed (`created_at` is when the
 * checkout opened, 29 seconds earlier on the sandbox's one).
 */
function checkoutOrder(checkout: Raw): ProviderOrder | null {
  const order = raw(checkout.order)
  const id = idOf(order?.transaction)
  const customerId = idOf(checkout.customer) ?? idOf(order?.customer)
  const updatedAt = creemTime(order?.updated_at) ?? creemTime(order?.created_at)
  if (order?.status !== 'paid' || !id || !customerId || updatedAt === null) return null
  const { amount, taxAmount, currency } = chargeOf(order)
  if (amount === null || !currency) return null
  return {
    id,
    customerId,
    ...claimOf(checkout.metadata),
    productId: idOf(checkout.product) ?? idOf(order.product),
    subscriptionId: null,
    checkoutId: str(checkout.id),
    reason: 'purchase',
    amount,
    taxAmount,
    currency,
    invoiceNumber: null,
    periodStart: null,
    periodEnd: null,
    paidAt: updatedAt,
    metadata: stringMetadata(checkout.metadata),
    updatedAt,
  }
}

/** Creem's refund statuses: one that needs an action is still open, one cancelled took nothing back. */
const REFUND_STATUSES: Readonly<Record<string, Refund['status']>> = { pending: 'pending', requiresAction: 'pending', succeeded: 'succeeded', failed: 'failed', canceled: 'failed' }

/** A refund's status in the package's words, `undefined` for one Creem does not document. */
export const creemRefundStatus = (status: unknown): Refund['status'] | undefined => wordOf(REFUND_STATUSES, status)

/**
 * A refund (`refund.created`) or a dispute (`dispute.created`), both of a
 * transaction. A refund's amount includes the tax. Neither object has an
 * `updated_at`, and Creem's API reads neither by id. A dispute carries no
 * status and Creem sends no event for its outcome: it reads as open.
 */
function reversalOf(value: Raw, kind: Refund['kind']): Refund | null {
  const dispute = kind === 'dispute'
  const id = str(value.id)
  const amount = num(dispute ? value.amount : value.refund_amount)
  const currency = str(dispute ? value.currency : value.refund_currency)
  const createdAt = creemTime(value.created_at)
  const status = dispute ? 'pending' : creemRefundStatus(value.status)
  if (!id || amount === null || !currency || createdAt === null || !status) return null
  return { id, kind, orderId: idOf(value.transaction), status, amount, currency: currency.toLowerCase(), reason: str(value.reason)?.toLowerCase() ?? null, createdAt, updatedAt: null }
}

const INTERVALS: Readonly<Record<string, 'month' | 'year'>> = { 'every-month': 'month', 'every-year': 'year' }

/** A product, as far as `billing check` compares it with the catalog: one price, in one currency. One billed every day, every three months or in a period of the seller's own (`custom`) says so in `otherPeriod`. */
export function creemProduct(value: unknown): ProviderProduct | null {
  const data = raw(value)
  const id = str(data?.id)
  const name = str(data?.name)
  const amount = num(data?.price)
  const currency = str(data?.currency)
  const period = data?.billing_type === 'recurring' ? str(data.billing_period) : undefined
  if (!data || !id || !name || amount === null || !currency || period === null) return null
  const interval = wordOf(INTERVALS, period) ?? null
  return { id, key: str(stringMetadata(data.metadata).key), name, archived: data.status !== 'active', interval, ...(period && !interval ? { otherPeriod: period === 'custom' ? 'in a custom period' : period.replaceAll('-', ' ') } : {}), prices: [{ currency: currency.toLowerCase(), amount }], trialDays: num(data.trial_period_days) }
}

/** A billing event before it is named: each member of the union without the provider's name for it. */
type Reading = ProviderEvent extends infer Event ? Event extends unknown ? Omit<Event, 'providerType'> : never : never

type Read = (object: Raw) => Reading[]

/** An event whose object could not be read whole, under the object's id, with what to read in its place where Creem's API can answer it. */
function unread(id: unknown, kind?: 'subscription' | 'order'): Reading {
  const objectId = loggableId(id) ?? null
  return { type: 'unreadable', objectId, ...(objectId && kind ? { refetch: { kind, id: objectId } } : {}) }
}

// A subscription's state is versioned by its own `updated_at`, which the
// webhook and the API both carry and a retry or a resend keeps.
const subscription: Read = (object) => {
  const read = readCreemSubscription(object)
  return [read ? { type: 'subscription.updated', subscription: read, version: read.updatedAt } : unread(object.id, 'subscription')]
}

// Creem's event for a subscription's charge, its first one included: the
// whole subscription with the transaction that paid for it. At checkout it
// is the only event sure to come (`subscription.active` did not, on
// 2026-12-08), so the subscription rides with the order, under one version.
const paid: Read = (object) => {
  const read = readCreemSubscription(object)
  if (!read) return [unread(object.id, 'subscription')]
  // One that names the plan it is leaving says nothing of what was paid for: the charge is read by its id too.
  const behind = creemBehindCharge(object)
  const order = behind ? null : creemOrder(object.last_transaction, object)
  if (order) return [{ type: 'order.paid', order, subscription: read, version: read.updatedAt }]
  // The state is whole and the charge is not: the first is applied, the second read by its id. Behind its charge, the delivery is as Creem sends it, and no fault to log.
  const charge = unread(object.last_transaction_id ?? raw(object.last_transaction)?.id, 'order')
  return [{ type: 'subscription.updated', subscription: read, version: read.updatedAt }, behind && charge.refetch ? { type: 'ignored', refetch: charge.refetch } : charge]
}

// A subscription's first charge arrives as `subscription.paid` too, so only
// a one-time checkout is an order here. A subscription's is the word that
// its checkout was paid: the charge names no checkout.
const checkout: Read = (object) => {
  if (object.subscription) {
    const checkoutId = str(object.id)
    return [checkoutId ? { type: 'checkout.completed', checkoutId, orderId: idOf(raw(object.order)?.transaction), subscriptionId: idOf(object.subscription) } : { type: 'ignored' }]
  }
  const order = checkoutOrder(object)
  return [order ? { type: 'order.paid', order, version: order.updatedAt } : unread(object.id)]
}

// Sent once, when the refund succeeded: its own `created_at` is the only
// time the object has, and so its version.
const refund: Read = (object) => {
  const read = reversalOf(object, 'refund')
  return [read ? { type: 'order.refunded', refund: read, version: read.createdAt } : unread(object.id)]
}

const dispute: Read = (object) => {
  const read = reversalOf(object, 'dispute')
  return [read ? { type: 'order.disputed', refund: read, version: read.createdAt } : unread(object.id)]
}

const READERS: Readonly<Record<string, Read>> = {
  'checkout.completed': checkout,
  'subscription.active': subscription,
  'subscription.paid': paid,
  'subscription.trialing': subscription,
  'subscription.update': subscription,
  'subscription.scheduled_cancel': subscription,
  'subscription.past_due': subscription,
  'subscription.unpaid': subscription,
  // The period ended unpaid: the object keeps the status it has, which is what is read.
  'subscription.expired': subscription,
  'subscription.paused': subscription,
  'subscription.canceled': subscription,
  'refund.created': refund,
  'dispute.created': dispute,
}

/** The events the endpoint subscribes to: every one {@link creemEvents} reads as more than `ignored`. Creem's others (`credits.*`, `customer_credits.exhausted`, `marketplace.grant.requested`) are its own credit ledger's. */
export const CREEM_WEBHOOK_EVENTS: readonly string[] = Object.keys(READERS)

/**
 * A verified webhook body, `{ id, eventType, created_at, object }`, in the
 * package's words, under Creem's own name for the event. One the adapter
 * does not read is `ignored`; one it reads and cannot read whole is
 * `unreadable`, with the object's id.
 */
export function creemEvents(payload: unknown): ProviderEvent[] {
  const envelope = raw(payload)
  const providerType = str(envelope?.eventType) ?? 'unknown'
  if (!Object.hasOwn(READERS, providerType)) return [{ type: 'ignored', providerType }]
  return READERS[providerType]!(raw(envelope?.object) ?? {}).map(read => ({ ...read, providerType }))
}
