import { beforeEach, describe, expect, it } from 'vitest'
import { StaleDelivery } from '../../src/convex/billing/providers/http'
import { keepsPlan } from '../../src/convex/billing/pipeline/apply'
import type { ApplyDeliveryArgs, ApplyDeliveryResult, Effect, LedgerMove, OrderRow, Refetch, RefundRow, SubscriptionRow } from '../../src/convex/billing/pipeline/apply'
import { planDelivery, resyncReads } from '../../src/convex/billing/pipeline/deliver'
import { readAndApply, type ReadLoop } from '../../src/convex/billing/pipeline/route'
import type { DeliveryPlan, DeliveryStore } from '../../src/convex/billing/pipeline/deliver'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { BillingProvider, BillingProviderOptions, ProviderProduct } from '../../src/convex/billing/providers/provider'
import type { VerifiedDelivery, ProviderEntity, ProviderEvent, ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { CUSTOMER_BY_ADDRESS, ProviderAnswerError, BillingHttpError, BillingUnsupportedError } from '../../src/convex/billing/providers/types'
import type { BillingProviderName } from '../../src/convex/billing/providers/types'

// The conformance suite every billing adapter passes: one list of cases,
// run once per provider (billing-provider-<name>.test.ts) against the
// adapter built over a recording `fetch` and that provider's fixtures. A
// case that a provider's API cannot meet is not skipped: it asserts the
// refusal (`BillingUnsupportedError`, and the capability that says so).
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
  subscription: ProviderSubscription
  order: ProviderOrder
  refund: Refund
  /** Whether the provider already has a customer of the entity. */
  customerExists: boolean
  /** Whether Polar refuses the checkout's discount: its customer redeemed it as often as it allows. */
  discountUsedUp?: boolean
  /** Another customer holds the address a person's is made with (Polar). */
  addressTaken?: boolean
  /** How many pages each list has, one item a page. */
  pages: number
  invoiceReady: boolean
  products: ProviderProduct[]
  /** The catalog's other objects the provider holds, as it sends them, by the path of their kind: discounts, meters, features. */
  objects: Record<string, Array<Record<string, unknown> & { id: string }>>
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
  /**
   * How old, and how far ahead, a delivery's signed time may be (S6's
   * tolerance, per provider). 300 seconds either way by default; Creem,
   * whose retries keep the body's `created_at`, takes a day back.
   */
  window?: { past: number, ahead: number }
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
  ordering: VerifiedDelivery['ordering']
  /** The records whose API object carries no time of its own: the adapter reads them with `updatedAt: null`, and a read of one is versioned by when it started (Stripe every one; Dodo its subscriptions and refunds). */
  timeless: ReadonlyArray<'subscription' | 'order' | 'refund'>
  /**
   * What the provider's API lacks that a case would otherwise ask of it,
   * each a fact of its API: the case asserts the lack instead of skipping.
   *
   * - `pendingChange`: no plan change scheduled for a later date; every
   *   subscription reads with `pendingChange: null` (Creem).
   * - `refundRead`: no read of a refund or a dispute: `getRefund` refuses
   *   (Creem's `/v1/refunds` and `/v1/disputes` answer 404).
   * - `reversalOutcomes`: no refund that fails and no dispute's outcome is
   *   ever sent: a refund is delivered once it succeeded, a dispute when it
   *   opens (Creem).
   * - `pageEnd`: a list answer says nothing of a next page, so a full page
   *   costs one more request, and a listed object may be read whole (Dodo).
   * - `discountTerms`: the terms a discount has no field for: no later
   *   start (Stripe, Creem), no limit per customer (Creem).
   */
  lacks?: { pendingChange?: true, refundRead?: true, reversalOutcomes?: true, pageEnd?: true, discountTerms?: BillingProvider['discounts']['missing'] }
  /** The provider's webhook body for a subscription in this state. */
  subscriptionEvent: (state: ProviderSubscription, delivery: DeliveryStamp) => string
  /** The same, in one of the provider's own statuses. */
  statusEvent: (status: string, delivery: DeliveryStamp, state?: Partial<ProviderSubscription>) => string
  /** A subscription's body that names an entity only under keys the adapter must not read. */
  entityDecoy: (delivery: DeliveryStamp) => string
  /** The provider's webhook body for a paid order: the payment's own event. */
  orderEvent: (order: ProviderOrder, delivery: DeliveryStamp) => string
  /** The provider's "order updated" for a paid order, which is no news of its payment; `null` where the provider sends none. */
  orderUpdatedEvent: ((order: ProviderOrder, delivery: DeliveryStamp) => string) | null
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
  statuses: Record<string, ProviderSubscription['status']>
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

const entity: ProviderEntity = { id: 'entity_1', kind: 'user', email: 'delivered+suite@resend.dev' }

/** A subscription of the suite, active in its first period. */
export const subscriptionState = (over: Partial<ProviderSubscription> = {}): ProviderSubscription => ({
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

const ended = (updatedAt: number, over: Partial<ProviderSubscription> = {}): ProviderSubscription => subscriptionState({ status: 'ended', endedAt: updatedAt, currentPeriodEnd: null, updatedAt, ...over })

/** The order that paid for the suite's subscription's first period. */
export const orderState = (over: Partial<ProviderOrder> = {}): ProviderOrder => ({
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
  invoiceNumber: null,
  periodStart: P1,
  periodEnd: P2,
  paidAt: P1 + 1000,
  metadata: {},
  updatedAt: P1 + 2000,
  ...over,
})

/** A refund of that order, in full. */
export const refundState = (over: Partial<Refund> = {}): Refund => ({ id: 'ref_1', kind: 'refund', orderId: 'ord_1', status: 'succeeded', amount: 1200, currency: 'eur', reason: 'customer_request', createdAt: P1 + DAY, updatedAt: P1 + DAY, ...over })

/** The metadata a checkout of the app's left on an object (Dodo, Creem): its entity, and the checkout's key. */
export const claimData = ({ entityId, checkoutKey }: Pick<ProviderOrder, 'entityId' | 'checkoutKey'>): Record<string, string> => ({ ...(entityId === null ? {} : { entity_id: entityId }), ...(checkoutKey === undefined ? {} : { checkout_key: checkoutKey }) })

/** What the billing tables hold, kept in memory. */
interface Records {
  subscriptions: Map<string, SubscriptionRow>
  orders: Map<string, OrderRow>
  refunds: Map<string, RefundRow>
  /** `billingCustomers`: the entities of each of the provider's customers. */
  customers: Map<string, string[]>
  /** `billingCheckouts`: the entity of each checkout the app opened, by its key. */
  checkouts: Map<string, string>
  /** `webhookDeliveries`: the delivery ids claimed. */
  claimed: Set<string>
  /** `webhookDeliveries`: the events logged as unreadable, each `<delivery id>:<object id>`. */
  unreadable: string[]
  /** `billingEffects`, by effect id. */
  outbox: Map<string, Effect>
  ledger: LedgerMove[]
}

/** The store `planDelivery` reads, over records kept in memory. */
function memoryStore(records: Records, holds: (entityId: string) => boolean): DeliveryStore {
  return {
    claimed: async deliveryId => records.claimed.has(deliveryId),
    subscription: async id => records.subscriptions.get(id) ?? null,
    planned: async () => null,
    order: async id => records.orders.get(id) ?? null,
    refund: async id => records.refunds.get(id) ?? null,
    heldRefunds: async orderId => [...records.refunds.values()].filter(row => row.orderId === orderId && row.entityId === null),
    linked: async customerId => records.customers.get(customerId) ?? [],
    opened: async checkoutKey => records.checkouts.get(checkoutKey) ?? null,
    credited: async () => null,
    holds: async entityId => holds(entityId),
    effectHeld: async effectId => records.outbox.has(effectId),
  }
}

/** What the mutation does with a plan's writes: in one transaction, on the tables. */
function write(records: Records, deliveryId: string, plan: DeliveryPlan): void {
  const { writes, result } = plan
  if (!writes) return
  for (const row of writes.subscriptions) records.subscriptions.set(row.subscriptionId, row)
  for (const row of writes.orders) records.orders.set(row.orderId, row)
  for (const row of writes.refunds) records.refunds.set(row.refundId, row)
  for (const { customerId, entityId } of writes.links) records.customers.set(customerId, [...records.customers.get(customerId) ?? [], entityId])
  records.ledger.push(...writes.ledger.map(({ move }) => move))
  for (const effect of writes.effects) records.outbox.set(effect.id, effect)
  for (const event of writes.unreadable) records.unreadable.push(`${deliveryId}:${event.objectId}`)
  if (result.claimed) records.claimed.add(deliveryId)
}

/** What `memoryPipeline` is built with. */
export interface PipelineOptions {
  provider: BillingProviderName
  /** The provider's ids of the catalog's free products. */
  free?: ReadonlySet<string>
  /** The provider's API, as far as a refetch reads it. */
  read: Pick<BillingProvider, 'name' | 'getSubscription' | 'getOrder' | 'getRefund'>
  /** When a read starts: the version of an object that carries no time of its own. */
  now: () => number
  /** Whether the app's own records hold an entity a delivery names (S15); every one, by default. */
  holds?: (entityId: string) => boolean
}

/**
 * The billing pipeline on records kept in memory: `planDelivery`, as the
 * mutation runs it, and around it the route's own read loop
 * (`readAndApply`), which reads from the provider whatever the mutation
 * asks for and calls it again with the reads. A read that fails for good
 * leaves its object unreadable, as on the route; one a retry may pass
 * fails the delivery.
 */
export function memoryPipeline({ provider, free = new Set(), read, now, holds = () => true }: PipelineOptions) {
  const records: Records = { subscriptions: new Map(), orders: new Map(), refunds: new Map(), customers: new Map(), checkouts: new Map(), claimed: new Set(), unreadable: [], outbox: new Map(), ledger: [] }
  const store = memoryStore(records, holds)
  const refetched: Refetch[] = []
  /** When the last read of each kind of object started: the version of a state with no time of its own. */
  const readAt = new Map<Refetch['kind'], number>()
  let calls = 0

  /** The mutation: plan, and write when no read is asked for. */
  async function mutate(args: Omit<ApplyDeliveryArgs, 'service'>): Promise<ApplyDeliveryResult> {
    const plan = await planDelivery(store, { service: 'billing', ...args }, productId => free.has(productId))
    if (plan.result.refetch.length === 0) write(records, args.deliveryId, plan)
    return plan.result
  }
  const loop: ReadLoop = {
    provider: read,
    apply: mutate,
    now,
    onRead: (asked, startedAt) => {
      refetched.push(asked)
      readAt.set(asked.kind, startedAt)
    },
  }

  /** The route's read loop over the delivery; a read failure a retry may pass throws, as the route answers 503. */
  async function run(delivery: VerifiedDelivery): Promise<ApplyDeliveryResult> {
    const result = await readAndApply(loop, delivery, delivery.sentAt)
    if (result === 'retry') throw new Error(`The delivery ${delivery.deliveryId} would be answered 503: a read failed in a way a retry may pass, or asked for too many rounds.`)
    return result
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
    /** When the last read of an object of `kind` started: the version its state was applied at, when it carries no time of its own. */
    readAt: (kind: Refetch['kind']): number | undefined => readAt.get(kind),
    /** Apply a verified delivery: what each of its events came to. A read that fails for good leaves its object unreadable. */
    async deliver(delivery: VerifiedDelivery | null): Promise<ApplyDeliveryResult> {
      if (!delivery) throw new Error('The delivery did not verify.')
      return run(delivery)
    },
    /** Apply what a resync read from the provider: subscriptions as they are, orders as history. */
    resync(listed: { subscriptions?: ProviderSubscription[], orders?: ProviderOrder[] }): Promise<ApplyDeliveryResult> {
      const startedAt = now()
      return mutate({ provider, deliveryId: `resync:${++calls}`, receivedAt: startedAt, events: [], reads: resyncReads(provider, listed, startedAt) })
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
    /** Whether every delivery is a read of what it names (Stripe, Dodo): a late payload is never applied, the provider's state now is. */
    const refetching = fixtures.ordering === 'refetch'
    /** An object as the adapter reads it back: one of a record the API gives no time of its own carries none. */
    const asRead = <T extends { updatedAt: number | null }>(kind: 'subscription' | 'order' | 'refund', state: T): T => ({ ...state, ...(kind === 'subscription' ? { startedAt: expect.any(Number) } : {}), ...(fixtures.timeless.includes(kind) ? { updatedAt: null } : {}) })
    /** The version a row holds once the object's state at `at` was applied: when its read started, for a record with no time of its own. */
    const versionOf = (rows: { readAt: (kind: Refetch['kind']) => number | undefined }, kind: Refetch['kind'], at: number): unknown => fixtures.timeless.includes(kind) ? rows.readAt(kind) : at
    /** A state older than the row's, delivered late: `stale`, or for a refetch provider a read of the state the row already holds. */
    const lateOutcome = refetching ? 'unchanged' : 'stale'

    beforeEach(() => {
      sent.length = 0
      fail = null
      world = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [], objects: {}, endpoints: [], rotatedSecret: fixtures.secret() }
    })

    /** Sign a body as the provider does and hand it to the adapter. */
    async function deliver(body: (delivery: DeliveryStamp) => string, options: Partial<SigningOptions> & { secrets?: string[], now?: number } = {}): Promise<VerifiedDelivery | null> {
      const stamp = { id: options.id ?? `msg_${++count}`, at: options.at ?? NOW }
      const signed = await fixtures.sign(body(stamp), { secret: options.secret ?? secret, ...stamp })
      return adapter.verifyWebhook(signed.body, signed.headers, options.secrets ?? [options.secret ?? secret], options.now ?? stamp.at)
    }
    const read = async (body: (delivery: DeliveryStamp) => string): Promise<ProviderEvent> => {
      const delivery = await deliver(body)
      if (!delivery?.events[0]) throw new Error('The delivery did not verify, or read as nothing.')
      return delivery.events[0]
    }
    const subscriptionOf = async (state: ProviderSubscription): Promise<ProviderSubscription> => {
      const event = await read(delivery => fixtures.subscriptionEvent(state, delivery))
      if (event.type !== 'subscription.updated') throw new Error(`Read as ${event.type}.`)
      return event.subscription
    }
    /** A state as the checkout the app opened for `entity_1` leaves it at the provider: with that checkout's key, where the provider knows a customer by the address. */
    const sold = <State extends { checkoutKey?: string }>(state: State): State => CUSTOMER_BY_ADDRESS.has(name) ? { checkoutKey: 'key_1', ...state } : state
    /**
     * The pipeline over this adapter. `subscription`, `order` and `refund`
     * make a state what the provider holds and deliver it; the `late` ones
     * deliver a state the provider has since moved past, so a read of the
     * object answers another.
     */
    const pipeline = (free?: ReadonlySet<string>, holds?: (entityId: string) => boolean) => {
      // Each read starts later than the one before, as reads do: the version of a record with no time of its own.
      let clock = NOW
      const rows = memoryPipeline({ provider: name, free, read: adapter, now: () => ++clock, holds })
      rows.checkouts.set('key_1', entity.id)
      world = { ...world, subscription: sold(world.subscription), order: sold(world.order) }
      const delivered = async (body: (delivery: DeliveryStamp) => string, id?: string): Promise<string[]> => outcomesOf(await rows.deliver(await deliver(body, { id })))
      const lateSubscription = (state: ProviderSubscription, id?: string) => delivered(delivery => fixtures.subscriptionEvent(sold(state), delivery), id)
      const lateRefund = (refund: Refund) => delivered(delivery => fixtures.refundEvent(refund, delivery))
      return {
        ...rows,
        delivered,
        lateSubscription,
        lateRefund,
        subscription: (state: ProviderSubscription, id?: string) => {
          world.subscription = sold(state)
          return lateSubscription(state, id)
        },
        order: (order: ProviderOrder) => {
          world.order = sold(order)
          return delivered(delivery => fixtures.orderEvent(sold(order), delivery))
        },
        refund: (refund: Refund) => {
          world.refund = refund
          return lateRefund(refund)
        },
      }
    }
    const refusal = async (call: () => Promise<unknown>): Promise<BillingHttpError> => {
      const error = await Promise.resolve().then(call).then(() => null, (thrown: unknown) => thrown)
      if (!(error instanceof BillingHttpError)) throw new Error(`Expected a BillingHttpError, got ${String(error)}.`)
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
    const unsupported = (call: () => Promise<unknown>) => expect(call()).rejects.toBeInstanceOf(BillingUnsupportedError)

    it('names itself and carries its column of BILLING_CAPABILITIES', () => {
      expect(adapter.name).toBe(name)
      expect(adapter.environment).toBe('sandbox')
      expect(capabilities).toBe(BILLING_CAPABILITIES[name])
      expect(capabilities.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it('has the optional members its capabilities promise, and no others', () => {
      expect([adapter.usage !== undefined, adapter.meters !== undefined]).toEqual([capabilities.meters, capabilities.meters])
      expect(adapter.features !== undefined).toBe(capabilities.features)
      expect(adapter.redeliver !== undefined).toBe(capabilities.replay)
      // What only Polar has, under names of their own rather than widening the rest.
      for (const member of [adapter.organization, adapter.checkoutFields, adapter.checkoutLinks]) expect(member !== undefined).toBe(name === 'polar')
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

      it('refuses a signed time outside the provider\'s window: null, or `StaleDelivery` with the signed id', async () => {
        const { past, ahead } = fixtures.window ?? { past: 300_000, ahead: 300_000 }
        /** Refused: null for a scheme that signs its time (the signature fails), `StaleDelivery` for one whose time is the body's. */
        const refused = async (now: number): Promise<boolean> => {
          try {
            return await deliver(body, { now }) === null
          }
          catch (error) {
            return error instanceof StaleDelivery && error.deliveryId.length > 0
          }
        }
        expect(await deliver(body, { now: NOW + past - 1000 })).not.toBeNull()
        expect(await deliver(body, { now: NOW - ahead + 1000 })).not.toBeNull()
        expect(await refused(NOW + past + 1000)).toBe(true)
        expect(await refused(NOW - ahead - 1000)).toBe(true)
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

      it('names the trial of a subscription that started, and none of one that never did: a declined card leaves the owner\'s one trial', async () => {
        // The first payment never settled: it waits, or the provider gave it up. No provider charges again for it.
        const neverStarted = ['incomplete', 'incomplete_expired', 'pending', 'failed']
        for (const status of Object.keys(fixtures.statuses)) {
          const event = await read(delivery => fixtures.statusEvent(status, delivery, { trialEnd: P1 + 7 * DAY }))
          if (event.type !== 'subscription.updated') throw new Error(status)
          // Creem names a trial only while it runs: its end, once it ran, is the row's to keep.
          expect(event.subscription.trialEnd !== null, status).toBe(name === 'creem' ? status === 'trialing' : !neverStarted.includes(status))
        }
      })

      it('reads a subscribed event whose object it cannot read as unreadable, with the object\'s id: never as ignored, never half', async () => {
        const event = await read(delivery => fixtures.statusEvent('a_status_of_next_year', delivery))
        // It names what to read in its place: the object's kind and id.
        expect(event).toEqual({ type: 'unreadable', objectId: 'sub_1', providerType: expect.any(String), refetch: { kind: 'subscription', id: 'sub_1' } })
      })

      it('an unreadable event is answered, logged under its object and never claimed; the object is read by id, and applied when that read can be (rule 18)', async () => {
        const rows = pipeline()
        // The provider's API answers the object in the same status: the read fails too, and nothing is applied.
        world.providerStatus = 'a_status_of_next_year'
        expect(await rows.delivered(delivery => fixtures.statusEvent('a_status_of_next_year', delivery), 'msg_unread')).toEqual(['unchanged'])
        expect([rows.subscriptions.size, rows.claimed.size]).toEqual([0, 0])
        expect(rows.unreadable).toEqual(['msg_unread:sub_1'])
        expect(rows.refetched).toEqual([{ kind: 'subscription', id: 'sub_1' }])
        // The same delivery sent again runs again, and now the API answers a state the adapter reads.
        delete world.providerStatus
        expect(await rows.delivered(delivery => fixtures.statusEvent('a_status_of_next_year', delivery), 'msg_unread')).toEqual(['applied'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', providerUpdatedAt: versionOf(rows, 'subscription', world.subscription.updatedAt!) })
        expect(rows.claimed.size).toBe(0)
        expect(rows.unreadable).toEqual(['msg_unread:sub_1', 'msg_unread:sub_1'])
        expect(sent.every(request => request.method === 'GET')).toBe(true)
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
        const sentAt = async (at: number): Promise<ProviderEvent | undefined> => (await deliver(stamp => fixtures.subscriptionEvent(state, stamp), { at }))?.events[0]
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
            if (read.type === 'ignored' || read.type === 'unreadable' || read.type === 'customer.deleted' || read.type === 'checkout.expired' || read.type === 'checkout.completed') continue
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
        // A provider that sends no outcome reads what it sends: a refund that succeeded, a dispute that opened.
        const statuses = fixtures.lacks?.reversalOutcomes ? [] : ['pending', 'succeeded', 'failed'] as const
        if (fixtures.lacks?.reversalOutcomes) {
          expect(await read(delivery => fixtures.refundEvent(refundState({ amount: 500 }), delivery))).toMatchObject({ type: 'order.refunded', refund: { id: 'ref_1', kind: 'refund', orderId: 'ord_1', status: 'succeeded', amount: 500, currency: 'eur' } })
          expect(await read(delivery => fixtures.refundEvent(refundState({ id: 'dp_1', kind: 'dispute', status: 'pending' }), delivery))).toMatchObject({ type: 'order.disputed', refund: { id: 'dp_1', kind: 'dispute', orderId: 'ord_1', status: 'pending', amount: 1200 } })
        }
        for (const status of statuses) {
          expect(await read(delivery => fixtures.refundEvent(refundState({ status, amount: 500 }), delivery)), `a ${status} refund`).toMatchObject({ type: 'order.refunded', refund: { id: 'ref_1', kind: 'refund', orderId: 'ord_1', status, amount: 500, currency: 'eur' } })
          expect(await read(delivery => fixtures.refundEvent(refundState({ id: 'dp_1', kind: 'dispute', status }), delivery)), `a ${status} dispute`).toMatchObject({ type: 'order.disputed', refund: { id: 'dp_1', kind: 'dispute', orderId: 'ord_1', status, amount: 1200 } })
        }
      })

      it('reads customer.deleted where the provider sends it (Polar, Stripe)', async () => {
        const deleted = fixtures.customerDeletedEvent
        if (!deleted) return expect(fixtures.subscribed.filter(event => event.includes('customer') && event.includes('deleted'))).toEqual([])
        expect(await read(delivery => deleted('cus_1', delivery))).toMatchObject({ type: 'customer.deleted', customerId: 'cus_1' })
      })
    })

    describe('the interleavings, through the adapter and pipeline/apply.ts', () => {
      const failed = subscriptionState({ status: 'past_due', currentPeriodStart: P2, currentPeriodEnd: P2 + 30 * DAY, updatedAt: P2 })
      const renewed = subscriptionState({ currentPeriodStart: P2, currentPeriodEnd: P2 + 30 * DAY, updatedAt: P2 })
      const secondOrder = (over: Partial<ProviderOrder> = {}): ProviderOrder => orderState({ id: 'ord_2', periodStart: P2, periodEnd: P2 + 30 * DAY, paidAt: P2 + 1000, updatedAt: P2 + 2000, ...over })
      const FREE = new Set(['prod_free'])
      const freeState = (updatedAt: number): ProviderSubscription => subscriptionState({ productId: 'prod_free', amount: 0, updatedAt })
      const reads = (rows: { refetched: Refetch[] }): string[] => rows.refetched.map(asked => `${asked.kind}:${asked.id}`)

      it('a subscription the records do not hold is read from the provider, never stored from the delivery\'s payload', async () => {
        const rows = pipeline()
        // The provider has since ended it: the old delivery arrives late.
        world.subscription = sold(ended(P1 + DAY))
        expect(await rows.lateSubscription(subscriptionState())).toEqual(['applied'])
        expect(reads(rows)).toEqual(['subscription:sub_1'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'ended', providerUpdatedAt: versionOf(rows, 'subscription', P1 + DAY) })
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
        expect(rows.subscriptions.get('sub_1')?.providerUpdatedAt).toEqual(versionOf(rows, 'subscription', P2 + 100))
      })

      it('an older paid event after a newer update changes nothing of the subscription (open)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 3000 }))
        expect(await rows.order(orderState())).toEqual(['applied'])
        expect(await rows.lateSubscription(subscriptionState({ updatedAt: P1 + 2000 }))).toEqual([lateOutcome])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ cancelAtPeriodEnd: true, providerUpdatedAt: versionOf(rows, 'subscription', P1 + 3000) })
      })

      it('a stale snapshot never brings a failed renewal back to active (open)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(failed)
        expect(await rows.lateSubscription(subscriptionState({ updatedAt: P2 - 1000 }))).toEqual([lateOutcome])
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
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, providerUpdatedAt: versionOf(rows, 'subscription', P1 + 1000) })
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.canceled'])
      })

      it('two deliveries at once write one activity entry (open)', async () => {
        const rows = pipeline()
        expect(await rows.subscription(subscriptionState(), 'msg_same')).toEqual(['applied'])
        expect(await rows.subscription(subscriptionState(), 'msg_same')).toEqual(['duplicate'])
        expect(await rows.subscription(subscriptionState(), 'msg_other')).toEqual(['unchanged'])
        expect(rows.effects()).toEqual(['subscription.created'])
      })

      it('an order paid before its subscription was seen has the subscription read first, and grants under its period', async () => {
        const rows = pipeline()
        expect(await rows.order(orderState())).toEqual(['applied'])
        // A refetch provider's order is read first, and the subscription after it.
        expect(reads(rows)).toEqual(refetching ? ['order:ord_1', 'subscription:sub_1'] : ['subscription:sub_1'])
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

      it('is refunded in full at exactly its total with the tax, never at the total without it', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        const { amount, taxAmount } = orderState()
        await rows.refund(refundState({ amount: amount - taxAmount! }))
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'partially_refunded', refundedAmount: 1000 })
        // The last part is the tax alone: the two come to the total, to the unit.
        world.refund = refundState({ id: 'ref_2', amount: taxAmount! })
        await rows.refund(world.refund)
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'refunded', refundedAmount: amount })
      })

      it('a refund that fails after it succeeded gives the credits back once (open)', async () => {
        if (fixtures.lacks?.reversalOutcomes) return expect(fixtures.lacks.refundRead).toBe(true)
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
        // A refund that is sent once, when it succeeded, has no other state to deliver, and no read to settle one.
        if (fixtures.lacks?.refundRead) return expect(fixtures.lacks.reversalOutcomes).toBe(true)
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.refund(refundState({ status: 'pending' }))
        world.refund = refundState({ updatedAt: P1 + DAY + 1000 })
        expect(await rows.lateRefund(refundState({ status: 'failed' }))).toEqual(['applied'])
        expect(reads(rows).at(-1)).toBe('refund:ref_1')
        expect(rows.refunds.get('ref_1')).toMatchObject({ status: 'succeeded', counted: 1200, providerUpdatedAt: versionOf(rows, 'refund', P1 + DAY + 1000) })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.refunded'])
      })

      it('a dispute counts from the day it opens; lost, it owes dispute_lost once and moves nothing more', async () => {
        const rows = pipeline()
        const dispute = (over: Partial<Refund>): Refund => refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent', ...over })
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.refund(dispute({}))
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
        // No outcome is ever sent: the dispute holds what it took until someone settles it by hand.
        if (fixtures.lacks?.reversalOutcomes) return expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.disputed'])
        expect(await rows.refund(dispute({ status: 'succeeded', updatedAt: P1 + 2 * DAY }))).toEqual(['applied'])
        expect(await rows.refund(dispute({ status: 'succeeded', updatedAt: P1 + 3 * DAY }))).toEqual(['unchanged'])
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.disputed', 'order.dispute_lost'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke'])
      })

      it('a dispute that is won gives back what it took', async () => {
        if (fixtures.lacks?.reversalOutcomes) return expect(fixtures.lacks.refundRead).toBe(true)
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
        // A payment's event that carries its subscription whole (Creem's subscription.paid) needs no read of it.
        const payment = await read(delivery => fixtures.orderEvent(secondOrder(), delivery))
        const carried = payment.type === 'order.paid' && payment.subscription !== undefined
        expect(await rows.order(secondOrder())).toEqual(['applied'])
        if (carried) expect(reads(rows)).toEqual(['subscription:sub_1'])
        else expect(reads(rows)).toEqual(refetching ? ['subscription:sub_1', 'order:ord_1', 'order:ord_2', 'subscription:sub_1'] : ['subscription:sub_1', 'subscription:sub_1'])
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
        expect(rows.ledger).toEqual([expect.objectContaining({ kind: 'order.grant', orderId: 'ord_1' }), { kind: 'plan.lapse', subscriptionId: 'sub_1', version: versionOf(rows, 'subscription', P2 + 7 * DAY) }])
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
        if (fixtures.lacks?.pendingChange) return expect((await subscriptionOf(subscriptionState({ pendingChange: { productId: 'prod_b', appliesAt: P2 } }))).pendingChange).toBeNull()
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
        const freeOrder = orderState({ productId: 'prod_free', amount: 0, taxAmount: 0 })
        expect(await rows.subscription(freeState(P1))).toEqual(['free'])
        expect(await rows.order(freeOrder)).toEqual(['free'])
        expect([rows.subscriptions.size, rows.orders.size, rows.ledger.length, rows.effects().length]).toEqual([0, 0, 0, 0])
        // A payment whose body names no product (Dodo's of a subscription) is read once to find it, and nothing more.
        const named = await read(delivery => fixtures.orderEvent(freeOrder, delivery))
        const productless = named.type === 'order.paid' && named.order.productId === null
        expect(reads(rows)).toEqual(productless ? ['order:ord_1'] : [])
        expect(sent.every(request => request.method === 'GET')).toBe(true)
        if (!productless) expect(sent).toEqual([])
      })

      it('a paid plan left for the free one and taken back, on one id, runs again: free, paid, free, paid', async () => {
        const rows = pipeline(FREE)
        expect(await rows.subscription(freeState(P1))).toEqual(['free'])
        expect(rows.subscriptions.size).toBe(0)
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 1000 }))).toEqual(['applied'])
        await rows.order(orderState())
        // Back on the free product: the row stays, on no paid plan, and is not final.
        expect(await rows.subscription(freeState(P1 + DAY))).toEqual(['applied'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ status: 'active', free: true, providerUpdatedAt: versionOf(rows, 'subscription', P1 + DAY) })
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
        const starts = rows.effectIds().filter(id => id.includes('subscription.created'))
        if (refetching) expect(starts).toEqual([expect.stringMatching(new RegExp(`^sub:${name}:sub_1:subscription\\.created:\\d+$`)), expect.stringMatching(/:\d+$/)])
        else expect(starts).toEqual([`sub:${name}:sub_1:subscription.created:${P1 + 1000}`, `sub:${name}:sub_1:subscription.created:${P1 + 2 * DAY}`])
        expect(new Set(starts).size).toBe(2)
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
        expect(await rows.lateSubscription(subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 3000 }))).toEqual([lateOutcome])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ cancelAtPeriodEnd: false, providerUpdatedAt: versionOf(rows, 'subscription', P1 + 5000) })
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
        // A refused delivery keeps its id free.
        expect(rows.claimed.size).toBe(1)
      })

      it('a customer that pays for a second entity is linked to it by a checkout the app opened for it, and by no other key (S15)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        rows.checkouts.set('key_1', 'entity_1').set('key_2', 'entity_2')
        const second = async (checkoutKey: string) => {
          await rows.resync({ subscriptions: [subscriptionState({ id: 'sub_2', entityId: 'entity_2', checkoutKey })] })
          return rows.subscriptions.get('sub_2')?.entityId
        }
        expect([await second('made-up'), await second('key_1')]).toEqual([undefined, undefined])
        expect(await second('key_2')).toBe('entity_2')
        expect(rows.customers.get('cus_1')).toEqual(['entity_1', 'entity_2'])
        // From then on its objects go by what they name, and one that names neither by the subscription it pays.
        await rows.resync({ orders: [orderState({ id: 'ord_2', subscriptionId: 'sub_2', entityId: null }), orderState({ id: 'ord_3', subscriptionId: null, entityId: null })] })
        expect([rows.orders.get('ord_2')?.entityId, rows.orders.get('ord_3')]).toEqual(['entity_2', undefined])
        // A recorded subscription never moves, whatever it is said to be since.
        expect(await rows.subscription(subscriptionState({ id: 'sub_2', entityId: 'entity_1', status: 'ended' }))).toEqual(['refused'])
        expect(rows.subscriptions.get('sub_2')).toMatchObject({ entityId: 'entity_2', status: 'active' })
      })

      it(`a customer not seen before is linked by ${CUSTOMER_BY_ADDRESS.has(name) ? 'the key of a checkout the app opened for the entity it names, and by no other' : 'the entity it names, as the provider knows it by that'} (S15)`, async () => {
        const sees = async (checkoutKey: string | undefined) => {
          const rows = pipeline()
          rows.checkouts.set('key_2', 'entity_2')
          await rows.resync({ subscriptions: [subscriptionState({ ...(checkoutKey ? { checkoutKey } : {}) })], orders: [orderState({ ...(checkoutKey ? { checkoutKey } : {}) })] })
          return [rows.subscriptions.size, rows.orders.size, rows.customers.get('cus_1')]
        }
        const nobody = CUSTOMER_BY_ADDRESS.has(name) ? [0, 0, undefined] : [1, 1, ['entity_1']]
        for (const forged of [undefined, 'made-up', 'key_2']) expect(await sees(forged)).toEqual(nobody)
        expect(await sees('key_1')).toEqual([1, 1, ['entity_1']])
      })

      it('a customer not seen before is linked only to an entity the app holds; the refused delivery runs again once it does (S15)', async () => {
        const held = new Set<string>()
        const rows = pipeline(undefined, entityId => held.has(entityId))
        expect(await rows.subscription(subscriptionState(), 'msg_early')).toEqual(['refused'])
        expect([rows.subscriptions.size, rows.customers.size, rows.claimed.size, rows.effects().length]).toEqual([0, 0, 0, 0])
        held.add('entity_1')
        expect(await rows.subscription(subscriptionState(), 'msg_early')).toEqual(['applied'])
        expect(rows.customers.get('cus_1')).toEqual(['entity_1'])
        expect(rows.claimed.has('msg_early')).toBe(true)
        // Linked, the customer's objects are its entity's whatever the app holds by then.
        held.clear()
        expect(await rows.order(orderState())).toEqual(['applied'])
      })
    })

    describe('calling the provider', () => {
      const checkout = { productId: 'prod_a', kind: 'subscription' as const, entity, successUrl: 'https://app.example/billing/return', idempotencyKey: 'checkout-key-1' }

      it('createCheckout sends the product, the entity and the success URL, and the idempotency key where the provider takes one (Stripe, Dodo)', async () => {
        const opened = await adapter.createCheckout(checkout)
        expect(opened.id).toBeTruthy()
        // The checkout's own request: Creem reads the product first, for a trial of its own.
        const request = sent.find(each => each.method === 'POST')!
        const wire = decodeURIComponent(`${request.url.href} ${request.body ?? ''}`)
        for (const part of ['prod_a', 'entity_1', 'https://app.example/billing/return']) expect(wire).toContain(part)
        if (fixtures.idempotencyHeader) expect(request.headers[fixtures.idempotencyHeader]).toBe('checkout-key-1')
        else expect(JSON.stringify(request.headers)).not.toContain('checkout-key-1')
        // The key tells what the app sold from what was sold outside it, and proves a claim where one customer may pay for several entities.
        expect(wire).toContain('checkout_key')
      })

      it('a permanent refusal is not retryable; a timeout, 408, 429 and 5xx are', async () => {
        for (const [status, retryable] of [[400, false], [401, false], [404, false], [422, false], [408, true], [429, true], [500, true], [503, true]] as const) {
          fail = { status }
          expect(await refusal(() => adapter.createCheckout(checkout)), String(status)).toMatchObject({ statusCode: status, retryable })
        }
        fail = 'timeout'
        const slow = makeAdapter({ apiKey: 'key-of-the-suite', environment: 'sandbox', fetch: recording, timeoutMs: 20 })
        expect(await refusal(() => slow.getSubscription('sub_1'))).toMatchObject({ statusCode: 0, retryable: true })
      })

      it('tells onRefusal alone what the provider said, or why it did not answer: the error quotes neither', async () => {
        const told: Array<[BillingHttpError, string]> = []
        const body = JSON.stringify({ detail: `no customer ${entity.email}` })
        const listening = (fetch: typeof recording) => makeAdapter({ apiKey: 'key-of-the-suite', environment: 'sandbox', fetch, timeoutMs: 20, onRefusal: (error, said) => void told.push([error, said]) })
        fail = { status: 422, text: body }
        const refused = await refusal(() => listening(recording).getSubscription('sub_1'))
        fail = 'stall'
        const late = await refusal(() => listening(recording).getSubscription('sub_1'))
        const lost = await refusal(() => listening(() => Promise.reject(new TypeError(`fetch failed for ?email=${entity.email}`))).getSubscription('sub_1'))
        expect(told).toEqual([[refused, body], [late, 'no answer in 20 ms'], [lost, `fetch failed for ?email=${entity.email}`]])
        for (const error of [refused, late, lost]) expect(`${error.message} ${JSON.stringify(error)} ${String(error.cause)}`).not.toContain(entity.email)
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
            if (answer instanceof BillingUnsupportedError) continue
            expect(answer, `${what} at ${hostile}`).toBeInstanceOf(ProviderAnswerError)
            expect(answer).toMatchObject({ code: 'unreadable_answer', retryable: false })
            if (hostile.length > 8) expect((answer as Error).message).not.toContain(hostile)
          }
        }
        world.url = 'https://pay.example/session?id=1'
        for (const [what, call] of calls) {
          const answer = await Promise.resolve().then(call).then(given => given, (thrown: unknown) => thrown)
          if (answer instanceof BillingUnsupportedError) continue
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
        // In the path as one segment, or (Creem, which reads by query) one query value whole.
        const inPath = sent[0]!.url.pathname.endsWith('sub_1%2F..%2F..%2Fcustomers%3Fx%3D1%23y')
        expect(inPath || [...sent[0]!.url.searchParams.values()].includes('sub_1/../../customers?x=1#y')).toBe(true)
        // The adapter's own query (Stripe's `expand`) may follow; none of it comes from the id.
        expect(sent[0]!.url.hash).toBe('')
        expect(sent[0]!.url.searchParams.has('x')).toBe(false)
      })

      it('a list never leaves out an object it cannot read: the page fails and names it, so a resync never reads "absent"', async () => {
        world.providerStatus = 'a_status_of_next_year'
        const error = await unreadable(() => adapter.listSubscriptions('cus_1'), 'a_status_of_next_year')
        expect(error.objectId).toBe('sub_1')
        expect(error.message).toContain('sub_1')
        await unreadable(() => adapter.getSubscription('sub_1'), 'a_status_of_next_year')
      })

      it('getRefund reads a refund, or a dispute, as the provider holds it now', async () => {
        if (fixtures.lacks?.refundRead) return unsupported(() => adapter.getRefund('ref_1'))
        world.refund = refundState({ status: 'pending', amount: 500 })
        expect(await adapter.getRefund('ref_1')).toEqual(asRead('refund', world.refund))
        world.refund = refundState({ id: 'dp_1', kind: 'dispute', status: 'succeeded', reason: 'fraudulent', updatedAt: P1 + 2 * DAY })
        expect(await adapter.getRefund('dp_1')).toEqual(asRead('refund', world.refund))
        expect(sent.every(request => request.method === 'GET')).toBe(true)
      })

      it('the visitor\'s IP is a location hint for Polar\'s session body alone: no other provider hears it', async () => {
        await adapter.createCheckout({ ...checkout, customerIpAddress: '203.0.113.7' })
        const heard = sent.map(request => ({ url: decodeURIComponent(request.url.href), headers: JSON.stringify(request.headers), body: decodeURIComponent(request.body ?? '') }))
        expect(heard.some(request => request.url.includes('203.0.113.7') || request.headers.includes('203.0.113.7'))).toBe(false)
        expect(heard.filter(request => request.body.includes('203.0.113.7')).length).toBe(name === 'polar' ? 1 : 0)
      })

      it('a discount of the catalog, or a code, goes with the checkout', async () => {
        await adapter.createCheckout({ ...checkout, discountId: 'disc_1' })
        expect(decodeURIComponent(sent.map(request => `${request.url.href} ${request.body ?? ''}`).join(' '))).toContain('disc_1')
        sent.length = 0
        await adapter.createCheckout({ ...checkout, discountCode: 'LAUNCH' })
        expect(sent.map(request => decodeURIComponent(`${request.url.href} ${request.body ?? ''}`)).join(' ')).toContain('LAUNCH')
      })

      it('discounts.list reads what discounts.upsert wrote, a new name keeps its id, and discounts.remove takes it away', async () => {
        const lacks = fixtures.lacks?.discountTerms ?? []
        expect(adapter.discounts.missing ?? []).toEqual(lacks)
        world.products = [{ id: 'prod_a', key: 'a', name: 'A', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1000 }], trialDays: null }]
        const startsAt = lacks.includes('startsAt') ? null : NOW
        const perCustomer = lacks.includes('perCustomer') ? null : 1
        const made = await adapter.discounts.upsert({ key: 'launch', name: 'Launch', code: 'LAUNCH', percentOff: 20, months: 3, productIds: ['prod_a'], startsAt, maxRedemptions: 100, perCustomer })
        expect(made).toMatchObject({ key: 'launch', managed: true, code: 'LAUNCH', percentOff: 20, amountOff: null, duration: 'repeating', months: 3, productIds: ['prod_a'], startsAt, endsAt: null, maxRedemptions: 100, perCustomer, redemptions: 0 })
        expect(await adapter.discounts.list()).toEqual([made])
        // Only the terms named change.
        const renamed = { ...made, name: 'Launch week' }
        expect(await adapter.discounts.upsert({ id: made.id, key: 'launch', name: 'Launch week' })).toEqual(renamed)
        // A new code may take a new object (Creem), with the terms of the old one, which goes.
        const recoded = await adapter.discounts.upsert({ id: made.id, key: 'launch', code: 'LAUNCH2' })
        expect(recoded).toEqual({ ...renamed, id: recoded.id, code: 'LAUNCH2' })
        expect(await adapter.discounts.list()).toEqual([recoded])
        await adapter.discounts.remove(recoded.id)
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

      it('webhooks.update changes the endpoint it names, and makes none where that one is gone', async () => {
        if (!adapter.webhooks) return expect(name).toBe('creem')
        const url = 'https://app.example/billing/events'
        world.endpoints = [{ id: 'endpoint_9', url, events: fixtures.subscribed.slice(0, 1) }]
        await adapter.webhooks.update('endpoint_9', { enabled: true })
        expect(world.endpoints).toEqual([{ id: 'endpoint_9', url, events: fixtures.subscribed.slice(0, 1) }])
        await adapter.webhooks.update('endpoint_9', { events: fixtures.subscribed })
        expect(world.endpoints).toEqual([{ id: 'endpoint_9', url, events: [...fixtures.subscribed] }])
        world.endpoints = []
        await expect(adapter.webhooks.update('endpoint_9', { events: fixtures.subscribed, enabled: true })).rejects.toMatchObject({ statusCode: 404 })
        expect(world.endpoints).toEqual([])
      })

      it('webhooks.find reads the endpoint at the URL, a trailing slash aside, and writes nothing', async () => {
        if (!adapter.webhooks) return expect(name).toBe('creem')
        const url = 'https://app.example/billing/events'
        world.endpoints = [{ id: 'endpoint_other', url: 'https://other.example/events', events: [] }, { id: 'endpoint_9', url: `${url}/`, events: fixtures.subscribed.slice(0, 1) }]
        expect(await adapter.webhooks.find(url)).toMatchObject({ id: 'endpoint_9', enabled: true, events: fixtures.subscribed.slice(0, 1) })
        expect(await adapter.webhooks.find('https://missing.example/billing/events')).toBeNull()
        expect(sent.length).toBeGreaterThan(0)
        expect(sent.filter(request => request.method !== 'GET')).toEqual([])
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
        if (created instanceof BillingUnsupportedError) return expect(name).toBe('creem')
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
        expect(await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'immediately' })).toEqual(asRead('subscription', world.subscription))
        expect(JSON.stringify(sent)).toContain('prod_b')
      })

      it('uncancelSubscription takes a scheduled cancellation back (Dodo: cancel_at_next_billing_date false)', async () => {
        world.subscription = subscriptionState({ cancelAtPeriodEnd: true })
        expect((await adapter.cancelSubscription('sub_1')).cancelAtPeriodEnd).toBe(true)
        world.subscription = subscriptionState()
        expect((await adapter.uncancelSubscription('sub_1')).cancelAtPeriodEnd).toBe(false)
        expect(sent.filter(request => request.method !== 'GET')).toHaveLength(2)
      })

      it('getSubscription reads the pending change with the subscription (Stripe: its schedule)', async () => {
        world.subscription = subscriptionState({ pendingChange: fixtures.lacks?.pendingChange ? null : { productId: 'prod_b', appliesAt: P2 } })
        expect(await adapter.getSubscription('sub_1')).toEqual(asRead('subscription', world.subscription))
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
          // With no word of a next page, a full page asks once more (Dodo's own file counts its requests).
          if (fixtures.lacks?.pageEnd) expect(sent.length).toBeGreaterThan(3)
          else expect(sent).toHaveLength(3)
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

      it('meters.create makes a meter once, meters.list reads what it counts, and meters.total what it took, where capabilities.meters', async () => {
        if (!adapter.meters) return expect(capabilities.meters).toBe(false)
        const sum = await adapter.meters.create({ key: 'credits', eventName: 'spend', property: 'amount' })
        const count = await adapter.meters.create({ key: 'renders', eventName: 'render' })
        expect(sum).toEqual({ id: sum.id, key: 'credits', managed: true, eventName: 'spend', aggregation: 'sum', property: 'amount' })
        expect(count).toEqual({ id: count.id, key: 'renders', managed: true, eventName: 'render', aggregation: 'count', property: null })
        expect(await adapter.meters.list()).toEqual([sum, count])
        expect(await adapter.meters.total(sum.id, { from: Date.UTC(2026, 10, 1), until: Date.UTC(2026, 11, 1) })).toBe(42)
      })

      it('features.attach makes its list the whole of what a product grants, and features.upsert keeps an id, where capabilities.features', async () => {
        if (!adapter.features) return expect(capabilities.features).toBe(false)
        const priority = await adapter.features.upsert({ key: 'priority', description: 'Priority support' })
        const quotas = await adapter.features.upsert({ key: 'pro-quotas', description: 'Quotas', metadata: { quota_projects: 10 } })
        expect(priority).toMatchObject({ key: 'priority', managed: true, kind: 'flag' })
        // A limit stays the number it was written as.
        expect(quotas.metadata).toMatchObject({ quota_projects: 10 })
        const raised = await adapter.features.upsert({ id: quotas.id, key: 'pro-quotas', metadata: { quota_projects: 20 } })
        expect(raised).toMatchObject({ id: quotas.id, key: 'pro-quotas', managed: true, metadata: { quota_projects: 20 } })
        expect(await adapter.features.list()).toEqual([priority, raised])
        const product = await adapter.catalog.upsert({ key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'eur', amount: 1200 }] })
        const granted = async () => (await adapter.catalog.list()).find(held => held.id === product.id)?.features?.map(feature => feature.key)
        await adapter.features.attach(product.id, [priority.id, raised.id])
        expect(await granted()).toEqual(['priority', 'pro-quotas'])
        await adapter.features.attach(product.id, [raised.id])
        expect(await granted()).toEqual(['pro-quotas'])
      })

      it('catalog.update changes the trial or adds a currency, and keeps every price the product has', async () => {
        if (!adapter.catalog.update) return expect(name).not.toBe('polar')
        const product = await adapter.catalog.upsert({ key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'eur', amount: 1200 }] })
        expect(await adapter.catalog.update(product.id, { trial: { interval: 'day', count: 14 } })).toMatchObject({ id: product.id, trial: { interval: 'day', count: 14 }, prices: [{ currency: 'eur', amount: 1200 }] })
        expect(await adapter.catalog.update(product.id, { addPrices: [{ currency: 'usd', amount: 1300 }] })).toMatchObject({ name: 'Studio', trialDays: 14, prices: [{ currency: 'eur', amount: 1200 }, { currency: 'usd', amount: 1300 }] })
        expect(await adapter.catalog.update(product.id, { trial: null })).toMatchObject({ trial: null, trialDays: null })
      })

      it('account.update changes the settings named, and no other', async () => {
        if (!adapter.account) return expect(name).not.toBe('polar')
        const before = await adapter.account.read()
        expect(before).toMatchObject({ currency: 'eur', settings: { oneTrialPerCustomer: false } })
        await adapter.account.update({ oneTrialPerCustomer: true, emails: { subscriptionRenewal: true } })
        expect(await adapter.account.read()).toEqual({ ...before, settings: { oneTrialPerCustomer: true, emails: { ...before.settings.emails, subscriptionRenewal: true } } })
      })

      it('catalog.list reads what catalog.upsert wrote, where capabilities.catalog', async () => {
        // Stripe runs a trial on the checkout alone: its product carries none.
        const product = { key: 'studio', name: 'Studio', interval: 'month' as const, prices: [{ currency: 'eur', amount: 1200 }], trialDays: name === 'stripe' ? null : 7 }
        if (!capabilities.catalog) return unsupported(() => adapter.catalog.upsert(product))
        const written = await adapter.catalog.upsert(product)
        expect(written).toMatchObject({ ...product, archived: false })
        expect(await adapter.catalog.list()).toEqual([written])
        expect(await adapter.catalog.upsert({ ...product, id: written.id, name: 'Studio Plus' })).toMatchObject({ id: written.id, name: 'Studio Plus' })
        await adapter.catalog.archive(written.id)
        // Archived, or gone from the list where the provider lists only what it sells (Dodo).
        expect((await adapter.catalog.list()).find(held => held.id === written.id)?.archived ?? true).toBe(true)
      })

      it('webhooks.ensure makes the endpoint, subscribed to the adapter\'s own event list', async () => {
        if (!adapter.webhooks) return expect(name).toBe('creem')
        const endpoint = await adapter.webhooks.ensure('https://app.example/billing/events', fixtures.subscribed)
        expect(world.endpoints).toEqual([{ id: endpoint.id, url: 'https://app.example/billing/events', events: [...fixtures.subscribed] }])
      })
    })
  })
}
