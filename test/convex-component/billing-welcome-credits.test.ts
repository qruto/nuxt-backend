/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { Pricing, Billing, Subscription } from '#hub/billing-records'
import type { BillingDomain } from '../../src/convex/billing/types/surface'
import { asUser, backendTest, seedBilling, seedWorkspace } from 'nuxt-backend/test'
import { registrationBackend } from '../helpers/registration-backend'
import { signingSecret } from '../helpers/secrets'

// Welcome credits (`credits: { meter, units, once: true }` on the free
// plan) and a plan's gift lengths, end to end on the fake provider through
// the scaffold an app gets: `billing sync` pushes no benefit for them and
// writes them to the generated ids; a new workspace's first start on the
// free plan, the app's own, grants them once on the credit ledger, however
// often the grant runs and however many starts race, beside the reverse
// trial Pro's `trial: { pass: true }` starts, and asks the provider
// nothing; the pricing shows them on the free plan, and Pro's gift lengths.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4771'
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
} as Catalog }))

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
        passes: { pro: { months: { 1: product('pro-gift-1'), 3: product('pro-gift-3'), 12: product('pro-gift-12') } } },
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
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  // A workspace as the auth layer makes it: the app's `'workspace:created'` hook first, crediting it here, then billing hears of it.
  [`${SCAFFOLD}workspaces.ts`]: async () => {
    const { billing } = await registrationBackend<{ billing: BillingDomain }>()
    return {
      created: mutationGeneric({ args: { entityId: v.string(), credit: v.optional(v.number()) }, handler: async (ctx, { entityId, credit }) => {
        if (credit) await billing.refundCredits(ctx as never, { userId: entityId, meter: 'credits', value: credit, externalId: `hello:${entityId}` })
        await billing.entityCreated(ctx, { kind: 'workspace', id: entityId })
        return null
      } }),
    }
  },
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const backend = (componentsGeneric() as unknown as { backend: { adapter: Record<'create' | 'deleteOne', FunctionReference<'mutation', 'internal'>>, gifts: { activePass: FunctionReference<'query', 'internal', { entityId: string }> }, testKit: { putRecord: FunctionReference<'mutation', 'internal', { table: string, row: object }, string> }, ledger: { grantedTo: FunctionReference<'query', 'internal', { externalId: string }, string | null>, grantCredits: FunctionReference<'mutation', 'internal'> } } }).backend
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
  ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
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
type Current = Subscription | null

const current = async (caller: Caller): Promise<Current> => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.subscription ?? null
const balance = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
const start = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
const grantWelcome = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId, welcome: true })
/** Whether the entity's welcome credits were granted on the ledger, under their one key. */
const welcomed = async (entityId: string) => await t.query(backend.ledger.grantedTo, { externalId: `refund:welcome:${entityId}` }) === entityId

/** Run the queue for a while, then let the deliveries land. */
async function runQueue(): Promise<void> {
  for (let step = 0; step < 20; step++) {
    vi.advanceTimersByTime(2000)
    await t.finishInProgressScheduledFunctions()
  }
  await fake.idle()
}

/** The welcome credits and the month of Pro the reverse trial grants beside them. */
const WELCOME_AND_TRIAL = 8 + 500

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

  test('are granted once as the free plan first starts, on the ledger, beside the reverse trial, asking the provider nothing', async () => {
    const ada = await asUser(t, { email: 'delivered@resend.dev' })
    expect(await start(ada.workspaceId!)).toBe('started')
    await runQueue()
    // The reverse trial is a pass on the app's own records: Pro for its 14 days.
    expect(await current(ada)).toMatchObject({ plan: 'pro', pass: { plan: 'pro', trial: true } })
    // One grant of 8, keyed by the workspace, beside the trial's month; the provider hears of no subscription and no usage event.
    expect(await welcomed(ada.workspaceId!)).toBe(true)
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
    expect(fake.state.events).toEqual([])
    expect(Object.keys(fake.state.subscriptions)).toEqual([])
  })

  test('stay as the reverse trial ends: its month of Pro lapses on its end date, before the gift sweep records the end', async () => {
    const ada = await asUser(t, { email: 'delivered+ends@resend.dev' })
    expect(await start(ada.workspaceId!)).toBe('started')
    await runQueue()
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
    // The cycle wakes on the trial's last day: no sweep has run, and the free plan grants no month of its own.
    vi.setSystemTime(Date.now() + 15 * 24 * 60 * 60 * 1000)
    expect(await start(ada.workspaceId!)).toBe('subscribed')
    expect(await current(ada)).toBeNull()
    expect(await balance(ada)).toBe(8)
  })

  test('are granted once under retries of the grant', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await start(ada.workspaceId!)
    await runQueue()
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
    // The workpool runs the grant again (a retry after a lost answer, say): the ledger takes one grant per key.
    expect(await grantWelcome(ada.workspaceId!)).toBe('granted_before')
    expect(await grantWelcome(ada.workspaceId!)).toBe('granted_before')
    await runQueue()
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
    // A later start of a workspace that has billing grants nothing either.
    expect(await start(ada.workspaceId!)).toBe('subscribed')
    await runQueue()
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
  })

  test('are granted once when two first starts race', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const outcomes = await Promise.all([start(ada.workspaceId!), start(ada.workspaceId!)])
    expect(outcomes).toContain('started')
    await runQueue()
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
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

  test('a sync of the entitlements after the grant keeps it, and nothing more runs for it later', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await start(ada.workspaceId!)
    await runQueue()
    expect(await welcomed(ada.workspaceId!)).toBe(true)
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
    await ada.action(fn<'action'>('backend:syncEntitlements'), {})
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
    // The ledger wrote the balance with the grant, so no run is scheduled to read it back.
    const pending = await t.run(async ctx => await ctx.db.system.query('_scheduled_functions').collect())
    expect(pending.filter(job => job.state.kind === 'pending' && JSON.stringify(job.args).includes('welcome'))).toEqual([])
  })

  test('an entity that no longer exists is not granted', async () => {
    expect(await grantWelcome('j57f8h3a5mv0rq0ktbq7tv4n7d7sgk3e')).toBe('gone')
    expect(await welcomed('j57f8h3a5mv0rq0ktbq7tv4n7d7sgk3e')).toBe(false)
  })
})

// The start is queued as the entity is made, and runs a moment later, or much later behind a wave of sign-ups or a retry.
describe('what a new entity gets before its start runs', () => {
  const created = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId, kind: 'workspace' })
  const put = (table: string, row: object) => t.mutation(backend.testKit.putRecord, { table, row })
  const gift = (recipientEmail: string, item: object) => put('billingGifts', { recipientEmail, purchaserUserId: 'grace', purchaserEmail: 'grace@example.com', status: 'paid', createdAt: Date.now(), paidAt: Date.now(), deliveredAt: Date.now(), ...item })

  test('the app\'s own credits, given as the workspace is made, cost it neither the trial nor the welcome credits', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(fn<'mutation'>('workspaces:created'), { entityId: ada.workspaceId!, credit: 3 })
    await runQueue()
    expect(await current(ada)).toMatchObject({ plan: 'pro', pass: { trial: true } })
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL + 3)
  })

  test.each<[string, (ada: Caller) => Promise<unknown>, number]>([
    ['a read of its balance', ada => ada.action(fn<'action'>('backend:syncEntitlements'), {}), 0],
    ['a referral\'s pack', ada => t.mutation(backend.ledger.grantCredits, { userId: ada.workspaceId!, meterId: 'credits', amount: 50, externalId: 'referral:r1', source: 'pack', rollover: true }), 50],
    ['a claimed gift of a pack', async ada => ada.action(fn<'action'>('backend:claimGift'), { giftId: await gift('ada@example.com', { pack: 'credits50', productIds: ['prod_credits50'], packCredits: { meter: 'credits', units: 50, rollover: true } }) }), 50],
  ])('%s costs it neither either', async (_, before, credited) => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await before(ada)
    expect(await balance(ada) ?? 0).toBe(credited)
    expect(await created(ada.workspaceId!)).toBe('started')
    await runQueue()
    expect(await current(ada)).toMatchObject({ plan: 'pro', pass: { trial: true } })
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL + credited)
  })

  test('a claimed plan pass stands, with the welcome credits beside it and no trial over it', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const giftId = await gift('ada@example.com', { plan: 'pro', months: 1, productIds: [ids.products.pro!] })
    await ada.action(fn<'action'>('backend:claimGift'), { giftId })
    expect(await created(ada.workspaceId!)).toBe('started')
    await runQueue()
    const held = await current(ada)
    expect(held).toMatchObject({ plan: 'pro', pass: { plan: 'pro' } })
    expect(held!.pass).not.toMatchObject({ trial: true })
    expect(await balance(ada)).toBe(8 + 500)
  })

  test('a plan it bought stands: no reverse trial over it, and the welcome credits as promised', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const now = Date.now()
    await put('billingSubscriptions', {
      provider: 'polar', subscriptionId: 'sub_1', entityId: ada.workspaceId!, customerId: 'cus_1', productId: ids.products.pro!, status: 'active', cancelAtPeriodEnd: false,
      currentPeriodStart: now, currentPeriodEnd: now + 30 * 86_400_000, trialEnd: null, endedAt: null, amount: 1200, currency: 'usd', pendingChange: null, resumesAt: null,
      free: false, activated: true, providerUpdatedAt: now, createdAt: now,
    })
    await ada.action(fn<'action'>('backend:syncEntitlements'), {})
    expect(await created(ada.workspaceId!)).toBe('started')
    await runQueue()
    const held = await current(ada)
    expect(held).toMatchObject({ plan: 'pro', status: 'active' })
    // No trial recorded behind the plan either, to surface once it ends.
    expect(await t.query(backend.gifts.activePass, { entityId: ada.workspaceId! })).toBeNull()
    expect(await welcomed(ada.workspaceId!)).toBe(true)
    expect(await balance(ada)).toBe(8)
  })

  test('a start the queue runs again gives nothing twice', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await ada.action(fn<'action'>('backend:syncEntitlements'), {})
    await created(ada.workspaceId!)
    await created(ada.workspaceId!)
    await runQueue()
    await created(ada.workspaceId!)
    await runQueue()
    expect(await balance(ada)).toBe(WELCOME_AND_TRIAL)
  })

  test('the backfill gives an entity that has billing already neither', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await seedBilling(t, ada.workspaceId!, { credits: { credits: 5 } })
    await t.action(internalFn('backend:startFreePlan'), {})
    await runQueue()
    expect(await current(ada)).toBeNull()
    expect(await welcomed(ada.workspaceId!)).toBe(false)
    expect(await balance(ada)).toBe(5)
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

  test('shows Pro\'s gift lengths at their purchase products\' prices, and none on the free plan', async () => {
    const pricing = await t.query(fn<'query'>('backend:getPricing'), {}) as Pricing
    const gift = pricing.plans.find(plan => plan.key === 'pro')!.gift!
    // Twelve months at the yearly price: what it saves against twelve monthly ones.
    expect(gift.lengths).toEqual([
      { months: 1, amount: 1200, currency: 'usd', monthly: 1200 },
      { months: 3, amount: 3600, currency: 'usd', monthly: 1200 },
      { months: 12, amount: 12000, currency: 'usd', monthly: 1000, savings: 16 },
    ])
    expect(pricing.plans.find(plan => plan.key === 'free')).not.toHaveProperty('gift')
    // The purchase products are sold only as gifts: never a plan or a pack of the page.
    const listed = pricing.plans.flatMap(plan => Object.values(plan.prices).map(price => price?.productId))
    expect(listed).not.toEqual(expect.arrayContaining([ids.passes!.pro!.months[1]]))
  })
})
