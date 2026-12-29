/// <reference types="vite/client" />
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import { convexTest, type TestConvex } from 'convex-test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import type { AdminRevenue } from '../../src/convex/billing/types/revenue'
import schema from '#hub/component-schema'
import { asUser, backendTest } from 'nuxt-backend/test'
import { seedOrder, seedRecordCustomer, seedSubscription } from '../helpers/billing-records'
import { signingSecret } from '../helpers/secrets'

// The Revenue view's read (analytics): an administrator reads the business
// summed from the records the billing pipeline keeps, with usage per
// catalog meter and the cancel flow's save offers beside them; anyone else
// is refused. Polar's own metrics are not read: every provider reports the
// same way.

const SITE = 'http://localhost:3000'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2027-03-15T12:00:00Z')
const PRODUCT = 'prod_pro'
// The ledger's meter is the catalog's key: the starter catalog's `credits`.
const METER = 'credits'

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'revenue-suite-secret-0123456789abcdefghijklmnop')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  '../fixtures/registration/backend/_generated/api.js': () => Promise.resolve({}),
})

const getRevenue = makeFunctionReference<'action'>('backend:getAdminRevenue') as FunctionReference<'action', 'public', { since: number, until?: number, interval?: 'day' | 'week' | 'month' }, AdminRevenue>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('getRevenue', () => {
  let t: TestConvex<ReturnType<typeof defineSchema>>

  beforeEach(async () => {
    vi.setSystemTime(NOW)
    t = testApp()
    // The business over the last month: two plans started, one renewed, one cancelled and ended.
    await seedRecordCustomer(t, 'org_1', 'cus_1')
    await seedSubscription(t, 'org_1', { subscriptionId: 'sub_1', customerId: 'cus_1', productId: PRODUCT, amount: 1200, createdAt: NOW - 10 * DAY })
    await seedSubscription(t, 'org_1', { subscriptionId: 'sub_2', customerId: 'cus_1', productId: PRODUCT, amount: 1200, status: 'ended', createdAt: NOW - 20 * DAY, endedAt: NOW - 5 * DAY })
    for (const [orderId, paidAt, reason] of [['ord_1', NOW - 10 * DAY, 'subscription_create'], ['ord_2', NOW - 20 * DAY, 'subscription_create'], ['ord_3', NOW - 2 * DAY, 'subscription_cycle']] as const) {
      await seedOrder(t, 'org_1', { orderId, customerId: 'cus_1', productId: PRODUCT, subscriptionId: 'sub_1', amount: 1200, paidAt, reason })
    }
    // Two spends on the credits meter today, as the ledger settles them.
    await t.mutation(components.backend.ledger.setPlanState, { userId: 'org_1', activeProductIds: [], benefits: [] })
    for (const [index, amount] of [[1, 30], [2, 12]] as const) {
      await t.mutation(components.backend.billing.finalize, { userId: 'org_1', externalId: `spend_${index}`, spend: { meterId: METER, name: 'credits', amount } })
    }
  })

  const refusal = (call: Promise<unknown>) => call.then(() => null, (error: unknown) => getBackendError(error))

  test('answers an administrator with the records\' sums, usage per meter and the save offers', async () => {
    const offered = await t.mutation(components.backend.subscriptions.recordOffer, { entityId: 'org_1', subscriptionId: 'sub_2', reason: 'too_expensive', offer: { kind: 'pause', months: 1, resumesAt: NOW + 30 * DAY }, since: 0 })
    await t.mutation(components.backend.subscriptions.recordOffer, { entityId: 'org_2', subscriptionId: 'sub_3', reason: 'unused', offer: { kind: 'pause', months: 1, resumesAt: NOW + 30 * DAY }, since: 0 })
    await t.mutation(components.backend.subscriptions.takeOffer, { offerId: offered!, entityId: 'org_1' })
    const admin = await asUser(t, { role: 'admin', workspace: false })

    const report = await admin.action(getRevenue, { since: NOW - 29 * DAY })
    expect(report.since).toBe(Date.parse('2027-02-14T00:00:00Z'))
    expect(report.until).toBe(Date.parse('2027-03-16T00:00:00Z'))
    expect(report.interval).toBe('day')
    // The amounts are in the catalog's currency, named on the report.
    expect(report.currency).toBe('usd')
    expect(report.periods).toHaveLength(30)
    expect(report.totals).toMatchObject({ monthlyRecurringRevenue: 1200, annualRecurringRevenue: 14400, revenue: 3600, newSubscriptions: 2, renewedSubscriptions: 1, churnedSubscriptions: 1, activeSubscriptions: 1 })
    // What the records do not hold reads null, never a guess.
    expect(report.totals).toMatchObject({ lifetimeValue: null, canceledSubscriptions: null })
    expect(report.cancellations.saveOffers).toEqual({ made: 2, accepted: 1, truncated: false })
    expect(report.meters).toEqual([expect.objectContaining({ meter: 'credits', total: 42 })])
    expect(report.meters[0]!.periods.map(period => period.quantity).filter(Boolean)).toEqual([42])
    // Per week, from Monday: the same totals, cut in six (the window starts on a Sunday).
    const weekly = await admin.action(getRevenue, { since: NOW - 29 * DAY, interval: 'week' })
    expect(weekly.periods).toHaveLength(6)
    expect(weekly.totals.revenue).toBe(3600)
  })

  test('refuses anyone but an administrator in person', async () => {
    const member = await asUser(t, {})
    expect(await refusal(member.action(getRevenue, { since: NOW - DAY }))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    expect(await refusal(t.action(getRevenue, { since: NOW - DAY }))).toMatchObject({ code: 'unauthenticated' })
    const admin = await asUser(t, { role: 'admin', workspace: false })
    const visit = await asUser(t, { impersonatedBy: admin.userId })
    expect(await refusal(visit.action(getRevenue, { since: NOW - DAY }))).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
  })

  test('refuses a window longer than a year, or one that ends before it starts', async () => {
    const admin = await asUser(t, { role: 'admin', workspace: false })
    expect(await refusal(admin.action(getRevenue, { since: NOW - 400 * DAY }))).toMatchObject({ code: 'invalid_input', data: { field: 'since' } })
    expect(await refusal(admin.action(getRevenue, { since: NOW - DAY, until: NOW - 3 * DAY }))).toMatchObject({ code: 'invalid_input', data: { field: 'until' } })
  })
})

describe('the rows a revenue read sums', () => {
  test('stay within what one Convex read may scan and return, however many meters and records there are', async () => {
    const t = convexTest({ schema, modules: import.meta.glob('../../src/convex/components/backend/**/*.ts'), transactionLimits: true })
    vi.setSystemTime(NOW)
    const at = NOW - DAY
    const of = { provider: 'polar' as const, entityId: 'org_1', productId: PRODUCT }
    for (let batch = 0; batch < 3; batch++) {
      await t.run(async (ctx) => {
        for (let row = 0; row < 2700; row++) {
          const id = `${batch}-${row}`
          await ctx.db.insert('billingOrders', { ...of, orderId: id, customerId: 'c', subscriptionId: null, checkoutId: null, reason: 'purchase', amount: 900, taxAmount: 0, currency: 'usd', periodStart: null, periodEnd: null, invoiceNumber: null, paidAt: at, metadata: {}, providerUpdatedAt: at, status: 'paid', refundedAmount: 0, announced: true })
          await ctx.db.insert('billingSubscriptions', { ...of, subscriptionId: id, customerId: 'c', status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: at, currentPeriodEnd: null, trialEnd: null, endedAt: null, amount: 900, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: at, createdAt: at })
        }
      })
      await t.run(async (ctx) => {
        for (let row = 0; row < 2700; row++) {
          const id = `${batch}-${row}`
          await ctx.db.insert('billingCheckouts', { ...of, key: id, fingerprint: 'f', status: 'completed', createdAt: at, expiresAt: at })
          if (row < 1700) await ctx.db.insert('billingUsage', { userId: 'org_1', meterId: 'images', name: 'images', amount: 1, externalId: `i-${id}`, at })
          await ctx.db.insert('billingUsage', { userId: 'org_1', meterId: METER, name: 'credits', amount: 1, externalId: `c-${id}`, at })
        }
      })
    }
    await t.run(ctx => ctx.db.insert('billingUsage', { userId: 'org_1', meterId: 'exports', name: 'exports', amount: 7, externalId: 'x', at }))
    const rows = await t.query(makeFunctionReference<'query'>('records:revenueRows') as FunctionReference<'query'>, { since: NOW - 2 * DAY, until: NOW, meterIds: ['exports', METER, 'images'] }) as { usage: Array<{ meterId: string }>, orders: unknown[], truncated: string[] }
    // Convex refuses an array of more than 8,192.
    expect(rows.usage.length).toBeLessThanOrEqual(8192)
    // A busy meter leaves the others their share.
    expect(rows.usage.filter(row => row.meterId === 'exports')).toHaveLength(1)
    expect(rows.usage.filter(row => row.meterId === 'images').length).toBeGreaterThan(3000)
    expect(rows.truncated).toEqual(['billingOrders', 'billingSubscriptions', 'billingCheckouts', `billingUsage:${METER}`, 'billingUsage:images'])
  }, 120_000)
})

describe('the save offer counts', () => {
  test('count the offers made in the window, and those accepted', async () => {
    const t = convexTest(schema, import.meta.glob('../../src/convex/components/backend/**/*.ts'))
    vi.setSystemTime(NOW)
    const counts = makeFunctionReference<'query'>('subscriptions:offerCounts') as FunctionReference<'query'>
    const offer = { kind: 'pause' as const, months: 1, resumesAt: NOW + 30 * DAY }
    const record = makeFunctionReference<'mutation'>('subscriptions:recordOffer') as FunctionReference<'mutation'>
    const take = makeFunctionReference<'mutation'>('subscriptions:takeOffer') as FunctionReference<'mutation'>
    const id = await t.mutation(record, { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'unused', offer, since: 0 }) as string
    await t.mutation(take, { offerId: id, entityId: 'org_1' })
    vi.setSystemTime(NOW + 2 * DAY)
    await t.mutation(record, { entityId: 'org_2', subscriptionId: 'sub_2', reason: 'other', offer, since: 0 })
    expect(await t.query(counts, { since: NOW - DAY, until: NOW + 3 * DAY })).toEqual({ made: 2, accepted: 1, truncated: false })
    expect(await t.query(counts, { since: NOW + DAY, until: NOW + 3 * DAY })).toEqual({ made: 1, accepted: 0, truncated: false })
  })
})
