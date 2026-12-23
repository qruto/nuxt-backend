/// <reference types="vite/client" />
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import type { Catalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'
import { setupBilling } from '#hub/billing'
import type { CatalogIds } from '#hub/billing-records'
import type { AdminRevenue } from '../../src/convex/billing/types/revenue'
import { setupEmail } from '#hub/email'
import { asUser, backendTest } from 'nuxt-backend/test'
import { seedOrder } from '../helpers/billing-records'

// The window the Revenue view reads, as an administrator asks for it: whole
// UTC days from `since` to `until`, cut at today and at most a year long,
// read per day, week or month, summed from the records the billing pipeline
// keeps (its paid orders, and the usage of each catalog meter); and a
// deployment with no access token, which reads nothing.

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2027-03-15T12:00:00Z')
const TODAY = Date.parse('2027-03-15T00:00:00Z')
const PRO = 'prod_pro'

const CATALOG: Catalog = {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: { pro: { name: 'Pro', prices: { month: 1200 } } },
}

const GENERATED: CatalogIds = {
  products: { pro: PRO },
}

vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'revenue-window-secret-0123456789abcdefghijklmn')

const components = componentsGeneric() as unknown as { backend: {
  ledger: { setPlanState: FunctionReference<'mutation', 'internal', { userId: string, activeProductIds: string[], benefits: never[] }, null> }
  billing: { finalize: FunctionReference<'mutation', 'internal', { userId: string, externalId: string, spend: { meterId: string, name: string, amount: number } }, unknown> }
} }
const email = setupEmail(components as never)
vi.stubEnv('BILLING_ACCESS_TOKEN', '')
const tokenless = setupBilling(components as never, { email, catalog: CATALOG, products: { sandbox: { polar: GENERATED } } })
vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
const billing = setupBilling(components as never, { email, catalog: CATALOG, products: { sandbox: { polar: GENERATED } } })

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './billing.js': () => Promise.resolve(billing.api),
  './tokenless.js': () => Promise.resolve(tokenless.api),
})

type RevenueArgs = { since: number, until?: number, interval?: 'day' | 'week' | 'month' }
const getRevenue = (module = 'billing') => makeFunctionReference<'action'>(`${module}:getAdminRevenue`) as FunctionReference<'action', 'public', RevenueArgs, AdminRevenue>

let t: TestConvex<ReturnType<typeof defineSchema>>

// The first calls of a cold run compile the whole backend.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  vi.setSystemTime(NOW)
  t = testApp()
  // Three paid orders of the plan, 40, 10 and 1 days ago, and a spend of 7 credits two days ago.
  for (const [orderId, daysAgo] of [['ord_1', 40], ['ord_2', 10], ['ord_3', 1]] as const) {
    await seedOrder(t, 'ws_1', { orderId, customerId: 'cus_1', productId: PRO, amount: 1200, paidAt: NOW - daysAgo * DAY })
  }
  vi.setSystemTime(NOW - 2 * DAY)
  await t.mutation(components.backend.ledger.setPlanState, { userId: 'ws_1', activeProductIds: [], benefits: [] })
  await t.mutation(components.backend.billing.finalize, { userId: 'ws_1', externalId: 'spend_1', spend: { meterId: 'credits', name: 'credits', amount: 7 } })
  vi.setSystemTime(NOW)
})

const refusal = (call: Promise<unknown>) => call.then(() => null, (error: unknown) => getBackendError(error))
const admin = () => asUser(t, { role: 'admin', workspace: false })

describe('the window', () => {
  test('is whole UTC days from since\'s day, cut at today however far ahead until is', async () => {
    const report = await (await admin()).action(getRevenue(), { since: NOW - 9.75 * DAY, until: NOW + 5 * DAY })
    expect(report.since).toBe(TODAY - 10 * DAY)
    expect(report.until).toBe(TODAY + DAY)
    expect(report.periods).toHaveLength(11)
    expect(report.periods[0]!.at).toBe(TODAY - 10 * DAY)
    expect(report.totals.revenue).toBe(2400)
    expect(report.meters).toEqual([expect.objectContaining({ meter: 'credits', total: 7 })])
  })

  test('covers a year at the most: 366 days are read, 367 refused', async () => {
    const caller = await admin()
    const year = await caller.action(getRevenue(), { since: NOW - 365 * DAY })
    expect(year.periods).toHaveLength(366)
    expect(year.totals.revenue).toBe(3600)
    expect(await refusal(caller.action(getRevenue(), { since: NOW - 366 * DAY }))).toMatchObject({ code: 'invalid_input', data: { field: 'since', reason: 'too_long' } })
  })

  test('is refused when it is no time, or starts after today', async () => {
    const caller = await admin()
    expect(await refusal(caller.action(getRevenue(), { since: Number.NaN }))).toMatchObject({ code: 'invalid_input', data: { field: 'since' } })
    expect(await refusal(caller.action(getRevenue(), { since: NOW - DAY, until: Number.POSITIVE_INFINITY }))).toMatchObject({ code: 'invalid_input', data: { field: 'until' } })
    expect(await refusal(caller.action(getRevenue(), { since: NOW + 2 * DAY }))).toMatchObject({ code: 'invalid_input', data: { field: 'until' } })
  })

  test('is read per calendar month when asked', async () => {
    const report = await (await admin()).action(getRevenue(), { since: Date.parse('2027-01-20T00:00:00Z'), interval: 'month' })
    expect(report.interval).toBe('month')
    expect(report.periods.map(period => new Date(period.at).toISOString().slice(0, 7))).toEqual(['2027-01', '2027-02', '2027-03'])
    expect(report.periods.map(period => period.revenue)).toEqual([0, 1200, 2400])
  })
})

test('a deployment without an access token reads nothing, even for an administrator', async () => {
  expect(await refusal((await admin()).action(getRevenue('tokenless'), { since: NOW - DAY }))).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: 'not_configured' } })
})
