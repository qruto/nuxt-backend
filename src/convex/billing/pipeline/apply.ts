import type { Order, PendingChange, Refund, Subscription, SubscriptionStatus } from '../providers/records.js'
import type { BillingProviderName } from '../providers/types.js'

// What a verified delivery does to a billing row, as pure functions: the
// stored row (or none) and the incoming state in, the write, the ledger
// moves and the effects out. No Convex, no clock, no provider: the one
// mutation that applies a delivery (`applyDelivery`, in the component)
// loads the rows, calls these, and writes what they answer in the same
// transaction, so two deliveries of one change are serialized and the
// second finds nothing left to do.
//
// Four rules hold for every row:
//
// 1. Newer wins. A state whose version is older than the row's is dropped;
//    an equal one is applied (the provider's time has one-second grain on
//    Stripe and Creem, and a tie is more often a second fact than a repeat).
// 2. A repeat writes nothing. A state equal to the row's changes no field,
//    makes no effect and moves no credit; only the row's version moves when
//    the repeat is newer, so an older state still in flight stays older.
// 3. Ended is final. A subscription that ended is never written live
//    again, whatever the version says, and one first seen ended is kept
//    as ended so a late `created` cannot start it.
// 4. Effects come from the change, never from the event's name. Each has
//    an id made of the row and the change, so the outbox takes it once.
//
// The transitions of a subscription, before → after, and the effect each owes:
//
// | Before            | After                         | Effect                        |
// |-------------------|-------------------------------|-------------------------------|
// | none, incomplete  | trialing, active, past_due, paused | subscription.created     |
// | none              | incomplete, ended             | (none: kept, never run)       |
// | trialing          | active                        | subscription.activated        |
// | held              | held, another product         | subscription.plan_changed     |
// | held              | trialing or active, a later period start | subscription.renewed |
// | active, trialing  | past_due                      | subscription.past_due         |
// | past_due          | active                        | subscription.recovered        |
// | held              | paused                        | subscription.paused           |
// | paused            | active, trialing              | subscription.resumed          |
// | cancelAtPeriodEnd false | true                    | subscription.canceled         |
// | cancelAtPeriodEnd true  | false, still held       | subscription.uncanceled       |
// | pendingChange none | set                          | subscription.change_scheduled |
// | pendingChange set | none, same product            | subscription.change_canceled  |
// | held              | ended                         | subscription.ended            |
// | ended             | anything                      | (none: refused)               |
//
// "held" is trialing, active, past_due or paused.
//
// A subscription moves no credit, on any provider. Credits are granted by
// paid orders alone (`order.grant`: once per order, and once per
// `(subscriptionId, periodStart)` for a subscription's charge) and expire
// when the period they paid for ends. So a renewal that fails grants
// nothing: the last period's credits run out on their own date, and the
// recovery grants when its charge is paid. There is no lapse and no
// restore. The plan's features follow the status instead ({@link keepsPlan}):
// `trialing`, `active` and `past_due` keep them (the provider's retry
// window is the grace period), an ended subscription loses them.
//
// The free plan is no subscription: it is what an entity has with no paid
// one, on every provider. A subscription of the catalog's free product (a
// Polar store on 0.6 made one per entity) is read as no paid plan
// (`free`): never stored, never canceled at the provider, owing nothing.

/** An object type written out, so a derived row reads (and compares) as its fields. */
type Fields<T> = { [K in keyof T]: T[K] }

/** What every stored row adds to its record: whose provider's it is, and the version of the state it holds. */
interface Stored {
  provider: BillingProviderName
  providerUpdatedAt: number
}

/** A subscription's stored state: the fields of `billingSubscriptionFields` (components/backend/schema/billing.tables.ts). */
export type SubscriptionRow = Fields<Omit<Subscription, 'id' | 'entityId' | 'updatedAt'> & Stored & { subscriptionId: string, entityId: string }>

/** An order's stored state: `billingOrderFields` with what was taken back of it. */
export type OrderRow = Fields<Omit<Order, 'id' | 'entityId' | 'updatedAt'> & Stored & {
  orderId: string
  entityId: string
  status: 'paid' | 'partially_refunded' | 'refunded' | 'disputed'
  refundedAmount: number
}>

/** A refund's or a dispute's stored state: `billingReversalFields` with its entity and what the order holds of it. */
export type RefundRow = Fields<Omit<Refund, 'id' | 'updatedAt'> & Stored & {
  refundId: string
  /** `null` while the order is not recorded: the refund is held. */
  entityId: string | null
  /** How much of it the order's `refundedAmount` and the ledger hold. */
  counted: number
}>

/** What a change of a subscription owes the rest of the app. */
export type SubscriptionEffectKind
  = | 'subscription.created'
    | 'subscription.activated'
    | 'subscription.plan_changed'
    | 'subscription.renewed'
    | 'subscription.past_due'
    | 'subscription.recovered'
    | 'subscription.paused'
    | 'subscription.resumed'
    | 'subscription.canceled'
    | 'subscription.uncanceled'
    | 'subscription.change_scheduled'
    | 'subscription.change_canceled'
    | 'subscription.ended'

/** What a change of an order owes the rest of the app. */
export type OrderEffectKind = 'order.paid' | 'order.refunded' | 'order.refund_failed' | 'order.disputed' | 'order.dispute_closed'

/** One row of the outbox (`billingEffects`), before it is written. */
export interface Effect {
  /** The row and the change, never the delivery: `sub:<id>:<kind>:<version>`, `order:<id>:paid`, `refund:<id>:<kind>`. */
  id: string
  kind: SubscriptionEffectKind | OrderEffectKind
  provider: BillingProviderName
  entityId: string
  subscriptionId?: string
  orderId?: string
  refundId?: string
  data: Record<string, string | number | boolean | null>
}

/**
 * A move of the credit ledger a change asks for. The mutation resolves it
 * against the catalog (how many credits a product's period grants, whether a
 * pack's roll over) and writes `billingCreditGrants` in the same
 * transaction; each is idempotent by its key.
 */
export type LedgerMove
  /**
   * Grant what a paid order buys: a pack's credits, or a plan's for the
   * period the charge paid for, which expire at `periodEnd`. Key: the
   * order, and for a subscription's charge `(subscriptionId, periodStart)`
   * as well, so a second order of one period (a plan change inside it)
   * replaces the period's grant instead of adding to it.
   */
  = | { kind: 'order.grant', orderId: string, productId: string | null, subscriptionId: string | null, periodStart: number | null, periodEnd: number | null }
  /** Take back `amount` of `of` of what the order granted: a refund, or a dispute opened. Key: the refund. */
    | { kind: 'order.revoke', orderId: string, refundId: string, amount: number, of: number }
  /** Give back what a refund that failed, or a dispute that was won, had taken. Key: the refund. */
    | { kind: 'order.restore', orderId: string, refundId: string }

/** Why a state was or was not written, for the delivery log. `free`: the catalog's free product, which is no paid plan. */
export type AppliedOutcome = 'applied' | 'unchanged' | 'stale' | 'final' | 'free'

/** What applying one state answers. */
export interface Applied<Row> {
  /**
   * The write, or none. `row` is the whole new state, to insert or put in
   * place of the stored one; `version` moves only `providerUpdatedAt`, for
   * a newer repeat of the stored state.
   */
  write?: { kind: 'row', row: Row } | { kind: 'version', providerUpdatedAt: number }
  ledger: LedgerMove[]
  effects: Effect[]
  outcome: AppliedOutcome
}

/** A subscription state to apply. */
export interface IncomingSubscription {
  subscription: Subscription
  /** The entity, already checked against `billingCustomers`: used for a first write only; a stored row keeps its own. */
  entityId: string
  provider: BillingProviderName
  /** The state's version: the provider's own time for it, or when the read that returned it started. */
  version: number
  /** The product is the catalog's free plan: no paid plan. Set by the caller, from the catalog. */
  free?: boolean
}

/** A paid order to apply. */
export interface IncomingOrder {
  order: Order
  entityId: string
  provider: BillingProviderName
  version: number
  /** The order is a cycle of the catalog's free plan (Polar bills it €0): nothing is stored. */
  free?: boolean
}

/** A refund or a dispute to apply. */
export interface IncomingRefund {
  refund: Refund
  provider: BillingProviderName
  version: number
}

const HELD: ReadonlySet<SubscriptionStatus> = new Set(['trialing', 'active', 'past_due', 'paused'])
/** The statuses that keep the plan's features: `past_due` is the grace period, as long as the provider retries. */
const KEEPS_PLAN: ReadonlySet<SubscriptionStatus> = new Set(['trialing', 'active', 'past_due'])

/**
 * Whether a subscription in `status` gives its entity the plan's features.
 * The one rule on all four providers: a failed renewal keeps them until the
 * provider gives up and ends the subscription.
 */
export function keepsPlan(status: SubscriptionStatus): boolean {
  return KEEPS_PLAN.has(status)
}

const nothing = <Row>(outcome: AppliedOutcome): Applied<Row> => ({ ledger: [], effects: [], outcome })

/** A state the row already holds: only the version moves, and only forward. */
const repeat = <Row>(stored: number, version: number): Applied<Row> => version > stored
  ? { write: { kind: 'version', providerUpdatedAt: version }, ledger: [], effects: [], outcome: 'unchanged' }
  : nothing('unchanged')

/** The row a subscription state would be stored as. One that moved to the free product ended as a paid plan. */
function subscriptionRowOf(incoming: IncomingSubscription, entityId: string): SubscriptionRow {
  const { id, entityId: _claimed, updatedAt: _updatedAt, ...state } = incoming.subscription
  const row = { ...state, provider: incoming.provider, subscriptionId: id, entityId, providerUpdatedAt: incoming.version }
  return incoming.free ? { ...row, status: 'ended', endedAt: state.endedAt ?? incoming.version, pendingChange: null } : row
}

const sameChange = (a: PendingChange | null, b: PendingChange | null): boolean => a === b || (a !== null && b !== null && a.productId === b.productId && a.appliesAt === b.appliesAt)

/** Whether two rows hold the same state, their versions aside. */
function sameSubscription(a: SubscriptionRow, b: SubscriptionRow): boolean {
  return a.customerId === b.customerId
    && a.productId === b.productId
    && a.status === b.status
    && a.cancelAtPeriodEnd === b.cancelAtPeriodEnd
    && a.currentPeriodStart === b.currentPeriodStart
    && a.currentPeriodEnd === b.currentPeriodEnd
    && a.trialEnd === b.trialEnd
    && a.endedAt === b.endedAt
    && a.amount === b.amount
    && a.currency === b.currency
    && a.resumesAt === b.resumesAt
    && sameChange(a.pendingChange, b.pendingChange)
}

/** What a change of status between two held states is called; nothing for the same status. */
function statusChange(before: SubscriptionStatus, after: SubscriptionStatus): SubscriptionEffectKind | null {
  if (before === after) return null
  if (after === 'past_due') return 'subscription.past_due'
  if (after === 'paused') return 'subscription.paused'
  if (before === 'past_due') return 'subscription.recovered'
  if (before === 'paused') return 'subscription.resumed'
  return before === 'trialing' && after === 'active' ? 'subscription.activated' : null
}

/** What changed in a held subscription's terms: its cancellation and its scheduled plan change. */
function termChanges(before: SubscriptionRow, after: SubscriptionRow, planChanged: boolean): SubscriptionEffectKind[] {
  const changes: SubscriptionEffectKind[] = []
  if (before.cancelAtPeriodEnd !== after.cancelAtPeriodEnd) changes.push(after.cancelAtPeriodEnd ? 'subscription.canceled' : 'subscription.uncanceled')
  if (before.pendingChange === null && after.pendingChange !== null) changes.push('subscription.change_scheduled')
  if (before.pendingChange !== null && after.pendingChange === null && !planChanged) changes.push('subscription.change_canceled')
  return changes
}

/**
 * What changed between two states of a subscription, in the order the
 * effects run. `before` is `null` for a subscription not seen yet; one seen
 * only `incomplete` counts as not started.
 */
export function subscriptionChanges(before: SubscriptionRow | null, after: SubscriptionRow): SubscriptionEffectKind[] {
  const isHeld = HELD.has(after.status)
  if (before === null || !HELD.has(before.status)) return isHeld ? ['subscription.created'] : []
  if (after.status === 'ended') return ['subscription.ended']
  if (!isHeld) return []
  const planChanged = before.productId !== after.productId
  const status = statusChange(before.status, after.status)
  // A later period the provider could not charge for is a failed renewal, not a renewal.
  const renewed = !planChanged && after.currentPeriodStart > before.currentPeriodStart && before.status !== 'trialing' && after.status !== 'past_due' && after.status !== 'paused'
  return [
    ...(planChanged ? ['subscription.plan_changed' as const] : []),
    ...(status ? [status] : []),
    ...(renewed ? ['subscription.renewed' as const] : []),
    ...termChanges(before, after, planChanged),
  ]
}

/**
 * Apply a subscription's state to its stored row.
 *
 * - No row: the state is stored whatever it is. One first seen `ended` or
 *   `incomplete` is kept without an effect. One of the free product is
 *   not stored at all (`free`).
 * - A row that ended: nothing, for any state (`final`).
 * - An older version than the row's: nothing (`stale`).
 * - The row's own state again: nothing, or only the version when it is
 *   newer (`unchanged`).
 * - Otherwise the new state in place of the row, with the effects of
 *   what changed (`applied`). No credit moves here: orders grant.
 */
export function applySubscription(row: SubscriptionRow | null, incoming: IncomingSubscription): Applied<SubscriptionRow> {
  if (row?.status === 'ended') return nothing('final')
  if (!row && incoming.free) return nothing('free')
  if (row && incoming.version < row.providerUpdatedAt) return nothing('stale')
  const next = subscriptionRowOf(incoming, row?.entityId ?? incoming.entityId)
  if (row && sameSubscription(row, next)) return repeat(row.providerUpdatedAt, incoming.version)
  const changes = subscriptionChanges(row, next)
  const effects = changes.map((kind): Effect => ({
    // Once in a subscription's life for the first and the last; by version for the rest, which can happen again.
    id: kind === 'subscription.created' || kind === 'subscription.ended' ? `sub:${next.subscriptionId}:${kind}` : `sub:${next.subscriptionId}:${kind}:${next.providerUpdatedAt}`,
    kind,
    provider: next.provider,
    entityId: next.entityId,
    subscriptionId: next.subscriptionId,
    data: {
      productId: next.productId,
      previousProductId: row?.productId ?? null,
      status: next.status,
      previousStatus: row?.status ?? null,
      currentPeriodEnd: next.currentPeriodEnd,
    },
  }))
  return { write: { kind: 'row', row: next }, ledger: [], effects, outcome: 'applied' }
}

/**
 * When a subscription's state next changes with no delivery to say so: a
 * trial's end, a pause's end. The mutation schedules one read of the
 * subscription for then; `null` for a state only a delivery ends.
 */
export function wakeAtOf(row: SubscriptionRow): number | null {
  if (row.status === 'trialing') return row.trialEnd
  if (row.status === 'paused') return row.resumesAt
  return null
}

/** The row a paid order would be stored as: a stored one keeps its entity, when it was paid, its metadata and what was taken back of it. */
function orderRowOf(row: OrderRow | null, incoming: IncomingOrder): OrderRow {
  const { id, entityId: _claimed, updatedAt: _updatedAt, ...order } = incoming.order
  return {
    ...order,
    provider: incoming.provider,
    orderId: id,
    providerUpdatedAt: incoming.version,
    entityId: row?.entityId ?? incoming.entityId,
    paidAt: row?.paidAt ?? order.paidAt,
    metadata: row?.metadata ?? order.metadata,
    status: row?.status ?? 'paid',
    refundedAmount: row?.refundedAmount ?? 0,
  }
}

/** The fields of an order a provider can correct after it was paid. */
const ORDER_FACTS = ['amount', 'taxAmount', 'currency', 'productId', 'subscriptionId', 'periodStart', 'periodEnd'] as const

/**
 * Apply a paid order. The first state of an order is stored and owes
 * `order.paid` and its grant, the only grant there is: a subscription's
 * period gets its credits when the charge for it is paid, never before. A
 * later state replaces what the provider can correct (the tax, the amount)
 * and owes nothing. A €0 cycle of the free product is not stored (`free`). What was taken back of
 * it (`status`, `refundedAmount`) is only ever moved by {@link applyRefund}.
 */
export function applyOrder(row: OrderRow | null, incoming: IncomingOrder): Applied<OrderRow> {
  if (incoming.free) return nothing('free')
  if (row && incoming.version < row.providerUpdatedAt) return nothing('stale')
  const next = orderRowOf(row, incoming)
  if (row) {
    return ORDER_FACTS.every(field => row[field] === next[field])
      ? repeat(row.providerUpdatedAt, incoming.version)
      : { write: { kind: 'row', row: next }, ledger: [], effects: [], outcome: 'applied' }
  }
  return {
    write: { kind: 'row', row: next },
    ledger: [{ kind: 'order.grant', orderId: next.orderId, productId: next.productId, subscriptionId: next.subscriptionId, periodStart: next.periodStart, periodEnd: next.periodEnd }],
    effects: [{
      id: `order:${next.orderId}:paid`,
      kind: 'order.paid',
      provider: next.provider,
      entityId: next.entityId,
      orderId: next.orderId,
      ...(next.subscriptionId ? { subscriptionId: next.subscriptionId } : {}),
      data: { productId: next.productId, amount: next.amount, currency: next.currency, reason: next.reason },
    }],
    outcome: 'applied',
  }
}

/** What applying a refund answers: its own row, and the order's new totals when they moved. */
export interface AppliedRefund extends Applied<RefundRow> {
  order?: Pick<OrderRow, 'status' | 'refundedAmount'>
}

/** How much of a refund or a dispute counts against its order now: a refund once it succeeded, a dispute from the day it opens until it is won. */
const countedOf = (refund: Pick<Refund, 'kind' | 'status' | 'amount'>): number => (refund.kind === 'dispute' ? refund.status !== 'failed' : refund.status === 'succeeded') ? refund.amount : 0

/** The row a refund would be stored as, counting `counted` against its order. */
function refundRowOf(order: OrderRow | null, row: RefundRow | null, incoming: IncomingRefund, counted: number): RefundRow {
  const { id, updatedAt: _updatedAt, ...refund } = incoming.refund
  return {
    ...refund,
    provider: incoming.provider,
    refundId: id,
    providerUpdatedAt: incoming.version,
    orderId: refund.orderId ?? row?.orderId ?? order?.orderId ?? null,
    createdAt: row?.createdAt ?? refund.createdAt,
    entityId: order?.entityId ?? row?.entityId ?? null,
    counted,
  }
}

/** The fields of a refund that tell a change from a repeat. */
const REFUND_FACTS = ['status', 'amount', 'orderId', 'entityId', 'counted'] as const

/** Where an order stands once `refundedAmount` of it was taken back. */
function orderStatusOf(order: OrderRow, refund: RefundRow, refundedAmount: number): OrderRow['status'] {
  const disputed = refund.kind === 'dispute' ? refund.status !== 'failed' : order.status === 'disputed'
  if (disputed) return 'disputed'
  if (refundedAmount <= 0) return 'paid'
  return refundedAmount >= order.amount ? 'refunded' : 'partially_refunded'
}

/** What a move of a refund's counted amount is called: taking (`took`) or giving back, of a refund or of a dispute. */
function refundEffectOf(kind: Refund['kind'], took: boolean): OrderEffectKind {
  if (kind === 'dispute') return took ? 'order.disputed' : 'order.dispute_closed'
  return took ? 'order.refunded' : 'order.refund_failed'
}

/**
 * Apply a refund or a dispute to its row and its order.
 *
 * - No order yet: the refund is kept with nothing counted (held); the
 *   mutation applies it again, with the order, when the order lands.
 * - A `failed` refund is final; one that `succeeded` can still fail
 *   (Stripe), which gives back what it took.
 * - What counts against the order is the difference to what this row had
 *   counted before, so a repeat adds nothing and two refunds of one order
 *   add up.
 */
export function applyRefund(order: OrderRow | null, row: RefundRow | null, incoming: IncomingRefund): AppliedRefund {
  if (row && incoming.version < row.providerUpdatedAt) return nothing('stale')
  if (row?.status === 'failed' && row.kind === 'refund') return nothing('final')
  const next = refundRowOf(order, row, incoming, order ? countedOf(incoming.refund) : 0)
  if (row && REFUND_FACTS.every(field => row[field] === next[field])) return repeat(row.providerUpdatedAt, incoming.version)
  const delta = next.counted - (row?.counted ?? 0)
  if (!order || delta === 0) return { write: { kind: 'row', row: next }, ledger: [], effects: [], outcome: 'applied' }

  const refundedAmount = Math.max(0, order.refundedAmount + delta)
  const took = delta > 0
  const kind = refundEffectOf(next.kind, took)
  return {
    write: { kind: 'row', row: next },
    order: { status: orderStatusOf(order, next, refundedAmount), refundedAmount },
    ledger: [took
      ? { kind: 'order.revoke', orderId: order.orderId, refundId: next.refundId, amount: delta, of: order.amount }
      : { kind: 'order.restore', orderId: order.orderId, refundId: next.refundId }],
    effects: [{
      id: `refund:${next.refundId}:${kind}`,
      kind,
      provider: next.provider,
      entityId: order.entityId,
      orderId: order.orderId,
      refundId: next.refundId,
      ...(order.subscriptionId ? { subscriptionId: order.subscriptionId } : {}),
      data: { amount: Math.abs(delta), currency: next.currency, refundedAmount, reason: next.reason },
    }],
    outcome: 'applied',
  }
}

/**
 * The refund a held row is applied as once its order landed: the mutation
 * that stores an order applies each refund kept for it again, this time
 * with the order.
 */
export function heldRefund(row: RefundRow): IncomingRefund {
  const { provider, providerUpdatedAt, refundId, entityId: _entityId, counted: _counted, ...refund } = row
  return { provider, version: providerUpdatedAt, refund: { ...refund, id: refundId, updatedAt: providerUpdatedAt } }
}

/**
 * Whose a delivery's object is (S15). `linked` is the entity
 * `billingCustomers` holds for the object's customer, `claimed` the one
 * the delivery names (the customer's external id, the `entity_id` metadata
 * key). A linked customer's objects are its entity's, and a delivery that
 * names another one is refused; a customer not seen before is linked to the
 * entity the delivery names. `null` is a refusal: nothing is written.
 */
export function entityOf(linked: string | null, claimed: string | null): string | null {
  if (linked === null) return claimed
  return claimed === null || claimed === linked ? linked : null
}

/**
 * What the one mutation takes: a verified delivery, already refetched
 * where it had to be, with the entity each event claims. The mutation, in
 * one transaction:
 *
 * 1. claims `('billing', deliveryId)` in `webhookDeliveries`, the one
 *    claim table of every signed webhook, and answers `duplicate` when the
 *    row is there;
 * 2. checks each event's entity against `billingCustomers` (S15): a
 *    customer linked to another entity refuses the event, an unknown
 *    customer is linked to the entity the event names;
 * 3. applies each event with the functions above, a delivery's
 *    subscription before its order, one of the catalog's free product
 *    marked `free`;
 * 4. writes the rows, the ledger moves and the entitlements they change;
 * 5. inserts the effects whose id the outbox does not hold, and schedules
 *    `runEffects` when it inserted any.
 */
export interface ApplyDeliveryArgs {
  /** The claim's service in `webhookDeliveries`. */
  service: 'billing'
  provider: BillingProviderName
  deliveryId: string
  receivedAt: number
  events: Array<
    | (IncomingSubscription & { type: 'subscription.updated' })
    | (IncomingOrder & { type: 'order.paid', subscription?: IncomingSubscription })
    | (IncomingRefund & { type: 'order.refunded' | 'order.disputed' })
    | { type: 'customer.deleted', provider: BillingProviderName, customerId: string }
    | { type: 'checkout.expired', provider: BillingProviderName, checkoutId: string }
  >
}

/** What the one mutation answers: whether the delivery was new, and what each event came to, for the delivery log. */
export interface ApplyDeliveryResult {
  duplicate: boolean
  outcomes: Array<AppliedOutcome | 'refused'>
  /** How many effects went into the outbox. */
  effects: number
}
