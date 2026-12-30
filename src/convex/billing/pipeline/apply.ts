import type { OrderStatus, ProviderOrder, PendingChange, Refund, ProviderSubscription, SubscriptionStatus } from '../providers/records.js'
import type { BillingProviderName } from '../providers/types.js'

// What a verified delivery does to a billing row, as pure functions: the
// stored row (or none) and the incoming state in, the write, the ledger
// moves and the effects out. No Convex, no clock, no provider: the one
// mutation that applies a delivery (`applyDelivery`, in the component)
// loads the rows, calls these, and writes what they answer in the same
// transaction, so two deliveries of one change are serialized and the
// second finds nothing left to do.
//
// A state has a version, the one thing it is ordered by: the provider's
// own time for it, which the adapter sets on the event, or when the read
// that returned it started. Never when a delivery was sent or arrived.
//
// Five rules hold for every row:
//
// 1. Strictly newer wins. A state older than the row's is dropped. At the
//    row's own version the same state is a repeat, and another state
//    cannot be ordered: a delivery that carries one is not applied, and
//    asks for the object to be read from the provider instead (`refetch`).
// 2. A repeat writes nothing. A state equal to the row's changes no field,
//    makes no effect and moves no credit; only the row's version moves when
//    the repeat is newer, so an older state still in flight stays older.
// 3. A subscription is never stored from a delivery's payload alone. One
//    the records do not hold is read from the provider first (`refetch`),
//    so an old delivery retried late cannot start what the provider has
//    since ended or moved.
// 4. Ended is final. A subscription the provider ended is never written
//    live again, whatever the version says, and one first read ended is
//    kept as ended so a late `created` cannot start it.
// 5. Effects come from the change, never from the event's name. Each has
//    an id made of the provider, the row and the change, so the outbox
//    takes it once.
//
// A paid plan is "running" while its subscription is trialing, active,
// past_due or paused and is not of the catalog's free product. The
// transitions of a subscription, before → after, and the effect each owes:
//
// | Before               | After                                   | Effect                        |
// |----------------------|-----------------------------------------|-------------------------------|
// | none, not running    | running                                 | subscription.created          |
// | none                 | incomplete, ended                       | (none: kept, never run)       |
// | never active         | active                                  | subscription.activated        |
// | running              | running, another product                | subscription.plan_changed     |
// | running              | trialing or active, a later period start | subscription.renewed         |
// | active, trialing     | past_due                                | subscription.past_due         |
// | past_due             | active                                  | subscription.recovered        |
// | running              | paused                                  | subscription.paused           |
// | paused               | active, trialing                        | subscription.resumed          |
// | cancelAtPeriodEnd false | true                                 | subscription.canceled         |
// | cancelAtPeriodEnd true  | false, still running                 | subscription.uncanceled       |
// | pendingChange none or another | set                            | subscription.change_scheduled |
// | pendingChange set    | none, same product                      | subscription.change_canceled  |
// | running              | ended, or the free product              | subscription.ended            |
// | ended                | anything                                | (none: refused)               |
//
// "Never active" is a trial that has not been charged yet, whatever came
// between: trialing → past_due → active owes `recovered` and `activated`.
//
// The free plan is no subscription: it is what an entity has with no paid
// one, on every provider. A subscription of the catalog's free product (one
// made in the provider's dashboard, say) that the records do not hold is
// never stored, never canceled at the provider, and owes nothing (`free`).
// One the records hold as a paid plan that moves to the free product keeps
// its row, marked `free`: the paid plan ended, the provider's subscription
// did not, and the same id can become a paid plan again.
//
// A subscription moves no credit of its own while it runs. Credits are
// granted by paid orders alone (`order.grant`): once per order, and for a
// subscription's charge under the subscription's current period. The first
// charge of a period grants its plan's credits whole and replaces the last
// period's. A change of plan that keeps the period (same start, same end)
// replaces nothing: what was left stays, and its charge adds the difference
// between the two plans' credits for the share of the period that is left
// (the ledger's `changeWithin`; an equal or a smaller plan adds nothing).
// Which of the two a charge is, the stored period says, not the amount: a
// change that starts a new period (monthly to yearly, or a provider that
// restarts it with every change) is that period's first charge. A renewal
// that fails grants nothing: the credits already granted stay until the
// recovery's order replaces them or the subscription ends (`plan.lapse`).
// The period's end is the date shown beside them, not a cut. A charge of a
// subscription that has ended, or is of the free product by now, is
// recorded and announced and grants nothing: there is no plan left to hold
// the credits. The plan's features follow the status instead
// ({@link keepsPlan}).

/** An object type written out, so a derived row reads (and compares) as its fields. */
type Fields<T> = { [K in keyof T]: T[K] }

/** What every stored row adds to its record: whose provider's it is, and the version of the state it holds. */
interface Stored {
  provider: BillingProviderName
  providerUpdatedAt: number
}

/**
 * A subscription's stored state: the fields of `billingSubscriptionFields`
 * (components/backend/schema/billing.tables.ts). `free`: the subscription
 * is of the catalog's free product now, so it is no paid plan. `activated`:
 * it was `active` at least once, so a trial's first charge has been paid.
 */
export type SubscriptionRow = Fields<Omit<ProviderSubscription, 'id' | 'entityId' | 'checkoutKey' | 'resubscribedFrom' | 'cancellationReason' | 'updatedAt'> & Stored & { subscriptionId: string, entityId: string, free: boolean, activated: boolean }>

/** An order's stored state: `billingOrderFields` with what was taken back of it, and whether its payment was announced. */
export type OrderRow = Fields<Omit<ProviderOrder, 'id' | 'entityId' | 'checkoutKey' | 'updatedAt'> & Stored & {
  orderId: string
  entityId: string
  status: OrderStatus
  refundedAmount: number
  /** Whether `order.paid` and the grant went out for it: `false` for one recorded as history. */
  announced: boolean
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

/**
 * What a change of an order owes the rest of the app. A dispute is
 * `disputed` when it opens, then `dispute_won` or `dispute_lost`.
 * `named`: an order announced before any read named its product (a Creem
 * transaction names none) has it now: the app's hook hears of its payment
 * with the product.
 */
export type OrderEffectKind = 'order.paid' | 'order.named' | 'order.refunded' | 'order.refund_failed' | 'order.disputed' | 'order.dispute_won' | 'order.dispute_lost'

/** One row of the outbox (`billingEffects`), before it is written. */
export interface Effect {
  /**
   * The provider, the row and the change, never the delivery:
   * `sub:<provider>:<id>:<kind>:<version>`, `order:<provider>:<id>:paid`,
   * `refund:<provider>:<id>:<kind>`. A subscription's carry the version of
   * the state that made them, so one that starts, ends and starts again
   * (a paid plan left for the free one and taken back) owes each again.
   */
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
   * Grant what a paid order buys. A pack's credits, keyed by the order. A
   * plan's, keyed by the order and by `(subscriptionId, periodStart)`,
   * where `periodStart` is the subscription's current period start (never
   * a date of the order's own lines): the next period's grant replaces the
   * subscription's plan grant instead of adding to it, and a change of plan
   * inside the period adds the difference for the time left. `periodEnd`
   * is the date shown, not a cut, and what that time is counted to. `trial`:
   * nothing was paid yet, so a yearly plan grants one month, and the year
   * with its first payment.
   */
  = | { kind: 'order.grant', orderId: string, productId: string | null, subscriptionId: string | null, periodStart: number | null, periodEnd: number | null, trial?: true }
  /** Take back what the order granted, up to the share its refunds and disputes hold now: a refund, or a dispute opened. Key: the refund. */
    | { kind: 'order.revoke', orderId: string, refundId: string }
  /** Give back what a refund that failed, or a dispute that was won, had taken, down to that share. Key: the refund. */
    | { kind: 'order.restore', orderId: string, refundId: string }
  /** End the subscription's plan grant: its paid plan ended, or moved to the free product. Key: the subscription and the version. */
    | { kind: 'plan.lapse', subscriptionId: string, version: number }

/**
 * Where a state came from. `delivery`: a webhook's payload, which may be
 * old by the time it arrives. `read`: the provider's own answer (a
 * refetch, a resync, the answer to a call), current at its version; also a
 * held refund applied again with its order.
 */
export type StateSource = 'delivery' | 'read'

/** An object to read from the provider before a delivery's state of it can be applied. */
export interface Refetch {
  kind: 'subscription' | 'order' | 'refund'
  id: string
}

/**
 * Why a state was or was not written, for the delivery log. `free`: the
 * catalog's free product, which is no paid plan. `refetch`: nothing was
 * written, and {@link Applied.refetch} names what to read first.
 */
export type AppliedOutcome = 'applied' | 'unchanged' | 'stale' | 'final' | 'free' | 'refetch'

/** What applying one state answers. */
export interface Applied<Row> {
  /**
   * The write, or none. `row` is the whole new state, to insert or to patch
   * onto the stored one (the table's own fields, `createdAt` and the like,
   * stay); `version` moves only `providerUpdatedAt`, for a newer repeat of
   * the stored state.
   */
  write?: { kind: 'row', row: Row } | { kind: 'version', providerUpdatedAt: number }
  ledger: LedgerMove[]
  effects: Effect[]
  outcome: AppliedOutcome
  /** With the outcome `refetch`: what to read from the provider and apply as a `read`. */
  refetch?: Refetch
}

/** A subscription state to apply. */
export interface IncomingSubscription {
  subscription: ProviderSubscription
  /** The entity, already checked against `billingCustomers`: used for a first write only; a stored row keeps its own. */
  entityId: string
  provider: BillingProviderName
  /** The state's version: the event's own (`ProviderEvent.version`), or for a read the object's own time, else when the read started. */
  version: number
  source: StateSource
  /** The product is the catalog's free plan: no paid plan. Set by the caller, from the catalog. */
  free?: boolean
}

/** A paid order to apply. */
export interface IncomingOrder {
  order: ProviderOrder
  entityId: string
  provider: BillingProviderName
  version: number
  source: StateSource
  /** The order is a cycle of the catalog's free plan (Polar bills it €0): nothing is stored. */
  free?: boolean
  /**
   * Record the order and announce nothing: no `order.paid`, no grant. For
   * an order that is not news: one a resync lists, or one a provider's
   * "order updated" names before, or long after, its payment's own event.
   * The payment's own event announces it whenever it arrives.
   */
  history?: boolean
}

/** A refund or a dispute to apply. */
export interface IncomingRefund {
  refund: Refund
  provider: BillingProviderName
  version: number
  source: StateSource
}

const HELD: ReadonlySet<SubscriptionStatus> = new Set(['trialing', 'active', 'past_due', 'paused'])
/** The statuses that keep the plan's features outright: `past_due` is the grace period, as long as the provider retries. */
const KEEPS_PLAN: ReadonlySet<SubscriptionStatus> = new Set(['trialing', 'active', 'past_due'])

/** Whether the row is a paid plan that runs: held, and not of the free product. */
const runs = (row: Pick<SubscriptionRow, 'status' | 'free'>): boolean => HELD.has(row.status) && !row.free

/**
 * Whether a subscription gives its entity the plan's features at `now`.
 * The one rule on all four providers: `trialing`, `active` and `past_due`
 * keep them (a failed renewal keeps them until the provider gives up and
 * ends the subscription); a paused one keeps them until the period it paid
 * for ends, then has none until it resumes; a subscription of the free
 * product has none of a paid plan's.
 */
export function keepsPlan(row: Pick<SubscriptionRow, 'status' | 'free' | 'currentPeriodEnd'>, now: number): boolean {
  if (row.free) return false
  if (row.status === 'paused') return row.currentPeriodEnd !== null && now < row.currentPeriodEnd
  return KEEPS_PLAN.has(row.status)
}

const nothing = <Row>(outcome: AppliedOutcome): Applied<Row> => ({ ledger: [], effects: [], outcome })

/** Nothing written: the object is read from the provider first. */
const refetchOf = <Row>(kind: Refetch['kind'], id: string): Applied<Row> => ({ ledger: [], effects: [], outcome: 'refetch', refetch: { kind, id } })

/** A state the row already holds: only the version moves, and only forward. */
const repeat = <Row>(stored: number, version: number): Applied<Row> => version > stored
  ? { write: { kind: 'version', providerUpdatedAt: version }, ledger: [], effects: [], outcome: 'unchanged' }
  : nothing('unchanged')

/** Whether a delivery's state sits at the row's own version, where it cannot be ordered against it. */
const unordered = (row: Stored, incoming: { version: number, source: StateSource }): boolean => incoming.source === 'delivery' && incoming.version === row.providerUpdatedAt

/**
 * The end on record of a trial the provider names no more. It ended where
 * the paid period starts at the latest (Creem keeps no end of its own after
 * an end-trial, #292), so a later one on record, whatever the row's status
 * was, closes there. It stays on record after.
 */
function keptTrialEnd(row: SubscriptionRow | null, { status, currentPeriodStart: paidFrom }: Pick<SubscriptionRow, 'status' | 'currentPeriodStart'>): number | null {
  const stored = row?.trialEnd ?? null
  if (status === 'trialing' || status === 'ended') return stored
  if (row?.status === 'trialing') return paidFrom
  return stored === null || paidFrom === null ? stored : Math.min(stored, paidFrom)
}

/**
 * When the paid period of `state` began. One of the row's own product and
 * end is the period the row holds already, which began when it was first
 * said to: Dodo moves `previous_billing_date` on a plan change it then
 * declines, and nothing was paid for from there (test host, 2026-12-29).
 * What follows a trial is never the trial's own period.
 */
function periodStartOf(row: SubscriptionRow | null, state: Pick<SubscriptionRow, 'productId' | 'status' | 'currentPeriodStart' | 'currentPeriodEnd'>): number {
  const { currentPeriodStart: start, currentPeriodEnd: end } = state
  if (row === null || row.productId !== state.productId || end === null || row.currentPeriodEnd !== end) return start
  return row.status === 'trialing' && state.status !== 'trialing' ? start : Math.min(row.currentPeriodStart, start)
}

/** The row a subscription state would be stored as. */
function subscriptionRowOf(row: SubscriptionRow | null, incoming: IncomingSubscription): SubscriptionRow {
  const { id, entityId: _claimed, checkoutKey: _key, resubscribedFrom: _again, cancellationReason: _reason, updatedAt: _updatedAt, ...read } = incoming.subscription
  const state = { ...read, currentPeriodStart: periodStartOf(row, read) }
  const trialEnd = state.trialEnd ?? keptTrialEnd(row, state)
  // A start does not move: the first one named stands.
  const startedAt = row?.startedAt ?? state.startedAt
  return {
    ...state,
    ...(startedAt === undefined ? {} : { startedAt }),
    trialEnd,
    provider: incoming.provider,
    subscriptionId: id,
    entityId: row?.entityId ?? incoming.entityId,
    providerUpdatedAt: incoming.version,
    free: incoming.free === true,
    // First seen past its trial's status with no trial on record: it was charged before the records knew it.
    activated: row?.activated === true || state.status === 'active' || (row === null && HELD.has(state.status) && state.status !== 'trialing' && state.trialEnd === null),
  }
}

const sameChange = (a: PendingChange | null, b: PendingChange | null): boolean => a === b || (a !== null && b !== null && a.productId === b.productId && a.appliesAt === b.appliesAt)

/** Whether two rows hold the same state, their versions and the start aside. */
function sameSubscription(a: SubscriptionRow, b: SubscriptionRow): boolean {
  return a.customerId === b.customerId
    && a.productId === b.productId
    && a.free === b.free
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

/** What a change of status between two running states is called, and whether it is the first time the plan is paid for. */
function statusChanges(before: SubscriptionRow, after: SubscriptionRow): SubscriptionEffectKind[] {
  if (before.status === after.status) return []
  if (after.status === 'past_due') return ['subscription.past_due']
  if (after.status === 'paused') return ['subscription.paused']
  const changes: SubscriptionEffectKind[] = []
  if (before.status === 'past_due') changes.push('subscription.recovered')
  if (before.status === 'paused') changes.push('subscription.resumed')
  if (!before.activated && after.status === 'active') changes.push('subscription.activated')
  return changes
}

/** What changed in a running subscription's terms: its cancellation and its scheduled plan change. */
function termChanges(before: SubscriptionRow, after: SubscriptionRow, planChanged: boolean): SubscriptionEffectKind[] {
  const changes: SubscriptionEffectKind[] = []
  if (before.cancelAtPeriodEnd !== after.cancelAtPeriodEnd) changes.push(after.cancelAtPeriodEnd ? 'subscription.canceled' : 'subscription.uncanceled')
  // Scheduled, or scheduled again for another product or another day.
  if (after.pendingChange !== null && !sameChange(before.pendingChange, after.pendingChange)) changes.push('subscription.change_scheduled')
  if (before.pendingChange !== null && after.pendingChange === null && !planChanged) changes.push('subscription.change_canceled')
  return changes
}

/**
 * What changed between two states of a subscription, in the order the
 * effects run. `before` is `null` for a subscription not seen yet; one seen
 * only `incomplete`, or only of the free product, counts as not started.
 */
export function subscriptionChanges(before: SubscriptionRow | null, after: SubscriptionRow): SubscriptionEffectKind[] {
  const ran = before !== null && runs(before)
  if (!ran) return runs(after) ? ['subscription.created'] : []
  if (after.status === 'ended' || after.free) return ['subscription.ended']
  if (!runs(after)) return []
  const planChanged = before.productId !== after.productId
  // A later period the provider could not charge for is a failed renewal, not a renewal.
  const renewed = !planChanged && after.currentPeriodStart > before.currentPeriodStart && before.status !== 'trialing' && after.status !== 'past_due' && after.status !== 'paused'
  return [
    ...(planChanged ? ['subscription.plan_changed' as const] : []),
    ...statusChanges(before, after),
    ...(renewed ? ['subscription.renewed' as const] : []),
    ...termChanges(before, after, planChanged),
  ]
}

/**
 * Apply a subscription's state to its stored row.
 *
 * - No row, from a delivery: one of the free product is not stored
 *   (`free`); any other is read from the provider first (`refetch`).
 * - No row, from a read: the state is stored whatever it is, but for one
 *   of the free product (`free`). One first read `ended` or `incomplete`
 *   is kept without an effect.
 * - A row the provider ended: nothing, for any state (`final`).
 * - An older version than the row's: nothing (`stale`).
 * - The row's own state again: nothing, or only the version when it is
 *   newer (`unchanged`).
 * - Another state at the row's own version, from a delivery: `refetch`.
 * - Otherwise the new state in place of the row, with the effects of
 *   what changed (`applied`). A subscription that ended, or moved to the
 *   free product, lapses its plan grant; no other credit moves here.
 */
export function applySubscription(row: SubscriptionRow | null, incoming: IncomingSubscription): Applied<SubscriptionRow> {
  const kept = subscriptionKept(row, incoming)
  if (kept) return kept
  const next = subscriptionRowOf(row, incoming)
  // A row from before the start was kept takes it from the first state that names it.
  if (row && sameSubscription(row, next)) return row.startedAt === next.startedAt ? repeat(row.providerUpdatedAt, incoming.version) : subscriptionWrite(row, next, incoming)
  if (row && unordered(row, incoming)) return refetchOf('subscription', next.subscriptionId)
  return subscriptionWrite(row, next, incoming)
}

/** Why a state is not even compared with the row: the free product's, one to read first, a row that ended, an older version. `null` when it is to be compared. */
function subscriptionKept(row: SubscriptionRow | null, incoming: IncomingSubscription): Applied<SubscriptionRow> | null {
  if (row === null) {
    if (incoming.free) return nothing('free')
    return incoming.source === 'delivery' ? refetchOf('subscription', incoming.subscription.id) : null
  }
  if (row.status === 'ended') return nothing('final')
  return incoming.version < row.providerUpdatedAt ? nothing('stale') : null
}

/** The effects of what changed between two states of a subscription, keyed by `at`: the state's version, or when the backend itself changed it. */
export function subscriptionEffects(row: SubscriptionRow | null, next: SubscriptionRow, at: number, cancellationReason?: string): Effect[] {
  return subscriptionChanges(row, next).map((kind): Effect => ({
    id: `sub:${next.provider}:${next.subscriptionId}:${kind}:${at}`,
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
      ...(kind === 'subscription.canceled' && cancellationReason ? { reason: cancellationReason } : {}),
    },
  }))
}

/** The new state in place of the row, with the effects of what changed and the lapse of a plan that ended. */
function subscriptionWrite(row: SubscriptionRow | null, next: SubscriptionRow, { subscription: { cancellationReason } }: IncomingSubscription): Applied<SubscriptionRow> {
  const effects = subscriptionEffects(row, next, next.providerUpdatedAt, cancellationReason)
  // Whatever the row ran as: one that was charged while still `incomplete` and then ended holds a grant too.
  const lapses = row !== null && !row.free && (next.status === 'ended' || next.free)
  const ledger: LedgerMove[] = lapses ? [{ kind: 'plan.lapse', subscriptionId: next.subscriptionId, version: next.providerUpdatedAt }] : []
  return { write: { kind: 'row', row: next }, ledger, effects, outcome: 'applied' }
}

/**
 * When a subscription's state, or what it gives, next changes with no
 * delivery to say so: a trial's end, the end of the period a paused one
 * paid for, a pause's end. The mutation schedules one read of the
 * subscription for then; `null` for a state only a delivery ends.
 */
export function wakeAtOf(row: SubscriptionRow, now: number): number | null {
  if (row.status === 'trialing') return row.trialEnd
  if (row.status !== 'paused') return null
  const ahead = [row.currentPeriodEnd, row.resumesAt].filter((at): at is number => at !== null && at > now)
  return ahead.length ? Math.min(...ahead) : null
}

/** The row a paid order would be stored as: a stored one keeps its entity, when it was paid, its metadata, what was taken back of it and whether it was announced. */
function orderRowOf(row: OrderRow | null, incoming: IncomingOrder): OrderRow {
  const { id, entityId: _claimed, checkoutKey: _key, updatedAt: _updatedAt, ...order } = incoming.order
  return {
    ...order,
    // What a sparse read leaves out (a Creem transaction names no product, and no checkout) never clears what another named.
    productId: order.productId ?? row?.productId ?? null,
    checkoutId: order.checkoutId ?? row?.checkoutId ?? null,
    provider: incoming.provider,
    orderId: id,
    providerUpdatedAt: incoming.version,
    entityId: row?.entityId ?? incoming.entityId,
    paidAt: row?.paidAt ?? order.paidAt,
    metadata: row?.metadata ?? order.metadata,
    status: row?.status ?? 'paid',
    refundedAmount: row?.refundedAmount ?? 0,
    announced: row?.announced ?? false,
  }
}

/** The fields of an order a provider can correct after it was paid. */
const ORDER_FACTS = ['amount', 'taxAmount', 'currency', 'invoiceNumber', 'productId', 'subscriptionId', 'periodStart', 'periodEnd'] as const

/** An order's facts moved by a state, with no payment to announce. `named`: an older state names what the row lacks, which it takes all the same. */
function orderFacts(row: OrderRow | null, next: OrderRow, incoming: IncomingOrder, changed: boolean, named: boolean): Applied<OrderRow> {
  if (row === null || named) return { write: { kind: 'row', row: next }, ledger: [], effects: [], outcome: 'applied' }
  if (incoming.version < row.providerUpdatedAt) return nothing('stale')
  if (!changed) return repeat(row.providerUpdatedAt, incoming.version)
  return { write: { kind: 'row', row: next }, ledger: [], effects: [], outcome: 'applied' }
}

/** How far an order's period s and its subscription's may differ and still be of one period. */
const PERIOD_SKEW_MS = 60 * 60_000

/**
 * Whether the stored subscription is behind an order of it: the order's own
 * lines start where the row's period ends, or later (a renewal); or they end
 * past it, or name another product (a plan change paid before its own
 * delivery: the year's charge while the row is still on the month). Granted
 * under the row as it is, the credits would show the old period's end.
 */
const behind = (subscription: SubscriptionRow, order: OrderRow): boolean =>
  (subscription.currentPeriodEnd !== null && order.periodStart !== null && order.periodStart >= subscription.currentPeriodEnd)
  || (subscription.currentPeriodEnd !== null && order.periodEnd !== null && order.periodEnd > subscription.currentPeriodEnd + PERIOD_SKEW_MS)
  || (order.productId !== null && order.productId !== subscription.productId)

/**
 * Apply a paid order. `subscription` is the stored row of the order's
 * subscription, when the records hold it; `asked` says the provider was
 * already asked for that subscription in this call, so what the records
 * hold of it now is all there is.
 *
 * - The payment itself (not `history`), for an order not announced yet:
 *   the order is stored and owes `order.paid` and its grant, the only
 *   grant there is. That holds whatever the version, when the row was
 *   first recorded as history: the provider's "order updated" can arrive
 *   before the payment's own event. A subscription's charge is granted
 *   under the subscription's current period start, so a subscription the
 *   records do not hold, or hold in a period the order is already past,
 *   is read first (`refetch`). One that is still not held after the read
 *   (the free product's), or has ended, or is of the free product now,
 *   has no plan to grant to: the order is stored and announced alone.
 * - Anything else moves only what the provider can correct (the tax, the
 *   amount), by the version rule, and owes nothing. `history` records an
 *   order the records do not hold, unannounced.
 * - A €0 cycle of the free product is not stored (`free`).
 *
 * What was taken back of an order (`status`, `refundedAmount`) is only
 * ever moved by {@link applyRefund}.
 */
export function applyOrder(row: OrderRow | null, incoming: IncomingOrder, subscription: SubscriptionRow | null = null, asked = false): Applied<OrderRow> {
  if (incoming.free) return nothing('free')
  const { next, changed, named } = orderState(row, incoming)
  if (row && changed && !named && unordered(row, incoming)) return refetchOf('order', next.orderId)
  // Announced before any read named its product (a Creem transaction names none): its grant was owed, and is made now.
  const owed = row?.announced === true && row.productId === null && next.productId !== null
  if (!owed && (incoming.history || row?.announced)) return orderFacts(row, next, incoming, changed, named)
  const unread = asked ? null : subscriptionToRead(next, subscription)
  if (unread) return refetchOf('subscription', unread)
  return owed ? { write: { kind: 'row', row: next }, ledger: grantOf(next, subscription), effects: [orderEffect(next, 'order.named')], outcome: 'applied' } : orderPayment(next, subscription)
}

/**
 * The row an order's state would be stored as, and whether it changes a
 * fact of the stored one. A state older than the row's corrects nothing:
 * the row's facts stand, but for the product and the checkout where the
 * row has none (`named`), which no state takes back.
 */
function orderState(row: OrderRow | null, incoming: IncomingOrder): { next: OrderRow, changed: boolean, named: boolean } {
  if (row === null) return { next: orderRowOf(null, incoming), changed: false, named: false }
  if (incoming.version < row.providerUpdatedAt) {
    const productId = row.productId ?? incoming.order.productId
    const checkoutId = row.checkoutId ?? incoming.order.checkoutId
    const named = productId !== row.productId || checkoutId !== row.checkoutId
    return { next: named ? { ...row, productId, checkoutId } : row, changed: named, named }
  }
  const next = orderRowOf(row, incoming)
  return { next, changed: ORDER_FACTS.some(field => row[field] !== next[field]) || next.checkoutId !== row.checkoutId, named: false }
}

/** The subscription to read before its charge can be granted: one the records do not hold, or hold in a period the order is past. */
function subscriptionToRead(order: OrderRow, subscription: SubscriptionRow | null): string | null {
  if (order.subscriptionId === null) return null
  return subscription === null || behind(subscription, order) ? order.subscriptionId : null
}

/**
 * What a paid order grants: a pack's credits, or a plan's under its
 * subscription's period. Nothing for a subscription's charge with no plan
 * left to grant to (not held, the free product's, ended, or free by now),
 * and nothing for one of an earlier period than the subscription is in: a
 * late order of a period already granted would replace the current
 * period's credits with the old one's. It is stored and announced all the
 * same, and its refund then takes nothing back. Earlier by more than
 * {@link PERIOD_SKEW_MS}: an order's line period and its subscription's
 * own may differ by moments (Dodo's trial charge starts 0.3 s before the
 * subscription it opened), and no plan renews more often than daily. A
 * renewal can also bill the period that ended (its usage, a proration it
 * carried over): its lines then start early, and reach the current
 * period's end all the same.
 */
function grantOf(order: OrderRow, subscription: SubscriptionRow | null): LedgerMove[] {
  const planless = order.subscriptionId !== null && (subscription === null || subscription.status === 'ended' || subscription.free)
  const reaches = order.periodEnd !== null && subscription?.currentPeriodEnd != null && order.periodEnd >= subscription.currentPeriodEnd - PERIOD_SKEW_MS
  const earlier = subscription !== null && order.periodStart !== null && order.periodStart < subscription.currentPeriodStart - PERIOD_SKEW_MS && !reaches
  if (planless || earlier) return []
  return [{
    kind: 'order.grant',
    orderId: order.orderId,
    productId: order.productId,
    subscriptionId: order.subscriptionId,
    periodStart: subscription?.currentPeriodStart ?? null,
    periodEnd: subscription ? subscription.currentPeriodEnd ?? order.periodEnd : null,
    ...(subscription?.status === 'trialing' && order.amount === 0 ? { trial: true as const } : {}),
  }]
}

/** A payment announced: the order stored, with `order.paid` and its grant. */
function orderPayment(next: OrderRow, subscription: SubscriptionRow | null): Applied<OrderRow> {
  return {
    write: { kind: 'row', row: { ...next, announced: true } },
    ledger: grantOf(next, subscription),
    effects: [orderEffect(next, 'order.paid')],
    outcome: 'applied',
  }
}

/** An order's payment, as the outbox announces it: `order:<provider>:<id>:paid`, or `…:named` once its product is read. */
function orderEffect(next: OrderRow, kind: 'order.paid' | 'order.named'): Effect {
  return {
    id: `order:${next.provider}:${next.orderId}:${kind.slice('order.'.length)}`,
    kind,
    provider: next.provider,
    entityId: next.entityId,
    orderId: next.orderId,
    ...(next.subscriptionId ? { subscriptionId: next.subscriptionId } : {}),
    data: { productId: next.productId, amount: next.amount, currency: next.currency, reason: next.reason },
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
  if (kind === 'dispute') return took ? 'order.disputed' : 'order.dispute_won'
  return took ? 'order.refunded' : 'order.refund_failed'
}

/** What a refund's change owes: the move of what it counts, a pending refund's failure (`ended`) or a dispute's loss, which move nothing. */
function refundEffects(order: OrderRow, next: RefundRow, delta: number, ended: OrderEffectKind | null, refundedAmount: number): Effect[] {
  const kinds: OrderEffectKind[] = [...(delta === 0 ? [] : [refundEffectOf(next.kind, delta > 0)]), ...(ended ? [ended] : [])]
  return kinds.map(kind => ({
    id: `refund:${next.provider}:${next.refundId}:${kind}`,
    kind,
    provider: next.provider,
    entityId: order.entityId,
    orderId: order.orderId,
    refundId: next.refundId,
    ...(order.subscriptionId ? { subscriptionId: order.subscriptionId } : {}),
    data: { amount: kind === 'order.dispute_lost' ? next.amount : Math.abs(delta), currency: next.currency, refundedAmount, reason: next.reason },
  }))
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
 * - A dispute counts from the day it opens. Lost, it owes
 *   `order.dispute_lost` and moves nothing more; won, it gives back.
 * - Another status or amount at the row's own version, from a delivery:
 *   `refetch`.
 */
export function applyRefund(order: OrderRow | null, row: RefundRow | null, incoming: IncomingRefund): AppliedRefund {
  if (row && incoming.version < row.providerUpdatedAt) return nothing('stale')
  if (row?.status === 'failed' && row.kind === 'refund') return nothing('final')
  const next = refundRowOf(order, row, incoming, order ? countedOf(incoming.refund) : 0)
  if (row && REFUND_FACTS.every(field => row[field] === next[field])) return repeat(row.providerUpdatedAt, incoming.version)
  if (row && unordered(row, incoming) && !sameRefund(row, next)) return refetchOf('refund', next.refundId)
  return order ? refundMove(order, row, next) : { write: { kind: 'row', row: next }, ledger: [], effects: [], outcome: 'applied' }
}

/** Whether two rows hold the same state of the refund itself, what its order holds of it aside. */
const sameRefund = (a: RefundRow, b: RefundRow): boolean => a.status === b.status && a.amount === b.amount

/** Whether a dispute is lost for the first time the order can be told: a held one says so when its order lands. */
function lostNow(row: RefundRow | null, next: RefundRow): boolean {
  if (next.kind !== 'dispute' || next.status !== 'succeeded') return false
  return row?.status !== 'succeeded' || row.entityId === null
}

/** How a refund or a dispute ended without moving anything: a dispute lost, or a pending refund that failed. `null` for neither. */
function endedNow(row: RefundRow | null, next: RefundRow): OrderEffectKind | null {
  if (lostNow(row, next)) return 'order.dispute_lost'
  return next.kind === 'refund' && next.status === 'failed' && row?.status === 'pending' ? 'order.refund_failed' : null
}

/** A refund's new state against its order: what it counts now, less what its row had counted. */
function refundMove(order: OrderRow, row: RefundRow | null, next: RefundRow): AppliedRefund {
  const delta = next.counted - (row?.counted ?? 0)
  const ended = endedNow(row, next)
  const write = { kind: 'row' as const, row: next }
  if (delta === 0) return { write, ledger: [], effects: refundEffects(order, next, 0, ended, order.refundedAmount), outcome: 'applied' }
  const refundedAmount = Math.max(0, order.refundedAmount + delta)
  const moved: LedgerMove = { kind: delta > 0 ? 'order.revoke' : 'order.restore', orderId: order.orderId, refundId: next.refundId }
  return {
    write,
    order: { status: orderStatusOf(order, next, refundedAmount), refundedAmount },
    ledger: [moved],
    effects: refundEffects(order, next, delta, ended, refundedAmount),
    outcome: 'applied',
  }
}

/**
 * The refund a held row is applied as once its order landed: the mutation
 * that stores an order applies each refund kept for it again, this time
 * with the order. The stored state itself, so a `read`.
 */
export function heldRefund(row: RefundRow): IncomingRefund {
  const { provider, providerUpdatedAt, refundId, entityId: _entityId, counted: _counted, ...refund } = row
  return { provider, version: providerUpdatedAt, source: 'read', refund: { ...refund, id: refundId, updatedAt: providerUpdatedAt } }
}

/** What {@link entityOf} decides by: the app's own records, then what the delivery says of itself. */
export interface Ownership {
  /** The entity the app's records hold the object for already: its own row, or its subscription's. */
  record: string | null
  /** The entities `billingCustomers` links the object's customer to: one, or several where the provider knows a customer by the address (Dodo, Creem). */
  linked: readonly string[]
  /** The entity the delivery names: the customer's external id, the `entity_id` metadata key. */
  claimed: string | null
  /**
   * Whether the app's own records bear the claim out, for a customer not
   * linked to the entity it names: they hold that entity (an account, a
   * workspace, an entity resolved before) and, where the provider knows a
   * customer by the address, the checkout it was paid through, opened for
   * that entity (`checkoutKey`).
   */
  proven: boolean
}

/**
 * Whose a delivery's object is (S15), by the strongest proof the app holds
 * of its own making: the record it has of the object, then the links of the
 * object's customer, then a claim {@link Ownership.proven}. What a
 * provider's object says of itself is a claim: Dodo's and Creem's public
 * payment links take metadata from the buyer, so a forged or mistyped one
 * never makes a billing entity, and never moves another one's plan. One
 * that contradicts the record is refused. `null` is a refusal: nothing is
 * written, and no link is made.
 */
export function entityOf({ record, linked, claimed, proven }: Ownership): string | null {
  if (record !== null) return claimed === null || claimed === record ? record : null
  if (claimed === null) return linked.length === 1 ? linked[0]! : null
  return linked.includes(claimed) || proven ? claimed : null
}

/**
 * The entity an object of a customer is read for, where the customer's
 * objects are listed whole (a resync, an erasure): the one it names, else
 * `entityId` where the customer pays for no other. `null` where it names
 * none and the customer pays for several: only the app's records can tell.
 */
export function namedEntity(object: { entityId: string | null }, entityId: string, linked: readonly string[]): string | null {
  return object.entityId ?? (linked.every(other => other === entityId) ? entityId : null)
}

/** An incoming state before its entity is checked: `entityId` is the one the delivery, or the read, claims, `null` for none. */
type Claiming<T extends { entityId: string }> = Omit<T, 'entityId'> & { entityId: string | null }

/** A state of a delivery, or a provider's answer to a refetch, before the mutation checked whose it is. */
export type ApplicableEvent
  = | (Claiming<IncomingSubscription> & { type: 'subscription.updated' })
    | (Claiming<IncomingOrder> & { type: 'order.paid', subscription?: Claiming<IncomingSubscription> })
    | (IncomingRefund & { type: 'order.refunded' | 'order.disputed' })

/**
 * What the one mutation takes: a verified delivery with the entity each
 * event claims and, on a second call, the reads the first one asked for.
 * The mutation, in one transaction:
 *
 * 1. answers `duplicate` when `('billing', deliveryId)` is claimed in
 *    `webhookDeliveries`, the one claim table of every signed webhook;
 * 2. decides each event's entity by the app's own records
 *    ({@link entityOf}, S15): the object's row, the customer's links. An
 *    unknown customer is linked to the entity the event names only when the
 *    records hold that entity and, on Dodo and Creem, the event was paid
 *    through a checkout the app opened for it, never on the provider's word
 *    alone;
 * 3. applies each event with the functions above, a delivery's
 *    subscription before its order, one of the catalog's free product
 *    marked `free`. A read stands in for the delivery's own state of the
 *    same object, which is then not applied; a read of a subscription
 *    also tells {@link applyOrder} the provider was `asked`;
 * 4. when any event came to `refetch`, writes nothing, claims nothing,
 *    and answers what to read: the HTTP action reads each from the
 *    provider (`getSubscription`, `getOrder`, `getRefund`) and calls
 *    again with them as `reads`;
 * 5. otherwise writes the rows, the ledger moves and the entitlements
 *    they change, inserts the effects whose id the outbox does not hold,
 *    and schedules `runEffects` when it inserted any;
 * 6. claims the delivery, unless an event of it was refused or could not
 *    be read: such a delivery is logged as what it was and stays
 *    unclaimed, so the provider's resend of it runs again once the link
 *    or the adapter is fixed.
 */
export interface ApplyDeliveryArgs {
  /** The claim's service in `webhookDeliveries`. */
  service: 'billing'
  provider: BillingProviderName
  deliveryId: string
  receivedAt: number
  events: DeliveredEvent[]
  /** The provider's answers to the refetches the last call asked for, each a `read`. */
  reads?: ApplicableEvent[]
  /** The events of the delivery the adapter could not read whole (`ProviderEvent` `unreadable`), for the delivery log. */
  unreadable?: UnreadableEvent[]
}

/**
 * One event of a delivery as the mutation takes it. `refetch` stands for an
 * event whose state carries no version of its own (Stripe's, Dodo's) or no
 * state at all (a Stripe schedule's): nothing of its payload is applied,
 * the object it names is read from the provider, and the read is applied
 * in its place. `productId` is the product the payload names: a
 * subscription the records do not hold, or an order, of the catalog's free
 * product answers `free` with no read (rule 8).
 */
export type DeliveredEvent
  = | ApplicableEvent
    | { type: 'customer.deleted', provider: BillingProviderName, customerId: string }
    | { type: 'checkout.expired', provider: BillingProviderName, checkoutId: string, amount?: number | null }
    | { type: 'checkout.completed', provider: BillingProviderName, checkoutId: string, orderId: string | null, subscriptionId?: string | null }
    | ({ type: 'refetch', provider: BillingProviderName, productId?: string } & Refetch)

/**
 * An event the adapter could not read: the provider's name for it and the
 * object it was about, where the body says. `kind` marks a read of that
 * object that failed for good (an answer the adapter cannot read, a 4xx, a
 * read the provider offers no API for): the mutation asks for it no more,
 * and the state that wanted it is left unapplied.
 */
export interface UnreadableEvent {
  providerType: string
  objectId: string | null
  kind?: Refetch['kind']
}

/** What an event of a delivery came to. `refused`: it names an entity its customer is not linked to, or one the app does not hold (S15). */
export type DeliveredOutcome = AppliedOutcome | 'refused'

/** What the one mutation answers: whether the delivery was new, and what each event came to, for the delivery log. */
export interface ApplyDeliveryResult {
  duplicate: boolean
  outcomes: DeliveredOutcome[]
  /** How many effects went into the outbox. */
  effects: number
  /** What to read from the provider before the delivery can be applied; not empty only when nothing was written. */
  refetch: Refetch[]
  /** Whether the delivery's id is claimed now: `false` while it asks for a read, and for one with a refused or unreadable event. */
  claimed: boolean
}

/** The key a read stands in for a delivery's own state of the same object by. @internal */
export function objectKey(event: Exclude<DeliveredEvent, { type: 'customer.deleted' | 'checkout.expired' | 'checkout.completed' }>): string {
  if (event.type === 'refetch') return `${event.kind}:${event.id}`
  if (event.type === 'subscription.updated') return `subscription:${event.subscription.id}`
  return event.type === 'order.paid' ? `order:${event.order.id}` : `refund:${event.refund.id}`
}
