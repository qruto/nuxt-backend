/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import { convexTest, type TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { internal } from '#hub/component-api'
import schema from '#hub/component-schema'
import { ENDED_CONTRACT_RETENTION_MS, MAINTENANCE_TASKS, RENEWAL_CONSENT_RETENTION_MS } from '../../src/convex/components/backend/maintenance'
import { ERASURE_PARTICIPANTS } from '../../src/convex/components/backend/account'
import { SAVE_OFFER_OPEN_MS } from '../../src/convex/components/backend/subscriptions'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import type { Billing, Subscription } from '#hub/billing-records'

// The billing lifecycle (LIFECYCLE): the component's own records, taken once
// each, and the reverse trial on the fake provider: billing sync makes
// nothing for it, and a new workspace holds the plan for the trial's days on
// the app's own records, then is on the free plan.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4752'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } },
    pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 }, features: ['priority'], trial: { interval: 'day', count: 14, pass: true } },
  },
  features: { priority: { description: 'Priority support' } },
} as Catalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro') },
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'lifecycle-suite-secret-0123456789abcdefghijklmnop')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})
const modules = import.meta.glob('../../src/convex/components/backend/**/*.ts')

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const lifecycle = makeFunctionReference

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('the lifecycle records', () => {
  const component = () => convexTest(schema, modules)
  const m = (name: string) => lifecycle<'mutation'>(`subscriptions:${name}`) as FunctionReference<'mutation'>
  const q = (name: string) => lifecycle<'query'>(`subscriptions:${name}`) as FunctionReference<'query'>

  beforeEach(() => vi.setSystemTime(new Date('2027-01-05T10:00:00Z')))

  test('an offer is taken once, by the entity it was made to, while it is open', async () => {
    const t = component()
    const offer = { kind: 'pause' as const, months: 2, resumesAt: Date.now() + 90 * DAY }
    const id = await t.mutation(m('recordOffer'), { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'unused', offer, since: Date.now() - 365 * DAY }) as string
    expect(await t.query(q('lastOffer'), { entityId: 'org_1', since: Date.now() - 365 * DAY })).toBe(Date.now())
    // One offer in the window: a second cancellation at the same time gets none.
    expect(await t.mutation(m('recordOffer'), { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'too_expensive', offer, since: Date.now() - 365 * DAY })).toBeNull()
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_2' })).toBeNull()
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_1' })).toMatchObject({ subscriptionId: 'sub_1', offer })
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_1' })).toBeNull()
    // Given back when the provider refused it, it can be taken again, but not once the flow's sitting is over.
    await t.mutation(m('releaseOffer'), { offerId: id })
    vi.setSystemTime(Date.now() + SAVE_OFFER_OPEN_MS + 1)
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_1' })).toBeNull()
    expect(await t.mutation(m('takeOffer'), { offerId: 'not-an-id', entityId: 'org_1' })).toBeNull()
  })

  test('a step is marked once per window, a withdrawal once per subscription', async () => {
    const t = component()
    expect(await t.mutation(m('markOnce'), { key: 'checkout:co_1' })).toBe(true)
    expect(await t.mutation(m('markOnce'), { key: 'checkout:co_1' })).toBe(false)
    const renewal = { key: 'renewal:sub_1', every: 330 * DAY }
    expect(await t.query(q('isMarked'), renewal)).toBe(false)
    expect(await t.mutation(m('markOnce'), { key: 'renewal:sub_1', every: 330 * DAY })).toBe(true)
    expect(await t.query(q('isMarked'), renewal)).toBe(true)
    vi.setSystemTime(Date.now() + 331 * DAY)
    expect(await t.query(q('isMarked'), renewal)).toBe(false)
    expect(await t.mutation(m('markOnce'), { key: 'renewal:sub_1', every: 330 * DAY })).toBe(true)
    const withdrawal = { entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: Date.now() }
    expect(await t.mutation(m('recordWithdrawal'), withdrawal)).toBe(true)
    expect(await t.mutation(m('recordWithdrawal'), withdrawal)).toBe(false)
    expect(await t.query(q('withdrawalOf'), { subscriptionId: 'sub_1' })).toEqual({ at: withdrawal.at, userId: 'u1' })
  })

  test('a consent proof is confirmed by its subscription; one that started nothing is deleted after two days', async () => {
    const t = component()
    const proof = { entityId: 'org_1', userId: 'u1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1, termsVersion: '2026-10-01' }
    await t.mutation(m('recordConsent'), { ...proof, checkoutId: 'co_kept' })
    await t.mutation(m('recordConsent'), { ...proof, checkoutId: 'co_left' })
    expect(await t.mutation(m('confirmConsent'), { checkoutId: 'co_kept', subscriptionId: 'sub_1', at: Date.now() })).toBe(true)
    expect(await t.mutation(m('confirmConsent'), { checkoutId: 'co_kept', subscriptionId: 'sub_1', at: Date.now() })).toBe(false)
    const { entityId: _entity, ...kept } = proof
    expect(await t.query(q('consents'), { entityId: 'org_1' })).toEqual([{ ...kept, subscriptionId: 'sub_1', consentedAt: Date.now() }])
    await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, Date.now() + 3 * DAY))
    expect((await t.run(ctx => ctx.db.query('billingRenewalConsents').collect())).map(row => row.checkoutId)).toEqual(['co_kept'])
  })

  test('a consent proof stays while its subscription runs, then until three years after the consent or one after the end', async () => {
    const t = component()
    const start = Date.now()
    const year = ENDED_CONTRACT_RETENTION_MS
    const proof = { entityId: 'org_1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1 }
    for (const name of ['long', 'short', 'erased']) {
      await t.mutation(m('recordConsent'), { ...proof, checkoutId: `co_${name}` })
      await t.mutation(m('confirmConsent'), { checkoutId: `co_${name}`, subscriptionId: `sub_${name}`, at: start })
    }
    const subscription = { provider: 'stripe' as const, customerId: 'cus_1', entityId: 'org_1', productId: 'prod_pro', status: 'active' as const, cancelAtPeriodEnd: false, currentPeriodStart: start, currentPeriodEnd: null, trialEnd: null, endedAt: null, amount: 2900, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: start, createdAt: start }
    const ended = (at: number) => ({ status: 'ended' as const, endedAt: at })
    const ids = await t.run(async ctx => ({
      long: await ctx.db.insert('billingSubscriptions', { ...subscription, subscriptionId: 'sub_long' }),
      short: await ctx.db.insert('billingSubscriptions', { ...subscription, subscriptionId: 'sub_short', ...ended(start + year / 2) }),
    }))
    const sweep = async (at: number) => {
      await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, at))
      return (await t.run(ctx => ctx.db.query('billingRenewalConsents').collect())).map(row => row.checkoutId)
    }
    const threeYears = start + RENEWAL_CONSENT_RETENTION_MS
    // The plan that ended in its first year: its three years are the later date.
    expect(await sweep(threeYears - DAY)).toEqual(['co_long', 'co_short', 'co_erased'])
    expect(await sweep(threeYears + DAY)).toEqual(['co_long', 'co_erased'])
    // A second pass on the same day reads neither kept proof again.
    expect(await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, threeYears + DAY))).toEqual({ pruned: 0, done: true })
    // Four years on, the running plan's proof is still there; the one whose subscription left the records had its year.
    expect(await sweep(threeYears + year + 2 * DAY)).toEqual(['co_long'])
    // It ends five years in, and the proof goes a year later, not before.
    const end = start + 5 * year
    await t.run(ctx => ctx.db.patch('billingSubscriptions', ids.long, ended(end)))
    expect(await sweep(end + 30 * DAY)).toEqual(['co_long'])
    expect(await sweep(end + year - DAY)).toEqual(['co_long'])
    expect(await sweep(end + year + DAY)).toEqual([])
  })

  test('the proof of a plan erased with its account after a first review stays a year more', async () => {
    const t = component()
    const start = Date.now()
    const threeYears = start + RENEWAL_CONSENT_RETENTION_MS
    const sweep = async (at: number) => {
      await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, at))
      return (await t.run(ctx => ctx.db.query('billingRenewalConsents').collect())).map(row => row.checkoutId)
    }
    await t.mutation(m('recordConsent'), { entityId: 'org_1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1, checkoutId: 'co_1' })
    await t.mutation(m('confirmConsent'), { checkoutId: 'co_1', subscriptionId: 'sub_1', at: start })
    await t.run(ctx => ctx.db.insert('billingSubscriptions', { provider: 'stripe', subscriptionId: 'sub_1', customerId: 'cus_1', entityId: 'org_1', productId: 'prod_pro', status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: start, currentPeriodEnd: null, trialEnd: null, endedAt: null, amount: 2900, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: start, createdAt: start }))
    expect(await sweep(threeYears + DAY)).toEqual(['co_1'])
    // Eleven months later the workspace is deleted, and its plan with it.
    await t.run(async (ctx) => {
      const erasure = { alias: 'erased:1', deleted: ['org_1'] }
      await ERASURE_PARTICIPANTS.billing(ctx as never, erasure as never)
      await ERASURE_PARTICIPANTS.billingProofs(ctx as never, erasure as never)
    })
    expect(await sweep(threeYears + 366 * DAY + DAY)).toEqual(['co_1'])
    expect(await sweep(threeYears + 366 * DAY + 364 * DAY)).toEqual(['co_1'])
    expect(await sweep(threeYears + 366 * DAY + 367 * DAY)).toEqual([])
  })
})

describe('the Billing tab', () => {
  const component = () => convexTest(schema, modules)
  const m = (name: string) => lifecycle<'mutation'>(`subscriptions:${name}`) as FunctionReference<'mutation'>
  const q = (name: string) => lifecycle<'query'>(`subscriptions:${name}`) as FunctionReference<'query'>

  beforeEach(() => vi.setSystemTime(new Date('2027-01-05T10:00:00Z')))

  describe('the settlement of a withdrawal from a plan', () => {
    const plan = { provider: 'stripe' as const, subscriptionId: 'sub_1' }
    /** A withdrawal from `sub_1`, bought now with one order of 1000 and a grant of 80 credits, `spent` of them used; its buyer ticked the box (`asked`) unless told otherwise. */
    const bought = async ({ spent = 0, order = {}, grant = {}, asked = true }: { spent?: number, order?: Record<string, unknown>, grant?: Record<string, unknown>, asked?: boolean } = {}) => {
      const t = component()
      const now = Date.now()
      const takenBack = Number(grant.takenBack ?? 0)
      await t.run(async (ctx) => {
        await ctx.db.insert('billingOrders', { provider: 'stripe', orderId: 'ord_1', entityId: 'org_1', customerId: 'cus_1', productId: 'prod_pro', subscriptionId: 'sub_1', checkoutId: null, reason: 'subscription_create', status: 'paid', amount: 1000, refundedAmount: 0, announced: true, paidAt: now, taxAmount: null, currency: 'eur', invoiceNumber: null, periodStart: now, periodEnd: now + 30 * DAY, metadata: {}, providerUpdatedAt: now, ...order } as never)
        await ctx.db.insert('billingCreditGrants', { userId: 'org_1', meterId: 'credits', externalId: 'order:stripe:ord_1:credits', amount: 80, source: 'plan', rollover: true, consumedAtGrant: 0, orderId: 'ord_1', subscriptionId: 'sub_1', at: now, ...grant } as never)
        await ctx.db.insert('billingEntitlements', { userId: 'org_1', meters: [{ meterId: 'credits', balance: 80 - spent - takenBack, consumedUnits: spent, creditedUnits: 80 - takenBack }], activeProductIds: ['prod_pro'], benefits: [], updatedAt: now })
      })
      await t.mutation(m('recordConsent'), { checkoutId: 'co_1', entityId: 'org_1', productId: 'prod_pro', amount: 1000, currency: 'eur', interval: 'month', intervalCount: 1, ...(asked ? { startConsent: '2026-12-29' } : {}) })
      await t.mutation(m('confirmConsent'), { checkoutId: 'co_1', subscriptionId: 'sub_1', at: now })
      await t.mutation(m('recordWithdrawal'), { entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: now })
      const settle = (more: Record<string, unknown> = {}) => t.mutation(m('settleWithdrawal'), { ...plan, since: now, period: { start: now, end: now + 30 * DAY }, currency: 'eur', trial: false, ...more })
      const balance = () => t.run(async ctx => (await ctx.db.query('billingEntitlements').first())!.meters[0]!.balance)
      const refund = async () => (await t.query(q('lifecycleConsole'), {}) as { withdrawals: Array<{ refund?: unknown }> }).withdrawals[0]!.refund
      return { t, settle, balance, refund }
    }

    /** The refund of one order: a share of it, or `whole`, all it still holds. */
    const owes = (amount: number, whole = false, orderId = 'ord_1') => ({ due: amount, currency: 'eur', orders: [{ orderId, amount, whole }] })

    /** The same purchase by someone who had 8 credits besides, free ones unless told otherwise, and spent `spent` in all. */
    const withFree = async (spent: number, grant: Record<string, unknown> = {}) => {
      const plan = await bought()
      await plan.t.run(async (ctx) => {
        await ctx.db.insert('billingCreditGrants', { userId: 'org_1', meterId: 'credits', externalId: 'besides', amount: 8, source: 'grant', rollover: true, consumedAtGrant: 0, at: Date.now(), ...grant } as never)
        await ctx.db.patch((await ctx.db.query('billingEntitlements').first())!._id, { meters: [{ meterId: 'credits', balance: 88 - spent, consumedUnits: spent, creditedUnits: 88 }] })
      })
      return plan
    }

    test('takes the credits that roll over too, and answers what the unused ones come to, rounded up, once and again', async () => {
      const { settle, balance } = await bought({ spent: 27 })
      expect(await settle()).toEqual(owes(663))
      expect(await balance()).toBe(0)
      expect(await settle()).toEqual(owes(663))
    })

    test('counts the credits the buyer had for free as spent first, and leaves what is left of them', async () => {
      const more = await withFree(28)
      expect(await more.settle()).toMatchObject({ due: 750 })
      expect(await more.balance()).toBe(0)
      const fewer = await withFree(5)
      expect(await fewer.settle()).toMatchObject({ due: 1000 })
      expect(await fewer.balance()).toBe(3)
    })

    test('counts a referral\'s and a gift\'s credits as free, but none that were given back after a spend', async () => {
      for (const externalId of ['referral:r_1', 'gift:g_1']) expect(await (await withFree(28, { source: 'pack', externalId })).settle()).toMatchObject({ due: 750 })
      // 28 spent, then 10 of them given back: 8 free ones and 10 of the plan's were used.
      const { t, settle, balance } = await withFree(28)
      await t.mutation(lifecycle<'mutation'>('ledger:grantCredits') as FunctionReference<'mutation'>, { userId: 'org_1', meterId: 'credits', amount: 10, externalId: 'refund:job_1', source: 'grant', rollover: true, unspends: true })
      expect(await balance()).toBe(70)
      expect(await settle()).toMatchObject({ due: 875 })
      expect(await balance()).toBe(0)
    })

    test('counts what was given back as not used, whichever credits landed between', async () => {
      // 28 spent, 25 of them before the 8 free ones landed; 10 given back leave 18, the free ones untouched.
      const { t, settle, balance } = await withFree(28, { consumedAtGrant: 25 })
      await t.mutation(lifecycle<'mutation'>('ledger:grantCredits') as FunctionReference<'mutation'>, { userId: 'org_1', meterId: 'credits', amount: 10, externalId: 'refund:job_1', source: 'grant', rollover: true, unspends: true })
      expect(await settle()).toMatchObject({ due: 775 })
      expect(await balance()).toBe(8)
    })

    test('counts a pack\'s credits as spent last, and free ones that landed later for what was used since', async () => {
      const pack = await withFree(28, { source: 'pack', externalId: 'order:stripe:ord_2:credits', orderId: 'ord_2' })
      expect(await pack.settle()).toMatchObject({ due: 650 })
      expect(await pack.balance()).toBe(8)
      const later = await withFree(28, { consumedAtGrant: 25 })
      expect(await later.settle()).toMatchObject({ due: 688 })
      expect(await later.balance()).toBe(5)
    })

    test('counts the credits an earlier month left over as spent before the ones that go back', async () => {
      const { t, settle, balance } = await bought()
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('billingEntitlements').first())!
        const [grant] = await ctx.db.query('billingCreditGrants').collect()
        const { _id, _creationTime, ...latest } = grant!
        await ctx.db.patch(_id, { orderId: 'ord_0', externalId: 'order:stripe:ord_0:credits' })
        await ctx.db.insert('billingCreditGrants', latest)
        await ctx.db.patch(row._id, { meters: [{ meterId: 'credits', balance: 60, consumedUnits: 100, creditedUnits: 160 }] })
      })
      expect(await settle()).toMatchObject({ due: 750 })
      expect(await balance()).toBe(0)
    })

    test('counts what a running job holds as used, the free credits first', async () => {
      const { t, settle, balance } = await withFree(20)
      await t.run(async ctx => ctx.db.patch((await ctx.db.query('billingEntitlements').first())!._id, { pendingSpends: [{ externalId: 'job', meterId: 'credits', amount: 20, at: Date.now() + 1 }] as never }))
      expect(await settle()).toMatchObject({ due: 850 })
      expect(await balance()).toBe(0)
      // Of the 20 held, the plan's 12 are gone; the buyer's own 8 come back if the job gives them up.
      expect(await t.run(async ctx => (await ctx.db.query('billingEntitlements').first())!.pendingSpends)).toEqual([expect.objectContaining({ amount: 20, lapsed: 12 })])
    })

    test('keeps the credits that roll over of a plan that ends without a withdrawal', async () => {
      const { t, balance } = await bought()
      await t.mutation(m('dropWithdrawal'), { subscriptionId: 'sub_1' })
      await t.mutation(lifecycle<'mutation'>('ledger:lapseSubscription') as FunctionReference<'mutation'>, { ...plan, entityId: 'org_1' })
      expect(await balance()).toBe(80)
    })

    test('counts the months of a yearly plan still to come as not used', async () => {
      const { settle } = await bought({ spent: 80, order: { amount: 12000 }, grant: { externalId: `cycle:sub_1:pro:${Date.now()}` } })
      expect(await settle()).toEqual(owes(11000))
    })

    test('gives everything back to a buyer who saw no box, by an administrator\'s hand once they used some', async () => {
      const { t, settle, balance } = await bought({ spent: 27, asked: false })
      expect(await settle()).toEqual({ due: 1000, currency: 'eur', orders: [] })
      expect(await balance()).toBe(0)
      expect(await t.query(q('consents'), { entityId: 'org_1' })).toEqual([expect.not.objectContaining({ startConsent: expect.anything() })])
      expect(await (await bought({ asked: false })).settle()).toEqual(owes(1000, true))
      expect(await (await bought({ asked: false, grant: { orderId: 'ord_other' }, order: { refundedAmount: 400, status: 'partially_refunded' } })).settle()).toEqual(owes(600, true))
    })

    test('takes an earlier refund off what the unused credits come to, and counts none it took back as used', async () => {
      // 40% went back before: of the month still open, 32 credits with it; of the year's months to come, nothing yet.
      const month = await bought({ spent: 27, order: { refundedAmount: 400, status: 'partially_refunded' }, grant: { takenBack: 32 } })
      expect(await month.settle()).toEqual(owes(263))
      const year = await bought({ spent: 80, order: { amount: 12000, refundedAmount: 4800, status: 'partially_refunded' }, grant: { externalId: `cycle:sub_1:pro:${Date.now()}` } })
      expect(await year.settle()).toEqual(owes(6200))
    })

    test('owes nothing where every credit was used, or more was refunded than the unused ones come to', async () => {
      const used = await bought({ spent: 80 })
      expect(await used.settle()).toEqual({ due: 0, currency: 'eur', orders: [] })
      expect(await used.refund()).toEqual({ amount: 0, currency: 'eur', status: 'none' })
      expect(await (await bought({ spent: 80, order: { refundedAmount: 400, status: 'partially_refunded' } })).settle()).toEqual({ due: 0, currency: 'eur', orders: [] })
    })

    test('says what is left to send, what waits for the provider and what went out', async () => {
      const { t, settle, refund } = await bought({ order: { refundedAmount: 400, status: 'partially_refunded' } })
      expect(await settle()).toEqual(owes(600, true))
      expect(await refund()).toEqual({ amount: 600, currency: 'eur', status: 'open' })
      const refunded = (refundedAmount: number) => t.run(async ctx => ctx.db.patch((await ctx.db.query('billingOrders').first())!._id, { refundedAmount }))
      await refunded(500)
      expect(await refund()).toEqual({ amount: 500, currency: 'eur', status: 'open' })
      await t.mutation(lifecycle<'mutation'>('records:askRefund') as FunctionReference<'mutation'>, { provider: 'stripe', orderId: 'ord_1', key: 'ask_1', amount: 500, reason: 'withdrawal' })
      expect(await refund()).toEqual({ amount: 600, currency: 'eur', status: 'pending' })
      // A cent less than was due: a provider that adds the tax itself rounds it so.
      await refunded(999)
      expect(await refund()).toEqual({ amount: 600, currency: 'eur', status: 'sent' })
    })

    test('gives back the days still to come of a plan without credits', async () => {
      const bare = (order: Record<string, unknown> = {}) => bought({ grant: { orderId: 'ord_other' }, order })
      const start = Date.now()
      const late = async (plan: Awaited<ReturnType<typeof bare>>, more?: Record<string, unknown>) => {
        await plan.t.run(async ctx => ctx.db.patch((await ctx.db.query('billingWithdrawals').first())!._id, { at: start + 10 * DAY }))
        return await plan.settle(more)
      }
      // 20 of its 30 days, rounded up; 355 of a year's 365.
      expect(await late(await bare())).toEqual(owes(667))
      expect(await late(await bare({ amount: 12000, periodEnd: start + 365 * DAY }))).toEqual(owes(11672))
      // An order that names no period runs for the subscription's.
      expect(await late(await bare({ periodStart: null, periodEnd: null }), { period: { start, end: start + 40 * DAY } })).toEqual(owes(750))
      // Without an end anywhere nobody can say: the administrator's.
      const endless = await bare({ periodStart: null, periodEnd: null })
      expect(await late(endless, { period: { start, end: null } })).toEqual({ due: null, currency: 'eur', orders: [] })
      expect(await endless.refund()).toEqual({ amount: null, currency: 'eur', status: 'open' })
    })

    test('takes it from the newest order first where two paid for the plan', async () => {
      const { t, settle } = await bought({ spent: 40 })
      await t.run(async (ctx) => {
        const { _id, _creationTime, ...order } = (await ctx.db.query('billingOrders').first())!
        await ctx.db.insert('billingOrders', { ...order, orderId: 'ord_2', amount: 600, paidAt: order.paidAt + 1, reason: 'subscription_update' })
      })
      // Half of the 80 credits the 1600 bought are left.
      expect(await settle()).toEqual({ due: 800, currency: 'eur', orders: [{ orderId: 'ord_2', amount: 600, whole: true }, { orderId: 'ord_1', amount: 200, whole: false }] })
    })

    test('owes nothing for a trial, and answers nothing without a payment or a withdrawal', async () => {
      const trial = await bought({ order: { amount: 0 } })
      expect(await trial.settle({ trial: true })).toEqual({ due: 0, currency: 'eur', orders: [] })
      expect(await trial.refund()).toEqual({ amount: 0, currency: 'eur', status: 'none' })
      expect(await (await bought({ order: { amount: 0 } })).settle()).toBeNull()
      expect(await component().mutation(m('settleWithdrawal'), { ...plan, since: Date.now(), period: { start: Date.now(), end: null }, currency: 'eur', trial: false })).toBeNull()
    })

    test('raises an alert from the tenth day while the refund has not arrived, for five days', async () => {
      const { t, settle } = await bought()
      await settle()
      const at = Date.now()
      const jobs = async (name: string) => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => job.name.includes(name))
      const checks = async () => (await jobs('checkRefund')).map(job => job.scheduledTime)
      const raised = async () => (await jobs('raise')).map(job => (job.args[0] as { alert: { key: string, period: string, message: string } }).alert)
      expect(await checks()).toEqual([at + 10 * DAY])
      const withdrawalId = await t.run(async ctx => (await ctx.db.query('billingWithdrawals').first())!._id)
      const check = async (day: number) => {
        vi.setSystemTime(at + day * DAY)
        const before = (await checks()).length
        await t.mutation(internal.subscriptions.checkRefund, { withdrawalId })
        return (await checks()).length - before
      }
      // Each looks again a day later, until the day after it was due.
      expect(await check(10)).toBe(1)
      expect(await check(14)).toBe(1)
      expect(await check(15)).toBe(0)
      const alerts = await raised()
      expect(alerts.map(alert => [alert.key, alert.period])).toEqual(['2027-01-15', '2027-01-19', '2027-01-20'].map(day => ['needs_attention:withdrawal_due', day]))
      expect(alerts[0]!.message).toBe('The refund of a withdrawal has not arrived, and is due by 2027-01-19: the admin console\'s Billing tab lists what is left to send.')
      // Arrived: nothing to say, and no more looks.
      await t.run(async ctx => ctx.db.patch((await ctx.db.query('billingOrders').first())!._id, { refundedAmount: 1000 }))
      expect(await check(11)).toBe(0)
      expect(await raised()).toHaveLength(3)
    })
  })

  test('lists the offers, withdrawals and confirmed consent proofs newest first, all of them or one entity\'s', async () => {
    const t = component()
    const since = Date.now() - 365 * DAY
    await t.mutation(m('recordOffer'), { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'unused', offer: { kind: 'pause', months: 2 }, since })
    vi.setSystemTime(Date.now() + DAY)
    const taken = await t.mutation(m('recordOffer'), { entityId: 'org_2', subscriptionId: 'sub_2', reason: 'too_expensive', offer: { kind: 'discount', discount: 'stay30' }, since }) as string
    await t.mutation(m('takeOffer'), { offerId: taken, entityId: 'org_2' })
    await t.mutation(m('recordWithdrawal'), { entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: Date.now() })
    const proof = { userId: 'u1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1 }
    await t.mutation(m('recordConsent'), { ...proof, entityId: 'org_1', checkoutId: 'co_1' })
    await t.mutation(m('recordConsent'), { ...proof, entityId: 'org_2', checkoutId: 'co_2' })
    await t.mutation(m('recordConsent'), { ...proof, entityId: 'org_2', checkoutId: 'co_left' })
    await t.mutation(m('confirmConsent'), { checkoutId: 'co_1', subscriptionId: 'sub_1', at: Date.now() - 1000 })
    await t.mutation(m('confirmConsent'), { checkoutId: 'co_2', subscriptionId: 'sub_2', at: Date.now() })

    const all = await t.query(q('lifecycleConsole'), {}) as { saveOffers: Array<Record<string, unknown>>, withdrawals: unknown[], consents: Array<Record<string, unknown>> }
    expect(all.saveOffers.map(row => [row.entityId, row.acceptedAt !== undefined])).toEqual([['org_2', true], ['org_1', false]])
    expect(all.withdrawals).toEqual([{ entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: Date.now() }])
    // The checkout that started nothing is no proof.
    expect(all.consents.map(row => row.subscriptionId)).toEqual(['sub_2', 'sub_1'])

    const one = await t.query(q('lifecycleConsole'), { entityId: 'org_1' }) as typeof all
    expect(one.saveOffers.map(row => row.entityId)).toEqual(['org_1'])
    expect(one.consents.map(row => row.subscriptionId)).toEqual(['sub_1'])
    expect((await t.query(q('lifecycleConsole'), { entityId: 'org_9' }) as typeof all).withdrawals).toEqual([])
  })

  test('keeps a cancellation from the cancel page with the effect that deals with it, settles it once and lists it for three years', async () => {
    const t = component()
    const of = (name: string) => makeFunctionReference<'mutation'>(`cancellations:${name}`)
    const latest = (args: Record<string, unknown> = {}) => t.query(makeFunctionReference<'query'>('cancellations:latest'), args) as Promise<Array<Record<string, unknown>>>
    const declared = { kind: 'ordinary', name: 'Ada', email: 'ada@example.com', contract: 'Pro', locale: 'de' }
    const receivedAt = Date.now()
    expect(await t.mutation(of('receive'), { ...declared, provider: 'stripe' })).toBe(receivedAt)
    const [first] = await latest()
    expect(first).toEqual({ ...declared, id: expect.any(String), receivedAt })
    const effects = await t.run(ctx => ctx.db.query('billingEffects').collect())
    expect(effects).toEqual([expect.objectContaining({ effectId: `cancellation:${first!.id}`, kind: 'cancellation.received', provider: 'stripe', status: 'pending', nextAttemptAt: receivedAt })])

    const outcome = { userId: 'u1', entityId: 'org_1', subscriptionId: 'sub_1', productId: 'prod_pro', scheduled: true, endsAt: receivedAt + 30 * DAY }
    await t.mutation(of('settle'), { id: first!.id, ...outcome })
    // A run that answers late changes nothing.
    await t.mutation(of('settle'), { id: first!.id, left: 'refused' })
    await t.mutation(of('settle'), { id: 'not-an-id', left: 'refused' })
    expect(await latest()).toEqual([{ ...first, ...outcome, settledAt: expect.any(Number) }])

    vi.setSystemTime(receivedAt + DAY)
    await t.mutation(of('receive'), { ...declared, contract: 'Another', provider: 'stripe' })
    expect((await latest()).map(row => row.contract)).toEqual(['Another', 'Pro'])
    expect((await latest({ entityId: 'org_1' })).map(row => row.contract)).toEqual(['Pro'])
    expect(await latest({ entityId: 'org_9' })).toEqual([])

    await t.run(ctx => MAINTENANCE_TASKS.billingCancellations!(ctx as never, receivedAt + RENEWAL_CONSENT_RETENTION_MS + 1))
    expect((await latest()).map(row => row.contract)).toEqual(['Another'])
  })
})

describe('the reverse trial', () => {
  let t: TestConvex<ReturnType<typeof defineSchema>>
  let fake: PolarFake
  let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

  beforeEach(async () => {
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
    t = testApp()
    const app = t
    fake = createPolarFake({
      baseUrl: FAKE,
      fetcher: (url, init) => app.fetch(new URL(url).pathname, { method: 'POST', headers: init.headers, body: init.body as string }),
    })
    vi.stubGlobal('fetch', routeToFake(fake, FAKE))
    fake.ensureEndpoint(ENDPOINT, SECRET)
    ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
    await fake.idle()
  })

  afterEach(async () => {
    await fake.idle()
    fake.close()
    vi.unstubAllGlobals()
  })

  type Current = Subscription | null
  const current = async (caller: Awaited<ReturnType<typeof asUser>>): Promise<Current> => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.subscription ?? null
  const startFree = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
  const drain = async () => {
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await fake.idle()
  }

  test('billing sync makes nothing for the trial, and the plan sells with no trial of its own', async () => {
    expect(ids.passes).toBeUndefined()
    expect(Object.keys(fake.state.products).length).toBe(2)
    const pro = Object.values(fake.state.products).find(product => product.id === ids.products.pro)!
    expect(pro.trialInterval ?? null).toBeNull()
  })

  test('holds the plan on a new workspace for the trial\'s days, asking the provider nothing, then the free plan', async () => {
    const ana = await asUser(t, { email: 'delivered@resend.dev' })
    await startFree(ana.workspaceId!)
    const held = (await current(ana))!
    expect(held).toMatchObject({ plan: 'pro', pass: { plan: 'pro', trial: true } })
    expect(held.pass!.endsAt - held.pass!.startedAt).toBeLessThanOrEqual(14 * DAY)
    expect(held.pass!.endsAt - held.pass!.startedAt).toBeGreaterThan(14 * DAY - 1000)
    expect(await t.query(components.backend.gifts.activePass, { entityId: ana.workspaceId! })).toMatchObject({ plan: 'pro', trial: true, endsAt: held.pass!.endsAt })
    expect(await ana.query(fn<'query'>('backend:getCredits'), {})).toEqual({ meters: [expect.objectContaining({ name: 'credits', balance: 500 })] })
    expect(Object.keys(fake.state.subscriptions)).toEqual([])
    // Its day: the gift sweep ends it, and the workspace is on the free plan.
    vi.setSystemTime(held.pass!.endsAt + 1000)
    await t.action(internalFn('backend:runGiftSweep'), {})
    await drain()
    expect(await current(ana)).toBeNull()
    expect(await t.query(components.backend.gifts.activePass, { entityId: ana.workspaceId! })).toBeNull()
    expect(await ana.query(fn<'query'>('backend:getCredits'), {})).toEqual({ meters: [expect.objectContaining({ name: 'credits', balance: 20 })] })
    expect(Object.keys(fake.state.subscriptions)).toEqual([])
  })
})
