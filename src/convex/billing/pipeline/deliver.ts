import type { BillingProvider } from '../providers/provider.js'
import type { VerifiedDelivery, ProviderEvent, ProviderOrder, ProviderSubscription } from '../providers/records.js'
import { type BillingProviderName, CUSTOMER_BY_ADDRESS } from '../providers/types.js'
import { applyOrder, applyRefund, applySubscription, entityOf, heldRefund, objectKey } from './apply.js'
import type { ApplicableEvent, Applied, ApplyDeliveryArgs, ApplyDeliveryResult, DeliveredEvent, DeliveredOutcome, Effect, IncomingRefund, LedgerMove, OrderRow, Refetch, RefundRow, SubscriptionRow, UnreadableEvent } from './apply.js'
import { type PlannedChange, plannedChangeOf } from './planned.js'

// One delivery, from what the adapter verified to what the one mutation
// writes, around the pure functions of apply.ts. The parts that read from
// the provider (`deliveredOf`, `readOf`) run in the HTTP action; the part
// that decides (`planDelivery`) runs inside the mutation, over a
// `DeliveryStore` that reads the billing tables. The conformance suite
// runs the same functions over a store kept in memory, so what it holds
// of an adapter holds of the mutation too.

/** What the mutation reads of the billing tables, all of one provider. */
export interface DeliveryStore {
  /** Whether `webhookDeliveries` holds the delivery's claim. */
  claimed: (deliveryId: string) => Promise<boolean>
  subscription: (subscriptionId: string) => Promise<SubscriptionRow | null>
  /** The plan change the backend keeps for a subscription whose provider keeps none for later (`billingPlannedChanges`). */
  planned: (subscriptionId: string) => Promise<PlannedChange | null>
  order: (orderId: string) => Promise<OrderRow | null>
  refund: (refundId: string) => Promise<RefundRow | null>
  /** The refunds kept for an order that had not landed (`entityId` null). */
  heldRefunds: (orderId: string) => Promise<RefundRow[]>
  /** The entities `billingCustomers` links the customer to. */
  linked: (customerId: string) => Promise<string[]>
  /** The entity the app opened the checkout of this key for (`billingCheckouts`), `null` for none of its own. */
  opened: (checkoutKey: string) => Promise<string | null>
  /** Which of the entities holds credits granted for the order: the one an order no record holds is for. */
  credited: (orderId: string, entityIds: readonly string[]) => Promise<string | null>
  /** Whether the app's own records hold the entity a delivery names (S15). */
  holds: (entityId: string) => Promise<boolean>
  /** Whether the outbox already holds an effect of this id. */
  effectHeld: (effectId: string) => Promise<boolean>
}

/** A ledger move with the entity whose ledger it moves. */
export interface EntityMove {
  entityId: string
  move: LedgerMove
}

/** What a delivery writes, once nothing is left to read: each row's final state, the links, the moves and the new effects. */
export interface DeliveryWrites {
  subscriptions: SubscriptionRow[]
  orders: OrderRow[]
  refunds: RefundRow[]
  /** Customers seen for the first time for an entity, linked to it. */
  links: Array<{ customerId: string, entityId: string }>
  ledger: EntityMove[]
  effects: Effect[]
  /** What the delivery log records of the events the adapter could not read. */
  unreadable: UnreadableEvent[]
}

/** What one call of the mutation decides: the answer, and the writes when it wrote. */
export interface DeliveryPlan {
  result: ApplyDeliveryResult
  /** `null` when nothing is written: a duplicate, or a delivery that asks for reads first. */
  writes: DeliveryWrites | null
}

type SubscriptionEvent = Extract<ApplicableEvent, { type: 'subscription.updated' }> | NonNullable<Extract<ApplicableEvent, { type: 'order.paid' }>['subscription']>

/**
 * Decide what a delivery writes (`ApplyDeliveryArgs`, steps 1 to 6),
 * reading the tables through `store` and writing nothing: the rows are
 * changed in memory as the events are applied, and returned only when no
 * event asked for a read. `free` says whether a product is the catalog's
 * free one.
 */
export async function planDelivery(store: DeliveryStore, args: ApplyDeliveryArgs, free: (productId: string) => boolean): Promise<DeliveryPlan> {
  if (await store.claimed(args.deliveryId)) return { result: { duplicate: true, outcomes: [], effects: 0, refetch: [], claimed: true }, writes: null }
  const plan = new Planner(store, args, free)
  // Subscriptions first: an order read in an earlier round grants under the subscription read in this one.
  for (const event of [...args.reads ?? []].sort((a, b) => READ_ORDER[a.type] - READ_ORDER[b.type])) plan.stood.set(objectKey(event), await plan.one(event))
  const outcomes: DeliveredOutcome[] = []
  for (const event of args.events) outcomes.push(await plan.delivered(event))
  if (plan.refetch.length > 0) return { result: { duplicate: false, outcomes, effects: 0, refetch: plan.refetch, claimed: false }, writes: null }
  const writes = await plan.draft.writes(args.unreadable ?? [])
  // A refused or unreadable delivery keeps its id free: its resend runs again.
  const claimed = !outcomes.includes('refused') && writes.unreadable.length === 0
  return { result: { duplicate: false, outcomes, effects: writes.effects.length, refetch: [], claimed }, writes }
}

/** The events of one call applied to a draft, in order, with the reads they ask for. */
class Planner {
  readonly draft: Draft
  readonly refetch: Refetch[] = []
  /** What each read came to: it stands in for the delivery's own state of the same object. */
  readonly stood = new Map<string, DeliveredOutcome>()
  /** The subscriptions the provider was asked for in this call. */
  private readonly asked: Set<string>
  /** The orders read from the provider in this call. */
  private readonly readOrders: Set<string>
  /** The objects whose read failed for good: never asked for again (`UnreadableEvent.kind`). */
  private readonly lost: Set<string>
  private readonly store: DeliveryStore
  /** Whether a claim of an unknown customer needs the key of the app's checkout (S15). */
  private readonly keyed: boolean
  private readonly free: (productId: string) => boolean

  constructor(store: DeliveryStore, { provider, reads = [], unreadable = [] }: Pick<ApplyDeliveryArgs, 'provider' | 'reads' | 'unreadable'>, free: (productId: string) => boolean) {
    this.store = store
    this.keyed = CUSTOMER_BY_ADDRESS.has(provider)
    this.free = free
    this.draft = new Draft(store)
    this.asked = new Set(reads.flatMap(event => event.type === 'subscription.updated' ? [event.subscription.id] : []))
    this.readOrders = new Set(reads.flatMap(event => event.type === 'order.paid' ? [event.order.id] : []))
    this.lost = new Set(unreadable.flatMap(event => event.kind && event.objectId ? [`${event.kind}:${event.objectId}`] : []))
  }

  /** What a delivered event comes to: a read of it applied in this call stands in for it. */
  async delivered(event: DeliveredEvent): Promise<DeliveredOutcome> {
    if (event.type === 'customer.deleted' || event.type === 'checkout.expired' || event.type === 'checkout.completed') return 'unchanged'
    const stood = this.stood.get(objectKey(event))
    if (stood) return stood
    return event.type === 'refetch' ? this.named(event) : this.one(event)
  }

  one(event: ApplicableEvent): Promise<DeliveredOutcome> {
    if (event.type === 'subscription.updated') return this.subscribed(event)
    return event.type === 'order.paid' ? this.paid(event) : this.refunded(event)
  }

  /** Ask for a read: `refetch`, or `unchanged` for an object whose read failed for good, which leaves its state unapplied. */
  private ask(wanted: Refetch): DeliveredOutcome {
    if (this.lost.has(`${wanted.kind}:${wanted.id}`)) return 'unchanged'
    if (!this.refetch.some(held => held.kind === wanted.kind && held.id === wanted.id)) this.refetch.push(wanted)
    return 'refetch'
  }

  private settle<Row extends { providerUpdatedAt: number, entityId: string | null }>(rows: Map<string, Row | null>, id: string, row: Row | null, applied: Applied<Row>): DeliveredOutcome {
    if (applied.refetch && this.ask(applied.refetch) === 'unchanged') return 'unchanged'
    const written = applied.write?.kind === 'row' ? applied.write.row : null
    if (written) rows.set(id, written)
    else if (applied.write?.kind === 'version' && row) rows.set(id, { ...row, providerUpdatedAt: applied.write.providerUpdatedAt })
    const entityId = written ? written.entityId : row?.entityId ?? null
    if (entityId) this.draft.ledger.push(...applied.ledger.map(move => ({ entityId, move })))
    this.draft.effects.push(...applied.effects)
    return applied.outcome
  }

  /**
   * S15: the entity of a customer's object, by {@link entityOf}. The customer
   * is linked to it the first time the claim is proven: by the key of a
   * checkout the app opened for it, or, where the provider knows a customer
   * by the entity, by being linked to nobody else. One that is linked by the
   * address says nothing of an object that names no entity: whoever pays
   * once with another person's address is linked to their customer.
   */
  private async owner({ customerId, checkoutKey }: Pick<ProviderOrder, 'customerId' | 'checkoutKey'>, claimed: string | null, record: string | null): Promise<string | null> {
    const linked = await this.draft.linked(customerId)
    const named = record ?? claimed
    const proven = named !== null && !linked.includes(named)
      && ((!this.keyed && linked.length === 0) || (checkoutKey !== undefined && await this.store.opened(checkoutKey) === named))
      && await this.store.holds(named)
    const entityId = entityOf({ record, linked: this.keyed && claimed === null ? [] : linked, claimed, proven })
    if (entityId && proven) this.draft.links.push({ customerId, entityId })
    return entityId
  }

  /** The entity the records hold an order for: its row, its subscription's, or, for one that names nobody, the one its credits went to. */
  private async orderRecord({ order, entityId }: Extract<ApplicableEvent, { type: 'order.paid' }>): Promise<string | null> {
    const row = await this.draft.get('orders', order.id) ?? (order.subscriptionId ? await this.draft.get('subscriptions', order.subscriptionId) : null)
    return row?.entityId ?? (entityId === null ? await this.store.credited(order.id, await this.draft.linked(order.customerId)) : null)
  }

  /**
   * A refund or a dispute. One in another currency than its order can't be
   * measured against it, so the order is read first: up to 0.8.0 a Creem order
   * paid in the buyer's currency was stored in the product's. Read once: if
   * the two still differ, they are compared as they are.
   */
  private async refunded(incoming: IncomingRefund): Promise<DeliveredOutcome> {
    const stored = await this.draft.get('refunds', incoming.refund.id)
    const orderId = incoming.refund.orderId ?? stored?.orderId
    const order = orderId ? await this.draft.get('orders', orderId) : null
    const foreign = order !== null && order.currency !== incoming.refund.currency && !this.readOrders.has(order.orderId)
    if (foreign && this.ask({ kind: 'order', id: order.orderId }) === 'refetch') return 'refetch'
    const applied = applyRefund(order, stored, incoming)
    if (order && applied.order) this.draft.orders.set(order.orderId, { ...order, ...applied.order })
    return this.settle(this.draft.refunds, incoming.refund.id, stored, applied)
  }

  private async subscribed(event: SubscriptionEvent): Promise<DeliveredOutcome> {
    const { subscription } = event
    const row = await this.draft.get('subscriptions', subscription.id)
    const entityId = await this.owner(subscription, event.entityId, row?.entityId ?? null)
    if (!entityId) return 'refused'
    // A provider that keeps no change for later never names the one the backend keeps: its state reads back with it.
    const pendingChange = subscription.pendingChange ?? plannedChangeOf(await this.store.planned(subscription.id), subscription)
    return this.settle(this.draft.subscriptions, subscription.id, row, applySubscription(row, { ...event, subscription: { ...subscription, pendingChange }, entityId, free: this.free(subscription.productId) }))
  }

  private async paid(event: Extract<ApplicableEvent, { type: 'order.paid' }>): Promise<DeliveredOutcome> {
    const { order } = event
    if (event.subscription && !this.stood.has(`subscription:${event.subscription.subscription.id}`)) await this.subscribed(event.subscription)
    const entityId = await this.owner(order, event.entityId, await this.orderRecord(event))
    if (!entityId) return 'refused'
    const row = await this.draft.get('orders', order.id)
    const subscription = order.subscriptionId ? await this.draft.get('subscriptions', order.subscriptionId) : null
    const asked = order.subscriptionId !== null && this.asked.has(order.subscriptionId)
    const applied = applyOrder(row, { ...event, entityId, free: order.productId !== null && this.free(order.productId) }, subscription, asked)
    const outcome = this.settle(this.draft.orders, order.id, row, applied)
    // The refunds kept for an order that had not landed count now.
    if (row === null && applied.write?.kind === 'row') for (const kept of await this.draft.heldRefunds(order.id)) await this.refunded(heldRefund(kept))
    return outcome
  }

  /** An event with no state of its own: the free product's needs no read (rule 8), any other object is read and the read stands in. */
  private async named(event: Extract<DeliveredEvent, { type: 'refetch' }>): Promise<DeliveredOutcome> {
    const freeProduct = event.productId !== undefined && this.free(event.productId)
    if (freeProduct && (event.kind === 'order' || await this.draft.get('subscriptions', event.id) === null)) return 'free'
    return this.ask({ kind: event.kind, id: event.id })
  }
}

/** The order reads are applied in: a subscription before its orders, an order before its refunds. */
const READ_ORDER: Record<ApplicableEvent['type'], number> = { 'subscription.updated': 0, 'order.paid': 1, 'order.refunded': 2, 'order.disputed': 2 }

/** The rows a delivery changes, in memory over the store, until it is written. */
class Draft {
  readonly subscriptions = new Map<string, SubscriptionRow | null>()
  readonly orders = new Map<string, OrderRow | null>()
  readonly refunds = new Map<string, RefundRow | null>()
  readonly links: Array<{ customerId: string, entityId: string }> = []
  readonly ledger: EntityMove[] = []
  readonly effects: Effect[] = []
  /** The rows as read from the store, to tell a write from a read. */
  private readonly read = new Map<string, unknown>()

  private readonly store: DeliveryStore

  constructor(store: DeliveryStore) {
    this.store = store
  }

  async get<Table extends 'subscriptions' | 'orders' | 'refunds'>(table: Table, id: string): Promise<Draft[Table] extends Map<string, infer Row> ? Row : never> {
    type Row = Draft[Table] extends Map<string, infer R> ? R : never
    const rows = this[table] as Map<string, Row>
    if (rows.has(id)) return rows.get(id)!
    const loaded = (table === 'subscriptions' ? await this.store.subscription(id) : table === 'orders' ? await this.store.order(id) : await this.store.refund(id)) as Row
    rows.set(id, loaded)
    this.read.set(`${table}:${id}`, loaded)
    return loaded
  }

  /** The refunds kept for an order that had not landed: the stored ones, as this delivery left them, and those it held itself. */
  async heldRefunds(orderId: string): Promise<RefundRow[]> {
    for (const stored of await this.store.heldRefunds(orderId)) if (!this.refunds.has(stored.refundId)) {
      this.refunds.set(stored.refundId, stored)
      this.read.set(`refunds:${stored.refundId}`, stored)
    }
    return [...this.refunds.values()].filter((row): row is RefundRow => row !== null && row.orderId === orderId && row.entityId === null)
  }

  async linked(customerId: string): Promise<string[]> {
    return [...await this.store.linked(customerId), ...this.links.flatMap(link => link.customerId === customerId ? [link.entityId] : [])]
  }

  /** Every row that changed, the new links, and the effects the outbox does not hold, each once. */
  async writes(unreadable: UnreadableEvent[]): Promise<DeliveryWrites> {
    const changed = <Row>(table: string, rows: Map<string, Row | null>): Row[] => [...rows].flatMap(([id, row]) => row !== null && row !== this.read.get(`${table}:${id}`) ? [row] : [])
    const effects: Effect[] = []
    for (const effect of this.effects) if (!effects.some(held => held.id === effect.id) && !await this.store.effectHeld(effect.id)) effects.push(effect)
    return {
      subscriptions: changed('subscriptions', this.subscriptions),
      orders: changed('orders', this.orders),
      refunds: changed('refunds', this.refunds),
      links: this.links,
      ledger: this.ledger,
      effects,
      unreadable,
    }
  }
}

/** A delivery's events as the mutation takes them, and what the HTTP action reads before it calls the mutation the first time. */
export interface DeliveredEvents {
  events: DeliveredEvent[]
  unreadable: UnreadableEvent[]
  /** The objects of unreadable events to read by id, in their place (rule 18). */
  unreadableReads: Refetch[]
  /** The orders whose event is no news of a payment (`history`): a read of one stands in as history too. */
  historic: string[]
}

/** The product an event names, for an object the mutation may not need to read: one of the catalog's free product (rule 8). */
function productOf(event: Extract<ProviderEvent, { type: 'subscription.updated' | 'order.paid' }>): string | null {
  return event.type === 'subscription.updated' ? event.subscription.productId : event.order.productId
}

/** A verified event with no state the mutation can apply as it is: the object it names, to read. */
function namedOf(provider: BillingProviderName, event: Exclude<ProviderEvent, { type: 'ignored' | 'unreadable' | 'customer.deleted' | 'checkout.expired' | 'checkout.completed' }>): DeliveredEvent {
  if (!event.refetch) throw new TypeError(`The ${event.providerType} carries no version and names nothing to read.`)
  const product = event.type === 'subscription.updated' || event.type === 'order.paid' ? productOf(event) : null
  return { type: 'refetch', provider, ...event.refetch, ...(product ? { productId: product } : {}) }
}

/** One verified event as the mutation takes it: the adapter's version and the entity its object claims, or what to read where it has no version. */
function deliveredOf(provider: BillingProviderName, event: Exclude<ProviderEvent, { type: 'ignored' | 'unreadable' }>): DeliveredEvent {
  if (event.type === 'customer.deleted') return { type: event.type, provider, customerId: event.customerId }
  if (event.type === 'checkout.expired') return { type: event.type, provider, checkoutId: event.checkoutId, ...(event.amount === undefined ? {} : { amount: event.amount }) }
  if (event.type === 'checkout.completed') return { type: event.type, provider, checkoutId: event.checkoutId, orderId: event.orderId, subscriptionId: event.subscriptionId }
  if (event.version === null) return namedOf(provider, event)
  const stated = { provider, version: event.version, source: 'delivery' as const }
  if (event.type === 'subscription.updated') return { type: event.type, subscription: event.subscription, entityId: event.subscription.entityId, ...stated }
  if (event.type === 'order.paid') {
    return {
      type: event.type,
      order: event.order,
      entityId: event.order.entityId,
      ...stated,
      ...(event.history ? { history: true } : {}),
      ...(event.subscription ? { subscription: { subscription: event.subscription, entityId: event.subscription.entityId, ...stated } } : {}),
    }
  }
  return { type: event.type, refund: event.refund, ...stated }
}

/**
 * The HTTP action's part before the mutation: each verified event as the
 * mutation takes it. An `ignored` event that names an object is a read of
 * it; an `unreadable` one is kept for the delivery log, and its object read
 * by id where the event names it.
 */
export function deliveredEvents(delivery: VerifiedDelivery): DeliveredEvents {
  const out: DeliveredEvents = { events: [], unreadable: [], unreadableReads: [], historic: [] }
  for (const event of delivery.events) sortEvent(out, delivery.provider, event)
  return out
}

/** Put one verified event where `deliveredEvents` keeps it. */
function sortEvent(out: DeliveredEvents, provider: BillingProviderName, event: VerifiedDelivery['events'][number]): void {
  if (event.type === 'unreadable') {
    out.unreadable.push({ providerType: event.providerType, objectId: event.objectId })
    if (event.refetch) out.unreadableReads.push(event.refetch)
    return
  }
  if (event.type === 'ignored') {
    if (event.refetch) out.events.push({ type: 'refetch', provider, ...event.refetch })
    return
  }
  if (event.type === 'order.paid' && event.history) out.historic.push(event.refetch?.kind === 'order' ? event.refetch.id : event.order.id)
  out.events.push(deliveredOf(provider, event))
}

/** What `readOf` reads with. */
export interface ReadOptions {
  /** When the read started: the version of an object that carries no time of its own (rule 4). */
  startedAt: number
  /** The read stands in for an event that is no news of a payment. */
  history?: boolean
}

/** The provider's answer to one refetch, as the mutation takes a read. */
export async function readOf(provider: Pick<BillingProvider, 'name' | 'getSubscription' | 'getOrder' | 'getRefund'>, asked: Refetch, { startedAt, history }: ReadOptions): Promise<ApplicableEvent> {
  const read = { provider: provider.name, source: 'read' as const }
  if (asked.kind === 'subscription') {
    const subscription = await provider.getSubscription(asked.id)
    return { type: 'subscription.updated', subscription, entityId: subscription.entityId, version: subscription.updatedAt ?? startedAt, ...read }
  }
  if (asked.kind === 'refund') {
    const refund = await provider.getRefund(asked.id)
    return { type: refund.kind === 'dispute' ? 'order.disputed' : 'order.refunded', refund, version: refund.updatedAt ?? startedAt, ...read }
  }
  const order = await provider.getOrder(asked.id)
  return { type: 'order.paid', order, entityId: order.entityId, version: order.updatedAt ?? startedAt, ...read, ...(history ? { history } : {}) }
}

/** What a resync read from the provider, as the mutation takes reads: subscriptions as they are, orders as history (rule 16). */
export function resyncReads(provider: BillingProviderName, read: { subscriptions?: ProviderSubscription[], orders?: ProviderOrder[] }, startedAt: number): ApplicableEvent[] {
  const stated = { provider, source: 'read' as const }
  return [
    ...(read.subscriptions ?? []).map(subscription => ({ type: 'subscription.updated' as const, subscription, entityId: subscription.entityId, version: subscription.updatedAt ?? startedAt, ...stated })),
    ...(read.orders ?? []).map(order => ({ type: 'order.paid' as const, order, entityId: order.entityId, version: order.updatedAt ?? startedAt, history: true as const, ...stated })),
  ]
}
