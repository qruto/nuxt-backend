/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { Referrals } from '#hub/referrals'
import { addMonths } from '../../src/convex/billing/passes'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { catalogItem } from '../helpers/catalog-item'

// A program that pays in time: trial days for the person referred and free
// months for the referrer, as a pass of the one plan the catalog offers as a
// gift. A workspace on the free plan gets the pass at once; one that holds a
// pass, or a paid plan, waits for its end (the paid plan's renewal date is
// never moved). A reward is granted once however often the sweep runs.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4764'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock: Pro is the one plan offered as a gift.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } },
    pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 }, gift: { months: [1, 3] } },
    team: { name: 'Team', prices: { month: 3000 }, credits: { meter: 'credits', units: 2000 } },
  },
  packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } }, lifetime: { name: 'Pro for life', price: 24900, plan: 'pro' } },
} as Catalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro'), team: product('team'), credits500: product('credits500'), lifetime: product('lifetime') },
        plans: { free: { month: product('free') }, pro: { month: product('pro') }, team: { month: product('team') } },
        free: 'free',
        packs: ['credits500', 'lifetime'],
        passes: { pro: { months: { 1: product('pro-gift-1'), 3: product('pro-gift-3') } } },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
      } },
    },
  }
})

// The app's referral program, as its backend.ts turns it on: the `referrals` key beside the generated config.
vi.mock('../fixtures/registration/backend/config.generated', async (original) => {
  const { config } = await original<{ config: object }>()
  return { config: { ...config, referrals: { rewards: { referred: { trialDays: 14 }, referrer: { months: 1 } }, hold: 19 * 24 * 60 * 60 * 1000 } } }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'referrals-months-secret-0123456789abcdefghijklmn')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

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

const codeOf = async (caller: Caller) => (await caller.mutation(fn<'mutation'>('backend:ensureReferralCode'), {}) as { code: string }).code
const mine = (caller: Caller) => caller.query(fn<'query'>('backend:getReferrals'), {}) as Promise<Referrals | null>
const sweep = () => t.action(internalFn('backend:runReferralSweep'), {})
const checkoutAt = (url: string) => Object.values(fake.state.checkouts).find(entry => url.endsWith(entry.id))!

/** Pay a checkout on its page, then run the billing effects its deliveries left. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await fake.idle()
  await t.action(internalFn('backend:runBillingEffects'), {})
  await fake.idle()
}

const link = (caller: Caller, key: string) => caller.action(fn<'action'>('backend:createCheckout'), { ...catalogItem(key), origin: SITE, successUrl: `${SITE}/billing` }) as Promise<{ url: string }>

/** A friend who signs up through the code and pays for a pack: a paid order, which starts the hold. */
async function friendWhoPays(code: string, email: string) {
  const friend = await asUser(t, { email })
  expect(await friend.mutation(fn<'mutation'>('backend:claimReferral'), { code })).toEqual({ claimed: true })
  await pay((await link(friend, 'credits500')).url)
}

type Pass = { plan: string, months?: number, startedAt: number, endsAt: number }
const passOf = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getBilling'), {}) as { pass: Pass | null } | null)?.pass ?? undefined
/** The products the entitlement cache holds for a workspace, by catalog key. */
const planOf = async (caller: Caller) => (await t.query(components.backend.billing.getByUser, { userId: caller.workspaceId! }))?.activeProductIds
  .map(id => Object.entries(ids.products).find(([, product]) => product === id)?.[0] ?? id.replace(/^local:plan:/, ''))
/** Whether the sweep would take a referral up at a time. */
const dueAt = async (now: number, id: string) => (await t.query(components.backend.referrals.due, { now })).ids.includes(id)

/** Ada on the free plan, with a friend whose hold has ended. */
async function referrerOnFree(friends = ['grace@example.com']) {
  const ada = await asUser(t, { email: 'ada@example.com' })
  expect(await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId })).toBe('started')
  const code = await codeOf(ada)
  for (const friend of friends) await friendWhoPays(code, friend)
  vi.setSystemTime(Date.now() + 20 * DAY)
  return ada
}

describe('the person referred', () => {
  test('opens a plan checkout with the program\'s trial days, and a pack checkout with none', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await asUser(t, { email: 'grace@example.com' })
    await grace.mutation(fn<'mutation'>('backend:claimReferral'), { code: await codeOf(ada) })
    const plan = checkoutAt((await link(grace, 'pro')).url)
    expect(plan).toMatchObject({ trialInterval: 'day', trialIntervalCount: 14 })
    const pack = checkoutAt((await link(grace, 'credits500')).url)
    expect(pack.trialInterval ?? null).toBeNull()
  })
})

describe('free months for the referrer', () => {
  test('on the free plan are a pass of the plan the catalog offers as a gift, granted once however often the sweep runs', async () => {
    const ada = await referrerOnFree()
    expect(await planOf(ada)).toEqual(['free'])
    await sweep()
    await sweep()
    expect(await mine(ada)).toMatchObject({ rewarded: 1, held: 0 })
    // Pro, the one plan with \`gift\`, not Team: for the program's month, on the app's own records.
    const pass = await passOf(ada)
    expect(pass).toMatchObject({ plan: 'pro', months: 1, endsAt: addMonths(Date.now(), 1) })
    expect(await planOf(ada)).toEqual(['pro'])
    expect(Object.values(fake.state.subscriptions).filter(entry => fake.state.customers[entry.customerId]?.externalId === ada.workspaceId)).toEqual([])
    // Run again a day later: the same pass, its end where it was.
    vi.setSystemTime(Date.now() + DAY)
    await sweep()
    expect(await passOf(ada)).toEqual(pass)
    expect(await mine(ada)).toMatchObject({ rewarded: 1 })
  })

  test('on a workspace that holds a pass wait for its end: never stacked on it, nor lost', async () => {
    const ada = await referrerOnFree(['grace@example.com', 'linus@example.com'])
    await sweep()
    // The first reward is a month's pass; the second waits for it to end.
    expect(await mine(ada)).toMatchObject({ rewarded: 1, held: 1 })
    const pass = (await passOf(ada))!
    const waiting = (await mine(ada))!.referrals.find(referral => referral.state === 'held')!
    expect(await dueAt(pass.endsAt - 1, waiting.id)).toBe(false)
    expect(await dueAt(pass.endsAt, waiting.id)).toBe(true)
    await sweep()
    expect(await mine(ada)).toMatchObject({ rewarded: 1, held: 1 })
    // The pass ends and the workspace is back on the free plan: the second month starts a pass of its own.
    vi.setSystemTime(pass.endsAt + 1000)
    await t.action(internalFn('backend:runGiftSweep'), {})
    await fake.idle()
    expect(await planOf(ada)).toEqual(['free'])
    await sweep()
    expect(await mine(ada)).toMatchObject({ rewarded: 2, held: 0 })
    const next = (await passOf(ada))!
    expect(next).toMatchObject({ plan: 'pro', endsAt: addMonths(Date.now(), 1) })
    expect(next.startedAt).toBeGreaterThan(pass.endsAt)
  })

  test('of a plan the referrer bought for good wait, and start once that purchase is refunded', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'lifetime', origin: SITE, successUrl: `${SITE}/billing` }) as { url: string }
    await pay(url)
    await friendWhoPays(await codeOf(ada), 'grace@example.com')
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    expect(await mine(ada)).toMatchObject({ rewarded: 0, held: 1 })
    expect(await passOf(ada)).toBeUndefined()
    // Looked at again in a month, not at every sweep.
    const [referral] = (await mine(ada))!.referrals
    expect(await dueAt(Date.now() + 29 * DAY, referral!.id)).toBe(false)
    const order = Object.values(fake.state.orders).find(order => order.productId === ids.products.lifetime)!
    await fake.handle(new Request(`${FAKE}/v1/refunds`, { method: 'POST', headers: { 'authorization': 'Bearer polar_oat_fake', 'content-type': 'application/json' }, body: JSON.stringify({ order_id: order.id, reason: 'customer_request', amount: 24900 }) }))
    await fake.idle()
    await t.action(internalFn('backend:runBillingEffects'), {})
    expect(await planOf(ada)).toEqual(['free'])
    vi.setSystemTime(Date.now() + 30 * DAY)
    await sweep()
    expect(await mine(ada)).toMatchObject({ rewarded: 1, held: 0 })
    expect(await passOf(ada)).toMatchObject({ plan: 'pro', months: 1 })
  })

  test('on a paid plan wait until its period ends, its renewal date where it was', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await pay((await link(ada, 'team')).url)
    const subscription = Object.values(fake.state.subscriptions).find(entry => entry.productId === ids.products.team)!
    const renewal = subscription.currentPeriodEnd
    await friendWhoPays(await codeOf(ada), 'grace@example.com')
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await fake.idle()
    expect(await mine(ada)).toMatchObject({ rewarded: 0, held: 1 })
    expect(subscription.currentPeriodEnd).toBe(renewal)
    expect(await passOf(ada)).toBeUndefined()
    // Taken up again at the period's end, and not before.
    const [referral] = (await mine(ada))!.referrals
    const periodEnd = new Date(renewal).getTime()
    expect(await dueAt(periodEnd - 1, referral!.id)).toBe(false)
    expect(await dueAt(periodEnd, referral!.id)).toBe(true)
  })
})
