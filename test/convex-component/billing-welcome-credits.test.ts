/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { BillingCatalog } from '#hub/catalog'
import type { Pricing } from '#hub/billing-records'
import { asUser, defineBackendTestApp, seedBilling, seedWorkspace } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'

// Welcome credits (`credits: { meter, units, once: true }` on the free
// plan) and a plan's gift lengths, end to end on the fake provider through
// the scaffold an app gets: `billing sync` pushes no benefit for them and
// writes them to the generated ids; a new workspace's first start on the
// free plan, the app's own, grants them once on the credit ledger, however
// often the grant runs and however many starts race, and asks the provider
// nothing; the pricing shows them on the free plan.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
const FAKE = 'http://127.0.0.1:4771'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  meters: { credits: { eventName: 'credits', property: 'amount', unit: { one: 'credit', other: 'credits' } } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 8, once: true } },
    pro: {
      name: 'Pro',
      prices: { month: 1200, year: 12000 },
      credits: { meter: 'credits', units: 500 },
      trial: { interval: 'day', count: 14, pass: true },
      gift: { months: [1, 3, 12] },
    },
  },
} as BillingCatalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

// What `billing sync` writes as the fake provider's entry (checked against the real sync below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { 'free': product('free'), 'pro': product('pro'), 'pro:year': product('pro:year') },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount', unit: { one: 'credit', other: 'credits' } } },
        plans: { free: { month: product('free') }, pro: { month: product('pro'), year: product('pro:year') } },
        passes: { pro: { pass: product('pro-pass'), months: { 1: product('pro-gift-1'), 3: product('pro-gift-3'), 12: product('pro-gift-12') }, trialDays: 14 } },
        free: 'free',
        welcome: { meter: 'credits', units: 8 },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'welcome-credits-suite-secret-0123456789abcdefgh')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = defineBackendTestApp(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const backend = (componentsGeneric() as unknown as { backend: { adapter: Record<'create' | 'deleteOne', FunctionReference<'mutation', 'internal'>>, ledger: { grantedTo: FunctionReference<'query', 'internal', { externalId: string }, string | null> } } }).backend
const adapter = backend.adapter
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

beforeAll(() => {
  // The clock too: the workpool's loop schedules itself by it, and drains only while it stands still.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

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
  ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
  const { products: catalog } = await import('../fixtures/registration/backend/billing.generated') as { products: { sandbox: { polar: unknown } } }
  expect(ids).toEqual(catalog.sandbox.polar)
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

type Caller = Awaited<ReturnType<typeof asUser>>
type Current = { productId: string, free?: true, pass?: { plan: string, trial?: true } } | null

const current = (caller: Caller) => caller.query(fn<'query'>('backend:getCurrentSubscription'), {}) as Promise<Current>
const balance = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
const start = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
const grantWelcome = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId, welcome: true })
/** Whether the entity's welcome credits were granted on the ledger, under their one key. */
const welcomed = async (entityId: string) => await t.query(backend.ledger.grantedTo, { externalId: `refund:welcome:${entityId}` }) === entityId

/** Run the queue for a while, short of the check five and a half minutes after a grant, then let the deliveries land. */
async function runQueue(): Promise<void> {
  for (let step = 0; step < 20; step++) {
    vi.advanceTimersByTime(2000)
    await t.finishInProgressScheduledFunctions()
  }
  await fake.idle()
}

/** Run the queue (the workpool and the scheduler) until nothing is left, then let the deliveries land. */
async function drain(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  await fake.idle()
}

describe('welcome credits', () => {
  test('billing sync writes them to the generated ids and pushes no credit benefit for them', () => {
    expect(ids.welcome).toEqual({ meter: 'credits', units: 8 })
    const free = fake.state.products[ids.products.free!]!
    expect(free.benefitIds.map(id => fake.state.benefits[id]!.type)).not.toContain('meter_credit')
  })

  test('are granted once as the free plan first starts, on the ledger, asking the provider nothing', async () => {
    const ada = await asUser(t, { email: 'delivered@resend.dev' })
    expect(await start(ada.workspaceId!)).toBe('started')
    await drain()
    expect(await current(ada)).toBeNull()
    // One grant of 8, keyed by the workspace; the provider hears of no subscription and no usage event.
    expect(await welcomed(ada.workspaceId!)).toBe(true)
    expect(await balance(ada)).toBe(8)
    expect(fake.state.events).toEqual([])
    expect(Object.keys(fake.state.subscriptions)).toEqual([])
  })

  test('are granted once under retries of the grant', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await start(ada.workspaceId!)
    await drain()
    expect(await balance(ada)).toBe(8)
    // The workpool runs the grant again (a retry after a lost answer, say): the ledger takes one grant per key.
    expect(await grantWelcome(ada.workspaceId!)).toBe('granted_before')
    expect(await grantWelcome(ada.workspaceId!)).toBe('granted_before')
    await drain()
    expect(await balance(ada)).toBe(8)
    // A later start of a workspace that has billing grants nothing either.
    expect(await start(ada.workspaceId!)).toBe('subscribed')
    await drain()
    expect(await balance(ada)).toBe(8)
  })

  test('are granted once when two first starts race', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const outcomes = await Promise.all([start(ada.workspaceId!), start(ada.workspaceId!)])
    expect(outcomes).toContain('started')
    await drain()
    expect(await balance(ada)).toBe(8)
  })

  test('are once per person: a second workspace of the owner, and an account made again with the address, get none', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await start(ada.workspaceId!)
    await drain()
    expect(await welcomed(ada.workspaceId!)).toBe(true)
    // A second workspace its owner holds: the person had theirs.
    const second = await seedWorkspace(t)
    await t.mutation(adapter.create, { input: { model: 'member', data: { organizationId: second, userId: ada.userId, role: 'owner', createdAt: Date.now() } } })
    expect(await start(second)).toBe('started')
    await drain()
    expect(await welcomed(second)).toBe(false)
    // The account deleted, then made again with the address: the same person, and so is one with a tag and a dot added.
    await t.mutation(adapter.deleteOne, { input: { model: 'user', where: [{ field: '_id', value: ada.userId }] } })
    for (const email of ['ada@example.com', 'a.da+again@example.com']) {
      const again = await asUser(t, { email })
      expect(await start(again.workspaceId!)).toBe('started')
      await drain()
      expect(await welcomed(again.workspaceId!)).toBe(false)
    }
  })

  test('are once per sandbox identity outside production: each tag of the provider\'s test address is a person', async () => {
    const pia = await asUser(t, { email: 'delivered+pia@resend.dev' })
    const gus = await asUser(t, { email: 'delivered+gus@resend.dev' })
    for (const person of [pia, gus]) {
      expect(await start(person.workspaceId!)).toBe('started')
      await drain()
      expect(await welcomed(person.workspaceId!)).toBe(true)
    }
    // The same tag again is the same person.
    const second = await seedWorkspace(t)
    await t.mutation(adapter.create, { input: { model: 'member', data: { organizationId: second, userId: pia.userId, role: 'owner', createdAt: Date.now() } } })
    expect(await start(second)).toBe('started')
    await drain()
    expect(await welcomed(second)).toBe(false)
  })

  test('are not queued for an entity that had billing before, as the backfill finds it', async () => {
    const workspaceId = await seedWorkspace(t)
    await asUser(t, { email: 'grace@example.com', workspace: workspaceId, workspaceRole: 'owner' })
    // Billing state the workspace held before this app granted welcome credits.
    await seedBilling(t, workspaceId)
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
    expect(await start(workspaceId)).toBe('subscribed')
    await drain()
    expect(await welcomed(workspaceId)).toBe(false)
  })

  test('a sync of the entitlements after the grant keeps it, and so does the check that reads the balance back', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await start(ada.workspaceId!)
    await runQueue()
    expect(await welcomed(ada.workspaceId!)).toBe(true)
    expect(await balance(ada)).toBe(8)
    await ada.action(fn<'action'>('backend:syncEntitlements'), {})
    expect(await balance(ada)).toBe(8)
    // The check, past the cache's window, reads the same.
    await drain()
    expect(await balance(ada)).toBe(8)
  })

  test('an entity that no longer exists is not granted', async () => {
    expect(await grantWelcome('j57f8h3a5mv0rq0ktbq7tv4n7d7sgk3e')).toBe('gone')
    expect(await welcomed('j57f8h3a5mv0rq0ktbq7tv4n7d7sgk3e')).toBe(false)
  })
})

describe('the pricing', () => {
  test('shows the welcome credits on the free plan, with the meter\'s unit', async () => {
    const pricing = await t.query(fn<'query'>('backend:getPricing'), {}) as Pricing
    const free = pricing.plans.find(plan => plan.key === 'free')!
    expect(free.welcome).toEqual({ meter: 'credits', unit: { one: 'credit', other: 'credits' }, units: 8 })
    expect(free.prices.month?.credits).toBeUndefined()
    expect(pricing.plans.find(plan => plan.key === 'pro')).not.toHaveProperty('welcome')
    expect(pricing.launched).toBe(true)
  })

  // Plan gifts are refused until they return on the records (A3c2): no plan shows a gift length.
  test('shows no gift length while plan gifts are refused', async () => {
    const pricing = await t.query(fn<'query'>('backend:getPricing'), {}) as Pricing
    expect(pricing.plans.find(plan => plan.key === 'pro')).not.toHaveProperty('gift')
    expect(pricing.plans.find(plan => plan.key === 'free')).not.toHaveProperty('gift')
  })
})
