/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'
import { type BillingRoute, handleBillingDelivery } from '../../src/convex/billing/pipeline/route'
import type { VerifiedDelivery, ProviderEvent, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { StaleDelivery } from '../../src/convex/billing/providers/http'
import { createCreemProvider } from '../../src/convex/billing/providers/creem/index'
import { ProviderAnswerError, BillingHttpError, BillingUnsupportedError } from '../../src/convex/billing/providers/types'
import { WEBHOOK_BODY_LIMIT } from '../../src/convex/core/webhook-guard'
import { signingSecret } from '../helpers/secrets'

// The one billing webhook route over the real component: the signature
// before anything, the mutation's two phases, the reads under the deadline,
// and what it answers. The provider is a stand-in that verifies a header
// and serves reads from memory: the adapters' own verification and reads
// are the conformance suite's.

const T0 = Date.UTC(2026, 11, 1)
let t: ReturnType<typeof convexTest>
let entity: string

const state = (patch: Partial<ProviderSubscription> = {}): ProviderSubscription => ({
  id: 'sub_1', customerId: 'cus_1', entityId: null, productId: 'prod_pro', status: 'active', cancelAtPeriodEnd: false,
  currentPeriodStart: T0, currentPeriodEnd: T0 + 30 * 86_400_000, trialEnd: null, endedAt: null, amount: 1000, currency: 'usd',
  pendingChange: null, resumesAt: null, updatedAt: null, ...patch,
})

/** A Stripe-shaped provider: every event a refetch, every read from `served`. */
function provider(served: { subscription?: () => Promise<ProviderSubscription> }, events: ProviderEvent[]): BillingRoute['provider'] {
  return {
    name: 'stripe',
    verifyWebhook: async (_body, headers) => headers.get('x-test-signature') === 'good'
      ? { provider: 'stripe', deliveryId: headers.get('webhook-id') ?? 'evt_1', sentAt: T0, ordering: 'refetch', events } satisfies VerifiedDelivery
      : null,
    getSubscription: async () => {
      if (!served.subscription) throw new BillingUnsupportedError('stripe', 'subscription read', 'a stand-in')
      return served.subscription()
    },
    getOrder: async () => {
      throw new BillingUnsupportedError('stripe', 'order read', 'a stand-in')
    },
    getRefund: async () => {
      throw new BillingUnsupportedError('stripe', 'refund read', 'a stand-in')
    },
  }
}

const updated: ProviderEvent = { type: 'subscription.updated', subscription: state({ entityId: '' }), version: null, providerType: 'customer.subscription.updated', refetch: { kind: 'subscription', id: 'sub_1' } }

function route(served: Parameters<typeof provider>[0], events: ProviderEvent[] = [updated], patch: Partial<BillingRoute> = {}): BillingRoute {
  return {
    provider: provider(served, events),
    secrets: [signingSecret()],
    catalog: { free: [], credits: [], owned: [] },
    apply: args => t.mutation(api.pipeline.applyDelivery, args),
    refuse: async (outcome, deliveryId, note) => {
      await t.mutation(api.webhooks.record, { service: 'billing', deliveryId, outcome, ...(note === undefined ? {} : { note }) })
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

  test('a signed delivery outside the provider\'s time window is refused as `stale`, under its signed id, never tallied as a bad signature', async () => {
    const read = vi.fn(async () => state())
    const stale = route({ subscription: read })
    stale.provider = { ...stale.provider, verifyWebhook: async () => {
      throw new StaleDelivery('evt_old', T0, T0 + 2 * 86_400_000)
    } }
    const answer = await handleBillingDelivery(request(), stale)
    expect(answer.status).toBe(403)
    expect(read).not.toHaveBeenCalled()
    // A code, never the error's message with its times (S9).
    expect(await log()).toEqual([expect.objectContaining({ outcome: 'stale', deliveryId: 'evt_old', note: 'outside_window' })])
  })

  // S6: before 0.7 the route read the whole body and measured it after, so
  // an endless one was never answered.
  test('a streamed body with no length stops being read at the cap: 413, tallied, nothing verified', async () => {
    const chunk = new Uint8Array(64 * 1024)
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(chunk)
      },
    })
    const verify = vi.fn(async () => null)
    const streamed = route({})
    streamed.provider = { ...streamed.provider, verifyWebhook: verify }
    const answer = await handleBillingDelivery(new Request('https://app.test/billing/webhook', { method: 'POST', body: endless, duplex: 'half', headers: { 'webhook-id': 'evt_big' } } as RequestInit), streamed)
    expect(answer.status).toBe(413)
    expect(pulled * chunk.byteLength).toBeLessThanOrEqual(WEBHOOK_BODY_LIMIT + 2 * chunk.byteLength)
    expect(verify).not.toHaveBeenCalled()
    expect(await log()).toEqual([expect.objectContaining({ outcome: 'oversized', deliveryId: 'evt_big' })])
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

  test('a read that fails in a way a retry may pass answers 503: a network failure, 408, 429, 5xx', async () => {
    for (const statusCode of [0, 408, 429, 500, 503]) {
      const answer = await handleBillingDelivery(request(), route({ subscription: async () => {
        throw new BillingHttpError('stripe', 'subscription read', statusCode, 'server_error')
      } }))
      expect(answer.status, String(statusCode)).toBe(503)
    }
    expect(await log()).toEqual([])
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toBeNull()
  })

  test('a key the provider rejects (401, 403) answers 503, as a missing one does: nothing is claimed, the log says so, and the delivery applies once the key works', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const name of ['polar', 'stripe', 'dodo', 'creem'] as const) {
      for (const statusCode of [401, 403]) {
        error.mockClear()
        const answer = await handleBillingDelivery(request(), route({ subscription: async () => {
          throw new BillingHttpError(name, 'subscription read', statusCode)
        } }))
        expect(answer.status, `${name} ${statusCode}`).toBe(503)
        expect(answer.headers.get('retry-after')).toBe('30')
        expect(error).toHaveBeenCalledTimes(1)
        expect(error).toHaveBeenCalledWith(expect.stringContaining('billing.key_rejected'), expect.anything())
      }
    }
    error.mockRestore()
    expect(await log()).toEqual([])
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toBeNull()

    expect((await handleBillingDelivery(request(), route({ subscription: async () => state() }))).status).toBe(200)
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toMatchObject({ status: 'active' })
  })

  test('a read that failed for good (an answer the adapter cannot read, 400, 404, 422) is logged unreadable with its object, answered 2xx, unclaimed', async () => {
    const failures = [new ProviderAnswerError('stripe', 'subscription read', 200, 'sub_1'), ...[400, 404, 422].map(code => new BillingHttpError('stripe', 'subscription read', code))]
    for (const [index, failure] of failures.entries()) {
      const read = vi.fn(async (): Promise<ProviderSubscription> => {
        throw failure
      })
      const answer = await handleBillingDelivery(request('good', `evt_${index}`), route({ subscription: read }))
      expect([answer.status, read.mock.calls.length], failure.message).toEqual([202, 1])
    }
    expect(await log()).toEqual(failures.map(() => expect.objectContaining({ outcome: 'unreadable', note: 'unreadable_object', objects: 'subscription read sub_1' })))
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toBeNull()
  })

  test('rule 18: an unreadable event whose read fails for good is logged once, under the event, and answered 2xx', async () => {
    const unreadable: ProviderEvent = { type: 'unreadable', objectId: 'sub_1', providerType: 'customer.subscription.updated', refetch: { kind: 'subscription', id: 'sub_1' } }
    const answer = await handleBillingDelivery(request(), route({ subscription: async () => {
      throw new ProviderAnswerError('stripe', 'subscription read', 200, 'sub_1')
    } }, [unreadable]))
    expect(answer.status).toBe(202)
    expect(await log()).toEqual([expect.objectContaining({ outcome: 'unreadable', note: 'unreadable_object', objects: 'customer.subscription.updated sub_1' })])
  })

  test('rule 18: an unreadable event is answered 2xx, logged with its object, and the object read by id in its place', async () => {
    const unreadable: ProviderEvent = { type: 'unreadable', objectId: 'sub_1', providerType: 'customer.subscription.updated', refetch: { kind: 'subscription', id: 'sub_1' } }
    const answer = await handleBillingDelivery(request(), route({ subscription: async () => state() }, [unreadable]))
    expect(answer.status).toBe(202)
    expect((await log())[0]).toMatchObject({ outcome: 'unreadable', note: 'unreadable_object', objects: 'customer.subscription.updated sub_1' })
    expect(await t.run(async ctx => ctx.db.query('billingSubscriptions').first())).toMatchObject({ status: 'active' })
  })

  test('a read the adapter cannot make is logged unreadable with its object, answered 2xx, never retried forever', async () => {
    const answer = await handleBillingDelivery(request(), route({}))
    expect(answer.status).toBe(202)
    expect((await log())[0]).toMatchObject({ outcome: 'unreadable', note: 'unreadable_object', objects: 'subscription read sub_1' })
  })

  test('a versioned event whose read the adapter cannot make is dropped too: read once, 2xx, never a loop to 503', async () => {
    const versioned: ProviderEvent = { type: 'subscription.updated', subscription: state({ updatedAt: T0 }), version: T0, providerType: 'subscription.updated' }
    const read = vi.fn(async (): Promise<ProviderSubscription> => {
      throw new BillingUnsupportedError('stripe', 'subscription read', 'a stand-in')
    })
    const answer = await handleBillingDelivery(request(), route({ subscription: read }, [versioned]))
    expect([answer.status, read.mock.calls.length]).toEqual([202, 1])
    expect(await log()).toEqual([expect.objectContaining({ outcome: 'unreadable', note: 'unreadable_object', objects: 'subscription read sub_1' })])
  })

  test('Creem: a refund at its row\'s version in another state asks for a read Creem has no API for; it is dropped, the row kept, 2xx', async () => {
    const creem = createCreemProvider({ apiKey: 'key-of-the-test', environment: 'sandbox', fetch: (async () => {
      throw new Error('no request is made')
    }) as typeof fetch })
    const refund = { id: 're_1', kind: 'refund' as const, orderId: null, status: 'pending' as Refund['status'], amount: 1000, currency: 'usd', reason: null, createdAt: T0, updatedAt: T0 }
    const delivered = (events: ProviderEvent[]): BillingRoute => ({
      ...route({}, events),
      provider: { ...creem, verifyWebhook: async (_body, headers) => ({ provider: 'creem', deliveryId: headers.get('webhook-id') ?? 'evt_1', sentAt: T0, ordering: 'timestamp', events }) },
    })
    const getRefund = vi.spyOn(creem, 'getRefund')
    const refunded = (patch: Partial<typeof refund>): ProviderEvent => ({ type: 'order.refunded', refund: { ...refund, ...patch }, version: T0, providerType: 'refund.created' })
    expect((await handleBillingDelivery(request('good', 'evt_r1'), delivered([refunded({})]))).status).toBe(200)
    const answer = await handleBillingDelivery(request('good', 'evt_r2'), delivered([refunded({ status: 'succeeded' })]))
    expect([answer.status, getRefund.mock.calls.length]).toEqual([202, 1])
    expect(await t.run(async ctx => ctx.db.query('billingReversals').first())).toMatchObject({ refundId: 're_1', status: 'pending' })
    expect((await log()).find(row => row.deliveryId === 'evt_r2')).toMatchObject({ outcome: 'unreadable', note: 'unreadable_object', objects: 'refund read re_1' })
  })
})
