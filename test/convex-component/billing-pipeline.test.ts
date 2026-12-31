/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import type { FunctionArgs } from 'convex/server'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { activityOf, type EffectOutbox, runEffects } from '../../src/convex/billing/pipeline/effects'
import { backendError } from '#hub/errors'
import { hookEventOf } from '../../src/convex/billing/ledger-events'
import type { ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { UNREADABLE_READ, UNREADABLE_WINDOW_MS, unreadableDeliveriesOf } from '../../src/cli/billing/unreadable'

// The one mutation of the billing pipeline (components/backend/pipeline.ts)
// through convex-test: the claim, the order of states, the two-phase read,
// the customers' links (S15), the ledger and the outbox, in one transaction.

type Args = FunctionArgs<typeof api.pipeline.applyDelivery>

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.UTC(2026, 11, 1)
const catalog: Args['catalog'] = {
  free: ['prod_free'],
  owned: [],
  credits: [
    { productId: 'prod_pro', meterId: 'credits', units: 100, source: 'plan', rollover: false },
    { productId: 'prod_pack', meterId: 'credits', units: 50, source: 'pack', rollover: true },
    { productId: 'prod_pro_year', meterId: 'credits', units: 1200, source: 'plan', rollover: false },
  ],
}

let t: ReturnType<typeof convexTest>
let entity: string

beforeEach(async () => {
  vi.useFakeTimers({ now: T0 + DAY })
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
  entity = await t.run(async ctx => ctx.db.insert('user', { name: 'Ada Example', email: 'ada@resend.dev', emailVerified: true, createdAt: T0, updatedAt: T0 }))
})

afterEach(() => {
  vi.useRealTimers()
})

const subscription = (patch: Partial<ProviderSubscription> = {}): ProviderSubscription => ({
  id: 'sub_1',
  customerId: 'cus_1',
  entityId: null,
  productId: 'prod_pro',
  status: 'active',
  cancelAtPeriodEnd: false,
  currentPeriodStart: T0,
  currentPeriodEnd: T0 + 30 * DAY,
  trialEnd: null,
  endedAt: null,
  amount: 1000,
  currency: 'usd',
  pendingChange: null,
  resumesAt: null,
  updatedAt: T0,
  ...patch,
})

const order = (patch: Partial<ProviderOrder> = {}): ProviderOrder => ({
  id: 'ord_1',
  customerId: 'cus_1',
  entityId: null,
  productId: 'prod_pro',
  subscriptionId: 'sub_1',
  checkoutId: null,
  reason: 'subscription_create',
  amount: 1000,
  taxAmount: null,
  currency: 'usd',
  invoiceNumber: null,
  periodStart: T0,
  periodEnd: T0 + 30 * DAY,
  paidAt: T0,
  metadata: {},
  updatedAt: T0,
  ...patch,
})

const refund = (patch: Partial<Refund> = {}): Refund => ({
  id: 're_1',
  kind: 'refund',
  orderId: 'ord_1',
  status: 'succeeded',
  amount: 1000,
  currency: 'usd',
  reason: null,
  createdAt: T0 + DAY,
  updatedAt: T0 + DAY,
  ...patch,
})

type Event = Args['events'][number]
const updated = (state: ProviderSubscription, version: number, provider: Args['provider'] = 'polar'): Event => ({ type: 'subscription.updated', subscription: state, entityId: entity, provider, version, source: 'delivery' })
const paid = (state: ProviderOrder, version: number, provider: Args['provider'] = 'polar'): Event => ({ type: 'order.paid', order: state, entityId: entity, provider, version, source: 'delivery' })
const refunded = (state: Refund, version: number): Event => ({ type: 'order.refunded', refund: state, provider: 'polar', version, source: 'delivery' })

const apply = (deliveryId: string, events: Event[], rest: Partial<Args> = {}) =>
  t.mutation(api.pipeline.applyDelivery, { provider: 'polar', deliveryId, receivedAt: Date.now(), events, catalog, ...rest })

/** A provider's customer linked to an entity. */
const link = (provider: Args['provider'], entityId: string, customerId = 'cus_1') => t.run(async ctx => ctx.db.insert('billingCustomers', { provider, customerId, entityId, kind: 'user', createdAt: T0 }))

/** The state as the provider's read answers it. */
const asRead = (event: Event): never => ({ ...event, source: 'read' }) as never

/** A subscription's first sight: never inserted from a delivery alone, so the delivery asks for a read and the second call carries it. */
async function known(deliveryId: string, state: ProviderSubscription, version: number, events: Event[] = [], provider: Args['provider'] = 'polar') {
  // Dodo's and Creem's customer linked already, by the checkout it paid through (S15).
  if (provider === 'dodo' || provider === 'creem') await link(provider, entity)
  const delivered = [updated(state, version, provider), ...events]
  const asked = await apply(deliveryId, delivered, { provider })
  expect(asked).toMatchObject({ outcomes: expect.arrayContaining(['refetch']), claimed: false, refetch: [{ kind: 'subscription', id: state.id }] })
  return apply(deliveryId, delivered, { provider, reads: [asRead(updated(state, version, provider))] })
}

const row = () => t.run(async ctx => ctx.db.query('billingSubscriptions').first())
const effects = () => t.run(async ctx => (await ctx.db.query('billingEffects').collect()).map(effect => effect.effectId))
const log = () => t.run(async ctx => (await ctx.db.query('webhookDeliveries').collect()).map(entry => [entry.deliveryId, entry.outcome]))
const balance = () => t.run(async ctx => (await ctx.db.query('billingEntitlements').first())?.meters.find((meter: { meterId: string }) => meter.meterId === 'credits')?.balance ?? 0)
/** The grants still open, as `[externalId, amount]`. */
const openGrants = () => t.run(async ctx => (await ctx.db.query('billingCreditGrants').collect()).filter(grant => !grant.closed && !grant.revoked).map(grant => [grant.externalId, grant.amount]))

describe('applyDelivery: the claim', () => {
  test('a delivery writes its rows, its effects and its claim at once; its redelivery is a duplicate that writes nothing', async () => {
    const first = await known('wh_1', subscription(), T0)
    expect(first).toMatchObject({ duplicate: false, outcomes: ['applied'], claimed: true, refetch: [] })
    expect(first.effects).toBeGreaterThan(0)
    expect(await row()).toMatchObject({ subscriptionId: 'sub_1', entityId: entity, status: 'active', createdAt: expect.any(Number) })
    expect(await log()).toEqual([['wh_1', 'ok']])

    const written = await effects()
    expect(await apply('wh_1', [updated(subscription({ status: 'past_due' }), T0 + 1)])).toMatchObject({ duplicate: true, claimed: true, effects: 0 })
    expect((await row())?.status).toBe('active')
    expect(await effects()).toEqual(written)
  })

  test('a claim is kept by its age, not by a count: a redelivery after a thousand other deliveries is still a duplicate', async () => {
    await known('wh_old', subscription(), T0)
    await t.run(async (ctx) => {
      for (let i = 0; i < 1000; i++) await ctx.db.insert('webhookDeliveries', { service: 'email', deliveryId: `m_${i}`, outcome: 'ok', receivedAt: Date.now() })
    })
    expect((await apply('wh_old', [updated(subscription(), T0)])).duplicate).toBe(true)
  })
})

describe('applyDelivery: #292 interleavings through the real mutation', () => {
  test('an older state delivered after a newer one is stale: the newer period stays, nothing is announced again', async () => {
    const renewed = subscription({ currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY, updatedAt: T0 + 30 * DAY })
    await known('wh_new', renewed, T0 + 30 * DAY)
    const before = await effects()

    // The older `subscription.paid`-shaped state, delivered late.
    const late = await apply('wh_late', [updated(subscription(), T0), paid(order(), T0)])
    expect(late.outcomes).toEqual(['stale', 'applied'])
    expect(await row()).toMatchObject({ currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY })
    expect((await effects()).filter(id => id.startsWith('sub:'))).toEqual(before.filter(id => id.startsWith('sub:')))
    // The late order of the earlier period is stored and announced, and grants nothing: no plan credits keyed to a period the subscription left.
    expect(await effects()).toContain('order:polar:ord_1:paid')
    expect([await balance(), await openGrants()]).toEqual([0, []])
  })

  test('a late first-seen order of the previous period grants and closes nothing; its refund keeps the balance', async () => {
    const renewed = subscription({ currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY, updatedAt: T0 + 30 * DAY })
    const current = order({ id: 'ord_2', reason: 'subscription_cycle', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY, paidAt: T0 + 30 * DAY })
    await known('wh_1', renewed, T0 + 30 * DAY, [paid(current, T0 + 30 * DAY)])
    expect([await balance(), await openGrants()]).toEqual([100, [['order:polar:ord_2:credits', 100]]])

    expect((await apply('wh_late', [paid(order(), T0)])).outcomes).toEqual(['applied'])
    expect(await effects()).toContain('order:polar:ord_1:paid')
    expect([await balance(), await openGrants()]).toEqual([100, [['order:polar:ord_2:credits', 100]]])

    expect((await apply('wh_r', [refunded(refund(), T0 + 31 * DAY)])).outcomes).toEqual(['applied'])
    expect([await balance(), await openGrants()]).toEqual([100, [['order:polar:ord_2:credits', 100]]])
  })

  test('a repeated past_due under a new delivery id is unchanged: one `subscription.past_due` effect, not two', async () => {
    await known('wh_1', subscription(), T0)
    const due = subscription({ status: 'past_due', updatedAt: T0 + DAY })
    expect((await apply('wh_2', [updated(due, T0 + DAY)])).outcomes).toEqual(['applied'])
    // The provider says it again: a retry of the charge, a second event, the same state.
    expect((await apply('wh_3', [updated(due, T0 + DAY)])).outcomes).toEqual(['unchanged'])
    // And again under a newer version, the state the same: the row takes the version, nothing is announced.
    expect((await apply('wh_4', [updated({ ...due, updatedAt: T0 + 2 * DAY }, T0 + 2 * DAY)])).outcomes).toEqual(['unchanged'])
    expect(await row()).toMatchObject({ status: 'past_due', providerUpdatedAt: T0 + 2 * DAY })
    expect((await effects()).filter(id => id.includes('past_due'))).toHaveLength(1)
    expect(await log()).toEqual([['wh_1', 'ok'], ['wh_2', 'ok'], ['wh_3', 'ok'], ['wh_4', 'ok']])
  })

  test('on a refetch provider, the late delivery reads the current state: never back to the older one', async () => {
    await known('wh_a', subscription({ status: 'past_due' }), T0 + 2 * DAY, [], 'dodo')
    // Dodo's late `subscription.active`: no version of its own, so it asks for a read.
    const asked = await apply('wh_b', [{ type: 'refetch', provider: 'dodo', kind: 'subscription', id: 'sub_1' }], { provider: 'dodo' })
    expect(asked).toMatchObject({ outcomes: ['refetch'], claimed: false, refetch: [{ kind: 'subscription', id: 'sub_1' }] })
    expect(await log()).toEqual([['wh_a', 'ok']])

    const done = await apply('wh_b', [{ type: 'refetch', provider: 'dodo', kind: 'subscription', id: 'sub_1' }], { provider: 'dodo', reads: [asRead(updated(subscription({ status: 'past_due' }), T0 + 3 * DAY, 'dodo'))] })
    expect(done).toMatchObject({ claimed: true, outcomes: ['unchanged'] })
    expect((await row())?.status).toBe('past_due')
  })
})

describe('applyDelivery: the outbox', () => {
  test('an effect is inserted once by its id: one the outbox already holds, even run and done, is not written again', async () => {
    await t.run(async ctx => ctx.db.insert('billingEffects', { effectId: 'order:polar:ord_1:paid', kind: 'order.paid', provider: 'polar', entityId: entity, data: {}, status: 'done', attempts: 1, nextAttemptAt: T0, createdAt: T0, doneAt: T0 }))
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    expect((await effects()).filter(id => id === 'order:polar:ord_1:paid')).toHaveLength(1)
  })
})

describe('applyDelivery: the two-phase read', () => {
  test('an event that asks for a read writes nothing and claims nothing; the call with the read applies it', async () => {
    const asked = await apply('wh_1', [{ type: 'refetch', provider: 'stripe', kind: 'subscription', id: 'sub_1' }], { provider: 'stripe' })
    expect(asked).toEqual({ duplicate: false, outcomes: ['refetch'], effects: 0, refetch: [{ kind: 'subscription', id: 'sub_1' }], claimed: false })
    expect(await row()).toBeNull()
    expect(await effects()).toEqual([])
    expect(await log()).toEqual([])

    const done = await apply('wh_1', [{ type: 'refetch', provider: 'stripe', kind: 'subscription', id: 'sub_1' }], { provider: 'stripe', reads: [asRead(updated(subscription(), Date.now(), 'stripe'))] })
    expect(done).toMatchObject({ claimed: true, outcomes: ['applied'] })
    expect(await row()).toMatchObject({ provider: 'stripe', status: 'active' })
  })

  test('an unknown subscription of the free product answers `free` with no read and no row', async () => {
    const result = await apply('wh_1', [{ type: 'refetch', provider: 'dodo', kind: 'subscription', id: 'sub_free', productId: 'prod_free' }], { provider: 'dodo' })
    expect(result).toMatchObject({ outcomes: ['free'], refetch: [], claimed: true })
    expect(await row()).toBeNull()
  })
})

describe('applyDelivery: whose delivery it is (S15)', () => {
  test('an unknown customer is linked to an entity the app holds, as that entity\'s kind', async () => {
    await known('wh_1', subscription(), T0)
    const links = await t.run(async ctx => ctx.db.query('billingCustomers').collect())
    expect(links).toEqual([expect.objectContaining({ provider: 'polar', customerId: 'cus_1', entityId: entity, kind: 'user' })])
  })

  test('an entity the app does not hold is refused: nothing written, logged `refused`, not claimed, so a resend runs again', async () => {
    const stranger = { ...updated(subscription(), T0), entityId: 'not-an-entity' } as Event
    const result = await apply('wh_1', [stranger])
    expect(result).toMatchObject({ outcomes: ['refused'], claimed: false })
    expect(await row()).toBeNull()
    expect(await t.run(async ctx => ctx.db.query('billingCustomers').collect())).toEqual([])
    expect(await log()).toEqual([['wh_1', 'refused']])
    // A code, never free text (S9).
    expect(await t.run(async ctx => (await ctx.db.query('webhookDeliveries').first())?.note)).toBe('entity_refused')
    // The claim was not consumed: the resend is applied, not a duplicate.
    expect((await apply('wh_1', [updated(subscription(), T0)])).outcomes).toEqual(['refetch'])
  })

  test('a customer linked to another entity refuses an event that names this one', async () => {
    const other = await t.run(async ctx => ctx.db.insert('user', { name: 'Bo Example', email: 'bo@resend.dev', emailVerified: true, createdAt: T0, updatedAt: T0 }))
    await t.run(async ctx => ctx.db.insert('billingCustomers', { provider: 'polar', customerId: 'cus_1', entityId: other, kind: 'user', createdAt: T0 }))
    expect((await apply('wh_1', [updated(subscription(), T0)])).outcomes).toEqual(['refused'])
  })
})

describe('what a person must look at', () => {
  /** The alerts scheduled so far, as they are raised. */
  const alerts = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('alerts')).map(job => (job.args[0] as { alert: { kind: string, key: string, period: string, message: string, data: Record<string, unknown> } }).alert))

  test('a paid order that gave nobody anything raises the alert, and names nobody', async () => {
    const stranger = { ...paid(order({ subscriptionId: null, reason: 'purchase' }), T0), entityId: 'not-an-entity' } as Event
    expect((await apply('wh_1', [stranger])).outcomes).toEqual(['refused'])
    const [alert] = await alerts()
    expect(alert).toMatchObject({ kind: 'needs_attention', key: 'needs_attention:billing_delivery', data: { cause: 'billing_delivery' } })
    expect(JSON.stringify(alert)).not.toMatch(/not-an-entity|cus_1|ord_1|wh_1/)
  })

  test('so does an order the provider could not be read about', async () => {
    await apply('wh_1', [], { unreadable: [{ providerType: 'order.paid', objectId: 'ord_1', kind: 'order' }] })
    expect((await alerts()).map(alert => alert.key)).toEqual(['needs_attention:billing_delivery'])
  })

  test('a subscription\'s refused state, a free order, an erased buyer\'s and a rebuild raise none', async () => {
    const lost = (patch: Partial<ProviderOrder>, entityId = 'not-an-entity') => ({ ...paid(order({ subscriptionId: null, reason: 'purchase', ...patch }), T0), entityId }) as Event
    await t.run(async ctx => ctx.db.insert('billingDeletions', { entityId: 'erased', at: T0 }))
    await apply('wh_1', [{ ...updated(subscription(), T0), entityId: 'not-an-entity' } as Event])
    await apply('wh_2', [lost({ amount: 0 })])
    await apply('wh_3', [lost({}, 'erased')])
    await apply('wh_4', [lost({})], { quiet: true })
    expect(await alerts()).toEqual([])
  })

  test('an effect out of attempts raises it once the last one failed', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    await t.run(async (ctx) => {
      for (const effect of await ctx.db.query('billingEffects').collect()) await ctx.db.patch('billingEffects', effect._id, { attempts: effect.effectId === 'order:polar:ord_1:paid' ? 4 : 0 })
    })
    const { leaseUntil, effects: leased } = await t.mutation(api.pipeline.leaseEffects, {})
    for (const effect of leased) await t.mutation(api.pipeline.settleEffect, { effectId: effect.effectId, leaseUntil, errorCode: 'unexpected' })
    expect((await alerts()).map(alert => alert.key)).toEqual(['needs_attention:billing_effect'])
  })
})

describe('when a subscription started', () => {
  const bought = T0 - 400 * DAY
  const stored = () => t.run(async ctx => ctx.db.query('billingSubscriptions').first())
  const read = (state: ProviderSubscription, version: number): Event => ({ ...updated(state, version), source: 'read' } as Event)

  test('is the provider\'s own date, however late the app first saw it', async () => {
    await link('polar', entity)
    await apply('resync', [read(subscription({ startedAt: bought }), T0)], { quiet: true })
    expect(await stored()).toMatchObject({ startedAt: bought, createdAt: bought })
  })

  test('a row stored without it takes it from the next state that names it, with nothing said to anyone', async () => {
    await link('polar', entity)
    await apply('resync', [read(subscription(), T0)], { quiet: true })
    expect((await stored())?.createdAt).toBeGreaterThan(T0)
    const before = await t.run(async ctx => (await ctx.db.query('billingEffects').collect()).length)
    expect((await apply('again', [read(subscription({ startedAt: bought }), T0)])).outcomes).toEqual(['applied'])
    expect(await stored()).toMatchObject({ startedAt: bought, createdAt: bought })
    expect(await t.run(async ctx => (await ctx.db.query('billingEffects').collect()).length)).toBe(before)
    // A state that leaves it out keeps it.
    await apply('later', [read(subscription({ amount: 900 }), T0 + 1)])
    expect(await stored()).toMatchObject({ amount: 900, startedAt: bought, createdAt: bought })
  })
})

describe('applyDelivery: what could not be read (rule 18)', () => {
  test('an unreadable event is logged with its object, never claimed, and the doctor lists it', async () => {
    const result = await apply('wh_1', [], { unreadable: [{ providerType: 'subscription.updated', objectId: 'sub_9' }] })
    expect(result.claimed).toBe(false)
    expect(await log()).toEqual([['wh_1', 'unreadable']])
    // The note is a code; the objects keep a field of their own.
    expect(await t.run(async ctx => (await ctx.db.query('webhookDeliveries').first())?.note)).toBe('unreadable_object')
    expect(await t.query(api.pipeline.unreadableDeliveries, { since: 0 })).toEqual([
      expect.objectContaining({ deliveryId: 'wh_1', objects: 'subscription.updated sub_9' }),
    ])
  })

  test('one sent again is handled in full, and the doctor lists it no more', async () => {
    const lost = () => apply('wh_1', [], { unreadable: [{ providerType: 'subscription.updated', objectId: 'sub_9' }] })
    await lost()
    // Sent again and still unreadable: one delivery, listed once.
    await lost()
    expect(await t.query(api.pipeline.unreadableDeliveries, { since: 0 })).toHaveLength(1)
    expect(await known('wh_1', subscription(), T0)).toMatchObject({ duplicate: false, outcomes: ['applied'], claimed: true })
    expect(await t.query(api.pipeline.unreadableDeliveries, { since: 0 })).toEqual([])
  })

  test('the doctor\'s list reads only unreadable billing rows: a log full of other services and outcomes stays out of its reads', async () => {
    const limited = convexTest({ schema, modules: component.modules, transactionLimits: { documentsRead: 50 } })
    await limited.run(async (ctx) => {
      for (const index of [1, 2, 3]) await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: `wh_${index}`, outcome: 'unreadable', note: 'unreadable_object', objects: `order.paid ord_${index}`, receivedAt: T0 + index })
      // Newer than all three: what a scan by time alone would read first.
      for (let index = 0; index < 400; index++) {
        await ctx.db.insert('webhookDeliveries', { service: index % 2 ? 'email' : 'billing', deliveryId: `other_${index}`, outcome: index % 2 ? 'unreadable' : 'ok', receivedAt: T0 + 1000 + index })
      }
    })
    expect((await limited.query(api.pipeline.unreadableDeliveries, { since: 0, limit: 10 })).map(row => row.deliveryId)).toEqual(['wh_3', 'wh_2', 'wh_1'])
    expect((await limited.query(api.pipeline.unreadableDeliveries, { since: T0 + 2 })).map(row => row.deliveryId)).toEqual(['wh_3', 'wh_2'])
  })

  test('the doctor\'s data: the last 30 days\' unreadable deliveries, counted, the latest first, each object they named once', async () => {
    const now = T0 + 40 * DAY
    await t.run(async (ctx) => {
      await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: 'wh_old', outcome: 'unreadable', note: 'unreadable_object', objects: 'order.paid ord_old', receivedAt: now - 31 * DAY })
      await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: 'wh_a', type: 'subscription.updated', outcome: 'unreadable', note: 'unreadable_object', objects: 'subscription.updated sub_9', receivedAt: now - 2 * DAY })
      await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: 'wh_b', outcome: 'unreadable', note: 'unreadable_object', objects: 'subscription.updated sub_9, order.paid ord_2', receivedAt: now - DAY })
    })
    const read = async (now: number) => unreadableDeliveriesOf(await t.query(api.pipeline.unreadableDeliveries, { since: now - UNREADABLE_WINDOW_MS, limit: UNREADABLE_READ }))
    expect(await read(now)).toEqual({ count: 2, latestAt: now - DAY, objects: ['subscription.updated sub_9', 'order.paid ord_2'] })
    // None in the window: the finding passes.
    expect((await read(now + 30 * DAY)).count).toBe(0)
  })
})

describe('applyDelivery: the ledger, in the same transaction', () => {
  test('a paid order grants its product\'s credits once; a full refund takes them back; a pack stays', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    expect(await balance()).toBe(100)
    await apply('wh_2', [paid(order({ id: 'ord_pack', productId: 'prod_pack', subscriptionId: null, reason: 'purchase' }), T0)])
    expect(await balance()).toBe(150)
    // A redelivery of the same order under a new id grants nothing more.
    await apply('wh_3', [paid(order(), T0)])
    expect(await balance()).toBe(150)

    await apply('wh_4', [refunded(refund(), T0 + DAY)])
    expect(await balance()).toBe(50)
    expect(await effects()).toEqual(expect.arrayContaining(['order:polar:ord_1:paid', 'refund:polar:re_1:order.refunded']))
  })

  test('the next period\'s paid order replaces the plan\'s credits instead of adding to them', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const next = subscription({ currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY, updatedAt: T0 + 30 * DAY })
    await apply('wh_2', [updated(next, T0 + 30 * DAY), paid(order({ id: 'ord_2', reason: 'subscription_cycle', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY, paidAt: T0 + 30 * DAY }), T0 + 30 * DAY)])
    expect(await balance()).toBe(100)
  })

  describe('a yearly plan\'s next month, after a change inside the year charged the difference', () => {
    const YEAR = 365 * DAY
    const provider = 'stripe' as const
    const none = { ...catalog, credits: [] }
    const month = (start: number) => t.mutation(api.ledger.grantCredits, {
      userId: entity, meterId: 'credits', amount: 100, externalId: `cycle:sub_1:pro:${start}`, source: 'plan', rollover: false, cycleStart: start, cycleEnd: start + 30 * DAY,
      keep: [`cycle:sub_1:pro:${start}`], paidBy: { subscriptionId: 'sub_1', since: T0 - DAY },
    })
    const back = (orderId: string, amount: number) => {
      const at = Date.now()
      return apply(`wh_${orderId}_back`, [{ ...refunded(refund({ id: `re_${orderId}`, orderId, amount, createdAt: at, updatedAt: at }), at), provider } as Event], { catalog: none, provider })
    }
    beforeEach(async () => {
      await link(provider, entity)
      const state = subscription({ productId: 'prod_pro_year', currentPeriodEnd: T0 + YEAR, amount: 12_000 })
      await apply('wh_year', [updated(state, T0, provider), paid(order({ id: 'ord_year', productId: 'prod_basic_year', amount: 9_600, periodEnd: T0 + YEAR }), T0, provider)], { catalog: none, provider, reads: [asRead(updated(state, T0, provider))] })
      vi.setSystemTime(T0 + 10 * DAY)
      await apply('wh_change', [paid(order({ id: 'ord_change', productId: 'prod_pro_year', reason: 'subscription_update', amount: 2_400, periodEnd: T0 + YEAR, paidAt: T0 + 10 * DAY }), T0 + 10 * DAY, provider)], { catalog: none, provider })
      vi.setSystemTime(T0 + 31 * DAY)
    })

    test('comes less the difference\'s share, once that alone was refunded', async () => {
      await back('ord_change', 2_400)
      await month(T0 + 30 * DAY)
      expect(await balance()).toBe(80)
    })

    test('comes less the year\'s share once the year\'s charge was refunded, and not at all once both were', async () => {
      await back('ord_year', 9_600)
      await month(T0 + 30 * DAY)
      expect(await balance()).toBe(20)
      await back('ord_change', 2_400)
      vi.setSystemTime(T0 + 61 * DAY)
      expect(await month(T0 + 60 * DAY)).toMatchObject({ granted: false })
    })
  })

  describe('a yearly plan\'s month before any order of its period', () => {
    const YEAR = 365 * DAY
    const provider = 'dodo' as const
    const none = { ...catalog, credits: [] }
    /** The cycle's grant of the month a period starts with. */
    const month = (period: number, trialEnd?: number) => t.mutation(api.ledger.grantCredits, {
      userId: entity, meterId: 'credits', amount: 100, externalId: `cycle:sub_1:pro:${period}`, source: 'plan', rollover: false, cycleStart: period, cycleEnd: period + 30 * DAY,
      keep: [`cycle:sub_1:pro:${period}`], paidBy: { subscriptionId: 'sub_1', since: period - DAY, ...(trialEnd === undefined ? {} : { trialEnd }) },
    })
    /** The subscription in a period from `at`, and the order the one before was paid with, when there was one. */
    const inPeriod = async (at: number, before?: Partial<ProviderOrder>) => {
      await link(provider, entity)
      const state = subscription({ productId: 'prod_pro_year', currentPeriodStart: at, currentPeriodEnd: at + YEAR, amount: 12_000 })
      await apply('wh_sub', [updated(state, T0, provider)], { catalog: none, provider, reads: [asRead(updated(state, T0, provider))] })
      if (before) await apply('wh_before', [paid(order({ id: 'ord_before', productId: 'prod_pro_year', amount: 12_000, periodEnd: T0 + YEAR, ...before }), T0, provider)], { catalog: none, provider })
      vi.setSystemTime(at)
    }

    test.each([
      ['a first period comes at once: it is active once paid', 0, undefined, undefined, true],
      ['one a trial went before waits', 7 * DAY, undefined, 7 * DAY, false],
      ['one the trial\'s own order of nothing ran up to waits', 7 * DAY, { amount: 0, periodEnd: T0 + 7 * DAY }, 7 * DAY, false],
      ['one that began as the trial was ended early waits, though the trial\'s order of nothing runs on', 7 * DAY, { amount: 0, periodEnd: T0 + 14 * DAY }, 7 * DAY, false],
      ['one a change started inside a year a discount made free comes at once', 40 * DAY, { amount: 0 }, undefined, true],
      ['so does one a change started inside a free year that followed a trial', 40 * DAY, { amount: 0, paidAt: T0 + 7 * DAY, periodEnd: T0 + 7 * DAY + YEAR }, 7 * DAY, true],
      ['a renewal waits', YEAR, {}, undefined, false],
      ['a renewal that starts moments before the last one ended waits', YEAR - 1000, {}, undefined, false],
      ['a renewal of an order that names no period waits', YEAR, { periodStart: null, periodEnd: null }, undefined, false],
      ['one a change started inside the paid year comes at once', 40 * DAY, {}, undefined, true],
      ['so does one a change started after a trial and its paid year began', 40 * DAY, {}, 7 * DAY, true],
    ] as const)('%s', async (_, start, before, trialEnd, granted) => {
      await inPeriod(T0 + start, before)
      expect(await month(T0 + start, trialEnd && T0 + trialEnd)).toMatchObject({ granted })
      if (granted) return
      await apply('wh_paid', [paid(order({ id: 'ord_now', productId: 'prod_pro_year', reason: 'subscription_cycle', amount: 12_000, periodStart: T0 + start, periodEnd: T0 + start + YEAR, paidAt: T0 + start, updatedAt: T0 + start }), T0 + start, provider)], { catalog: none, provider })
      expect(await month(T0 + start, trialEnd && T0 + trialEnd)).toMatchObject({ granted: true })
    })
  })

  describe.each(['polar', 'stripe', 'dodo', 'creem'] as const)('a change of plan that keeps the paid period, on %s', (provider) => {
    const END = T0 + 30 * DAY
    const units: Record<string, number> = { prod_pro: 100, prod_max: 400, prod_ultra: 1000, prod_small: 20 }
    const plans = { free: ['prod_free'], owned: [], credits: [...Object.entries(units).map(([productId, credits]) => ({ productId, meterId: 'credits', units: credits, source: 'plan' as const, rollover: false })), { productId: 'prod_max', meterId: 'exports', units: 10, source: 'plan' as const, rollover: false }] }
    const spend = (spent: number) => t.run(async (ctx) => {
      const row = (await ctx.db.query('billingEntitlements').first())!
      await ctx.db.patch('billingEntitlements', row._id, { meters: row.meters.map((meter: { meterId: string, balance: number, consumedUnits: number }) => meter.meterId === 'credits' ? { ...meter, consumedUnits: meter.consumedUnits + spent, balance: meter.balance - spent } : meter) })
    })
    const meter = (meterId: string) => t.run(async ctx => (await ctx.db.query('billingEntitlements').first())?.meters.find((entry: { meterId: string }) => entry.meterId === meterId))
    const on = (productId: string, at: number, patch: Partial<ProviderSubscription> = {}) => updated(subscription({ productId, updatedAt: at, ...patch }), at, provider)
    // Creem's word for a change's charge is a renewal's, for a trial's too: only the period tells them apart.
    const reason = provider === 'creem' ? 'subscription_cycle' as const : 'subscription_update' as const
    const charge = (id: string, productId: string, at: number, patch: Partial<ProviderOrder> = {}) => paid(order({ id, productId, reason, amount: 700, periodStart: at, periodEnd: END, paidAt: at, updatedAt: at, ...patch }), at, provider)
    const start = () => known('wh_1', subscription(), T0, [paid(order(), T0, provider)], provider)
    const change = async (id: string, productId: string, day: number) => {
      const at = T0 + day * DAY
      vi.setSystemTime(at)
      await apply(`wh_${id}`, [on(productId, at), charge(id, productId, at)], { catalog: plans, provider })
      return balance()
    }
    const giveBack = async (orderId: string, amount: number, day: number) => {
      const at = T0 + day * DAY
      vi.setSystemTime(at)
      await apply(`wh_re_${orderId}_${amount}`, [{ ...refunded(refund({ id: `re_${orderId}_${amount}`, orderId, amount, createdAt: at, updatedAt: at }), at), provider } as Event], { catalog: plans, provider })
      return balance()
    }

    test('keeps what was left and adds the difference for the time left, rounded up; the last day buys a day', async () => {
      await start()
      await spend(70)
      expect(await change('ord_max', 'prod_max', 15)).toBe(30 + 150)
      expect(await change('ord_ultra', 'prod_ultra', 29)).toBe(180 + 20)
      // What it shows beside them stays the period's.
      expect(await meter('credits')).toMatchObject({ cycleStart: T0, cycleEnd: END })
    })

    test('rounds a part of a credit up', async () => {
      await start()
      // 300 for 29 days less an hour, of 30: 289.58.
      expect(await change('ord_max', 'prod_max', 1 + 1 / 24)).toBe(100 + 290)
    })

    test('an equal or a smaller plan adds nothing, and neither does coming back', async () => {
      await start()
      await spend(40)
      expect(await change('ord_small', 'prod_small', 3)).toBe(60)
      expect(await change('ord_back', 'prod_pro', 4)).toBe(60)
      expect(await change('ord_max', 'prod_max', 15)).toBe(210)
      expect(await change('ord_down', 'prod_pro', 16)).toBe(210)
      expect(await change('ord_up', 'prod_max', 17)).toBe(210)
    })

    test('counts each meter on its own: one the plan before had no credits on gets its share', async () => {
      await start()
      await change('ord_max', 'prod_max', 15)
      // Creem's charge does not say it is a change: the other plan's order in the period does.
      expect(await meter('exports')).toMatchObject({ balance: 5 })
    })

    test('the renewal after it grants the new plan whole, and nothing of the period before it stays', async () => {
      await start()
      await change('ord_max', 'prod_max', 15)
      vi.setSystemTime(END)
      const next = { currentPeriodStart: END, currentPeriodEnd: END + 30 * DAY }
      await apply('wh_next', [on('prod_max', END, next), charge('ord_next', 'prod_max', END, { reason: 'subscription_cycle', periodEnd: END + 30 * DAY })], { catalog: plans, provider })
      expect(await balance()).toBe(400)
      expect((await openGrants()).filter(([key]) => String(key).endsWith(':credits'))).toEqual([[`order:${provider}:ord_next:credits`, 400]])
    })

    test('a refund of its order takes back what it added alone, in full or in part, and of the first order what that one granted', async () => {
      await start()
      await change('ord_max', 'prod_max', 15)
      expect(await giveBack('ord_max', 350, 16)).toBe(100 + 75)
      expect(await giveBack('ord_max', 700, 17)).toBe(100)
      // The plan it left the person on counts still: the next change was charged the difference to it.
      expect(await change('ord_ultra', 'prod_ultra', 20)).toBe(100 + 200)
      expect(await giveBack('ord_1', 1000, 21)).toBe(200)
    })

    test('a change that was refunded, left and paid again adds its difference again', async () => {
      await start()
      await change('ord_max', 'prod_max', 15)
      await giveBack('ord_max', 700, 16)
      expect(await change('ord_down', 'prod_pro', 17)).toBe(100)
      expect(await change('ord_again', 'prod_max', 20)).toBe(200)
    })

    test('comes to the same whatever order its deliveries land in, and however often', async () => {
      const at = (day: number) => T0 + day * DAY
      const land = async (ids: string[]) => {
        t = convexTest(schema, component.modules)
        resendComponent.register(t, 'resend')
        entity = await t.run(async ctx => ctx.db.insert('user', { name: 'Ada Example', email: 'ada@resend.dev', emailVerified: true, createdAt: T0, updatedAt: T0 }))
        await link(provider, entity)
        vi.setSystemTime(at(20) + 1000)
        const orders: Record<string, Event> = { ord_1: paid(order(), T0, provider), ord_max: charge('ord_max', 'prod_max', at(10)), ord_ultra: charge('ord_ultra', 'prod_ultra', at(20)) }
        // The provider answers what the subscription is by now.
        for (const id of [...ids, ...ids]) await apply(`wh_${id}`, [orders[id]!], { catalog: plans, provider, reads: [asRead(on('prod_ultra', at(20)))] })
        for (const id of ids) await apply(`wh_again_${id}`, [orders[id]!], { catalog: plans, provider, reads: [asRead(on('prod_ultra', at(20)))] })
        return balance()
      }
      // 100, then 300 for 20 of 30 days, then 600 for 10.
      expect(await land(['ord_1', 'ord_max', 'ord_ultra'])).toBe(500)
      expect(await land(['ord_1', 'ord_ultra', 'ord_max'])).toBe(500)
      // Creem does not say that a charge which lands before the period's first one is a change: it grants its plan whole.
      if (provider === 'creem') return
      for (const ids of [['ord_max', 'ord_1', 'ord_ultra'], ['ord_max', 'ord_ultra', 'ord_1'], ['ord_ultra', 'ord_1', 'ord_max'], ['ord_ultra', 'ord_max', 'ord_1']]) {
        const left = await land(ids)
        // Each charge rounds in the person's favour on its own.
        expect(left).toBeGreaterThanOrEqual(500)
        expect(left).toBeLessThanOrEqual(502)
      }
    })

    test('in a trial it adds the difference for the trial\'s time left, and the first payment grants the plan whole', async () => {
      const trialEnd = T0 + 10 * DAY
      const trial = { status: 'trialing' as const, trialEnd, currentPeriodEnd: trialEnd }
      await known('wh_1', subscription(trial), T0, [paid(order({ amount: 0, periodEnd: trialEnd }), T0, provider)], provider)
      await spend(100)
      vi.setSystemTime(T0 + 5 * DAY)
      await apply('wh_max', [on('prod_max', T0 + 5 * DAY, trial), charge('ord_max', 'prod_max', T0 + 5 * DAY, { amount: 0, periodEnd: trialEnd })], { catalog: plans, provider })
      expect(await balance()).toBe(150)
      vi.setSystemTime(trialEnd)
      const first = { status: 'active' as const, trialEnd, currentPeriodStart: trialEnd, currentPeriodEnd: trialEnd + 30 * DAY }
      await apply('wh_paid', [on('prod_max', trialEnd, first), charge('ord_paid', 'prod_max', trialEnd, { reason: 'subscription_cycle', amount: 4000, periodEnd: trialEnd + 30 * DAY })], { catalog: plans, provider })
      expect(await balance()).toBe(400)
    })

    test('a change that starts a new period, paid in full, grants the new plan whole', async () => {
      await start()
      await spend(10)
      const at = T0 + 15 * DAY
      vi.setSystemTime(at)
      const next = { currentPeriodStart: at, currentPeriodEnd: at + 30 * DAY }
      await apply('wh_max', [on('prod_max', at, next), charge('ord_max', 'prod_max', at, { periodEnd: at + 30 * DAY })], { catalog: plans, provider })
      expect(await balance()).toBe(400)
    })
  })

  describe('a plan left and taken again while its paid time runs', () => {
    const plans = { ...catalog, credits: [...catalog.credits, { productId: 'prod_basic', meterId: 'credits', units: 20, source: 'plan' as const, rollover: false }] }
    const spend = (units: number) => t.run(async (ctx) => {
      const row = (await ctx.db.query('billingEntitlements').first())!
      await ctx.db.patch('billingEntitlements', row._id, { meters: row.meters.map((meter: { balance: number, consumedUnits: number }) => ({ ...meter, consumedUnits: meter.consumedUnits + units, balance: meter.balance - units })) })
    })
    /** The subscription on `productId` from `at`, with the charge of the difference. `period`: a provider that starts a new period with the change. */
    const change = async (id: string, productId: string, at: number, period: { currentPeriodStart: number, currentPeriodEnd: number } = { currentPeriodStart: T0, currentPeriodEnd: T0 + 30 * DAY }) => {
      vi.setSystemTime(at)
      await apply(`wh_${id}`, [
        updated(subscription({ productId, ...period, updatedAt: at }), at),
        paid(order({ id, productId, reason: 'subscription_update', amount: 10, periodStart: at, periodEnd: period.currentPeriodEnd, paidAt: at, updatedAt: at }), at),
      ], { catalog: plans })
      return balance()
    }

    test('keeps what was left of the period\'s credits, however often the plan is switched, and adds none', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await spend(70)
      expect(await change('ord_a', 'prod_basic', T0 + 2 * DAY)).toBe(30)
      expect(await change('ord_b', 'prod_pro', T0 + 3 * DAY)).toBe(30)
      await spend(30)
      for (const [flip, productId] of ['prod_basic', 'prod_pro', 'prod_basic', 'prod_pro', 'prod_basic'].entries()) expect(await change(`ord_flip_${flip}`, productId, T0 + (4 + flip) * DAY)).toBe(0)
    })

    test('its own charge landing after the next plan\'s grants what that one did not count: the same credits as in order', async () => {
      await known('wh_1', subscription(), T0)
      // Basic for 28 of the 30 days, as nothing says yet what the plan before it gave.
      expect(await change('ord_a', 'prod_basic', T0 + 2 * DAY)).toBe(19)
      await spend(5)
      // The provider is asked first, and says the subscription is on the next plan.
      const now = asRead(updated(subscription({ productId: 'prod_basic', updatedAt: T0 + 2 * DAY }), T0 + 2 * DAY))
      expect((await apply('wh_late', [paid(order(), T0)], { catalog: plans, reads: [now] })).outcomes).toEqual(['applied'])
      expect([await balance(), await openGrants()]).toEqual([95, [['order:polar:ord_a:credits', 19], ['order:polar:ord_1:credits', 81]]])
    })

    test('does so after a plan that has no credits of its own, which leaves the balance as it is', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await spend(100)
      for (const [flip, productId] of ['prod_plain', 'prod_pro', 'prod_plain', 'prod_pro'].entries()) expect(await change(`ord_flip_${flip}`, productId, T0 + (2 + flip) * DAY)).toBe(0)
      expect((await openGrants()).map(([, units]) => units)).toEqual([100])
    })

    test('adds none of a smaller plan\'s in between, where its own roll over', async () => {
      const rolling = { ...plans, credits: plans.credits.map(credit => credit.productId === 'prod_pro' ? { ...credit, rollover: true } : credit) }
      await apply('wh_1', [updated(subscription(), T0), paid(order(), T0)], { catalog: rolling, reads: [asRead(updated(subscription(), T0))] })
      expect(await balance()).toBe(100)
      const to = async (id: string, productId: string, day: number) => {
        const at = T0 + day * DAY
        vi.setSystemTime(at)
        await apply(`wh_${id}`, [updated(subscription({ productId, updatedAt: at }), at), paid(order({ id, productId, reason: 'subscription_update', amount: 10, periodStart: at, paidAt: at, updatedAt: at }), at)], { catalog: rolling })
        return balance()
      }
      for (const [flip, productId] of ['prod_basic', 'prod_pro', 'prod_basic', 'prod_pro'].entries()) expect(await to(`ord_${flip}`, productId, 2 + flip)).toBe(100)
    })

    test('does so where the change starts a new period too, and is granted whole once the time it was paid for is over', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await spend(100)
      const from = (day: number) => ({ currentPeriodStart: T0 + day * DAY, currentPeriodEnd: T0 + (day + 30) * DAY })
      expect(await change('ord_a', 'prod_basic', T0 + 2 * DAY, from(2))).toBe(20)
      expect(await change('ord_b', 'prod_pro', T0 + 3 * DAY, from(3))).toBe(0)
      expect(await change('ord_c', 'prod_basic', T0 + 4 * DAY, from(4))).toBe(20)
      expect(await change('ord_d', 'prod_pro', T0 + 33 * DAY, from(33))).toBe(100)
    })

    test('is granted whole by the renewal after it', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await spend(100)
      await change('ord_a', 'prod_basic', T0 + 2 * DAY)
      expect(await change('ord_b', 'prod_pro', T0 + 3 * DAY)).toBe(0)
      const at = T0 + 30 * DAY
      vi.setSystemTime(at)
      const next = { currentPeriodStart: at, currentPeriodEnd: at + 30 * DAY }
      await apply('wh_next', [updated(subscription({ ...next, updatedAt: at }), at), paid(order({ id: 'ord_next', reason: 'subscription_cycle', periodStart: at, periodEnd: at + 30 * DAY, paidAt: at, updatedAt: at }), at)], { catalog: plans })
      expect(await balance()).toBe(100)
    })

    test('gives its credits back with a refund of the order that paid for them', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await spend(40)
      await change('ord_a', 'prod_basic', T0 + 2 * DAY)
      expect(await change('ord_b', 'prod_pro', T0 + 3 * DAY)).toBe(60)
      await apply('wh_refund', [refunded(refund(), T0 + 4 * DAY)], { catalog: plans })
      expect(await balance()).toBe(0)
      // Refunded, the plan has nothing left to come back with.
      await change('ord_c', 'prod_basic', T0 + 5 * DAY)
      expect(await change('ord_d', 'prod_pro', T0 + 6 * DAY)).toBe(0)
    })

    test('gives back the same share with a refund in part, whether it comes before the plan is left or after it is back', async () => {
      const half = (at: number) => apply(`wh_half_${at}`, [refunded(refund({ amount: 500 }), at)], { catalog: plans })
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await spend(40)
      await change('ord_a', 'prod_basic', T0 + 2 * DAY)
      expect(await change('ord_b', 'prod_pro', T0 + 3 * DAY)).toBe(60)
      // Half of the 100 the order bought, not of the 60 that were left.
      await half(T0 + 4 * DAY)
      expect(await balance()).toBe(10)
      // Left and taken again once more, the share stays what it was.
      await change('ord_c', 'prod_basic', T0 + 5 * DAY)
      expect(await change('ord_d', 'prod_pro', T0 + 6 * DAY)).toBe(10)
    })

    test('a trial that ends early is no such change: its first payment grants the plan whole', async () => {
      await known('wh_1', subscription({ status: 'trialing', trialEnd: T0 + 14 * DAY, currentPeriodEnd: T0 + 14 * DAY }), T0, [paid(order({ amount: 0, periodEnd: T0 + 14 * DAY }), T0)])
      await spend(100)
      expect(await change('ord_paid', 'prod_pro', T0 + 3 * DAY, { currentPeriodStart: T0 + 3 * DAY, currentPeriodEnd: T0 + 33 * DAY })).toBe(100)
    })

    describe('a trial of a yearly plan', () => {
      const yearly: Args['catalog'] = { ...plans, credits: [...plans.credits.filter(credit => credit.productId !== 'prod_pro_year'), { productId: 'prod_pro_year', meterId: 'credits', units: 1200, monthUnits: 100, source: 'plan', rollover: false }] }
      const trialEnd = T0 + 14 * DAY
      const trial = { productId: 'prod_pro_year', status: 'trialing' as const, trialEnd, currentPeriodEnd: trialEnd }
      const start = () => apply('wh_1', [updated(subscription(trial), T0), paid(order({ productId: 'prod_pro_year', amount: 0, periodEnd: trialEnd }), T0)], { catalog: yearly, reads: [asRead(updated(subscription(trial), T0))] })
      const change = async (id: string, productId: string, at: number, amount: number, patch: Partial<ProviderSubscription>) => {
        vi.setSystemTime(at)
        const state = subscription({ ...trial, productId, ...patch, updatedAt: at })
        await apply(`wh_${id}`, [updated(state, at), paid(order({ id, productId, amount, reason: amount ? 'subscription_cycle' : 'subscription_update', periodStart: state.currentPeriodStart, periodEnd: state.currentPeriodEnd, paidAt: at, updatedAt: at }), at)], { catalog: yearly })
        return balance()
      }
      const paidYear = (at: number) => ({ status: 'active' as const, currentPeriodStart: at, currentPeriodEnd: at + 365 * DAY })

      test('gives one month of credits, and its first payment the year', async () => {
        await start()
        expect(await balance()).toBe(100)
        await spend(100)
        expect(await change('ord_paid', 'prod_pro_year', trialEnd, 12_000, paidYear(trialEnd))).toBe(1200)
      })

      test('gives the year with its first payment too when the plan was changed and taken back during the trial', async () => {
        await start()
        await spend(40)
        expect(await change('ord_a', 'prod_basic', T0 + 2 * DAY, 0, {})).toBeLessThanOrEqual(100)
        // Back in the trial, the month is as it was left.
        expect(await change('ord_b', 'prod_pro_year', T0 + 3 * DAY, 0, {})).toBe(60)
        expect(await change('ord_paid', 'prod_pro_year', T0 + 4 * DAY, 12_000, paidYear(T0 + 4 * DAY))).toBe(1200)
      })

      test('a year that a discount made free is no trial: it gives the year', async () => {
        const year = subscription({ productId: 'prod_pro_year', currentPeriodEnd: T0 + 365 * DAY })
        await apply('wh_1', [updated(year, T0), paid(order({ productId: 'prod_pro_year', amount: 0, periodEnd: T0 + 365 * DAY }), T0)], { catalog: yearly, reads: [asRead(updated(year, T0))] })
        expect(await balance()).toBe(1200)
      })
    })

    // Creem refunds the old order whole with a change, charges the new plan whole, and starts a new period (sandbox, 2026-12-08). It calls the charge a renewal.
    describe('where a change refunds the old order in full and charges the new plan in full', () => {
      const provider = 'creem' as const
      const start = () => known('wh_1', subscription(), T0, [paid(order(), T0, provider)], provider)
      const charge = async (id: string, productId: string, day: number, catalog: Args['catalog'] = plans) => {
        const at = T0 + day * DAY
        const period = { currentPeriodStart: at, currentPeriodEnd: at + 30 * DAY }
        vi.setSystemTime(at)
        await apply(`wh_${id}`, [
          updated(subscription({ productId, ...period, updatedAt: at }), at, provider),
          paid(order({ id, productId, reason: 'subscription_cycle', amount: productId === 'prod_pro' ? 1000 : 300, periodStart: at, periodEnd: at + 30 * DAY, paidAt: at, updatedAt: at }), at, provider),
        ], { catalog, provider })
        return balance()
      }
      const giveBack = async (orderId: string, day: number, amount = 1000) => {
        const at = T0 + day * DAY
        await apply(`wh_re_${orderId}_${amount}`, [{ ...refunded(refund({ id: `re_${orderId}_${amount}`, orderId, amount, createdAt: at, updatedAt: at }), at), provider } as Event], { catalog: plans, provider })
        return balance()
      }

      // Every order the refund of the first order can land in: before the next plan's charge, after it, and after the plan is back.
      test.each(['first', 'between', 'last'] as const)('the plan comes back with its unspent credits, paid for by its new charge (the refund lands %s)', async (lands) => {
        await start()
        await spend(40)
        if (lands === 'first') await giveBack('ord_1', 2)
        expect(await charge('ord_a', 'prod_basic', 2)).toBe(20)
        if (lands === 'between') await giveBack('ord_1', 2)
        await charge('ord_b', 'prod_pro', 3)
        if (lands === 'last') await giveBack('ord_1', 2)
        await giveBack('ord_a', 3, 300)
        expect(await balance()).toBe(60)
        // The new charge pays for them: its refund takes them back.
        expect(await giveBack('ord_b', 4)).toBe(0)
      })

      test('credits spent on a refunded charge are not granted again, however often the plan is switched', async () => {
        await start()
        await spend(100)
        for (const [flip, [id, productId, before, amount]] of ([['ord_a', 'prod_basic', 'ord_1', 1000], ['ord_b', 'prod_pro', 'ord_a', 300], ['ord_c', 'prod_basic', 'ord_b', 1000], ['ord_d', 'prod_pro', 'ord_c', 300]] as const).entries()) {
          await giveBack(before, 2 + flip, amount)
          const left = await charge(id, productId, 2 + flip)
          expect(left).toBe(id === 'ord_a' ? 20 : 0)
          await spend(left)
        }
      })

      test('the same after a plan that has no credits of its own', async () => {
        await start()
        await spend(30)
        await giveBack('ord_1', 2)
        expect(await charge('ord_a', 'prod_plain', 2)).toBe(0)
        await giveBack('ord_a', 3, 300)
        expect(await charge('ord_b', 'prod_pro', 3)).toBe(70)
      })

      // With nothing in between to lapse the first grant, it is still open when the plan comes back.
      test.each(['first', 'between', 'last'] as const)('after a plan that has no credits of its own, whenever the refund lands (%s)', async (lands) => {
        await start()
        await spend(30)
        if (lands === 'first') await giveBack('ord_1', 2)
        await charge('ord_a', 'prod_plain', 2)
        if (lands === 'between') await giveBack('ord_1', 2)
        await charge('ord_b', 'prod_pro', 3)
        if (lands === 'last') await giveBack('ord_1', 2)
        await giveBack('ord_a', 3, 300)
        expect(await balance()).toBe(70)
        expect(await giveBack('ord_b', 4)).toBe(0)
      })

      // A yearly plan's months are the credit cycle's (billing/ledger-cycle.ts), keyed by the period, which every Creem change starts anew.
      describe('on yearly plans whose credits renew monthly', () => {
        const YEAR = 365 * DAY
        const HOUR = DAY / 24
        const PRICE: Record<string, number> = { prod_pro_year: 10_000, prod_basic_year: 6_000, prod_plain_year: 3_000 }
        const yearly = (productId: string, at: number) => updated(subscription({ productId, currentPeriodStart: at, currentPeriodEnd: at + YEAR, amount: PRICE[productId]!, updatedAt: at }), at, provider)
        const bought = (id: string, productId: string, at: number) => paid(order({ id, productId, reason: 'subscription_cycle', amount: PRICE[productId]!, periodStart: at, periodEnd: at + YEAR, paidAt: at, updatedAt: at }), at, provider)
        const none = { ...plans, credits: [] }
        const month = (plan: string, units: number, period: number, start = period, rollover = false) => t.mutation(api.ledger.grantCredits, {
          userId: entity, meterId: 'credits', amount: units, externalId: `cycle:sub_1:${plan}:${start}`, source: 'plan', rollover, cycleStart: start, cycleEnd: start + 30 * DAY,
          keep: [`cycle:sub_1:${plan}:${start}`], paidBy: { subscriptionId: 'sub_1', since: period - DAY },
        })
        /** A change as Creem makes it: a new period, charged whole. `first`: which of the charge and the cycle's month lands first. */
        const change = async (id: string, productId: string, after: number, grants: () => Promise<unknown>, first: 'charge' | 'month' = 'charge') => {
          const at = T0 + after
          vi.setSystemTime(at)
          await apply(`wh_on_${id}`, first === 'charge' ? [yearly(productId, at), bought(id, productId, at)] : [yearly(productId, at)], { catalog: none, provider })
          await grants()
          if (first === 'month') await apply(`wh_paid_${id}`, [bought(id, productId, at)], { catalog: none, provider })
        }
        const back = async (orderId: string, amount: number) => {
          const at = Date.now()
          await apply(`wh_back_${orderId}`, [{ ...refunded(refund({ id: `re_${orderId}`, orderId, amount, createdAt: at, updatedAt: at }), at), provider } as Event], { catalog: none, provider })
        }
        const begin = async (rollover = false) => {
          vi.setSystemTime(T0)
          await link(provider, entity)
          await apply('wh_1', [yearly('prod_pro_year', T0), bought('ord_1', 'prod_pro_year', T0)], { catalog: none, provider, reads: [asRead(yearly('prod_pro_year', T0))] })
          await month('pro', 100, T0, T0, rollover)
          await spend(40)
        }

        describe.each([['two days', 2 * DAY], ['two hours', 2 * HOUR]] as const)('changed and back after %s', (_name, step) => {
          test.each((['first', 'between', 'last'] as const).flatMap(lands => (['charge', 'month'] as const).map(first => [lands, first] as const)))('the month comes back as it was left, paid for by the new charge (the refund lands %s, the %s first)', async (lands, first) => {
            await begin()
            if (lands === 'first') await back('ord_1', 10_000)
            await change('ord_a', 'prod_basic_year', step, () => month('basic', 20, T0 + step), first)
            expect(await balance()).toBe(20)
            if (lands === 'between') await back('ord_1', 10_000)
            await change('ord_b', 'prod_pro_year', 2 * step, () => month('pro', 100, T0 + 2 * step), first)
            if (lands === 'last') await back('ord_1', 10_000)
            await back('ord_a', 6_000)
            expect(await balance()).toBe(60)
            // Again, whenever the cycle runs.
            await month('pro', 100, T0 + 2 * step)
            expect(await balance()).toBe(60)
            await back('ord_b', 10_000)
            expect(await balance()).toBe(0)
          })

          test.each((['first', 'between', 'last'] as const).flatMap(lands => (['charge', 'month'] as const).map(first => [lands, first] as const)))('so it does after a plan with no credits (the refund lands %s, the %s first)', async (lands, first) => {
            await begin()
            if (lands === 'first') await back('ord_1', 10_000)
            await change('ord_a', 'prod_plain_year', step, async () => {}, first)
            if (lands === 'between') await back('ord_1', 10_000)
            await change('ord_b', 'prod_pro_year', 2 * step, () => month('pro', 100, T0 + 2 * step), first)
            if (lands === 'last') await back('ord_1', 10_000)
            await back('ord_a', 3_000)
            expect(await balance()).toBe(60)
            await back('ord_b', 10_000)
            expect(await balance()).toBe(0)
          })
        })

        test('credits that roll over stay, and are not granted on top', async () => {
          await begin(true)
          await change('ord_a', 'prod_basic_year', 2 * DAY, () => month('basic', 20, T0 + 2 * DAY))
          expect(await balance()).toBe(80)
          await change('ord_b', 'prod_pro_year', 3 * DAY, () => month('pro', 100, T0 + 3 * DAY, T0 + 3 * DAY, true))
          expect(await balance()).toBe(60)
          await back('ord_1', 10_000)
          expect(await balance()).toBe(60)
        })

        test('the next month is granted whole, and so is the plan taken again once the month it was left in is over', async () => {
          await begin()
          await change('ord_a', 'prod_basic_year', 2 * DAY, () => month('basic', 20, T0 + 2 * DAY))
          await change('ord_b', 'prod_pro_year', 3 * DAY, () => month('pro', 100, T0 + 3 * DAY))
          expect(await balance()).toBe(60)
          vi.setSystemTime(T0 + 34 * DAY)
          await month('pro', 100, T0 + 3 * DAY, T0 + 34 * DAY)
          expect(await balance()).toBe(100)
          await change('ord_c', 'prod_basic_year', 35 * DAY, () => month('basic', 20, T0 + 35 * DAY))
          await change('ord_d', 'prod_pro_year', 70 * DAY, () => month('pro', 100, T0 + 70 * DAY))
          expect(await balance()).toBe(100)
        })

        test('a new period of the same plan (its trial over) grants its month whole', async () => {
          await begin()
          await change('ord_b', 'prod_pro_year', 7 * DAY, () => month('pro', 100, T0 + 7 * DAY))
          expect(await balance()).toBe(100)
        })
      })

      test('credits that roll over stay, when the refund lands after the plan is back', async () => {
        const rolling = { ...plans, credits: plans.credits.map(credit => credit.productId === 'prod_pro' ? { ...credit, rollover: true } : credit) }
        await link(provider, entity)
        await apply('wh_1', [updated(subscription(), T0, provider), paid(order(), T0, provider)], { catalog: rolling, provider, reads: [asRead(updated(subscription(), T0, provider))] })
        await spend(40)
        expect(await charge('ord_a', 'prod_basic', 2, rolling)).toBe(80)
        expect(await charge('ord_b', 'prod_pro', 3, rolling)).toBe(60)
        expect(await giveBack('ord_1', 3)).toBe(60)
        expect(await giveBack('ord_b', 4)).toBe(0)
      })

      test('a refund of a period that was renewed since still takes its credits back', async () => {
        const rolling = { ...plans, credits: plans.credits.map(credit => credit.productId === 'prod_pro' ? { ...credit, rollover: true } : credit) }
        await link(provider, entity)
        await apply('wh_1', [updated(subscription(), T0, provider), paid(order(), T0, provider)], { catalog: rolling, provider, reads: [asRead(updated(subscription(), T0, provider))] })
        expect(await charge('ord_next', 'prod_pro', 30, rolling)).toBe(200)
        expect(await giveBack('ord_1', 31)).toBe(100)
      })
    })
  })

  test('a renewal that also bills the month that ended grants the new month', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const at = T0 + 30 * DAY
    // Its lines: the new month, and the last one's usage past the balance.
    await apply('wh_2', [updated(subscription({ currentPeriodStart: at, currentPeriodEnd: at + 30 * DAY, updatedAt: at }), at), paid(order({ id: 'ord_2', reason: 'subscription_cycle', amount: 1500, periodStart: T0, periodEnd: at + 30 * DAY, paidAt: at }), at)])
    expect(await openGrants()).toEqual([['order:polar:ord_2:credits', 100]])
  })

  // Decided 2026-12-08: a prorated change from the month to the year grants the year's credits in full, and what is left of the month's lapses, on every provider.
  test.each(['polar', 'stripe', 'dodo', 'creem'] as const)('%s: a prorated upgrade to the year grants the year\'s credits in full; the month\'s leftover lapses', async (provider) => {
    await known('wh_1', subscription(), T0, [paid(order(), T0, provider)], provider)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('billingEntitlements').first())!
      await ctx.db.patch('billingEntitlements', row._id, { meters: row.meters.map((meter: { balance: number }) => ({ ...meter, consumedUnits: 30, balance: meter.balance - 30 })) })
    })
    expect(await balance()).toBe(70)
    // Changed ten days in: a new yearly period from the change, its charge prorated by the month's unused part.
    const change = T0 + 10 * DAY
    const year = subscription({ productId: 'prod_pro_year', currentPeriodStart: change, currentPeriodEnd: change + 365 * DAY, amount: 10000, updatedAt: change })
    await apply('wh_2', [updated(year, change, provider), paid(order({ id: 'ord_change', productId: 'prod_pro_year', reason: 'subscription_update', amount: 9667, periodStart: change, periodEnd: change + 365 * DAY, paidAt: change }), change, provider)], { provider })
    expect(await balance()).toBe(1200)
    expect(await openGrants()).toEqual([[expect.stringContaining('ord_change'), 1200]])
  })

  // #281: the year's charge before the change's own delivery, the row still on the month. The order is read past the row's period, so the credits show the year's end.
  test.each(['polar', 'stripe', 'dodo', 'creem'] as const)('%s: an upgrade\'s charge that lands before its change reads the subscription first, so the credits show the new period\'s end', async (provider) => {
    await known('wh_1', subscription(), T0, [paid(order(), T0, provider)], provider)
    const change = T0 + 10 * DAY
    const year = subscription({ productId: 'prod_pro_year', currentPeriodStart: change, currentPeriodEnd: change + 365 * DAY, amount: 10000, updatedAt: change })
    const charge = paid(order({ id: 'ord_change', productId: 'prod_pro_year', reason: 'subscription_update', amount: 9667, periodStart: change, periodEnd: change + 365 * DAY, paidAt: change }), change, provider)
    expect(await apply('wh_2', [charge], { provider })).toMatchObject({ claimed: false, refetch: [{ kind: 'subscription', id: 'sub_1' }] })
    await apply('wh_2', [charge], { provider, reads: [asRead(updated(year, change, provider))] })
    const meter = await t.run(async ctx => (await ctx.db.query('billingEntitlements').first())?.meters.find((entry: { meterId: string }) => entry.meterId === 'credits'))
    expect(meter).toMatchObject({ balance: 1200, cycleStart: change, cycleEnd: change + 365 * DAY })
  })

  // A3b2a review: a Creem pack's transaction names no product, so a return that read it first stored the order announced and granted nothing, and the webhook's order after it was a repeat.
  test('an order announced before a read named its product grants once one does, though older; a later read that names neither clears neither the product nor the checkout', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    expect(await balance()).toBe(100)
    const pack = { id: 'ord_pack', subscriptionId: null, reason: 'purchase' as const, periodStart: null, periodEnd: null }
    await apply('wh_2', [paid(order({ ...pack, productId: null }), T0 + 2 * DAY)])
    expect(await balance()).toBe(100)
    await apply('wh_3', [paid(order({ ...pack, productId: 'prod_pack', checkoutId: 'chk_pack' }), T0 + DAY)])
    expect(await balance()).toBe(150)
    await apply('wh_4', [paid(order({ ...pack, productId: null }), T0 + 3 * DAY)])
    expect(await balance()).toBe(150)
    expect(await t.run(async ctx => (await ctx.db.query('billingOrders').collect()).find(row => row.orderId === 'ord_pack'))).toMatchObject({ productId: 'prod_pack', checkoutId: 'chk_pack', announced: true })
    expect((await effects()).filter(id => id === 'order:polar:ord_pack:paid')).toHaveLength(1)
    // A3b2b review: the app's hook heard of the payment with no product, and never with it.
    expect((await effects()).filter(id => id === 'order:polar:ord_pack:named')).toHaveLength(1)
  })

  // A3b2b review: the app's hook heard of a payment announced before its product was read with none, and never with it.
  test('the app\'s hook hears of an order announced with no product once with it: from its `order.named` effect, or from `order.paid` where no read named one', () => {
    const order = { orderId: 'ord_pack', customerId: 'cus_1', entityId: entity, productId: 'prod_pack', subscriptionId: null, checkoutId: null, reason: 'purchase' as const, amount: 500, taxAmount: null, currency: 'usd', invoiceNumber: null, periodStart: null, periodEnd: null, paidAt: T0, metadata: {}, providerUpdatedAt: T0 }
    const effect = (kind: string, productId: string | null) => ({ effectId: `order:polar:ord_pack:${kind}`, kind: `order.${kind}`, provider: 'polar' as const, entityId: entity, orderId: 'ord_pack', data: { productId }, attempts: 0, createdAt: T0, done: [] })
    const records = (productId: string | null) => ({ order: { ...order, productId } }) as never
    expect(hookEventOf(effect('paid', null), records('prod_pack'))).toBeNull()
    expect(hookEventOf(effect('named', 'prod_pack'), records('prod_pack'))).toMatchObject({ type: 'order.paid', change: 'order.named', order: { productId: 'prod_pack' } })
    expect(hookEventOf(effect('paid', null), records(null))).toMatchObject({ type: 'order.paid', order: { productId: null } })
    expect(hookEventOf(effect('paid', 'prod_pack'), records('prod_pack'))).toMatchObject({ type: 'order.paid', order: { productId: 'prod_pack' } })
  })

  test('the end of a paid plan lapses what is left of its credits', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    await apply('wh_2', [updated(subscription({ status: 'ended', endedAt: T0 + 2 * DAY, updatedAt: T0 + 2 * DAY }), T0 + 2 * DAY)])
    expect(await balance()).toBe(0)
  })
})

describe('applyDelivery: who opened the checkout', () => {
  const openers = () => t.run(async ctx => Object.fromEntries((await ctx.db.query('billingOrders').collect()).map(row => [row.orderId, { openedBy: row.openedBy, metadata: row.metadata }])))

  test('a renewal names its opener while the account exists, and nobody once it was erased', async () => {
    const opener = await t.run(async ctx => ctx.db.insert('user', { name: 'Grace Example', email: 'grace@resend.dev', emailVerified: true, createdAt: T0, updatedAt: T0 }))
    const metadata = { openedBy: opener, utm_source: 'launch' }
    await known('wh_1', subscription(), T0, [paid(order({ metadata }), T0)])
    expect(await openers()).toEqual({ ord_1: { openedBy: opener, metadata } })

    await t.run(async ctx => ctx.db.delete(opener))
    await apply('wh_2', [paid(order({ id: 'ord_2', reason: 'subscription_cycle', paidAt: T0 + DAY, updatedAt: T0 + DAY, metadata }), T0 + DAY)])
    expect((await openers()).ord_2).toEqual({ openedBy: undefined, metadata: { utm_source: 'launch' } })
  })
})

describe('applyDelivery: a second plan paid from a checkout opened before the first one was', () => {
  const now = T0 + DAY
  const checkout = (key: string, fields: { provider?: Args['provider'], entityId?: string, createdAt?: number } = {}) => t.run(async ctx => ctx.db.insert('billingCheckouts', { provider: 'polar', entityId: entity, productId: 'prod_pro_year', key, fingerprint: key, status: 'open', createdAt: now - 60_000, expiresAt: now + DAY, ...fields }))
  const second = (patch: Partial<ProviderSubscription> = {}) => subscription({ id: 'sub_2', productId: 'prod_pro_year', checkoutKey: 'key_2', startedAt: now, currentPeriodStart: now, currentPeriodEnd: now + 365 * DAY, updatedAt: now, ...patch })
  const charge = () => order({ id: 'ord_2', productId: 'prod_pro_year', subscriptionId: 'sub_2', periodStart: now, periodEnd: now + 365 * DAY, paidAt: now, updatedAt: now })
  /** The second plan's start and its charge, applied; whether it is an extra one. */
  const start = async (state = second(), rest: Partial<Args> = {}, first: ProviderSubscription | null = subscription()) => {
    const events = [updated(state, now), paid(charge(), now)]
    const reads = [asRead(events[0]!)]
    // What the provider says of the first one, asked before the second is judged.
    const { refetch } = await apply('wh_second', events, { onePlan: true, reads, ...rest })
    if (refetch.length > 0) {
      expect(refetch).toEqual([{ kind: 'subscription', id: 'sub_1' }])
      expect(await t.run(async ctx => (await ctx.db.query('billingSubscriptions').collect()).map(each => each.subscriptionId))).toEqual(['sub_1'])
      await apply('wh_second', events, { onePlan: true, reads: [...reads, ...first ? [asRead(updated(first, first.updatedAt ?? now))] : []], ...first ? {} : { unreadable: [{ providerType: 'subscription read', objectId: 'sub_1', kind: 'subscription' as const }] }, ...rest })
    }
    return t.run(async ctx => (await ctx.db.query('billingSubscriptions').collect()).find(each => each.subscriptionId === 'sub_2')?.extra ?? false)
  }

  test('is an extra one: it grants nothing, and stays one through its later deliveries', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    await checkout('key_2')
    expect(await start()).toBe(true)
    expect([await balance(), await openGrants()]).toEqual([100, [['order:polar:ord_1:credits', 100]]])
    // The first one over, the extra one's end changes nothing of what it is.
    await apply('wh_first_ended', [updated(subscription({ status: 'ended', endedAt: now + 1, updatedAt: now + 1 }), now + 1)], { onePlan: true })
    await apply('wh_ended', [updated(second({ status: 'ended', endedAt: now + 2, updatedAt: now + 2 }), now + 2)], { onePlan: true })
    expect(await t.run(async ctx => (await ctx.db.query('billingSubscriptions').collect()).map(each => each.extra ?? false))).toEqual([false, true])
  })

  test.each<[string, () => Promise<boolean>]>([
    ['the app allows several', async () => start(undefined, { onePlan: false })],
    ['a resync reads it', async () => start(undefined, { quiet: true })],
    ['no checkout of the app\'s sold it', async () => start(second({ checkoutKey: undefined }))],
    ['its key is no checkout\'s', async () => start(second({ checkoutKey: 'made-up' }))],
    ['its checkout opened days before it started', async () => {
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query('billingCheckouts').collect()) await ctx.db.patch('billingCheckouts', row._id, { createdAt: now - 3 * DAY })
      })
      return start()
    }],
    ['it took the place of the subscription its checkout started', async () => {
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query('billingCheckouts').collect()) await ctx.db.patch('billingCheckouts', row._id, { subscriptionId: 'sub_1' })
      })
      return start()
    }],
    ['the first one\'s payment fails', async () => {
      await apply('wh_due', [updated(subscription({ status: 'past_due', updatedAt: T0 + 1 }), T0 + 1)])
      return start()
    }],
    ['the first one ended', async () => {
      await apply('wh_end', [updated(subscription({ status: 'ended', endedAt: T0 + 1, updatedAt: T0 + 1 }), T0 + 1)])
      return start()
    }],
  ])('is a plan like any other where %s', async (_case, starts) => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    await checkout('key_2')
    expect(await starts()).toBe(false)
  })

  test('is an extra one when the buyer took it again in the provider\'s portal, however old the checkout whose key it copies', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    // The checkout sold another subscription, long ago; or its row is gone.
    await checkout('key_2', { createdAt: T0 - 90 * DAY })
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('billingCheckouts').collect()) await ctx.db.patch('billingCheckouts', row._id, { subscriptionId: 'sub_0' })
    })
    expect(await start(second({ resubscribedFrom: 'sub_0' }))).toBe(true)
  })

  test('is a plan like any other when it takes the place of the one taken again, whose end arrives later', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    expect(await start(second({ resubscribedFrom: 'sub_1' }))).toBe(false)
    await apply('wh_first_ended', [updated(subscription({ status: 'ended', endedAt: now - 1, updatedAt: now + 1 }), now + 1)], { onePlan: true })
    expect(await t.run(async ctx => (await ctx.db.query('billingSubscriptions').collect()).map(each => [each.subscriptionId, each.status, each.extra ?? false]))).toEqual([['sub_1', 'ended', false], ['sub_2', 'active', false]])
  })

  test.each(['key_2', 'sub_0'])('is a plan like any other when the provider says that the first one is over, whose end has not arrived (sold by %s)', async (sold) => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    await checkout('key_2')
    const over = subscription({ status: 'ended', endedAt: now - 1, updatedAt: now - 1 })
    expect(await start(second(sold === 'sub_0' ? { resubscribedFrom: sold } : {}), {}, over)).toBe(false)
    expect(await t.run(async ctx => (await ctx.db.query('billingSubscriptions').collect()).map(each => [each.subscriptionId, each.status, each.extra ?? false]))).toEqual([['sub_1', 'ended', false], ['sub_2', 'active', false]])
  })

  test('is an extra one by the records alone where the provider can\'t be read about the first', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    await checkout('key_2')
    expect(await start(undefined, {}, null)).toBe(true)
  })

  test.each<[string, Partial<ProviderSubscription>, Partial<Args>]>([
    ['the app allows several', {}, { onePlan: false }],
    ['it started long ago', { startedAt: now - 5 * DAY }, {}],
  ])('taken again in the provider\'s portal, is a plan like any other where %s', async (_case, patch, rest) => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    expect(await start(second({ resubscribedFrom: 'sub_0', ...patch }), rest)).toBe(false)
  })

  test('is a plan like any other beside one a former provider still charges', async () => {
    await known('wh_1', subscription(), T0, [], 'stripe')
    await checkout('key_2')
    expect(await start()).toBe(false)
  })
})

describe('applyDelivery: what the delivery says of customers and checkouts', () => {
  test('a customer deleted at the provider is marked on each entity it pays for, once, and no other customer is; its delivery is claimed', async () => {
    for (const [provider, entityId, customerId] of [['dodo', entity, 'cus_1'], ['dodo', 'w_second', 'cus_1'], ['dodo', 'w_other', 'cus_2'], ['creem', entity, 'cus_1']] as const) await link(provider, entityId, customerId)
    // Marked by an earlier delivery: that time stands.
    await link('dodo', 'w_marked')
    await t.run(async ctx => ctx.db.patch((await ctx.db.query('billingCustomers').order('desc').first())!._id, { deletedAt: T0 }))
    expect((await apply('wh_1', [{ type: 'customer.deleted', provider: 'dodo', customerId: 'cus_1' }], { provider: 'dodo' })).claimed).toBe(true)
    const [ada, second, other, creem, marked] = await t.run(async ctx => (await ctx.db.query('billingCustomers').collect()).map(row => row.deletedAt ?? null))
    expect([ada, second].every(at => at! > T0)).toBe(true)
    expect([other, creem, marked]).toEqual([null, null, T0])
  })

  // A3b2a review: a Creem subscription's charge names no checkout, so its checkout stayed open and was called abandoned a day later.
  test('a checkout paid where its order does not name it is completed by its own event; one that expired charging nothing is no abandonment', async () => {
    await t.run(async (ctx) => {
      for (const checkoutId of ['chk_paid', 'chk_free']) await ctx.db.insert('billingCheckouts', { provider: 'creem', entityId: entity, productId: 'prod_pro', key: `key_${checkoutId}`, fingerprint: 'f', status: 'open', checkoutId, url: 'https://checkout.example', createdAt: T0, expiresAt: T0 + DAY })
    })
    await apply('wh_1', [{ type: 'checkout.completed', provider: 'creem', checkoutId: 'chk_paid', orderId: 'tx_1' }, { type: 'checkout.expired', provider: 'creem', checkoutId: 'chk_free', amount: 0 }], { provider: 'creem' })
    const rows = await t.run(async ctx => ctx.db.query('billingCheckouts').collect())
    expect(rows.map(row => [row.checkoutId, row.status, row.orderId])).toEqual([['chk_paid', 'completed', 'tx_1'], ['chk_free', 'expired', undefined]])
    expect(await effects()).toEqual([])
  })

  // A3b2a review: the consent kept the catalog's price, whatever a code took off.
  // A3b2a re-review: the subscription was searched among the entity's first 50: an entity with more kept the catalog's price.
  test('a confirmed renewal consent keeps what the subscription charges, as the provider holds it, however many the entity has had', async () => {
    await t.run(async (ctx) => {
      for (let i = 0; i < 60; i++) {
        await ctx.db.insert('billingSubscriptions', { provider: 'dodo', subscriptionId: `sub_old_${i}`, entityId: entity, customerId: 'cus_1', productId: 'prod_pro', status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: T0, currentPeriodEnd: T0 + DAY, trialEnd: null, endedAt: null, amount: 1200, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: T0, createdAt: T0 })
      }
    })
    await known('wh_1', subscription({ amount: 960 }), T0)
    await t.run(async ctx => ctx.db.insert('billingRenewalConsents', { checkoutId: 'chk_1', entityId: entity, productId: 'prod_pro', amount: 1200, currency: 'usd', interval: 'month', intervalCount: 1, createdAt: T0 }))
    expect(await t.mutation(api.subscriptions.confirmConsent, { checkoutId: 'chk_1', subscriptionId: 'sub_1', at: T0 + 1, provider: 'polar' })).toBe(true)
    expect(await t.query(api.subscriptions.consents, { entityId: entity })).toEqual([expect.objectContaining({ subscriptionId: 'sub_1', amount: 960, currency: 'usd' })])
  })
})

describe('the outbox runner\'s sweep and wakes', () => {
  type Provider = Args['provider']
  const subscriptionRow = (provider: Provider, subscriptionId: string, wakeAt: number) => ({
    provider, subscriptionId, entityId: entity, customerId: 'cus_1', productId: 'prod_pro', status: 'trialing' as const, cancelAtPeriodEnd: false,
    currentPeriodStart: T0, currentPeriodEnd: wakeAt, trialEnd: wakeAt, endedAt: null, amount: 1000, currency: 'usd', pendingChange: null, resumesAt: null,
    free: false, activated: false, providerUpdatedAt: T0, createdAt: T0, wakeAt,
  })
  const checkoutRow = (provider: Provider, key: string, status: 'opening' | 'open', createdAt: number, expiresAt: number) => ({ provider, entityId: entity, productId: 'prod_pro', key, fingerprint: 'f', status, ...(status === 'open' ? { checkoutId: `chk_${key}`, url: 'https://checkout.example' } : {}), createdAt, expiresAt })
  const checkouts = () => t.run(async ctx => Object.fromEntries((await ctx.db.query('billingCheckouts').collect()).map(row => [row.key, row.status])))

  // A3b2a review: `dueWakes` took 100 rows of any provider and filtered after, and `nextEffectAt` counted every provider's: rows a switch left behind kept the runner running, and starved the provider's own.
  test('reads only its provider\'s subscriptions due to wake: rows a provider switch left behind neither keep the runner busy nor stand before them', async () => {
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i++) await ctx.db.insert('billingSubscriptions', subscriptionRow('polar', `sub_polar_${i}`, T0))
      await ctx.db.insert('billingSubscriptions', subscriptionRow('creem', 'sub_creem', T0 + DAY / 2))
    })
    expect(await t.query(api.pipeline.dueWakes, { provider: 'creem' })).toEqual([{ subscriptionId: 'sub_creem', wakeAt: T0 + DAY / 2 }])
    expect(await t.query(api.pipeline.nextEffectAt, { provider: 'dodo' })).toBeNull()
    expect(await t.query(api.pipeline.nextEffectAt, { provider: 'creem' })).toBe(T0 + DAY / 2)
  })

  // A3b2a review: an action that crashed between `openCheckout` and `recordCheckout` left its `opening` row for good.
  test('deletes the opening rows of attempts that never finished, by age; expires another provider\'s open checkouts quietly, calls one never read for days abandoned, and hands the rest back to be asked about', async () => {
    const now = Date.now()
    await t.run(async (ctx) => {
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'crashed', 'opening', now - 31_000, now - 1000))
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'opening', 'opening', now - 1000, now + 29_000))
      await ctx.db.insert('billingCheckouts', checkoutRow('polar', 'switched', 'open', now - 2 * DAY, now - DAY))
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'lapsed', 'open', now - 2 * DAY, now - DAY))
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'unread', 'open', now - 5 * DAY, now - 4 * DAY))
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'fresh', 'open', now, now + DAY))
    })
    expect(await t.mutation(api.pipeline.sweepCheckouts, { provider: 'creem' })).toEqual({ expired: 1, due: [{ key: 'lapsed', checkoutId: 'chk_lapsed', entityId: entity, productId: 'prod_pro', createdAt: now - 2 * DAY }] })
    expect(await checkouts()).toEqual({ opening: 'opening', switched: 'expired', lapsed: 'open', unread: 'expired', fresh: 'open' })
    expect(await effects()).toEqual(['checkout.abandoned:unread'])
  })

  // A3b2a re-review: the give-up counted from the checkout's creation, not its expiry, so one that lives longer than a day was called abandoned unread early.
  test('gives a checkout up unread three days past its own expiry: a long one is asked about first, and one asked again keeps its first expiry', async () => {
    const now = Date.now()
    await t.run(async (ctx) => {
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'long', 'open', now - 4 * DAY, now - DAY / 2))
      await ctx.db.insert('billingCheckouts', checkoutRow('creem', 'down', 'open', now - 1.5 * DAY, now - DAY))
    })
    expect(await t.mutation(api.pipeline.sweepCheckouts, { provider: 'creem' })).toMatchObject({ expired: 0, due: [{ key: 'down' }, { key: 'long' }] })
    await t.mutation(api.pipeline.settleCheckout, { provider: 'creem', key: 'long', status: 'unread' })
    await t.mutation(api.pipeline.settleCheckout, { provider: 'creem', key: 'down', status: 'unread' })
    // Two days and two hours on: 'down' is three days past the expiry it had, though asked again since; 'long', made four days ago, is not yet.
    vi.setSystemTime(now + 2 * DAY + 2 * 3600_000)
    expect(await t.mutation(api.pipeline.sweepCheckouts, { provider: 'creem' })).toMatchObject({ expired: 1, due: [{ key: 'long' }] })
    expect(await checkouts()).toEqual({ long: 'open', down: 'expired' })
  })

  test('settles a checkout as the provider says: completed, abandoned unless it charged nothing, or asked about again in an hour', async () => {
    const now = Date.now()
    await t.run(async (ctx) => {
      for (const key of ['paid', 'free', 'gone', 'down']) await ctx.db.insert('billingCheckouts', checkoutRow('dodo', key, 'open', now - 2 * DAY, now - DAY))
    })
    const settle = (key: string, status: 'completed' | 'expired' | 'unread', extra: { orderId?: string, amount?: number | null } = {}) => t.mutation(api.pipeline.settleCheckout, { provider: 'dodo', key, status, ...extra })
    expect(await settle('paid', 'completed', { orderId: 'pay_1' })).toBe(false)
    expect(await settle('free', 'expired', { amount: 0 })).toBe(false)
    expect(await settle('gone', 'expired', { amount: 1200 })).toBe(true)
    expect(await settle('down', 'unread')).toBe(false)
    expect(await checkouts()).toEqual({ paid: 'completed', free: 'expired', gone: 'expired', down: 'open' })
    expect(await effects()).toEqual(['checkout.abandoned:gone'])
    // Out of the sweep's reach for the hour, its grace counted.
    expect((await t.run(async ctx => (await ctx.db.query('billingCheckouts').collect()).find(row => row.key === 'down')))?.expiresAt).toBeGreaterThanOrEqual(now + 45 * 60_000)
  })
})

describe('the outbox runner', () => {
  /** When the runner asked to run again, in order. */
  let scheduled: number[]
  beforeEach(() => {
    scheduled = []
    // Each failed run logs its error: these tests make some fail.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.mocked(console.warn).mockRestore()
  })
  const outbox: EffectOutbox = {
    lease: limit => t.mutation(api.pipeline.leaseEffects, { limit }),
    settle: (effectId, leaseUntil, errorCode) => t.mutation(api.pipeline.settleEffect, { effectId, leaseUntil, ...(errorCode === undefined ? {} : { errorCode }) }),
    progress: async (effectId, leaseUntil, step) => {
      await t.mutation(api.pipeline.markEffectStep, { effectId, leaseUntil, step })
    },
    nextAt: () => t.query(api.pipeline.nextEffectAt, { provider: 'polar' }),
    schedule: async (at) => {
      scheduled.push(at)
    },
  }
  const status = (): Promise<Record<string, [string, number]>> => t.run(async ctx => Object.fromEntries((await ctx.db.query('billingEffects').collect()).map(row => [row.effectId, [row.status, row.attempts]])))

  test('runs each due effect through its kind\'s handlers and the ones for any kind, once, oldest first', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const seen: string[] = []
    const run = await runEffects(outbox, { 'order.paid': { paid: async effect => void seen.push(`paid ${effect.orderId}`) }, '*': { kind: async effect => void seen.push(effect.kind) } })
    expect(run).toMatchObject({ retried: 0, failed: 0, nextAt: null })
    expect(seen).toContain('paid ord_1')
    expect(seen.indexOf('paid ord_1')).toBeLessThan(seen.lastIndexOf('order.paid'))
    expect(Object.values(await status()).every(([state]) => state === 'done')).toBe(true)
    // A second run finds nothing to do, and schedules nothing.
    expect(await runEffects(outbox, { '*': { again: async () => void seen.push('again') } })).toEqual({ done: 0, retried: 0, failed: 0, nextAt: null })
    expect([seen, scheduled]).toEqual([expect.not.arrayContaining(['again']), []])
  })

  test('two runners at once: each effect is leased by one, and every handler runs once', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const count = Object.keys(await status()).length
    const seen: string[] = []
    const handlers = { '*': { seen: async (effect: { effectId: string }) => {
      seen.push(effect.effectId)
      // Let the other runner lease and run in between.
      await new Promise(resolve => queueMicrotask(() => resolve(undefined)))
    } } }
    const runs = await Promise.all([runEffects(outbox, handlers, 1), runEffects(outbox, handlers, 1), runEffects(outbox, handlers)])
    expect(runs.reduce((sum, run) => sum + run.done, 0)).toBe(count)
    expect(seen.toSorted()).toEqual(Object.keys(await status()).toSorted())
    expect(Object.values(await status()).every(([state, attempts]) => state === 'done' && attempts === 1)).toBe(true)
  })

  test('a leased effect is skipped by another runner until the lease runs out; a settle under a lapsed lease changes nothing', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const first = await t.mutation(api.pipeline.leaseEffects, {})
    expect(first.effects.length).toBeGreaterThan(0)
    expect((await t.mutation(api.pipeline.leaseEffects, {})).effects).toEqual([])
    expect(await t.query(api.pipeline.nextEffectAt, { provider: 'polar' })).toBe(first.leaseUntil)
    // The first runner died: past its lease, another takes the effects.
    vi.setSystemTime(first.leaseUntil)
    const second = await t.mutation(api.pipeline.leaseEffects, {})
    expect(second.effects.map(effect => effect.effectId)).toEqual(first.effects.map(effect => effect.effectId))
    const [effect] = first.effects
    expect(await t.mutation(api.pipeline.settleEffect, { effectId: effect!.effectId, leaseUntil: first.leaseUntil })).toBe(false)
    // Each lease counted a run, the one that died too.
    expect((await status())[effect!.effectId]).toEqual(['pending', 2])
    expect(await t.mutation(api.pipeline.settleEffect, { effectId: effect!.effectId, leaseUntil: second.leaseUntil })).toBe(false)
    expect((await status())[effect!.effectId]).toEqual(['done', 2])
  })

  test('a runner that dies holds up the effect it ran alone, and five such deaths leave that one `failed`', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const names = Object.keys(await status())
    expect(names.length).toBeGreaterThan(1)
    const died = new Error('the runner died')
    // It dies before it settles: nothing of its run is written but the lease.
    const dying: EffectOutbox = { ...outbox, settle: async () => {
      throw died
    } }
    await expect(runEffects(dying, {})).rejects.toBe(died)
    const stuck = Object.entries(await status()).find(([, [, attempts]]) => attempts === 1)![0]
    // The next runner goes on with the others at once.
    expect(await runEffects(outbox, {})).toMatchObject({ done: names.length - 1 })
    for (let run = 2; run <= 5; run++) {
      vi.setSystemTime(scheduled.at(-1)!)
      await expect(runEffects(dying, {})).rejects.toBe(died)
      scheduled.push((await t.query(api.pipeline.nextEffectAt, { provider: 'polar' }))!)
    }
    vi.setSystemTime(scheduled.at(-1)!)
    expect(await runEffects(outbox, {})).toMatchObject({ done: 0, nextAt: null })
    expect((await status())[stuck]).toEqual(['failed', 5])
    const row = await t.run(async ctx => (await ctx.db.query('billingEffects').collect()).find(found => found.effectId === stuck))
    expect(row?.errorCode).toBe('timed_out')
  })

  test('a step that never ends is given up after two minutes: it counts an attempt, and the others still run', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const others = Object.keys(await status()).length - 1
    const running = runEffects(outbox, { 'order.paid': { hook: () => new Promise<void>(() => {}) } })
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 1000)
    expect(await running).toMatchObject({ done: others, retried: 1, failed: 0 })
    expect((await status())['order:polar:ord_1:paid']).toEqual(['pending', 1])
    const row = await t.run(async ctx => (await ctx.db.query('billingEffects').collect()).find(found => found.effectId === 'order:polar:ord_1:paid'))
    expect(row).toMatchObject({ errorCode: 'timed_out' })
  })

  test('a batch takes no new effect once it ran for four minutes: the rest stay due, their attempts untouched', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const run = await runEffects(outbox, { '*': { slow: async () => {
      vi.setSystemTime(Date.now() + 4 * 60_000)
    } } })
    expect(run.done).toBe(1)
    expect(run.nextAt).toBeLessThanOrEqual(Date.now())
    expect(Object.values(await status()).filter(([state, attempts]) => state === 'pending' && attempts === 0).length).toBe(Object.keys(await status()).length - 1)
  })

  test('a throw counts an attempt and the effect runs again after 30 s, 2 min, 10 min and 1 h; the fifth leaves it `failed`', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    let calls = 0
    const failing = { 'order.paid': { mail: async () => {
      calls += 1
      throw new Error('mail down')
    } } }
    let failedAt = Date.now()
    expect((await runEffects(outbox, failing)).retried).toBe(1)
    let last: Awaited<ReturnType<typeof runEffects>> | undefined
    for (const wait of [30_000, 120_000, 600_000, 3_600_000]) {
      const due = scheduled.at(-1)!
      // Due its backoff after the run failed (a millisecond or two of the run itself aside).
      expect(due - failedAt - wait).toBeGreaterThanOrEqual(0)
      expect(due - failedAt - wait).toBeLessThan(50)
      // Not before it is due: the runner leases nothing, and schedules the same time again.
      vi.setSystemTime(due - 1)
      expect(await runEffects(outbox, failing)).toMatchObject({ done: 0, retried: 0, nextAt: due })
      vi.setSystemTime(due)
      failedAt = due
      last = await runEffects(outbox, failing)
    }
    expect(last).toMatchObject({ failed: 1, nextAt: null })
    expect((await status())['order:polar:ord_1:paid']).toEqual(['failed', 5])
    expect(calls).toBe(5)
    expect(await t.query(api.pipeline.nextEffectAt, { provider: 'polar' })).toBeNull()
  })

  test('stores why a run failed as a code, never the error\'s message, and clears it once the effect is done', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const row = () => t.run(async ctx => (await ctx.db.query('billingEffects').collect()).find(found => found.effectId === 'order:polar:ord_1:paid'))
    const failures: unknown[] = [
      new Error('550 mailbox ada@example.com unknown'),
      backendError('unavailable', { service: 'billing', reason: 'provider_refused' }, '[nuxt-backend] Polar answered 500: {"detail":"secret internals"}'),
    ]
    const codes: Array<string | undefined> = []
    for (const error of failures) {
      await runEffects(outbox, { 'order.paid': { mail: async () => {
        throw error
      } } })
      codes.push((await row())?.errorCode)
      expect(JSON.stringify(await row())).not.toMatch(/ada@example\.com|internals/)
      vi.setSystemTime(scheduled.at(-1)!)
    }
    expect(codes).toEqual(['unexpected', 'unavailable/provider_refused'])
    // The deployment's log has the error itself, for whoever operates it.
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('billing.effect_failed'), failures[0])
    await runEffects(outbox, { 'order.paid': { mail: async () => {} } })
    expect(await row()).toMatchObject({ status: 'done' })
    expect(await row()).not.toHaveProperty('errorCode')
  })

  test('a retry resumes at the step that threw: the steps before it ran once, and are noted on the effect', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const ran: string[] = []
    let throws = 1
    const step = (name: string) => async () => {
      ran.push(name)
      if (name === 'referral' && throws-- > 0) throw new Error('referral down')
    }
    const handlers = { 'order.paid': { consent: step('consent'), referral: step('referral'), gift: step('gift') }, '*': { activity: step('activity'), hook: step('hook') } }
    await runEffects(outbox, handlers)
    const done = () => t.run(async ctx => (await ctx.db.query('billingEffects').collect()).find(row => row.effectId === 'order:polar:ord_1:paid')?.done)
    expect(await done()).toEqual(['consent'])
    vi.setSystemTime(scheduled.at(-1)!)
    await runEffects(outbox, handlers)
    const paidRan = ran.filter(name => ['consent', 'referral', 'gift'].includes(name))
    expect(paidRan).toEqual(['consent', 'referral', 'referral', 'gift'])
    expect(await done()).toEqual(['consent', 'referral', 'gift', 'activity', 'hook'])
    expect((await status())['order:polar:ord_1:paid']).toEqual(['done', 2])
  })

  test('a step noted under a lease no longer held is not noted: the runner holding the effect runs it as its own', async () => {
    await known('wh_1', subscription(), T0, [paid(order(), T0)])
    const first = await t.mutation(api.pipeline.leaseEffects, {})
    vi.setSystemTime(first.leaseUntil)
    await t.mutation(api.pipeline.leaseEffects, {})
    await t.mutation(api.pipeline.markEffectStep, { effectId: 'order:polar:ord_1:paid', leaseUntil: first.leaseUntil, step: 'consent' })
    expect(await t.run(async ctx => (await ctx.db.query('billingEffects').collect()).find(row => row.effectId === 'order:polar:ord_1:paid')?.done ?? [])).toEqual([])
  })

  describe('retryFailedEffects, what `doctor --fix` runs', () => {
    const row = (effectId: string) => t.run(async ctx => (await ctx.db.query('billingEffects').collect()).find(found => found.effectId === effectId))
    /** Run the outbox until nothing is left pending, each run when it is due. */
    const exhaust = async (handlers: Parameters<typeof runEffects>[1]) => {
      for (let nextAt: number | null = Date.now(); nextAt !== null;) {
        vi.setSystemTime(Math.max(nextAt, Date.now()))
        ;({ nextAt } = await runEffects(outbox, handlers))
      }
    }

    test('runs an effect that failed at its second step from that step, with all its tries, and once it is done does nothing more', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      const ran: string[] = []
      let down = true
      const step = (name: string) => async (effect: { kind: string }) => {
        if (effect.kind !== 'order.paid') return
        ran.push(name)
        if (name === 'referral' && down) throw new Error('referral down')
      }
      const handlers = { 'order.paid': { consent: step('consent'), referral: step('referral'), gift: step('gift') }, '*': { hook: step('hook') } }
      await exhaust(handlers)
      expect(ran).toEqual(['consent', ...Array.from({ length: 5 }, () => 'referral')])
      expect(await row('order:polar:ord_1:paid')).toMatchObject({ status: 'failed', attempts: 5, done: ['consent'], errorCode: 'unexpected' })
      // Weeks later, nothing has run it: then the cause is fixed.
      vi.setSystemTime(Date.now() + 20 * DAY)
      expect(await runEffects(outbox, handlers)).toMatchObject({ done: 0, nextAt: null })
      ran.splice(0)
      down = false
      expect(await t.mutation(api.pipeline.retryFailedEffects, {})).toEqual({ retried: 1, more: false })
      const back = await row('order:polar:ord_1:paid')
      expect(back).toMatchObject({ status: 'pending', attempts: 0, done: ['consent'], nextAttemptAt: Date.now() })
      expect(back).not.toHaveProperty('errorCode')
      expect(await runEffects(outbox, handlers)).toMatchObject({ done: 1, nextAt: null })
      expect(ran).toEqual(['referral', 'gift', 'hook'])
      expect(await row('order:polar:ord_1:paid')).toMatchObject({ status: 'done', attempts: 1, done: ['consent', 'referral', 'gift', 'hook'] })
      // A second retry finds nothing failed, and the runner nothing due.
      expect(await t.mutation(api.pipeline.retryFailedEffects, {})).toEqual({ retried: 0, more: false })
      expect(await runEffects(outbox, handlers)).toMatchObject({ done: 0, nextAt: null })
      expect(ran).toEqual(['referral', 'gift', 'hook'])
    })

    test('puts back one batch a call, oldest first, never more than 100, and leaves every effect that has not failed as it is', async () => {
      const now = Date.now()
      const effect = (effectId: string, status: 'failed' | 'pending' | 'done', dueAgo = 0) => ({ effectId, kind: 'order.paid', provider: 'polar' as const, entityId: entity, data: {}, status, attempts: 5, nextAttemptAt: now - dueAgo, createdAt: now - DAY })
      await t.run(async (ctx) => {
        for (let index = 0; index < 130; index++) await ctx.db.insert('billingEffects', effect(`failed_${index}`, 'failed', 1000 - index))
        await ctx.db.insert('billingEffects', effect('waiting', 'pending', -DAY))
        await ctx.db.insert('billingEffects', effect('finished', 'done'))
      })
      const back = async () => Object.entries(await status()).filter(([id, [state, attempts]]) => id.startsWith('failed_') && state === 'pending' && attempts === 0).map(([id]) => id)
      expect(await t.mutation(api.pipeline.retryFailedEffects, { limit: 2 })).toEqual({ retried: 2, more: true })
      expect(await back()).toEqual(['failed_0', 'failed_1'])
      expect(await t.mutation(api.pipeline.retryFailedEffects, { limit: 5000 })).toEqual({ retried: 100, more: true })
      expect(await t.mutation(api.pipeline.retryFailedEffects, {})).toEqual({ retried: 28, more: false })
      expect(await back()).toHaveLength(130)
      expect(await status()).toMatchObject({ waiting: ['pending', 5], finished: ['done', 5] })
    })
  })

  test('one chain of runs: five deliveries and a failing step leave at most one run waiting', async () => {
    // Any function's handle serves: the runs are counted, never run.
    const handle = 'function://;pipeline:nextEffectAt'
    const pending = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').length)
    const chained: EffectOutbox = { ...outbox, schedule: async (at) => {
      await t.mutation(api.pipeline.scheduleEffectRunner, { handle, at })
    } }
    const failing = { 'order.paid': { mail: async () => {
      throw new Error('mail down')
    } } }
    for (let index = 1; index <= 5; index++) {
      const state = subscription({ id: `sub_${index}`, customerId: 'cus_1' })
      const delivered = [updated(state, T0 + index), paid(order({ id: `ord_${index}`, subscriptionId: state.id }), T0 + index)]
      await apply(`wh_${index}`, delivered, { runEffects: handle })
      await apply(`wh_${index}`, delivered, { runEffects: handle, reads: [asRead(updated(state, T0 + index))] })
      expect(await pending()).toBe(1)
      await runEffects(chained, failing)
      expect(await pending()).toBe(1)
    }
    // The one run waiting is due no later than the earliest retry.
    const [job] = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending'))
    expect(job!.scheduledTime).toBeLessThanOrEqual((await t.query(api.pipeline.nextEffectAt, { provider: 'polar' }))!)
  })

  describe('a chain of runs that broke', () => {
    const handle = 'function://;pipeline:nextEffectAt'
    const waiting = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('nextEffectAt') && job.state.kind === 'pending').length)
    /** The run that waited, gone without a next one: as the platform leaves an action it dropped. */
    const drop = () => t.run(async (ctx) => {
      const marker = await ctx.db.query('billingEffectRunners').first()
      await ctx.scheduler.cancel(marker!.scheduledId)
    })

    test('the hourly pass starts it again for an effect that is due, and for nothing else', async () => {
      await known('wh_1', subscription(), T0, [paid(order(), T0)])
      await t.mutation(api.pipeline.scheduleEffectRunner, { handle, at: Date.now() })
      // The run still waits: the pass leaves it.
      await t.mutation(internal.maintenance.run, {})
      expect(await waiting()).toBe(1)

      await drop()
      expect(await waiting()).toBe(0)
      await t.mutation(internal.maintenance.run, {})
      expect(await waiting()).toBe(1)

      // The outbox worked down: nothing is due, so nothing starts.
      await drop()
      await runEffects(outbox, { '*': { done: async () => {} } })
      await t.mutation(internal.maintenance.run, {})
      expect(await waiting()).toBe(0)
    })

    test('an app that never sold anything starts nothing', async () => {
      await t.mutation(internal.maintenance.run, {})
      expect(await waiting()).toBe(0)
    })
  })

  test('the activity trail\'s event of an effect', () => {
    expect(activityOf('order.paid')).toBe('billing.order_paid')
    expect(activityOf('subscription.ended')).toBe('billing.subscription_revoked')
    expect(activityOf('subscription.resumed')).toBe('billing.subscription_updated')
    expect(['order.disputed', 'order.dispute_won', 'order.dispute_lost'].map(activityOf)).toEqual(['billing.order_disputed', 'billing.dispute_won', 'billing.dispute_lost'])
    // The order says it still counts: the trail has nothing to add.
    expect(activityOf('order.refund_failed')).toBeNull()
  })
})

// A3d review: the open checkout `getBilling` names is the one a second `createCheckout` would return, the caller's own, found whatever the entity's history.
describe('openCheckoutOf', () => {
  const ADA = 'user_ada'
  const row = (key: string, patch: Record<string, unknown> = {}) => ({ provider: 'polar' as const, entityId: entity, productId: 'prod_pro', key, fingerprint: 'f', status: 'open' as const, checkoutId: `chk_${key}`, url: `https://checkout.example/${key}`, openedBy: ADA, createdAt: Date.now(), expiresAt: Date.now() + DAY, ...patch })
  const read = (openedBy = ADA, provider: 'polar' | 'creem' = 'polar') => t.query(api.records.openCheckoutOf, { entityId: entity, provider, openedBy })

  test('finds the open row past 60 completed ones', async () => {
    await t.run(async (ctx) => {
      for (let i = 0; i < 60; i++) await ctx.db.insert('billingCheckouts', row(`done_${i}`, { status: 'completed', completedAt: Date.now() }))
      await ctx.db.insert('billingCheckouts', row('open', { productId: 'prod_team' }))
    })
    expect(await read()).toEqual({ productId: 'prod_team', url: 'https://checkout.example/open', expiresAt: expect.any(Number) })
  })

  test('names none another member opened, another provider holds, that lapsed, or that is within the reuse margin of its expiry', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('billingCheckouts', row('grace', { openedBy: 'user_grace' }))
      await ctx.db.insert('billingCheckouts', row('creem', { provider: 'creem' }))
      await ctx.db.insert('billingCheckouts', row('lapsed', { lapsedAt: Date.now() - 1000 }))
      await ctx.db.insert('billingCheckouts', row('ending', { expiresAt: Date.now() + 4 * 60 * 1000 }))
    })
    expect(await read()).toBeNull()
    expect(await read('user_grace')).toMatchObject({ url: 'https://checkout.example/grace' })
    expect(await read(ADA, 'creem')).toMatchObject({ url: 'https://checkout.example/creem' })
  })

  test('names the newest of the caller\'s open checkouts', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('billingCheckouts', row('older', { productId: 'prod_pro' }))
      await ctx.db.insert('billingCheckouts', row('newer', { productId: 'prod_pack' }))
    })
    expect(await read()).toMatchObject({ productId: 'prod_pack' })
  })
})
