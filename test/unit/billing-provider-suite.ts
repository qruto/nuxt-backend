import { beforeEach, describe, expect, it } from 'vitest'
import { applyOrder, applyRefund, applySubscription, entityOf, heldRefund, keepsPlan } from '../../src/convex/billing/pipeline/apply'
import type { ApplicableEvent, Applied, ApplyDeliveryArgs, ApplyDeliveryResult, Effect, IncomingRefund, LedgerMove, OrderRow, Refetch, RefundRow, SubscriptionRow } from '../../src/convex/billing/pipeline/apply'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { BillingProvider, BillingProviderOptions, ProviderProduct } from '../../src/convex/billing/providers/provider'
import type { BillingDelivery, BillingEntity, BillingEvent, Order, Refund, Subscription } from '../../src/convex/billing/providers/records'
import { ProviderAnswerError, ProviderHttpError, ProviderUnsupportedError } from '../../src/convex/billing/providers/types'
import type { BillingProviderName } from '../../src/convex/billing/providers/types'

// The conformance suite every billing adapter passes: one list of cases,
// run once per provider (billing-provider-<name>.test.ts) against the
// adapter built over a recording `fetch` and that provider's fixtures. A
// case that a provider's API cannot meet is not skipped: it asserts the
// refusal (`ProviderUnsupportedError`, and the capability that says so).
//
// Fixtures are the provider's own payloads: recorded from its sandbox and
// scrubbed (test/fixtures/billing/<name>/*.json), then varied by the
// builders a provider brings. They are signed here, with a made-up secret,
// by the provider's scheme; the scheme itself is held to `vectors`, signed
// outside this code.
//
// The interleavings run each delivery through the adapter and then through
// pipeline/apply.ts, in `memoryPipeline`: the one mutation's contract
// (`ApplyDeliveryArgs` in, `ApplyDeliveryResult` out) on records kept in
// memory, and the HTTP action's part around it, which reads from the
// provider what the mutation asks for and calls again.

/** One request the adapter sent, as the recording `fetch` kept it. */
export interface SentRequest {
  url: URL
  method: string
  headers: Record<string, string>
  body: string | undefined
}

/** A delivery as the provider would send it: the raw body and its headers. */
export interface SignedDelivery {
  body: string
  headers: Headers
}

/** What signing takes: the secret, the delivery's id and when it was sent. */
export interface SigningOptions {
  secret: string
  id: string
  at: number
}

/** A delivery's id and time, for a body that carries them (Stripe, Creem). */
export interface DeliveryStamp {
  id: string
  at: number
}

/** One provider event and what the adapter must read it as. */
export interface EventCase {
  /** The provider's event name, which names the case. */
  name: string
  /** Whether the body is one the sandbox delivered, or one built from the provider's schema because the sandbox holds none. */
  recorded: boolean
  /** The event's body as the provider sends it. */
  body: (delivery: DeliveryStamp) => string
  /** The neutral events it reads as, compared with `toMatchObject`. */
  expect: Array<Record<string, unknown>>
}

/** What the provider's API holds while a case runs: the fake answers from it. */
export interface World {
  subscription: Subscription
  order: Order
  refund: Refund
  /** Whether the provider already has a customer of the entity. */
  customerExists: boolean
  /** How many pages each list has, one item a page. */
  pages: number
  invoiceReady: boolean
  products: ProviderProduct[]
  discounts: Array<{ id: string, code: string | null, key: string | null }>
  /** The webhook endpoints the provider holds. */
  endpoints: Array<{ id: string, url: string, events: string[] }>
  /** The secret a rotation answers. */
  rotatedSecret: string
  /** Answer every URL (a checkout's, a portal's, an invoice's) with this one instead of the fake's own. */
  url?: string
  /** Answer the subscription in this status of the provider's instead of the state's own. */
  providerStatus?: string
}

/** What a provider brings to the suite. */
export interface ProviderFixtures {
  /** A signing secret in the provider's format, made up per run (test/helpers/secrets.ts): never a literal. */
  secret: () => string
  /** A secret whose key is under 16 bytes however the adapter reads it. */
  shortSecret: () => string
  /** Sign a body as the provider does. */
  sign: (body: string, options: SigningOptions) => Promise<SignedDelivery> | SignedDelivery
  /** Deliveries signed outside this code (Node's own HMAC, held once to the provider's SDK), each with the made-up secret that signed it: what holds the adapter and `sign` to the real scheme. */
  vectors: Array<{ name: string, secret: () => string, body: string, headers: Record<string, string>, at: number }>
  /** Headers that name a delivery id and that the signature does not cover. */
  unsignedIdHeaders: Record<string, string>
  /** How the provider's deliveries are ordered. */
  ordering: BillingDelivery['ordering']
  /** The provider's webhook body for a subscription in this state. */
  subscriptionEvent: (state: Subscription, delivery: DeliveryStamp) => string
  /** The same, in one of the provider's own statuses. */
  statusEvent: (status: string, delivery: DeliveryStamp) => string
  /** A subscription's body that names an entity only under keys the adapter must not read. */
  entityDecoy: (delivery: DeliveryStamp) => string
  /** The provider's webhook body for a paid order: the payment's own event. */
  orderEvent: (order: Order, delivery: DeliveryStamp) => string
  /** The provider's "order updated" for a paid order, which is no news of its payment; `null` where the provider sends none. */
  orderUpdatedEvent: ((order: Order, delivery: DeliveryStamp) => string) | null
  /** The provider's webhook body for a refund or a dispute in this state. */
  refundEvent: (refund: Refund, delivery: DeliveryStamp) => string
  /** The provider's webhook body for a deleted customer, where it sends one. */
  customerDeletedEvent: ((customerId: string, delivery: DeliveryStamp) => string) | null
  /** A verified body of an event the adapter does not know, with the provider's name for it. */
  unknownEvent: (delivery: DeliveryStamp) => { body: string, providerType: string }
  /** The header a create carries its idempotency key in, `null` where the provider takes none. */
  idempotencyHeader: string | null
  /** The provider's names of the events the adapter's endpoint subscribes to. */
  subscribed: readonly string[]
  /** Each subscribed event with what it reads as; one with no case here fails "reads every subscribed event". */
  events: EventCase[]
  /** Every status the provider's subscription can have, with the package's word for it. */
  statuses: Record<string, Subscription['status']>
  /** The API's answer to a request: a JSON body, or a `Response` for a refusal. */
  api: (request: SentRequest, world: World) => unknown
}

/** Builds the adapter under test over the suite's `fetch`. */
export type MakeAdapter = (options: BillingProviderOptions) => BillingProvider

const DAY = 86_400_000
/** When the suite's deliveries are sent. */
const NOW = Date.UTC(2026, 11, 1, 12)
/** The start of the period the suite's subscription is in. */
const P1 = Date.UTC(2026, 10, 20)
const P2 = P1 + 30 * DAY

const entity: BillingEntity = { id: 'entity_1', kind: 'user', email: 'delivered+suite@resend.dev' }

/** A subscription of the suite, active in its first period. */
export const subscriptionState = (over: Partial<Subscription> = {}): Subscription => ({
  id: 'sub_1',
  customerId: 'cus_1',
  entityId: entity.id,
  productId: 'prod_a',
  status: 'active',
  cancelAtPeriodEnd: false,
  currentPeriodStart: P1,
  currentPeriodEnd: P2,
  trialEnd: null,
  endedAt: null,
  amount: 1200,
  currency: 'eur',
  pendingChange: null,
  resumesAt: null,
  updatedAt: P1,
  ...over,
})

const ended = (updatedAt: number, over: Partial<Subscription> = {}): Subscription => subscriptionState({ status: 'ended', endedAt: updatedAt, currentPeriodEnd: null, updatedAt, ...over })

/** The order that paid for the suite's subscription's first period. */
export const orderState = (over: Partial<Order> = {}): Order => ({
  id: 'ord_1',
  customerId: 'cus_1',
  entityId: entity.id,
  productId: 'prod_a',
  subscriptionId: 'sub_1',
  checkoutId: null,
  reason: 'subscription_cycle',
  amount: 1200,
  taxAmount: 200,
  currency: 'eur',
  periodStart: P1,
  periodEnd: P2,
  paidAt: P1 + 1000,
  metadata: {},
  updatedAt: P1 + 2000,
  ...over,
})

/** A refund of that order, in full. */
export const refundState = (over: Partial<Refund> = {}): Refund => ({ id: 'ref_1', kind: 'refund', orderId: 'ord_1', status: 'succeeded', amount: 1200, currency: 'eur', reason: 'customer_request', createdAt: P1 + DAY, updatedAt: P1 + DAY, ...over })

/** What the billing tables hold, kept in memory. */
interface Records {
  subscriptions: Map<string, SubscriptionRow>
  orders: Map<string, OrderRow>
  refunds: Map<string, RefundRow>
  /** `billingCustomers`: the entity of each of the provider's customers. */
  customers: Map<string, string>
  /** `webhookDeliveries`: the delivery ids claimed. */
  claimed: Set<string>
  /** `billingEffects`, by effect id. */
  outbox: Map<string, Effect>
  ledger: LedgerMove[]
}

const emptyRecords = (): Records => ({ subscriptions: new Map(), orders: new Map(), refunds: new Map(), customers: new Map(), claimed: new Set(), outbox: new Map(), ledger: [] })

/** Put `from`'s content into `into`, whose maps the tests hold. */
function commit(into: Records, from: Records): void {
  for (const table of ['subscriptions', 'orders', 'refunds', 'customers', 'outbox'] as const) {
    const [target, source] = [into[table] as Map<string, unknown>, from[table] as Map<string, unknown>]
    target.clear()
    for (const [key, row] of source) target.set(key, row)
  }
  for (const id of from.claimed) into.claimed.add(id)
  into.ledger.splice(0, into.ledger.length, ...from.ledger)
}

const draftOf = (records: Records): Records => {
  const draft = emptyRecords()
  commit(draft, records)
  return draft
}

const keyOf = (event: ApplicableEvent): string => event.type === 'subscription.updated' ? `subscription:${event.subscription.id}` : event.type === 'order.paid' ? `order:${event.order.id}` : `refund:${event.refund.id}`

/**
 * The one mutation (`ApplyDeliveryArgs` → `ApplyDeliveryResult`) on
 * `records`, which it writes as it goes: the caller hands it a draft and
 * keeps it only when nothing asked for a refetch.
 */
function applyDelivery(records: Records, args: ApplyDeliveryArgs, free: ReadonlySet<string>): ApplyDeliveryResult {
  if (records.claimed.has(args.deliveryId)) return { duplicate: true, outcomes: [], effects: 0, refetch: [] }
  type Outcome = ApplyDeliveryResult['outcomes'][number]
  const refetch: Refetch[] = []
  const held = records.outbox.size
  /** The subscriptions the provider was asked for in this call. */
  const asked = new Set((args.reads ?? []).flatMap(event => event.type === 'subscription.updated' ? [event.subscription.id] : []))
  /** What each read came to: it stands in for the delivery's own state of the same object. */
  const stood = new Map<string, Outcome>()

  function settle<Row extends { providerUpdatedAt: number }>(rows: Map<string, Row>, id: string, applied: Applied<Row>): Outcome {
    if (applied.refetch && !refetch.some(asked => asked.kind === applied.refetch?.kind && asked.id === applied.refetch.id)) refetch.push(applied.refetch)
    const row = rows.get(id)
    if (applied.write?.kind === 'row') rows.set(id, applied.write.row)
    else if (applied.write && row) rows.set(id, { ...row, providerUpdatedAt: applied.write.providerUpdatedAt })
    records.ledger.push(...applied.ledger)
    for (const effect of applied.effects) if (!records.outbox.has(effect.id)) records.outbox.set(effect.id, effect)
    return applied.outcome
  }
  /** S15: the entity of a customer's object, linked on first sight. */
  const owner = (customerId: string, claim: string | null): string | null => {
    const entityId = entityOf(records.customers.get(customerId) ?? null, claim)
    if (entityId) records.customers.set(customerId, entityId)
    return entityId
  }
  const refunded = (incoming: IncomingRefund): Outcome => {
    const stored = records.refunds.get(incoming.refund.id) ?? null
    const orderId = incoming.refund.orderId ?? stored?.orderId
    const order = orderId ? records.orders.get(orderId) ?? null : null
    const applied = applyRefund(order, stored, incoming)
    if (order && applied.order) records.orders.set(order.orderId, { ...order, ...applied.order })
    return settle(records.refunds, incoming.refund.id, applied)
  }
  const subscribed = (event: Extract<ApplicableEvent, { type: 'subscription.updated' }> | NonNullable<Extract<ApplicableEvent, { type: 'order.paid' }>['subscription']>): Outcome => {
    const { subscription } = event
    const entityId = owner(subscription.customerId, event.entityId)
    if (!entityId) return 'refused'
    return settle(records.subscriptions, subscription.id, applySubscription(records.subscriptions.get(subscription.id) ?? null, { ...event, entityId, free: free.has(subscription.productId) }))
  }
  const paid = (event: Extract<ApplicableEvent, { type: 'order.paid' }>): Outcome => {
    const { order } = event
    if (event.subscription && !stood.has(`subscription:${event.subscription.subscription.id}`)) subscribed(event.subscription)
    const entityId = owner(order.customerId, event.entityId)
    if (!entityId) return 'refused'
    const known = records.orders.has(order.id)
    const subscription = order.subscriptionId ? records.subscriptions.get(order.subscriptionId) ?? null : null
    const outcome = settle(records.orders, order.id, applyOrder(records.orders.get(order.id) ?? null, { ...event, entityId, free: order.productId !== null && free.has(order.productId) }, subscription, order.subscriptionId !== null && asked.has(order.subscriptionId)))
    // The refunds kept for an order that had not landed count now.
    if (!known && records.orders.has(order.id)) for (const kept of [...records.refunds.values()]) if (kept.orderId === order.id && kept.entityId === null) refunded(heldRefund(kept))
    return outcome
  }
  const one = (event: ApplicableEvent): Outcome => event.type === 'subscription.updated' ? subscribed(event) : event.type === 'order.paid' ? paid(event) : refunded(event)

  for (const event of args.reads ?? []) stood.set(keyOf(event), one(event))
  const outcomes = args.events.map((event): Outcome => {
    if (event.type === 'customer.deleted' || event.type === 'checkout.expired') return 'unchanged'
    return stood.get(keyOf(event)) ?? one(event)
  })
  if (refetch.length === 0) records.claimed.add(args.deliveryId)
  return { duplicate: false, outcomes, effects: records.outbox.size - held, refetch }
}

/** What `memoryPipeline` is built with. */
export interface PipelineOptions {
  provider: BillingProviderName
  /** The provider's ids of the catalog's free products. */
  free?: ReadonlySet<string>
  /** The provider's API, as far as a refetch reads it. */
  read: Pick<BillingProvider, 'getSubscription' | 'getOrder' | 'getRefund'>
  /** When a read starts: the version of an object that carries no time of its own. */
  now: () => number
}

/**
 * The billing pipeline on records kept in memory: the mutation above, and
 * around it what the HTTP action does, which is to read from the provider
 * whatever the mutation asks for and call it again with the reads.
 */
export function memoryPipeline({ provider, free = new Set(), read, now }: PipelineOptions) {
  const records = emptyRecords()
  const refetched: Refetch[] = []
  let calls = 0

  /** The provider's answer to one refetch, as the mutation takes a read. */
  async function readOf(asked: Refetch, args: ApplyDeliveryArgs): Promise<ApplicableEvent> {
    const startedAt = now()
    if (asked.kind === 'subscription') {
      const subscription = await read.getSubscription(asked.id)
      return { type: 'subscription.updated', subscription, entityId: subscription.entityId, provider, version: subscription.updatedAt ?? startedAt, source: 'read' }
    }
    if (asked.kind === 'refund') {
      const refund = await read.getRefund(asked.id)
      return { type: refund.kind === 'dispute' ? 'order.disputed' : 'order.refunded', refund, provider, version: refund.updatedAt ?? startedAt, source: 'read' }
    }
    const order = await read.getOrder(asked.id)
    // A read is no more news than the event it stands in for.
    const history = args.events.some(event => event.type === 'order.paid' && event.order.id === asked.id && event.history)
    return { type: 'order.paid', order, entityId: order.entityId, provider, version: order.updatedAt ?? startedAt, source: 'read', ...(history ? { history } : {}) }
  }

  /** Call the mutation, read what it asks for, and call again, until it wrote. */
  async function run(args: ApplyDeliveryArgs): Promise<ApplyDeliveryResult> {
    const reads: ApplicableEvent[] = [...args.reads ?? []]
    for (let pass = 0; pass < 3; pass++) {
      const draft = draftOf(records)
      const result = applyDelivery(draft, { ...args, reads }, free)
      if (result.refetch.length === 0) {
        commit(records, draft)
        return result
      }
      refetched.push(...result.refetch)
      for (const asked of result.refetch) reads.push(await readOf(asked, args))
    }
    throw new Error(`The delivery ${args.deliveryId} still asks for a read after two rounds of them.`)
  }

  /** A verified event as the mutation takes it: the adapter's version, and the entity the object claims. */
  function applicable(event: BillingEvent): ApplyDeliveryArgs['events'] {
    if (event.type === 'ignored') return []
    // Nothing of it can be applied: the delivery fails, and stays unclaimed for the provider's retry.
    if (event.type === 'unreadable') throw new Error(`The ${event.providerType} of ${event.objectId ?? 'an object with no id'} could not be read.`)
    if (event.type === 'customer.deleted' || event.type === 'checkout.expired') return [{ ...event, provider }]
    if (event.version === null) throw new Error('An event with no version is read from the provider before it is applied: that step arrives with the Stripe adapter.')
    const stated = { provider, version: event.version, source: 'delivery' as const }
    if (event.type === 'subscription.updated') return [{ type: event.type, subscription: event.subscription, entityId: event.subscription.entityId, ...stated }]
    if (event.type === 'order.paid') {
      return [{
        type: event.type,
        order: event.order,
        entityId: event.order.entityId,
        ...stated,
        ...(event.history ? { history: true } : {}),
        ...(event.subscription ? { subscription: { subscription: event.subscription, entityId: event.subscription.entityId, ...stated } } : {}),
      }]
    }
    return [{ type: event.type, refund: event.refund, ...stated }]
  }

  return {
    ...records,
    /** What was read from the provider, in order. */
    refetched,
    effects: (): string[] => [...records.outbox.values()].map(effect => effect.kind),
    effectIds: (): string[] => [...records.outbox.keys()],
    /** The plan grant each subscription holds: the last one granted, until it lapses. */
    planGrants(): Map<string, Extract<LedgerMove, { kind: 'order.grant' }>> {
      const grants = new Map<string, Extract<LedgerMove, { kind: 'order.grant' }>>()
      for (const move of records.ledger) {
        if (move.kind === 'order.grant' && move.subscriptionId) grants.set(move.subscriptionId, move)
        if (move.kind === 'plan.lapse') grants.delete(move.subscriptionId)
      }
      return grants
    },
    /** Apply a verified delivery: what each of its events came to. */
    deliver(delivery: BillingDelivery | null): Promise<ApplyDeliveryResult> {
      if (!delivery) throw new Error('The delivery did not verify.')
      return run({ service: 'billing', provider, deliveryId: delivery.deliveryId, receivedAt: delivery.sentAt, events: delivery.events.flatMap(applicable) })
    },
    /** Apply what a resync read from the provider: subscriptions as they are, orders as history. */
    resync(read: { subscriptions?: Subscription[], orders?: Order[] }): Promise<ApplyDeliveryResult> {
      const startedAt = now()
      const reads: ApplicableEvent[] = [
        ...(read.subscriptions ?? []).map(subscription => ({ type: 'subscription.updated' as const, subscription, entityId: subscription.entityId, provider, version: subscription.updatedAt ?? startedAt, source: 'read' as const })),
        ...(read.orders ?? []).map(order => ({ type: 'order.paid' as const, order, entityId: order.entityId, provider, version: order.updatedAt ?? startedAt, source: 'read' as const, history: true })),
      ]
      return run({ service: 'billing', provider, deliveryId: `resync:${++calls}`, receivedAt: startedAt, events: [], reads })
    },
  }
}

/** What a delivery came to, as the cases read it. */
const outcomesOf = (result: ApplyDeliveryResult): string[] => result.duplicate ? ['duplicate'] : result.outcomes

/** Run the conformance suite for one provider. */
export function describeProvider(name: BillingProviderName, makeAdapter: MakeAdapter, fixtures: ProviderFixtures): void {
  describe(`the ${name} adapter`, () => {
    const sent: SentRequest[] = []
    let world: World
    /** What the provider answers in place of the fake: a refusal (or any body, as text), headers with a body that never arrives, or nothing at all. */
    let fail: { status: number, body?: unknown, text?: string } | 'timeout' | 'stall' | null = null
    const recording = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const request: SentRequest = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
      sent.push(request)
      if (fail === 'timeout') return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      if (fail === 'stall') return new Response(new ReadableStream({ start() {} }), { status: 200 })
      if (fail) return new Response(fail.text ?? JSON.stringify(fail.body ?? {}), { status: fail.status })
      const answer = fixtures.api(request, world)
      return answer instanceof Response ? answer : new Response(JSON.stringify(answer ?? {}), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const adapter = makeAdapter({ apiKey: 'key-of-the-suite', environment: 'sandbox', fetch: recording })
    const capabilities = adapter.capabilities
    const secret = fixtures.secret()
    let count = 0

    beforeEach(() => {
      sent.length = 0
      fail = null
      world = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [], discounts: [], endpoints: [], rotatedSecret: fixtures.secret() }
    })

    /** Sign a body as the provider does and hand it to the adapter. */
    async function deliver(body: (delivery: DeliveryStamp) => string, options: Partial<SigningOptions> & { secrets?: string[], now?: number } = {}): Promise<BillingDelivery | null> {
      const stamp = { id: options.id ?? `msg_${++count}`, at: options.at ?? NOW }
      const signed = await fixtures.sign(body(stamp), { secret: options.secret ?? secret, ...stamp })
      return adapter.verifyWebhook(signed.body, signed.headers, options.secrets ?? [options.secret ?? secret], options.now ?? stamp.at)
    }
    const read = async (body: (delivery: DeliveryStamp) => string): Promise<BillingEvent> => {
      const delivery = await deliver(body)
      if (!delivery?.events[0]) throw new Error('The delivery did not verify, or read as nothing.')
      return delivery.events[0]
    }
    const subscriptionOf = async (state: Subscription): Promise<Subscription> => {
      const event = await read(delivery => fixtures.subscriptionEvent(state, delivery))
      if (event.type !== 'subscription.updated') throw new Error(`Read as ${event.type}.`)
      return event.subscription
    }
    /**
     * The pipeline over this adapter. `subscription`, `order` and `refund`
     * make a state what the provider holds and deliver it; the `late` ones
     * deliver a state the provider has since moved past, so a read of the
     * object answers another.
     */
    const pipeline = (free?: ReadonlySet<string>) => {
      const rows = memoryPipeline({ provider: name, free, read: adapter, now: () => NOW })
      const delivered = async (body: (delivery: DeliveryStamp) => string, id?: string): Promise<string[]> => outcomesOf(await rows.deliver(await deliver(body, { id })))
      const lateSubscription = (state: Subscription, id?: string) => delivered(delivery => fixtures.subscriptionEvent(state, delivery), id)
      const lateRefund = (refund: Refund) => delivered(delivery => fixtures.refundEvent(refund, delivery))
      return {
        ...rows,
        delivered,
        lateSubscription,
        lateRefund,
        subscription: (state: Subscription, id?: string) => {
          world.subscription = state
          return lateSubscription(state, id)
        },
        order: (order: Order) => {
          world.order = order
          return delivered(delivery => fixtures.orderEvent(order, delivery))
        },
        refund: (refund: Refund) => {
          world.refund = refund
          return lateRefund(refund)
        },
      }
    }
    const refusal = async (call: () => Promise<unknown>): Promise<ProviderHttpError> => {
      const error = await Promise.resolve().then(call).then(() => null, (thrown: unknown) => thrown)
      if (!(error instanceof ProviderHttpError)) throw new Error(`Expected a ProviderHttpError, got ${String(error)}.`)
      return error
    }
    /** An answer the adapter could not use: never retryable, and none of the answer in it. */
    const unreadable = async (call: () => Promise<unknown>, ...never: string[]): Promise<ProviderAnswerError> => {
      const error = await refusal(call)
      expect(error).toBeInstanceOf(ProviderAnswerError)
      expect(error).toMatchObject({ provider: name, code: 'unreadable_answer', retryable: false })
      for (const part of never) expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(part)
      return error as ProviderAnswerError
    }
    const unsupported = (call: () => Promise<unknown>) => expect(call()).rejects.toBeInstanceOf(ProviderUnsupportedError)
    /** A case of another provider's: listed here, run with that provider's adapter. */
    const later = (title: string, ...only: BillingProviderName[]): void => {
      if (only.includes(name)) it.todo(title)
    }

    it('names itself and carries its column of BILLING_CAPABILITIES', () => {
      expect(adapter.name).toBe(name)
      expect(adapter.environment).toBe('sandbox')
      expect(capabilities).toBe(BILLING_CAPABILITIES[name])
      expect(capabilities.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it('has the optional members its capabilities promise, and no others', () => {
      expect(adapter.usage !== undefined).toBe(capabilities.meters)
      if (!capabilities.catalog) expect(adapter.discounts).toBeUndefined()
      expect(sent).toEqual([])
    })

    it('brings a secret of its own and the package\'s word for each of the provider\'s statuses', () => {
      expect(fixtures.secret()).not.toBe(fixtures.secret())
      for (const status of Object.values(fixtures.statuses)) expect(['incomplete', 'trialing', 'active', 'past_due', 'paused', 'ended']).toContain(status)
      expect(Object.values(fixtures.statuses)).toContain('ended')
    })

    it('subscribes to each event once, and has no case for one it does not subscribe to', () => {
      expect(new Set(fixtures.subscribed).size).toBe(fixtures.subscribed.length)
      expect(fixtures.subscribed.length).toBeGreaterThan(0)
      for (const event of fixtures.events) expect(fixtures.subscribed).toContain(event.name)
    })

    describe('verifying a delivery (S6, S7)', () => {
      const body = (delivery: DeliveryStamp) => fixtures.subscriptionEvent(subscriptionState(), delivery)

      it('verifies a delivery it signed and answers its id, when it was sent, how to order it and its events', async () => {
        const delivery = await deliver(body, { id: 'msg_first' })
        expect(delivery).toMatchObject({ provider: name, deliveryId: 'msg_first', sentAt: NOW, ordering: fixtures.ordering })
        expect(delivery?.events.map(event => event.type)).toEqual(['subscription.updated'])
      })

      it('verifies what was signed outside this code (the vectors)', async () => {
        expect(fixtures.vectors.length).toBeGreaterThan(0)
        for (const vector of fixtures.vectors) {
          expect(await adapter.verifyWebhook(vector.body, new Headers(vector.headers), [vector.secret()], vector.at), vector.name).not.toBeNull()
          expect(await adapter.verifyWebhook(`${vector.body} `, new Headers(vector.headers), [vector.secret()], vector.at), vector.name).toBeNull()
        }
      })

      it('answers null for a body changed by one byte', async () => {
        const signed = await fixtures.sign(body({ id: 'msg_x', at: NOW }), { secret, id: 'msg_x', at: NOW })
        expect(await adapter.verifyWebhook(signed.body, signed.headers, [secret], NOW)).not.toBeNull()
        expect(await adapter.verifyWebhook(signed.body.replace('"', '\''), signed.headers, [secret], NOW)).toBeNull()
      })

      it('answers null under a secret it was not signed with', async () => {
        expect(await deliver(body, { secrets: [fixtures.secret()] })).toBeNull()
        expect(await deliver(body, { secrets: [] })).toBeNull()
      })

      it('answers null without any one of the signature\'s headers', async () => {
        const signed = await fixtures.sign(body({ id: 'msg_x', at: NOW }), { secret, id: 'msg_x', at: NOW })
        const names = [...signed.headers.keys()]
        expect(names.length).toBeGreaterThan(0)
        for (const dropped of names) {
          const headers = new Headers(signed.headers)
          headers.delete(dropped)
          expect(await adapter.verifyWebhook(signed.body, headers, [secret], NOW), dropped).toBeNull()
        }
      })

      it('answers null for a time more than 300 seconds old, or as far ahead', async () => {
        expect(await deliver(body, { now: NOW + 299_000 })).not.toBeNull()
        expect(await deliver(body, { now: NOW + 301_000 })).toBeNull()
        expect(await deliver(body, { now: NOW - 301_000 })).toBeNull()
      })

      it('answers null under a secret shorter than 16 bytes, even one that verifies', async () => {
        expect(await deliver(body, { secret: fixtures.shortSecret() })).toBeNull()
      })

      it('reads nothing of an unverified body: one that is not JSON answers null, never throws', async () => {
        expect(await deliver(() => 'not json at all')).toBeNull()
        expect(await adapter.verifyWebhook('{"type":', new Headers(), [secret], NOW)).toBeNull()
      })

      it('takes the delivery id from signed material only: an id header the signature does not cover changes nothing', async () => {
        const signed = await fixtures.sign(body({ id: 'msg_signed', at: NOW }), { secret, id: 'msg_signed', at: NOW })
        for (const [header, value] of Object.entries(fixtures.unsignedIdHeaders)) signed.headers.set(header, value)
        expect((await adapter.verifyWebhook(signed.body, signed.headers, [secret], NOW))?.deliveryId).toBe('msg_signed')
      })

      it('accepts the second secret of a rotation and refuses one taken off the list', async () => {
        const old = fixtures.secret()
        expect(await deliver(body, { secret: old, secrets: [secret, old] })).not.toBeNull()
        expect(await deliver(body, { secret: old, secrets: [secret] })).toBeNull()
      })

      it('sends no request while verifying', async () => {
        await deliver(body)
        await deliver(body, { secrets: [fixtures.secret()] })
        expect(sent).toEqual([])
      })

      it('reads an event it does not know as ignored, with the provider\'s name for it', async () => {
        let providerType = ''
        const delivery = await deliver((stamp) => {
          const unknown = fixtures.unknownEvent(stamp)
          providerType = unknown.providerType
          return unknown.body
        })
        expect(delivery?.events).toEqual([{ type: 'ignored', providerType }])
      })
    })

    describe('reading events', () => {
      it('reads every subscribed event (fixtures.events)', async () => {
        for (const subscribed of fixtures.subscribed) expect(fixtures.events.map(event => event.name), subscribed).toContain(subscribed)
        for (const event of fixtures.events) expect((await deliver(event.body))?.events, event.name).toMatchObject(event.expect)
      })

      it('maps every status of the provider (fixtures.statuses)', async () => {
        for (const [status, word] of Object.entries(fixtures.statuses)) {
          const event = await read(delivery => fixtures.statusEvent(status, delivery))
          expect(event, status).toMatchObject({ type: 'subscription.updated', subscription: { status: word } })
        }
      })

      it('reads a subscribed event whose object it cannot read as unreadable, with the object\'s id: never as ignored, never half', async () => {
        const event = await read(delivery => fixtures.statusEvent('a_status_of_next_year', delivery))
        expect(event).toEqual({ type: 'unreadable', objectId: 'sub_1', providerType: expect.any(String) })
        // The pipeline applies nothing of it, and does not claim the delivery.
        const rows = pipeline()
        await expect(rows.delivered(delivery => fixtures.statusEvent('a_status_of_next_year', delivery), 'msg_unread')).rejects.toThrow('could not be read')
        expect([rows.subscriptions.size, rows.claimed.size]).toEqual([0, 0])
      })

      it('keeps a subscription set to end at the period\'s end active, with cancelAtPeriodEnd', async () => {
        expect(await subscriptionOf(subscriptionState({ cancelAtPeriodEnd: true }))).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: P2, endedAt: null })
      })

      it('reports the current period\'s start on every subscription', async () => {
        expect((await subscriptionOf(subscriptionState())).currentPeriodStart).toBe(P1)
        expect((await subscriptionOf(subscriptionState({ status: 'past_due', currentPeriodStart: P2, currentPeriodEnd: P2 + 30 * DAY }))).currentPeriodStart).toBe(P2)
        expect((await subscriptionOf(ended(P1 + DAY))).currentPeriodStart).toBe(P1)
      })

      it('reads the entity a delivery claims from the customer\'s external id or the entity_id metadata key, and no other key', async () => {
        expect((await subscriptionOf(subscriptionState({ entityId: 'entity_9' }))).entityId).toBe('entity_9')
        expect(await read(fixtures.entityDecoy)).toMatchObject({ type: 'subscription.updated', subscription: { entityId: null } })
        expect(await read(delivery => fixtures.orderEvent(orderState({ entityId: 'entity_9' }), delivery))).toMatchObject({ type: 'order.paid', order: { entityId: 'entity_9' } })
      })

      it('sets each state\'s version to the provider\'s own time for it (Polar modified_at, Creem updated_at), which a retry keeps, or asks for a refetch of every object named (Stripe, Dodo)', async () => {
        const state = subscriptionState({ updatedAt: P1 + 5000 })
        const sentAt = async (at: number): Promise<BillingEvent | undefined> => (await deliver(stamp => fixtures.subscriptionEvent(state, stamp), { at }))?.events[0]
        const [first, retried] = [await sentAt(NOW), await sentAt(NOW + 3_600_000)]
        if (first?.type !== 'subscription.updated' || retried?.type !== 'subscription.updated') throw new Error('Not a subscription.')
        if (fixtures.ordering === 'refetch') {
          expect([first.version, retried.version]).toEqual([null, null])
          return expect(first.refetch).toEqual({ kind: 'subscription', id: 'sub_1' })
        }
        // Never the time the attempt was signed and sent, which is an hour apart here.
        expect([first.version, retried.version]).toEqual([P1 + 5000, P1 + 5000])
        expect(first.refetch).toBeUndefined()
      })

      it('gives every event that carries an object its version, and marks an order\'s update as history', async () => {
        for (const event of fixtures.events) {
          for (const read of (await deliver(event.body))?.events ?? []) {
            expect(read.type, event.name).not.toBe('unreadable')
            if (read.type === 'ignored' || read.type === 'unreadable' || read.type === 'customer.deleted' || read.type === 'checkout.expired') continue
            if (fixtures.ordering === 'timestamp') expect(read.version, event.name).toEqual(expect.any(Number))
            else expect(read.refetch, event.name).toBeDefined()
          }
        }
        const touched = fixtures.orderUpdatedEvent
        if (!touched) return
        expect(await read(delivery => touched(orderState(), delivery))).toMatchObject({ type: 'order.paid', history: true, order: { id: 'ord_1' } })
        expect(await read(delivery => fixtures.orderEvent(orderState(), delivery))).not.toHaveProperty('history')
      })

      it('reads a refund pending, succeeded and failed, and a dispute opened, lost and won', async () => {
        for (const status of ['pending', 'succeeded', 'failed'] as const) {
          expect(await read(delivery => fixtures.refundEvent(refundState({ status, amount: 500 }), delivery)), `a ${status} refund`).toMatchObject({ type: 'order.refunded', refund: { id: 'ref_1', kind: 'refund', orderId: 'ord_1', status, amount: 500, currency: 'eur' } })
          expect(await read(delivery => fixtures.refundEvent(refundState({ id: 'dp_1', kind: 'dispute', status }), delivery)), `a ${status} dispute`).toMatchObject({ type: 'order.disputed', refund: { id: 'dp_1', kind: 'dispute', orderId: 'ord_1', status, amount: 1200 } })
        }
      })

      it('reads customer.deleted where the provider sends it (Polar, Stripe)', async () => {
        const deleted = fixtures.customerDeletedEvent
        if (!deleted) return expect(fixtures.subscribed.filter(event => event.includes('customer') && event.includes('deleted'))).toEqual([])
        expect(await read(delivery => deleted('cus_1', delivery))).toMatchObject({ type: 'customer.deleted', customerId: 'cus_1' })
      })

      later('Dodo: a zero-amount payment for a new payment method is ignored (Dec 8)', 'dodo')
      later('Dodo: a trial is told from an uncharged first period and the trial\'s own end, never from next_billing_date alone (Dec 8, #292)', 'dodo')
      later('Creem: subscription.paid carries the whole subscription with its order (Dec 8)', 'creem')
      later('Creem: checkout.completed for a subscription is ignored; the order is subscription.paid\'s', 'creem')
      later('Stripe: customer.subscription.deleted reads as ended whatever the object\'s status says', 'stripe')
      later('Stripe: a delivery that names a subscription schedule asks for the subscription\'s refetch (#282)', 'stripe')
    })

    describe('the interleavings, through the adapter and pipeline/apply.ts', () => {
      const failed = subscriptionState({ status: 'past_due', currentPeriodStart: P2, currentPeriodEnd: P2 + 30 * DAY, updatedAt: P2 })
      const renewed = subscriptionState({ currentPeriodStart: P2, currentPeriodEnd: P2 + 30 * DAY, updatedAt: P2 })
      const secondOrder = (over: Partial<Order> = {}): Order => orderState({ id: 'ord_2', periodStart: P2, periodEnd: P2 + 30 * DAY, paidAt: P2 + 1000, updatedAt: P2 + 2000, ...over })
      const FREE = new Set(['prod_free'])
      const freeState = (updatedAt: number): Subscription => subscriptionState({ productId: 'prod_free', amount: 0, updatedAt })
      const reads = (rows: { refetched: Refetch[] }): string[] => rows.refetched.map(asked => `${asked.kind}:${asked.id}`)

      it('a subscription the records do not hold is read from the provider, never stored from the delivery\'s payload', async () => {
        const rows = pipeline()
        // The provider has since ended it: the old delivery arrives late.
        world.subscription = ended(P1 + DAY)
        expect(await rows.lateSubscription(subscriptionState())).toEqual(['applied'])
        expect(reads(rows)).toEqual(['subscription:sub_1'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'ended', providerUpdatedAt: P1 + DAY })
        expect(rows.effects()).toEqual([])
        expect(sent.length).toBeGreaterThan(0)
        expect(sent.every(request => request.method === 'GET')).toBe(true)
      })

      it('two deliveries of one failed renewal record it once (Dec 8: Dodo)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        expect(await rows.subscription(failed)).toEqual(['applied'])
        expect(await rows.subscription(failed)).toEqual(['unchanged'])
        expect(await rows.subscription({ ...failed, updatedAt: P2 + 100 })).toEqual(['unchanged'])
        expect(rows.effects().filter(kind => kind === 'subscription.past_due')).toHaveLength(1)
        expect(rows.subscriptions.get('sub_1')?.providerUpdatedAt).toBe(P2 + 100)
      })

      it('an older paid event after a newer update changes nothing of the subscription (open)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 3000 }))
        expect(await rows.order(orderState())).toEqual(['applied'])
        expect(await rows.lateSubscription(subscriptionState({ updatedAt: P1 + 2000 }))).toEqual(['stale'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ cancelAtPeriodEnd: true, providerUpdatedAt: P1 + 3000 })
      })

      it('a stale snapshot never brings a failed renewal back to active (open)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(failed)
        expect(await rows.lateSubscription(subscriptionState({ updatedAt: P2 - 1000 }))).toEqual(['stale'])
        expect(rows.subscriptions.get('sub_1')?.status).toBe('past_due')
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.past_due'])
      })

      it('another state at the row\'s own version cannot be ordered: it is not applied, and the subscription is read', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        // What the provider holds now; the delivery below is at the stored version, with another state.
        world.subscription = subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 1000 })
        expect(await rows.lateSubscription(subscriptionState({ status: 'past_due' }))).toEqual(['applied'])
        expect(reads(rows)).toEqual(['subscription:sub_1', 'subscription:sub_1'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, providerUpdatedAt: P1 + 1000 })
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.canceled'])
      })

      it('two deliveries at once write one activity entry (open)', async () => {
        const rows = pipeline()
        expect(await rows.subscription(subscriptionState(), 'msg_same')).toEqual(['applied'])
        expect(await rows.subscription(subscriptionState(), 'msg_same')).toEqual(['duplicate'])
        expect(await rows.subscription(subscriptionState(), 'msg_other')).toEqual(['unchanged'])
        expect(rows.effects()).toEqual(['subscription.created'])
      })

      later('a subscription never recorded is stored from its first paid event (Dec 8: Creem)', 'creem')

      it('an order paid before its subscription was seen has the subscription read first, and grants under its period', async () => {
        const rows = pipeline()
        expect(await rows.order(orderState())).toEqual(['applied'])
        expect(reads(rows)).toEqual(['subscription:sub_1'])
        expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_1', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P1, periodEnd: P2 }])
        expect(await rows.subscription(subscriptionState())).toEqual(['unchanged'])
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
      })

      it('a refund before its order waits, and counts when the order lands', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        expect(await rows.refund(refundState({ amount: 500 }))).toEqual(['applied'])
        expect(rows.refunds.get('ref_1')).toMatchObject({ entityId: null, counted: 0 })
        expect(rows.effects()).toEqual(['subscription.created'])
        await rows.order(orderState())
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'partially_refunded', refundedAmount: 500 })
        expect(rows.refunds.get('ref_1')).toMatchObject({ entityId: 'entity_1', counted: 500 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.refunded'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke'])
      })

      it('a refund that fails after it succeeded gives the credits back once (open)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.refund(refundState())
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'refunded', refundedAmount: 1200 })
        await rows.refund(refundState({ status: 'failed', updatedAt: P1 + 2 * DAY }))
        expect(await rows.refund(refundState({ status: 'failed', updatedAt: P1 + 3 * DAY }))).toEqual(['final'])
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'paid', refundedAmount: 0 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.refunded', 'order.refund_failed'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke', 'order.restore'])
      })

      it('a refund\'s other state at its row\'s own version is read from the provider, not applied', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.refund(refundState({ status: 'pending' }))
        world.refund = refundState({ updatedAt: P1 + DAY + 1000 })
        expect(await rows.lateRefund(refundState({ status: 'failed' }))).toEqual(['applied'])
        expect(reads(rows).at(-1)).toBe('refund:ref_1')
        expect(rows.refunds.get('ref_1')).toMatchObject({ status: 'succeeded', counted: 1200, providerUpdatedAt: P1 + DAY + 1000 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.refunded'])
      })

      it('a dispute counts from the day it opens; lost, it owes dispute_lost once and moves nothing more', async () => {
        const rows = pipeline()
        const dispute = (over: Partial<Refund>): Refund => refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent', ...over })
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.refund(dispute({}))
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
        expect(await rows.refund(dispute({ status: 'succeeded', updatedAt: P1 + 2 * DAY }))).toEqual(['applied'])
        expect(await rows.refund(dispute({ status: 'succeeded', updatedAt: P1 + 3 * DAY }))).toEqual(['unchanged'])
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.disputed', 'order.dispute_lost'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke'])
      })

      it('a dispute that is won gives back what it took', async () => {
        const rows = pipeline()
        const dispute = (over: Partial<Refund>): Refund => refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent', ...over })
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.refund(dispute({}))
        await rows.refund(dispute({ status: 'failed', updatedAt: P1 + 2 * DAY }))
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'paid', refundedAmount: 0 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.disputed', 'order.dispute_won'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke', 'order.restore'])
      })

      it('a plan\'s grant is keyed by (subscriptionId, the subscription\'s current period start), never by a date of the order\'s own lines', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(subscriptionState({ productId: 'prod_b', amount: 12_000, updatedAt: P1 + DAY }))
        expect(rows.ledger).toHaveLength(1)
        // The change's charge: its lines start on the day of the change, a day into the period.
        await rows.order(orderState({ id: 'ord_2', productId: 'prod_b', reason: 'subscription_update', amount: 10_800, periodStart: P1 + DAY, periodEnd: P2, paidAt: P1 + DAY, updatedAt: P1 + DAY }))
        expect(rows.orders.get('ord_2')?.periodStart).toBe(P1 + DAY)
        expect(rows.ledger).toEqual([
          { kind: 'order.grant', orderId: 'ord_1', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P1, periodEnd: P2 },
          { kind: 'order.grant', orderId: 'ord_2', productId: 'prod_b', subscriptionId: 'sub_1', periodStart: P1, periodEnd: P2 },
        ])
        // The same key: the new plan's credits in full replace the period's grant, and the old plan's remainder lapses.
        expect(rows.planGrants().get('sub_1')).toMatchObject({ orderId: 'ord_2', productId: 'prod_b' })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.plan_changed', 'order.paid'])
      })

      it('a period\'s grant shows the subscription\'s period end, and is made once however often its order arrives', async () => {
        const rows = pipeline()
        const yearly = orderState({ periodEnd: P1 + 365 * DAY })
        await rows.subscription(subscriptionState({ currentPeriodEnd: P1 + 365 * DAY }))
        await rows.order(yearly)
        expect(await rows.order(yearly)).toEqual(['unchanged'])
        expect(await rows.order({ ...yearly, updatedAt: P1 + 9000 })).toEqual(['unchanged'])
        expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_1', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P1, periodEnd: P1 + 365 * DAY }])
      })

      it('the next period\'s paid order replaces the last period\'s grant: no gap between them, and no sum', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(renewed)
        // Renewed and not charged yet: the last period's credits stay.
        expect(rows.planGrants().get('sub_1')).toMatchObject({ orderId: 'ord_1', periodStart: P1 })
        await rows.order(secondOrder())
        expect(rows.planGrants().get('sub_1')).toEqual({ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P2, periodEnd: P2 + 30 * DAY })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.renewed', 'order.paid'])
      })

      it('a renewal\'s order that arrives before the subscription\'s own event has the subscription read, and grants under the new period', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        world.subscription = renewed
        expect(await rows.order(secondOrder())).toEqual(['applied'])
        expect(reads(rows)).toEqual(['subscription:sub_1', 'subscription:sub_1'])
        expect(rows.ledger.at(-1)).toEqual({ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P2, periodEnd: P2 + 30 * DAY })
        expect(await rows.subscription(renewed)).toEqual(['unchanged'])
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.renewed', 'order.paid'])
      })

      it('a renewal that fails grants nothing and keeps the plan; its recovery grants when the charge is paid', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(failed)
        expect(rows.ledger).toHaveLength(1)
        expect(keepsPlan(rows.subscriptions.get('sub_1')!, P2 + DAY)).toBe(true)
        await rows.subscription({ ...failed, status: 'active', updatedAt: P2 + 2 * DAY })
        expect(rows.ledger).toHaveLength(1)
        await rows.order(secondOrder({ paidAt: P2 + 2 * DAY, updatedAt: P2 + 2 * DAY }))
        expect(rows.ledger.at(-1)).toEqual({ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P2, periodEnd: P2 + 30 * DAY })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.past_due', 'subscription.recovered', 'order.paid'])
      })

      it('a renewal that fails and then ends grants nothing, and the plan and its credits go when the subscription does', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(failed)
        await rows.subscription(ended(P2 + 7 * DAY, { currentPeriodStart: P2 }))
        expect(rows.ledger).toEqual([expect.objectContaining({ kind: 'order.grant', orderId: 'ord_1' }), { kind: 'plan.lapse', subscriptionId: 'sub_1', version: P2 + 7 * DAY }])
        expect(rows.planGrants().size).toBe(0)
        expect(keepsPlan(rows.subscriptions.get('sub_1')!, P2 + 8 * DAY)).toBe(false)
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.past_due', 'subscription.ended'])
      })

      it('a trial whose first charge fails and then goes through is activated: trialing, past_due, active', async () => {
        const rows = pipeline()
        const trialEnd = P1 + 7 * DAY
        await rows.subscription(subscriptionState({ status: 'trialing', trialEnd }))
        await rows.subscription(subscriptionState({ status: 'past_due', trialEnd, updatedAt: trialEnd }))
        await rows.subscription(subscriptionState({ status: 'active', trialEnd, updatedAt: trialEnd + DAY }))
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.past_due', 'subscription.recovered', 'subscription.activated'])
        // A later failure and recovery is one more of each, and no second activation.
        await rows.subscription(subscriptionState({ status: 'past_due', trialEnd, updatedAt: trialEnd + 2 * DAY }))
        await rows.subscription(subscriptionState({ status: 'active', trialEnd, updatedAt: trialEnd + 3 * DAY }))
        expect(rows.effects().slice(4)).toEqual(['subscription.past_due', 'subscription.recovered'])
        expect(new Set(rows.effectIds()).size).toBe(6)
      })

      it('a pending change scheduled again, for another product or another day, owes change_scheduled again', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(subscriptionState({ pendingChange: { productId: 'prod_b', appliesAt: P2 }, updatedAt: P1 + 1000 }))
        await rows.subscription(subscriptionState({ pendingChange: { productId: 'prod_c', appliesAt: P2 }, updatedAt: P1 + 2000 }))
        await rows.subscription(subscriptionState({ pendingChange: { productId: 'prod_c', appliesAt: P2 }, cancelAtPeriodEnd: true, updatedAt: P1 + 3000 }))
        await rows.subscription(subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 4000 }))
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.change_scheduled', 'subscription.change_scheduled', 'subscription.canceled', 'subscription.change_canceled'])
      })

      it('a subscription of the free product is no paid plan: nothing is stored, owed, sent or asked', async () => {
        const rows = pipeline(FREE)
        expect(await rows.subscription(freeState(P1))).toEqual(['free'])
        expect(await rows.order(orderState({ productId: 'prod_free', amount: 0, taxAmount: 0 }))).toEqual(['free'])
        expect([rows.subscriptions.size, rows.orders.size, rows.ledger.length, rows.effects().length]).toEqual([0, 0, 0, 0])
        expect(sent).toEqual([])
      })

      it('a paid plan left for the free one and taken back, on one id, runs again: free, paid, free, paid', async () => {
        const rows = pipeline(FREE)
        expect(await rows.subscription(freeState(P1))).toEqual(['free'])
        expect(rows.subscriptions.size).toBe(0)
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 1000 }))).toEqual(['applied'])
        await rows.order(orderState())
        // Back on the free product: the row stays, on no paid plan, and is not final.
        expect(await rows.subscription(freeState(P1 + DAY))).toEqual(['applied'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', free: true, providerUpdatedAt: P1 + DAY })
        expect(keepsPlan(rows.subscriptions.get('sub_1')!, P1 + DAY)).toBe(false)
        expect(rows.planGrants().size).toBe(0)
        // Paid again, and charged: the plan and its credits are back.
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 2 * DAY }))).toEqual(['applied'])
        await rows.order(orderState({ id: 'ord_2', reason: 'subscription_update', paidAt: P1 + 2 * DAY, updatedAt: P1 + 2 * DAY + 1000 }))
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', free: false })
        expect(keepsPlan(rows.subscriptions.get('sub_1')!, P1 + 2 * DAY)).toBe(true)
        expect(rows.planGrants().get('sub_1')).toMatchObject({ orderId: 'ord_2', periodStart: P1 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.ended', 'subscription.created', 'order.paid'])
        // Each start is its own effect: the provider and the version are in the id.
        expect(rows.effectIds().filter(id => id.includes('subscription.created'))).toEqual([`sub:${name}:sub_1:subscription.created:${P1 + 1000}`, `sub:${name}:sub_1:subscription.created:${P1 + 2 * DAY}`])
      })

      it('incomplete, then the free product, then paid, on one id: the plan starts when it is paid', async () => {
        const rows = pipeline(FREE)
        expect(await rows.subscription(subscriptionState({ status: 'incomplete' }))).toEqual(['applied'])
        expect(await rows.subscription(freeState(P1 + 1000))).toEqual(['applied'])
        expect(rows.effects()).toEqual([])
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 2000 }))).toEqual(['applied'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', free: false })
        expect(rows.effects()).toEqual(['subscription.created'])
      })

      it('a free state seen first leaves nothing, and an older paid delivery retried after it stores no paid plan', async () => {
        const rows = pipeline(FREE)
        expect(await rows.subscription(freeState(P1 + 2000))).toEqual(['free'])
        // The provider holds the free state; the paid one below is older, and unknown to the records.
        expect(await rows.lateSubscription(subscriptionState({ updatedAt: P1 + 1000 }))).toEqual(['free'])
        expect(reads(rows)).toEqual(['subscription:sub_1'])
        expect(rows.subscriptions.size).toBe(0)
        // Its old charge, retried: recorded and announced, with no plan left to grant to.
        expect(await rows.order(orderState())).toEqual(['applied'])
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'paid', announced: true })
        expect([rows.subscriptions.size, rows.ledger.length]).toEqual([0, 0])
        expect(rows.effects()).toEqual(['order.paid'])
      })

      it('a charge of a subscription that has ended is recorded and announced, and grants nothing', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(ended(P1 + DAY))
        expect(await rows.order(orderState())).toEqual(['applied'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['plan.lapse'])
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.ended', 'order.paid'])
      })

      it('an ended subscription stays ended, and one deleted before it was seen never starts', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(ended(P1 + DAY))
        expect(await rows.lateSubscription(subscriptionState({ updatedAt: P1 + 2 * DAY }))).toEqual(['final'])
        await rows.subscription(ended(P1 + DAY, { id: 'sub_2' }))
        expect(await rows.lateSubscription(subscriptionState({ id: 'sub_2', updatedAt: P1 + 2 * DAY }))).toEqual(['final'])
        expect([rows.subscriptions.get('sub_1')?.status, rows.subscriptions.get('sub_2')?.status]).toEqual(['ended', 'ended'])
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.ended'])
      })

      it('a newer repeat between two changes keeps the older change out', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 5000 }))).toEqual(['unchanged'])
        expect(await rows.lateSubscription(subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 3000 }))).toEqual(['stale'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ cancelAtPeriodEnd: false, providerUpdatedAt: P1 + 5000 })
      })

      it('a resend under a new delivery id makes no second effect (Creem)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState(), 'msg_sent')
        await rows.order(orderState())
        expect(await rows.subscription(subscriptionState(), 'msg_resent')).toEqual(['unchanged'])
        expect(await rows.order(orderState())).toEqual(['unchanged'])
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
        expect(rows.ledger).toHaveLength(1)
      })

      it('an order touched before its payment\'s own event is recorded and announces nothing; the payment announces it once, whatever its version', async () => {
        const touched = fixtures.orderUpdatedEvent
        if (!touched) return expect(fixtures.subscribed.filter(event => event.includes('order') && event.includes('updated'))).toEqual([])
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        expect(await rows.delivered(delivery => touched(orderState({ updatedAt: P1 + 3000 }), delivery))).toEqual(['applied'])
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'paid', announced: false })
        expect([rows.ledger.length, rows.effects()]).toEqual([0, ['subscription.created']])
        // The payment's own event, older than the touch that overtook it.
        expect(await rows.order(orderState({ updatedAt: P1 + 2000 }))).toEqual(['applied'])
        expect(rows.orders.get('ord_1')).toMatchObject({ announced: true, providerUpdatedAt: P1 + 3000 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
        // Touched again long after: its facts move, and nothing else.
        expect(await rows.delivered(delivery => touched(orderState({ taxAmount: 250, updatedAt: P1 + 9 * DAY }), delivery))).toEqual(['applied'])
        expect(rows.orders.get('ord_1')).toMatchObject({ taxAmount: 250, announced: true })
        expect(await rows.order(orderState({ updatedAt: P1 + 2000 }))).toEqual(['stale'])
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
        expect(rows.ledger).toHaveLength(1)
      })

      it('a resync records subscriptions as they are and orders as history: an old order grants nothing and announces nothing', async () => {
        const rows = pipeline()
        const [subscriptions, orders] = [await adapter.listSubscriptions('cus_1'), await adapter.listOrders('cus_1')]
        await rows.resync({ subscriptions: subscriptions.items, orders: orders.items })
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', entityId: 'entity_1' })
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'paid', announced: false })
        expect(rows.ledger).toEqual([])
        expect(rows.effects()).toEqual(['subscription.created'])
        // A second resync changes nothing.
        await rows.resync({ subscriptions: subscriptions.items, orders: orders.items })
        expect(rows.effects()).toEqual(['subscription.created'])
      })

      it('a delivery that claims an entity its customer is not linked to is refused (S15)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        expect(await rows.subscription(subscriptionState({ id: 'sub_2', entityId: 'entity_2' }))).toEqual(['refused'])
        expect(await rows.order(orderState({ entityId: 'entity_2' }))).toEqual(['refused'])
        expect([rows.subscriptions.size, rows.orders.size]).toEqual([1, 0])
        expect(rows.subscriptions.get('sub_1')?.entityId).toBe('entity_1')
      })
    })

    describe('calling the provider', () => {
      const checkout = { productId: 'prod_a', kind: 'subscription' as const, entity, successUrl: 'https://app.example/billing/return', idempotencyKey: 'checkout-key-1' }

      it('createCheckout sends the product, the entity and the success URL, and the idempotency key where the provider takes one (Stripe, Dodo)', async () => {
        const opened = await adapter.createCheckout(checkout)
        expect(opened.id).toBeTruthy()
        const request = sent[0]!
        const wire = decodeURIComponent(`${request.url.href} ${request.body ?? ''}`)
        for (const part of ['prod_a', 'entity_1', 'https://app.example/billing/return']) expect(wire).toContain(part)
        if (fixtures.idempotencyHeader) expect(request.headers[fixtures.idempotencyHeader]).toBe('checkout-key-1')
        else expect(JSON.stringify(sent)).not.toContain('checkout-key-1')
      })

      later('Creem: a success URL with a port is left out of the request (Dec 8)', 'creem')

      it('a permanent refusal is not retryable; a timeout, 408, 429 and 5xx are', async () => {
        for (const [status, retryable] of [[400, false], [401, false], [404, false], [422, false], [408, true], [429, true], [500, true], [503, true]] as const) {
          fail = { status }
          expect(await refusal(() => adapter.createCheckout(checkout)), String(status)).toMatchObject({ statusCode: status, retryable })
        }
        fail = 'timeout'
        const slow = makeAdapter({ apiKey: 'key-of-the-suite', environment: 'sandbox', fetch: recording, timeoutMs: 20 })
        expect(await refusal(() => slow.getSubscription('sub_1'))).toMatchObject({ statusCode: 0, retryable: true })
      })

      it('the deadline covers the answer\'s body: headers and then a body that never arrives is no answer', async () => {
        fail = 'stall'
        const slow = makeAdapter({ apiKey: 'key-of-the-suite', environment: 'sandbox', fetch: recording, timeoutMs: 20 })
        expect(await refusal(() => slow.getSubscription('sub_1'))).toMatchObject({ statusCode: 0, retryable: true })
      })

      it('a 200 whose body is not JSON is an answer the adapter cannot read, and none of it is kept', async () => {
        fail = { status: 200, text: `<html>upstream said key-of-the-suite to ${entity.email}</html>` }
        const error = await unreadable(() => adapter.getSubscription('sub_1'), 'upstream', 'key-of-the-suite', entity.email)
        expect(error.statusCode).toBe(200)
      })

      it('every URL the provider answers is checked before it leaves the adapter: parsed, https only, no credentials', async () => {
        const calls: Array<[string, () => Promise<{ url?: string }>]> = [
          ['a checkout', () => adapter.createCheckout(checkout)],
          ['a portal', () => adapter.createPortal('cus_1', { returnUrl: 'https://app.example/settings' })],
          ...(capabilities.invoices === 'link' ? [['an invoice', () => adapter.getInvoice('ord_1')] as [string, () => Promise<{ url?: string }>]] : []),
        ]
        for (const hostile of ['javascript:alert(document.cookie)', 'http://pay.example/checkout', 'https://buyer:hunter2@pay.example/checkout', 'data:text/html,pay', '//pay.example/checkout', 'not a url', '']) {
          world.url = hostile
          for (const [what, call] of calls) {
            const answer = await Promise.resolve().then(call).then(() => null, (thrown: unknown) => thrown)
            // A provider with no such call refuses it before any answer.
            if (answer instanceof ProviderUnsupportedError) continue
            expect(answer, `${what} at ${hostile}`).toBeInstanceOf(ProviderAnswerError)
            expect(answer).toMatchObject({ code: 'unreadable_answer', retryable: false })
            if (hostile.length > 8) expect((answer as Error).message).not.toContain(hostile)
          }
        }
        world.url = 'https://pay.example/session?id=1'
        for (const [what, call] of calls) {
          const answer = await Promise.resolve().then(call).then(given => given, (thrown: unknown) => thrown)
          if (answer instanceof ProviderUnsupportedError) continue
          expect((answer as { url?: string }).url, what).toBe('https://pay.example/session?id=1')
        }
      })

      it('refuses an id that is empty, "." or "..", which a URL would resolve into another path, before any request', async () => {
        for (const id of ['', '.', '..']) {
          const calls: Array<() => Promise<unknown>> = [() => adapter.getSubscription(id), () => adapter.getOrder(id), () => adapter.cancelSubscription(id)]
          for (const call of calls) {
            const error = await Promise.resolve().then(call).then(() => null, (thrown: unknown) => thrown)
            expect(error, `"${id}"`).toBeInstanceOf(TypeError)
          }
        }
        expect(sent).toEqual([])
      })

      it('an id goes into the path as one segment, whatever it holds', async () => {
        await adapter.getSubscription('sub_1/../../customers?x=1#y').catch(() => null)
        expect(sent).toHaveLength(1)
        expect(sent[0]!.url.pathname.endsWith('sub_1%2F..%2F..%2Fcustomers%3Fx%3D1%23y')).toBe(true)
        expect([sent[0]!.url.search, sent[0]!.url.hash]).toEqual(['', ''])
      })

      it('a list never leaves out an object it cannot read: the page fails and names it, so a resync never reads "absent"', async () => {
        world.providerStatus = 'a_status_of_next_year'
        const error = await unreadable(() => adapter.listSubscriptions('cus_1'), 'a_status_of_next_year')
        expect(error.objectId).toBe('sub_1')
        expect(error.message).toContain('sub_1')
        await unreadable(() => adapter.getSubscription('sub_1'), 'a_status_of_next_year')
      })

      it('getRefund reads a refund, or a dispute, as the provider holds it now', async () => {
        world.refund = refundState({ status: 'pending', amount: 500 })
        expect(await adapter.getRefund('ref_1')).toEqual(world.refund)
        world.refund = refundState({ id: 'dp_1', kind: 'dispute', status: 'succeeded', reason: 'fraudulent', updatedAt: P1 + 2 * DAY })
        expect(await adapter.getRefund('dp_1')).toEqual(world.refund)
        expect(sent.every(request => request.method === 'GET')).toBe(true)
      })

      it('a discount of the catalog, or a code, goes with the checkout where capabilities.discounts', async () => {
        if (!capabilities.discounts) return expect(adapter.discounts).toBeUndefined()
        await adapter.createCheckout({ ...checkout, discountId: 'disc_1' })
        expect(decodeURIComponent(`${sent[0]!.url.href} ${sent[0]!.body ?? ''}`)).toContain('disc_1')
        sent.length = 0
        await adapter.createCheckout({ ...checkout, discountCode: 'LAUNCH' })
        expect(sent.map(request => decodeURIComponent(`${request.url.href} ${request.body ?? ''}`)).join(' ')).toContain('LAUNCH')
      })

      it('discounts.list reads what discounts.upsert wrote, an update keeps its id, and archive takes it away', async () => {
        if (!adapter.discounts) return expect(capabilities.catalog).toBe(false)
        const made = await adapter.discounts.upsert({ key: 'launch', code: 'LAUNCH', percent: 20, months: 3, productIds: ['prod_a'] })
        expect(await adapter.discounts.list()).toEqual([{ id: made.id, code: 'LAUNCH', key: 'launch' }])
        expect(await adapter.discounts.upsert({ id: made.id, key: 'launch', code: 'LAUNCH2', percent: 20, productIds: ['prod_a'] })).toEqual({ id: made.id })
        expect(await adapter.discounts.list()).toEqual([{ id: made.id, code: 'LAUNCH2', key: 'launch' }])
        await adapter.discounts.archive(made.id)
        expect(await adapter.discounts.list()).toEqual([])
      })

      it('webhooks.ensure subscribes an endpoint that already exists for the URL, and makes no second one', async () => {
        if (!adapter.webhooks) return expect(name).toBe('creem')
        const url = 'https://app.example/billing/events'
        world.endpoints = [{ id: 'endpoint_other', url: 'https://other.example/events', events: [] }, { id: 'endpoint_9', url, events: fixtures.subscribed.slice(0, 1) }]
        expect((await adapter.webhooks.ensure(url, fixtures.subscribed)).id).toBe('endpoint_9')
        expect(world.endpoints.map(endpoint => endpoint.id)).toEqual(['endpoint_other', 'endpoint_9'])
        expect(world.endpoints[1]!.events).toEqual([...fixtures.subscribed])
        expect(world.endpoints[0]!.events).toEqual([])
      })

      it('rotateSecret answers the endpoint\'s new secret, where the provider\'s API makes one', async () => {
        const rotate = adapter.rotateSecret
        if (!rotate) return expect(name).not.toBe('polar')
        world.endpoints = [{ id: 'endpoint_9', url: 'https://app.example/billing/events', events: [...fixtures.subscribed] }]
        expect(await rotate('endpoint_9')).toEqual({ secret: world.rotatedSecret })
        expect(sent).toHaveLength(1)
        expect(sent[0]!.method).not.toBe('GET')
        expect(sent[0]!.url.pathname).toContain('endpoint_9')
      })

      it('an error keeps the status and the provider\'s code, never the body (S9)', async () => {
        fail = { status: 422, body: { error: 'validation_failed', detail: `no such customer ${entity.email}`, message: 'key-of-the-suite' } }
        const error = await refusal(() => adapter.createCheckout(checkout))
        expect(error.statusCode).toBe(422)
        expect(error.provider).toBe(name)
        const kept = `${error.message} ${JSON.stringify(error)} ${error.code ?? ''}`
        expect(kept).not.toContain(entity.email)
        expect(kept).not.toContain('key-of-the-suite')
      })

      it('customers.create runs under the entity\'s own key (Stripe, Dodo), and a second one for the same entity answers the first (Polar)', async () => {
        const created = await adapter.customers.create(entity, 'customer:entity_1').then(customer => customer, (error: unknown) => error)
        if (created instanceof ProviderUnsupportedError) return expect(name).toBe('creem')
        expect(created).toEqual({ id: 'cus_1' })
        if (fixtures.idempotencyHeader) expect(sent[0]!.headers[fixtures.idempotencyHeader]).toBe('customer:entity_1')
        world.customerExists = true
        expect(await adapter.customers.create(entity, 'customer:entity_1')).toEqual({ id: 'cus_1' })
        expect(await adapter.customers.find(entity)).toEqual({ id: 'cus_1' })
        world.customerExists = false
        expect(await adapter.customers.find(entity)).toBeNull()
      })

      it('customers.delete anonymizes (Polar) or deletes (Stripe); Dodo and Creem refuse it, as capabilities.erasure says', async () => {
        if (!capabilities.erasure) return unsupported(() => adapter.customers.delete('cus_1'))
        await adapter.customers.delete('cus_1')
        expect(sent).toHaveLength(1)
        expect(sent[0]!.method).toBe('DELETE')
        expect(sent[0]!.url.href).toContain('cus_1')
      })

      it('verifyRedirect accepts the provider\'s signature and refuses a changed query (Creem); the others refuse the call (Dec 8)', async () => {
        if (capabilities.redirect === 'plain') await unsupported(() => adapter.verifyRedirect('checkout_id=chk_1&signature=abc'))
        else expect(await adapter.verifyRedirect('checkout_id=chk_1&signature=abc')).toBe(false)
        expect(sent).toEqual([])
      })

      it('refundOrder refunds in full, and in part where capabilities.refunds is partial; Creem sends the transaction and refuses a part (Dec 8)', async () => {
        if (capabilities.refunds === 'none') return unsupported(() => adapter.refundOrder({ orderId: 'ord_1', idempotencyKey: 'refund-1' }))
        expect(await adapter.refundOrder({ orderId: 'ord_1', idempotencyKey: 'refund-1' })).toMatchObject({ kind: 'refund', orderId: 'ord_1', amount: 1200 })
        if (capabilities.refunds === 'full') return unsupported(() => adapter.refundOrder({ orderId: 'ord_1', amount: 600, idempotencyKey: 'refund-2' }))
        world.refund = refundState({ id: 'ref_2', amount: 600, status: 'pending' })
        expect(await adapter.refundOrder({ orderId: 'ord_1', amount: 600, reason: 'customer_request', idempotencyKey: 'refund-2' })).toMatchObject({ id: 'ref_2', orderId: 'ord_1', amount: 600, status: 'pending' })
      })

      it('getInvoice answers a link, the bytes (Dodo) or pending, and refuses where capabilities.invoices is none (Dec 8: Creem)', async () => {
        if (capabilities.invoices === 'none') return unsupported(() => adapter.getInvoice('ord_1'))
        expect(await adapter.getInvoice('ord_1')).toMatchObject({ state: 'ready', kind: capabilities.invoices })
        world.invoiceReady = false
        const early = await adapter.getInvoice('ord_1')
        expect(['pending', 'ready']).toContain(early.state)
      })

      it('pauseSubscription takes a date only where capabilities.pause is until-date, and refuses where it is none', async () => {
        const until = P2 + 30 * DAY
        world.subscription = subscriptionState({ status: 'paused', resumesAt: capabilities.pause === 'until-date' ? until : null })
        if (capabilities.pause === 'none') return unsupported(() => adapter.pauseSubscription('sub_1'))
        if (capabilities.pause === 'until-date') {
          await unsupported(() => adapter.pauseSubscription('sub_1'))
          expect(sent).toEqual([])
          return expect(await adapter.pauseSubscription('sub_1', { until })).toMatchObject({ id: 'sub_1', status: 'paused', resumesAt: until })
        }
        await unsupported(() => adapter.pauseSubscription('sub_1', { until }))
        expect(await adapter.pauseSubscription('sub_1')).toMatchObject({ id: 'sub_1', status: 'paused', resumesAt: null })
      })

      it('changePlan answers the subscription after the change', async () => {
        world.subscription = subscriptionState({ productId: 'prod_b', updatedAt: P1 + DAY })
        expect(await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'immediately' })).toEqual(world.subscription)
        expect(JSON.stringify(sent)).toContain('prod_b')
      })

      later('Stripe: a schedule is released only after the update succeeded (#282)', 'stripe')

      it('uncancelSubscription takes a scheduled cancellation back (Dodo: cancel_at_next_billing_date false)', async () => {
        world.subscription = subscriptionState({ cancelAtPeriodEnd: true })
        expect((await adapter.cancelSubscription('sub_1')).cancelAtPeriodEnd).toBe(true)
        world.subscription = subscriptionState()
        expect((await adapter.uncancelSubscription('sub_1')).cancelAtPeriodEnd).toBe(false)
        expect(sent.filter(request => request.method !== 'GET')).toHaveLength(2)
      })

      it('getSubscription reads the pending change with the subscription (Stripe: its schedule)', async () => {
        world.subscription = subscriptionState({ pendingChange: { productId: 'prod_b', appliesAt: P2 } })
        expect(await adapter.getSubscription('sub_1')).toEqual(world.subscription)
        expect(await adapter.cancelPlanChange('sub_1')).toMatchObject({ id: 'sub_1' })
      })

      it('listSubscriptions and listOrders page to the end', async () => {
        world.pages = 3
        for (const [list, id] of [[adapter.listSubscriptions, 'sub_1'], [adapter.listOrders, 'ord_1']] as const) {
          sent.length = 0
          const items: Array<{ id: string }> = []
          let cursor: string | undefined
          do {
            const page = await list('cus_1', cursor)
            items.push(...page.items)
            cursor = page.next ?? undefined
          } while (cursor)
          expect(items.map(item => item.id)).toEqual([id, id, id])
          expect(sent).toHaveLength(3)
        }
      })

      it('usage.ingest sends each record once, by its id, where capabilities.meters', async () => {
        if (!adapter.usage) return expect(capabilities.meters).toBe(false)
        await adapter.usage.ingest([{ id: 'spend_1', customerId: 'cus_1', meter: 'credits', units: 3, at: NOW }, { id: 'spend_2', customerId: 'cus_1', meter: 'credits', units: 1, at: NOW }])
        const wire = sent.map(request => request.body ?? '').join(' ')
        expect(wire.split('spend_1')).toHaveLength(2)
        expect(wire.split('spend_2')).toHaveLength(2)
        await adapter.usage.ingest([])
        expect(sent).toHaveLength(1)
      })

      it('catalog.list reads what catalog.upsert wrote, where capabilities.catalog', async () => {
        const product = { key: 'studio', name: 'Studio', interval: 'month' as const, prices: [{ currency: 'eur', amount: 1200 }], trialDays: 7 }
        if (!capabilities.catalog) return unsupported(() => adapter.catalog.upsert(product))
        const written = await adapter.catalog.upsert(product)
        expect(written).toMatchObject({ ...product, archived: false })
        expect(await adapter.catalog.list()).toEqual([written])
        expect(await adapter.catalog.upsert({ ...product, id: written.id, name: 'Studio Plus' })).toMatchObject({ id: written.id, name: 'Studio Plus' })
        await adapter.catalog.archive(written.id)
        expect((await adapter.catalog.list())[0]?.archived).toBe(true)
      })

      it('webhooks.ensure makes the endpoint, subscribed to the adapter\'s own event list', async () => {
        if (!adapter.webhooks) return expect(name).toBe('creem')
        const endpoint = await adapter.webhooks.ensure('https://app.example/billing/events', fixtures.subscribed)
        expect(world.endpoints).toEqual([{ id: endpoint.id, url: 'https://app.example/billing/events', events: [...fixtures.subscribed] }])
      })
    })
  })
}
