import { idOf, loggableId, num, str } from '../http.js'
import type { ProviderEvent } from '../records.js'
import { stripeDisputeOf, stripeInvoiceOfSubscription, stripeObject as raw, stripeOrderOfInvoice, stripeOrderOfSession, stripeRefundOf, stripeSessionPaid, stripeSubscriptionOf } from './read.js'

// Stripe's events read into the package's: which ones the adapter keeps,
// and what each names to read. A delivery is one Event object,
// `{ id, type, data: { object } }`, `object` the thing as the API returns
// it at the endpoint's API version.

type Raw = Record<string, unknown>

type Refetch = NonNullable<ProviderEvent['refetch']>

/** A billing event before it is named: each member of the union without the provider's name for it. */
type Reading = ProviderEvent extends infer Event ? Event extends { type: 'unreadable' } ? never : Omit<Event, 'providerType'> : never

/** How one of Stripe's events is read: `null` for an object that cannot be read whole, which `names` then says how to read from the API. */
interface Reader {
  read: (object: unknown) => Reading | null
  names?: (object: Raw) => Refetch | null
}

const IGNORED: Reading = { type: 'ignored' }

/** An object's own id, as a refetch of `kind`. */
const byId = (kind: Refetch['kind']) => (object: Raw): Refetch | null => {
  const id = str(object.id)
  return id ? { kind, id } : null
}

// No event has a version: Stripe's events cannot be ordered, so each names
// the object to read, and nothing of its payload is applied.
const subscription = (deleted: boolean): Reader => ({
  read: (object) => {
    const read = stripeSubscriptionOf(object, deleted)
    return read && { type: 'subscription.updated', subscription: read, version: null, refetch: { kind: 'subscription', id: read.id } }
  },
  names: byId('subscription'),
})

const invoice: Reader = {
  read: (object) => {
    // An endpoint on an API version before 2025-03-31 names the subscription at the top: read again, in the adapter's own version.
    if (!stripeInvoiceOfSubscription(object)) return idOf(raw(object)?.subscription) ? null : IGNORED
    const read = stripeOrderOfInvoice(object)
    return read && { type: 'order.paid', order: read, version: null, refetch: { kind: 'order', id: read.id } }
  },
  names: byId('order'),
}

const session: Reader = {
  read: (object) => {
    if (!stripeSessionPaid(object)) return IGNORED
    const read = stripeOrderOfSession(object)
    return read && { type: 'order.paid', order: read, version: null, refetch: { kind: 'order', id: read.id } }
  },
  names: (object) => {
    const id = idOf(object.payment_intent) ?? str(object.id)
    return id ? { kind: 'order', id } : null
  },
}

const refund: Reader = {
  read: (object) => {
    const read = stripeRefundOf(object)
    return read && { type: 'order.refunded', refund: read, version: null, refetch: { kind: 'refund', id: read.id } }
  },
  names: byId('refund'),
}

const dispute: Reader = {
  read: (object) => {
    const read = stripeDisputeOf(object)
    return read && { type: 'order.disputed', refund: read, version: null, refetch: { kind: 'refund', id: read.id } }
  },
  names: byId('refund'),
}

// A schedule holds nothing the package keeps, and says its subscription's
// pending change moved: the subscription is read, schedule and all. A
// released one names the subscription it let go as `released_subscription`.
const schedule: Reader = {
  read: (object) => {
    const id = idOf(raw(object)?.subscription) ?? idOf(raw(object)?.released_subscription)
    return id ? { type: 'ignored', refetch: { kind: 'subscription', id } } : IGNORED
  },
}

const READERS: ReadonlyMap<string, Reader> = new Map<string, Reader>([
  ['customer.subscription.created', subscription(false)],
  ['customer.subscription.updated', subscription(false)],
  ['customer.subscription.paused', subscription(false)],
  ['customer.subscription.resumed', subscription(false)],
  ['customer.subscription.deleted', subscription(true)],
  ['invoice.paid', invoice],
  ['checkout.session.completed', session],
  ['checkout.session.async_payment_succeeded', session],
  ['checkout.session.expired', {
    read: (object) => {
      const checkoutId = str(raw(object)?.id)
      return checkoutId ? { type: 'checkout.expired', checkoutId, amount: num(raw(object)?.amount_total) } : null
    },
  }],
  ['refund.created', refund],
  ['refund.updated', refund],
  ['refund.failed', refund],
  ['charge.dispute.created', dispute],
  ['charge.dispute.closed', dispute],
  ['subscription_schedule.updated', schedule],
  ['subscription_schedule.released', schedule],
  ['customer.deleted', {
    read: (object) => {
      const customerId = str(raw(object)?.id)
      return customerId ? { type: 'customer.deleted', customerId } : null
    },
  }],
])

/** The events the endpoint subscribes to: every one {@link stripeEvent} can read as more than `ignored`. */
export const STRIPE_WEBHOOK_EVENTS: readonly string[] = [...READERS.keys()]

/**
 * A verified Event object, `{ id, type, data: { object } }`, in the
 * package's words, under Stripe's own name for it. One the adapter does
 * not read is `ignored`, as is one whose object is nothing the package
 * keeps (a subscription's Checkout Session, a one-time payment's invoice);
 * one it reads and cannot read whole is `unreadable`, with the object's id
 * and what to read in its place.
 */
export function stripeEvent(payload: unknown): ProviderEvent {
  const envelope = raw(payload)
  const providerType = str(envelope?.type) ?? 'unknown'
  const reader = READERS.get(providerType)
  if (!reader) return { type: 'ignored', providerType }
  const object = raw(envelope?.data)?.object
  const read = reader.read(object)
  if (read) return { ...read, providerType }
  const refetch = reader.names?.(raw(object) ?? {})
  return { type: 'unreadable', objectId: loggableId(raw(object)?.id) ?? null, providerType, ...(refetch ? { refetch } : {}) }
}
