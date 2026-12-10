import { beforeEach, describe, expect, it } from 'vitest'
import { applyOrder, applyRefund, applySubscription, entityOf, heldRefund, keepsPlan } from '../../src/convex/billing/pipeline/apply'
import type { Applied, Effect, IncomingRefund, LedgerMove, OrderRow, RefundRow, SubscriptionRow } from '../../src/convex/billing/pipeline/apply'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { BillingProvider, BillingProviderOptions, ProviderProduct } from '../../src/convex/billing/providers/provider'
import type { BillingDelivery, BillingEntity, BillingEvent, Order, Refund, Subscription } from '../../src/convex/billing/providers/records'
import { ProviderHttpError, ProviderUnsupportedError } from '../../src/convex/billing/providers/types'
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
// pipeline/apply.ts, in a store kept in memory that does what the one
// mutation will: claim the delivery's id, resolve the entity, apply, keep
// the effects by their ids.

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
  /** The provider's webhook body for a paid order. */
  orderEvent: (order: Order, delivery: DeliveryStamp) => string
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

/** Rows kept in memory and written as the one mutation will write them. */
function store(provider: BillingProviderName, free: ReadonlySet<string> = new Set()) {
  const subscriptions = new Map<string, SubscriptionRow>()
  const orders = new Map<string, OrderRow>()
  const refunds = new Map<string, RefundRow>()
  const customers = new Map<string, string>()
  const claimed = new Set<string>()
  const outbox = new Map<string, Effect>()
  const ledger: LedgerMove[] = []

  function settle<Row extends { providerUpdatedAt: number }>(rows: Map<string, Row>, id: string, applied: Applied<Row>): string {
    const row = rows.get(id)
    if (applied.write?.kind === 'row') rows.set(id, applied.write.row)
    else if (applied.write && row) rows.set(id, { ...row, providerUpdatedAt: applied.write.providerUpdatedAt })
    ledger.push(...applied.ledger)
    for (const effect of applied.effects) if (!outbox.has(effect.id)) outbox.set(effect.id, effect)
    return applied.outcome
  }
  /** S15: the entity of a customer's object, linked on first sight. */
  const owner = (customerId: string, claim: string | null): string | null => {
    const entityId = entityOf(customers.get(customerId) ?? null, claim)
    if (entityId) customers.set(customerId, entityId)
    return entityId
  }
  const refunded = (incoming: IncomingRefund): string => {
    const stored = refunds.get(incoming.refund.id) ?? null
    const orderId = incoming.refund.orderId ?? stored?.orderId
    const order = orderId ? orders.get(orderId) ?? null : null
    const applied = applyRefund(order, stored, incoming)
    if (order && applied.order) orders.set(order.orderId, { ...order, ...applied.order })
    return settle(refunds, incoming.refund.id, applied)
  }
  const subscribed = (subscription: Subscription, sentAt: number): string => {
    const entityId = owner(subscription.customerId, subscription.entityId)
    if (!entityId) return 'refused'
    return settle(subscriptions, subscription.id, applySubscription(subscriptions.get(subscription.id) ?? null, { subscription, entityId, provider, version: subscription.updatedAt ?? sentAt, free: free.has(subscription.productId) }))
  }
  const paid = (order: Order, sentAt: number): string => {
    const entityId = owner(order.customerId, order.entityId)
    if (!entityId) return 'refused'
    const first = !orders.has(order.id)
    const outcome = settle(orders, order.id, applyOrder(orders.get(order.id) ?? null, { order, entityId, provider, version: order.updatedAt ?? sentAt, free: order.productId !== null && free.has(order.productId) }))
    // The refunds kept for an order that had not landed count now.
    if (first && orders.has(order.id)) for (const held of [...refunds.values()]) if (held.orderId === order.id && held.entityId === null) refunded(heldRefund(held))
    return outcome
  }
  const one = (event: BillingEvent, sentAt: number): string[] => {
    if (event.type === 'subscription.updated') return [subscribed(event.subscription, sentAt)]
    if (event.type === 'order.paid') return [...(event.subscription ? [subscribed(event.subscription, sentAt)] : []), paid(event.order, sentAt)]
    if (event.type === 'order.refunded' || event.type === 'order.disputed') return [refunded({ refund: event.refund, provider, version: event.refund.updatedAt ?? sentAt })]
    return [event.type]
  }
  return {
    subscriptions,
    orders,
    refunds,
    ledger,
    effects: (): string[] => [...outbox.values()].map(effect => effect.kind),
    /** Apply a verified delivery: what each of its events came to, or `duplicate`. */
    apply(delivery: BillingDelivery | null): string[] {
      if (!delivery) throw new Error('The delivery did not verify.')
      if (delivery.ordering !== 'timestamp') throw new Error('A delivery ordered by refetch is read again before it is applied: that step arrives with the Stripe adapter.')
      if (claimed.has(delivery.deliveryId)) return ['duplicate']
      claimed.add(delivery.deliveryId)
      return delivery.events.flatMap(event => one(event, delivery.sentAt))
    },
  }
}

/** Run the conformance suite for one provider. */
export function describeProvider(name: BillingProviderName, makeAdapter: MakeAdapter, fixtures: ProviderFixtures): void {
  describe(`the ${name} adapter`, () => {
    const sent: SentRequest[] = []
    let world: World
    let fail: { status: number, body?: unknown } | 'timeout' | null = null
    const recording = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const request: SentRequest = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
      sent.push(request)
      if (fail === 'timeout') return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      if (fail) return new Response(JSON.stringify(fail.body ?? {}), { status: fail.status })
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
      world = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [] }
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
    /** A store with deliveries of each kind applied to it in turn. */
    const pipeline = (free?: ReadonlySet<string>) => {
      const rows = store(name, free)
      return {
        ...rows,
        subscription: async (state: Subscription, id?: string) => rows.apply(await deliver(delivery => fixtures.subscriptionEvent(state, delivery), { id })),
        order: async (order: Order) => rows.apply(await deliver(delivery => fixtures.orderEvent(order, delivery))),
        refund: async (refund: Refund) => rows.apply(await deliver(delivery => fixtures.refundEvent(refund, delivery))),
      }
    }
    const refusal = async (call: () => Promise<unknown>): Promise<ProviderHttpError> => {
      const error = await call().then(() => null, (thrown: unknown) => thrown)
      if (!(error instanceof ProviderHttpError)) throw new Error(`Expected a ProviderHttpError, got ${String(error)}.`)
      return error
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

      it('orders by the provider\'s own time (Polar modified_at, Creem updated_at, Dodo the envelope\'s timestamp), or asks for a refetch of every object named (Stripe)', async () => {
        const state = subscriptionState({ updatedAt: P1 + 5000 })
        const delivery = await deliver(stamp => fixtures.subscriptionEvent(state, stamp), { at: NOW })
        const event = delivery?.events[0]
        if (event?.type !== 'subscription.updated') throw new Error('Not a subscription.')
        if (fixtures.ordering === 'refetch') return expect(event.refetch).toEqual({ kind: 'subscription', id: 'sub_1' })
        // The object's own time where it has one, else the signed time of the delivery that carried it.
        expect(event.subscription.updatedAt ?? delivery?.sentAt).toBe(event.subscription.updatedAt === null ? NOW : P1 + 5000)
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
        expect(await rows.order(orderState())).toContain('applied')
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 2000 }))).toEqual(['stale'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ cancelAtPeriodEnd: true, providerUpdatedAt: P1 + 3000 })
      })

      it('a stale snapshot never brings a failed renewal back to active (open)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(failed)
        expect(await rows.subscription(subscriptionState({ updatedAt: P2 - 1000 }))).toEqual(['stale'])
        expect(rows.subscriptions.get('sub_1')?.status).toBe('past_due')
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.past_due'])
      })

      it('two deliveries at once write one activity entry (open)', async () => {
        const rows = pipeline()
        expect(await rows.subscription(subscriptionState(), 'msg_same')).toEqual(['applied'])
        expect(await rows.subscription(subscriptionState(), 'msg_same')).toEqual(['duplicate'])
        expect(await rows.subscription(subscriptionState(), 'msg_other')).toEqual(['unchanged'])
        expect(rows.effects()).toEqual(['subscription.created'])
      })

      later('a subscription never recorded is stored from its first paid event (Dec 8: Creem)', 'creem')

      it('an order paid before its subscription was seen is stored and grants; the subscription\'s own event stores it', async () => {
        const rows = pipeline()
        expect(await rows.order(orderState())).toContain('applied')
        expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_1', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P1, periodEnd: P2 }])
        await rows.subscription(subscriptionState())
        expect(rows.effects()).toEqual(['order.paid', 'subscription.created'])
      })

      it('a refund before its order waits, and counts when the order lands', async () => {
        const rows = pipeline()
        expect(await rows.refund(refundState({ amount: 500 }))).toEqual(['applied'])
        expect(rows.refunds.get('ref_1')).toMatchObject({ entityId: null, counted: 0 })
        expect(rows.effects()).toEqual([])
        await rows.order(orderState())
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'partially_refunded', refundedAmount: 500 })
        expect(rows.refunds.get('ref_1')).toMatchObject({ entityId: 'entity_1', counted: 500 })
        expect(rows.effects()).toEqual(['order.paid', 'order.refunded'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke'])
      })

      it('a refund that fails after it succeeded gives the credits back once (open)', async () => {
        const rows = pipeline()
        await rows.order(orderState())
        await rows.refund(refundState())
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'refunded', refundedAmount: 1200 })
        await rows.refund(refundState({ status: 'failed', updatedAt: P1 + 2 * DAY }))
        expect(await rows.refund(refundState({ status: 'failed', updatedAt: P1 + 3 * DAY }))).toEqual(['final'])
        expect(rows.orders.get('ord_1')).toMatchObject({ status: 'paid', refundedAmount: 0 })
        expect(rows.effects()).toEqual(['order.paid', 'order.refunded', 'order.refund_failed'])
        expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke', 'order.restore'])
      })

      it('a plan change inside a period is granted by its own paid order, under the period\'s key (open: full credits on a prorated upgrade)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(subscriptionState({ productId: 'prod_b', amount: 12_000, updatedAt: P1 + DAY }))
        expect(rows.ledger).toHaveLength(1)
        await rows.order(orderState({ id: 'ord_2', productId: 'prod_b', reason: 'subscription_update', amount: 10_800, paidAt: P1 + DAY, updatedAt: P1 + DAY }))
        expect(rows.ledger).toMatchObject([
          { kind: 'order.grant', orderId: 'ord_1', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P1 },
          { kind: 'order.grant', orderId: 'ord_2', productId: 'prod_b', subscriptionId: 'sub_1', periodStart: P1 },
        ])
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.plan_changed', 'order.paid'])
      })

      it('a period\'s grant is keyed by (subscriptionId, periodStart), expires at the period\'s end, and is made once however often its order arrives', async () => {
        const rows = pipeline()
        const yearly = orderState({ periodEnd: P1 + 365 * DAY })
        await rows.order(yearly)
        expect(await rows.order(yearly)).toEqual(['unchanged'])
        expect(await rows.order({ ...yearly, updatedAt: P1 + 9000 })).toEqual(['unchanged'])
        expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_1', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P1, periodEnd: P1 + 365 * DAY }])
      })

      it('a renewal that fails grants nothing and keeps the plan; its recovery grants when the charge is paid', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(failed)
        expect(rows.ledger).toHaveLength(1)
        expect(keepsPlan(rows.subscriptions.get('sub_1')!.status)).toBe(true)
        await rows.subscription({ ...failed, status: 'active', updatedAt: P2 + 2 * DAY })
        expect(rows.ledger).toHaveLength(1)
        await rows.order(orderState({ id: 'ord_2', periodStart: P2, periodEnd: P2 + 30 * DAY, paidAt: P2 + 2 * DAY, updatedAt: P2 + 2 * DAY }))
        expect(rows.ledger.at(-1)).toEqual({ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_a', subscriptionId: 'sub_1', periodStart: P2, periodEnd: P2 + 30 * DAY })
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.past_due', 'subscription.recovered', 'order.paid'])
      })

      it('a renewal that fails and then ends grants nothing, and the plan goes when the subscription does', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.order(orderState())
        await rows.subscription(failed)
        await rows.subscription(ended(P2 + 7 * DAY, { currentPeriodStart: P2 }))
        expect(rows.ledger).toHaveLength(1)
        expect(keepsPlan(rows.subscriptions.get('sub_1')!.status)).toBe(false)
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.past_due', 'subscription.ended'])
      })

      it('a subscription of the free product is no paid plan: nothing is stored, owed or sent', async () => {
        const rows = pipeline(new Set(['prod_free']))
        expect(await rows.subscription(subscriptionState({ productId: 'prod_free', amount: 0 }))).toEqual(['free'])
        expect(await rows.order(orderState({ productId: 'prod_free', amount: 0, taxAmount: 0 }))).toEqual(['free'])
        expect([rows.subscriptions.size, rows.orders.size, rows.ledger.length, rows.effects().length]).toEqual([0, 0, 0, 0])
        expect(sent).toEqual([])
      })

      it('an ended subscription stays ended, and one deleted before it was seen never starts', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        await rows.subscription(ended(P1 + DAY))
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 2 * DAY }))).toEqual(['final'])
        await rows.subscription(ended(P1 + DAY, { id: 'sub_2' }))
        expect(await rows.subscription(subscriptionState({ id: 'sub_2', updatedAt: P1 + 2 * DAY }))).toEqual(['final'])
        expect([rows.subscriptions.get('sub_1')?.status, rows.subscriptions.get('sub_2')?.status]).toEqual(['ended', 'ended'])
        expect(rows.effects()).toEqual(['subscription.created', 'subscription.ended'])
      })

      it('a newer repeat between two changes keeps the older change out', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState())
        expect(await rows.subscription(subscriptionState({ updatedAt: P1 + 5000 }))).toEqual(['unchanged'])
        expect(await rows.subscription(subscriptionState({ cancelAtPeriodEnd: true, updatedAt: P1 + 3000 }))).toEqual(['stale'])
        expect(rows.subscriptions.get('sub_1')).toMatchObject({ cancelAtPeriodEnd: false, providerUpdatedAt: P1 + 5000 })
      })

      it('a resend under a new delivery id makes no second effect (Creem)', async () => {
        const rows = pipeline()
        await rows.subscription(subscriptionState(), 'msg_sent')
        await rows.order(orderState())
        expect(await rows.subscription(subscriptionState(), 'msg_resent')).toEqual(['unchanged'])
        expect(await rows.order(orderState())).toContain('unchanged')
        expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
        expect(rows.ledger).toHaveLength(1)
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
        expect(opened.url).toMatch(/^https:\/\//)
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

      it('webhooks.ensure subscribes the endpoint to the adapter\'s own event list', async () => {
        if (!adapter.webhooks) return expect(name).toBe('creem')
        const endpoint = await adapter.webhooks.ensure('https://app.example/billing/events', fixtures.subscribed)
        expect(endpoint.id).toBeTruthy()
        const wire = sent.map(request => request.body ?? '').join(' ')
        for (const event of fixtures.subscribed) expect(wire).toContain(event)
      })
    })
  })
}
