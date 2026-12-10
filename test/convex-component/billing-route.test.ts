/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'
import { type BillingRoute, handleBillingDelivery } from '../../src/convex/billing/pipeline/route'
import type { BillingDelivery, BillingEvent, Subscription } from '../../src/convex/billing/providers/records'
import { ProviderHttpError, ProviderUnsupportedError } from '../../src/convex/billing/providers/types'
import { signingSecret } from '../helpers/secrets'

// The one billing webhook route over the real component: the signature
// before anything, the mutation's two phases, the reads under the deadline,
// and what it answers. The provider is a stand-in that verifies a header
// and serves reads from memory: the adapters' own verification and reads
// are the conformance suite's.

const T0 = Date.UTC(2026, 11, 1)
let t: ReturnType<typeof convexTest>
let entity: string

const state = (patch: Partial<Subscription> = {}): Subscription => ({
  id: 'sub_1', customerId: 'cus_1', entityId: null, productId: 'prod_pro', status: 'active', cancelAtPeriodEnd: false,
  currentPeriodStart: T0, currentPeriodEnd: T0 + 30 * 86_400_000, trialEnd: null, endedAt: null, amount: 1000, currency: 'usd',
  pendingChange: null, resumesAt: null, updatedAt: null, ...patch,
})

/** A Stripe-shaped provider: every event a refetch, every read from `served`. */
function provider(served: { subscription?: () => Promise<Subscription> }, events: BillingEvent[]): BillingRoute['provider'] {
  return {
    name: 'stripe',
    verifyWebhook: async (_body, headers) => headers.get('x-test-signature') === 'good'
      ? { provider: 'stripe', deliveryId: headers.get('webhook-id') ?? 'evt_1', sentAt: T0, ordering: 'refetch', events } satisfies BillingDelivery
      : null,
    getSubscription: async () => {
      if (!served.subscription) throw new ProviderUnsupportedError('stripe', 'subscription read', 'a stand-in')
      return served.subscription()
    },
    getOrder: async () => {
      throw new ProviderUnsupportedError('stripe', 'order read', 'a stand-in')
    },
    getRefund: async () => {
      throw new ProviderUnsupportedError('stripe', 'refund read', 'a stand-in')
    },
  }
}

const updated: BillingEvent = { type: 'subscription.updated', subscription: state({ entityId: '' }), version: null, providerType: 'customer.subscription.updated', refetch: { kind: 'subscription', id: 'sub_1' } }

function route(served: Parameters<typeof provider>[0], events: BillingEvent[] = [updated], patch: Partial<BillingRoute> = {}): BillingRoute {
  return {
    provider: provider(served, events),
    secrets: [signingSecret()],
    catalog: { free: [], credits: [] },
    apply: args => t.mutation(api.pipeline.applyDelivery, args),
    refuse: async (outcome, deliveryId) => {
      await t.mutation(api.webhooks.record, { service: 'billing', deliveryId, outcome })
    },
    ...patch,
  }
}

const request = (signature = 'good', id = 'evt_1') => new Request('https://app.test/billing/webhook', { method: 'POST', body: '{}', headers: { 'x-test-signature': signature, 'webhook-id': id } })
const log = () => t.query(api.webhooks.listRecent, {})

beforeEach(async () => {
  vi.useFakeTimers({ now: T0 + 86_400_000, toFake: ['Date'] })
  t = convexTest(schema, component.modules)
  entity = await t.run(async ctx => ctx.db.insert('user', { name: 'Ada Example', email: 'ada@resend.dev', emailVerified: true, createdAt: T0, updatedAt: T0 }))
  await t.run(async ctx => ctx.db.insert('billingCustomers', { provider: 'stripe', customerId: 'cus_1', entityId: entity, kind: 'user', createdAt: T0 }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the billing route', () => {
  test('before the signature: no secret is 503, a bad signature 403, each tallied, nothing read or applied', async () => {
    const read = vi.fn(async () => state())
    expect((await handleBillingDelivery(request(), route({ subscription: read }, [updated], { secrets: [] }))).status).toBe(503)
    expect((await handleBillingDelivery(request('forged'), route({ subscription: read }))).status).toBe(403)
    expect(read).not.toHaveBeenCalled()
    expect((await log()).map(row => row.outcome)).toEqual(['invalid_signature', 'missing_secret'])
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toBeNull()
  })

  test('a refetch provider\'s delivery is read and applied in the same request, claimed, and its resend answered as a duplicate', async () => {
    const read = vi.fn(async () => state())
    const answer = await handleBillingDelivery(request(), route({ subscription: read }))
    expect(answer.status).toBe(200)
    expect(read).toHaveBeenCalledOnce()
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toMatchObject({ provider: 'stripe', subscriptionId: 'sub_1', entityId: entity, status: 'active' })

    const again = await handleBillingDelivery(request(), route({ subscription: read }))
    expect([again.status, await again.text()]).toEqual([200, 'Already processed'])
    expect(read).toHaveBeenCalledOnce()
  })

  test('a read past the deadline answers 503 and writes and claims nothing, so the provider retries', async () => {
    const answer = await handleBillingDelivery(request(), route({ subscription: () => new Promise(() => {}) }, [updated], { deadlineMs: 20 }))
    expect(answer.status).toBe(503)
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toBeNull()
    expect(await log()).toEqual([])
  })

  test('a read that fails in a way a retry may pass answers 503', async () => {
    const answer = await handleBillingDelivery(request(), route({ subscription: async () => {
      throw new ProviderHttpError('stripe', 'subscription read', 500, 'server_error')
    } }))
    expect(answer.status).toBe(503)
    expect(await log()).toEqual([])
  })

  test('rule 18: an unreadable event is answered 2xx, logged with its object, and the object read by id in its place', async () => {
    const unreadable: BillingEvent = { type: 'unreadable', objectId: 'sub_1', providerType: 'customer.subscription.updated', refetch: { kind: 'subscription', id: 'sub_1' } }
    const answer = await handleBillingDelivery(request(), route({ subscription: async () => state() }, [unreadable]))
    expect(answer.status).toBe(202)
    expect((await log())[0]).toMatchObject({ outcome: 'unreadable', note: 'customer.subscription.updated sub_1' })
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toMatchObject({ status: 'active' })
  })

  test('a read the adapter cannot make is logged unreadable with its object, answered 2xx, never retried forever', async () => {
    const answer = await handleBillingDelivery(request(), route({}))
    expect(answer.status).toBe(202)
    expect((await log())[0]).toMatchObject({ outcome: 'unreadable', note: 'subscription read sub_1' })
  })
})
