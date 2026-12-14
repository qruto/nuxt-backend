/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, queryGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { BillingCatalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import type { Pricing } from '#hub/billing-records'
import type { Billing } from '../../src/convex/billing/types/surface'
import { asUser, defineBackendTestApp, seedWorkspace } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { registrationBackend } from '../helpers/registration-backend'

// The free plan, and prices in two currencies, end to end on the fake
// provider through the scaffold an app gets. The free plan is the app's
// own: a new workspace is put on it through the workpool, with no
// subscription or customer at the provider, and the credit ledger grants
// its monthly credits; a checkout of a paid plan is a new subscription, its
// trial kept; the free plan is never checked out; a paid plan that ends puts
// the workspace back on it, unless the workspace is gone; the backfill
// reaches every workspace. And the visitor's currency: pricing and checkout
// in euros, a currency the catalog does not price refused.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4749'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 10 } },
    pro: { name: 'Pro', prices: { usd: { month: 2900 }, eur: { month: 2700 } }, credits: { meter: 'credits', units: 500 }, trial: { interval: 'day', count: 14 } },
  },
  packs: { credits500: { name: '500 credits', price: { usd: 4000, eur: 3600 }, credits: { meter: 'credits', units: 500 } } },
} as BillingCatalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

// What `billing sync` writes as the fake provider's entry (checked against the real sync below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro'), credits500: product('credits500') },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
        currency: 'usd',
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        packs: ['credits500'],
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'free-plan-suite-secret-0123456789abcdefghijklmno')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = defineBackendTestApp(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  // A workspace the app made itself, queued for the free plan as registerBackendRoutes queues each new one.
  [`${SCAFFOLD}workspaces.ts`]: async () => {
    // The fixture runs the build; its `billing` is typed as the sources' `Billing`, as every `nuxt-backend/*` import is here.
    const { billing } = await registrationBackend<{ billing: Billing }>()
    return {
      created: mutationGeneric({ args: { entityId: v.string(), kind: v.optional(v.union(v.literal('workspace'), v.literal('user'))) }, handler: async (ctx, { entityId, kind }) => {
        await billing.entityCreated(ctx, { kind: kind ?? 'workspace', id: entityId })
        return null
      } }),
      // What the workspace delete route asks billing before a workspace goes.
      deletionRefusal: queryGeneric({ args: { entityId: v.string() }, handler: async (ctx, { entityId }) => billing.deletionRefusal(ctx, { kind: 'workspace', id: entityId }) }),
    }
  },
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake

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
  t = testApp()
  const app = t
  fake = createPolarFake({
    baseUrl: FAKE,
    fetcher: (url, init) => app.fetch(new URL(url).pathname, { method: 'POST', headers: init.headers, body: init.body as string }),
  })
  vi.stubGlobal('fetch', routeToFake(fake, FAKE))
  fake.ensureEndpoint(ENDPOINT, SECRET)
  const { ids } = await syncBillingCatalog(CATALOG, { rootDir: '.', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })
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
type Current = { id: string, productId: string, productKey?: string, status: string, free?: true, trialEnd?: string | null } | null

const current = (caller: Caller) => caller.query(fn<'query'>('backend:getCurrentSubscription'), {}) as Promise<Current>
const balance = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
const start = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))

/** Run the queue (the workpool and the scheduler) until nothing is left, then let the deliveries land. */
async function drain(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  await fake.idle()
}

/** Have the fake provider send one event about a record as it stands, and nothing else, then let it land. */
async function fire(type: string, id: string): Promise<void> {
  await fake.handle(new Request(`${FAKE}/_fake/fire`, { method: 'POST', headers: { 'content-type': 'application/json', 'origin': FAKE }, body: JSON.stringify({ type, id }) }))
  await fake.idle()
}

/** End a subscription at the provider without a word to the deployment: its events are the test's to send. */
function endQuietly(id: string): void {
  const time = Date.now()
  Object.assign(fake.state.subscriptions[id]!, { status: 'canceled', cancelAtPeriodEnd: false, canceledAt: time, endsAt: time, endedAt: time })
}

/** Pay a checkout on its page, then let its events land. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await fake.idle()
}

/** Ada, owner of her workspace, on the free plan. */
async function onFree(): Promise<Caller> {
  const ada = await asUser(t, { email: 'ada@example.com' })
  expect(await start(ada.workspaceId!)).toBe('started')
  await fake.idle()
  return ada
}

/** The plan the cache holds for a workspace: its products' catalog keys, as the entitlements read them. */
async function planOf(entityId: string): Promise<string[] | undefined> {
  const row = await t.query(components.backend.billing.getByUser, { userId: entityId }) as { activeProductIds: string[] } | null
  return row?.activeProductIds.map(id => String(fake.state.products[id]?.metadata.key ?? id.replace(/^local:plan:/, '')))
}

/** The product a catalog key sells at the fake provider. */
const productOf = (key: string) => Object.values(fake.state.products).find(product => product.metadata.key === key)!.id

/** Check out Pro for a caller and pay for it, then run the billing effects its deliveries left: its trial starts. */
async function subscribePro(caller: Caller): Promise<void> {
  const { url } = await caller.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [productOf('pro')], origin: SITE, successUrl: `${SITE}/pricing` }) as { url: string }
  await pay(url)
  await t.action(fn<'action'>('backend:runBillingEffects'), {})
  await fake.idle()
}

describe('the free plan, end to end', () => {
  test('starts once for a new workspace on the app\'s own records: nothing at the provider, its credits granted by the ledger', async () => {
    const ada = await onFree()
    // The free plan reads as no subscription, and as the entity's plan.
    expect(await current(ada)).toBeNull()
    expect(await planOf(ada.workspaceId!)).toEqual(['free'])
    expect(await balance(ada)).toBe(10)
    // Once: a workspace on a plan is left as it is, and its month is granted once.
    expect(await start(ada.workspaceId!)).toBe('subscribed')
    expect(await balance(ada)).toBe(10)
    expect(Object.values(fake.state.subscriptions)).toEqual([])
    expect(Object.values(fake.state.customers)).toEqual([])
    expect(await ada.action(fn<'action'>('backend:getOrders'), {})).toMatchObject({ items: [] })
  })

  test('is queued through the workpool as a workspace is created, and only for the kind billing bills', async () => {
    const workspaceId = await seedWorkspace(t)
    const ada = await asUser(t, { email: 'ada@example.com', workspace: workspaceId, workspaceRole: 'owner' })
    await t.mutation(fn<'mutation'>('workspaces:created'), { entityId: ada.userId, kind: 'user' })
    await drain()
    expect(await planOf(ada.userId)).toBeUndefined()
    expect(await planOf(workspaceId)).toBeUndefined()
    await t.mutation(fn<'mutation'>('workspaces:created'), { entityId: workspaceId })
    await drain()
    expect(await planOf(workspaceId)).toEqual(['free'])
    expect(await balance(ada)).toBe(10)
  })

  test('leaves a workspace that is gone, or has no owner, alone', async () => {
    expect(await start(await seedWorkspace(t))).toBe('gone')
    expect(await start('j57f8h3a5mv0rq0ktbq7tv4n7d7sgk3e')).toBe('gone')
    expect(Object.values(fake.state.customers)).toEqual([])
  })

  test('is left by a checkout of a paid plan, a new subscription that keeps the owner\'s trial', async () => {
    const ada = await onFree()
    await subscribePro(ada)
    expect(await current(ada)).toMatchObject({ productKey: 'pro', status: 'trialing' })
    // Nothing to upgrade in place: the checkout names no subscription.
    expect(Object.values(fake.state.checkouts).at(-1)!.subscriptionId).toBeNull()
    expect(await current(ada)).not.toHaveProperty('free')
    expect(Object.values(fake.state.subscriptions)).toHaveLength(1)
    expect(await planOf(ada.workspaceId!)).toEqual(['pro'])
  })

  test('is never checked out', async () => {
    const ada = await onFree()
    expect(await refusal(ada.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: ['local:plan:free'], origin: SITE, successUrl: `${SITE}/pricing` })))
      .toMatchObject({ code: 'invalid_input', data: { field: 'productIds', reason: 'free_plan' } })
    expect(Object.values(fake.state.checkouts)).toEqual([])
  })

  test('comes back when a paid plan ends, through the queue', async () => {
    const ada = await onFree()
    await subscribePro(ada)
    expect(await planOf(ada.workspaceId!)).toEqual(['pro'])
    await ada.action(fn<'action'>('backend:cancelSubscription'), { atPeriodEnd: false })
    await fake.idle()
    await drain()
    expect(await current(ada)).toBeNull()
    expect(await planOf(ada.workspaceId!)).toEqual(['free'])
    expect(Object.values(fake.state.subscriptions).map(subscription => subscription.status)).toEqual(['canceled'])
  })

  test('comes back when a paid plan\'s revoke lands before the update that ends it', async () => {
    const ada = await onFree()
    await subscribePro(ada)
    const paid = (await current(ada))!
    expect(await planOf(ada.workspaceId!)).toEqual(['pro'])
    // The provider ends it, and its revoke arrives first.
    endQuietly(paid.id)
    await fire('subscription.revoked', paid.id)
    await drain()
    expect(await current(ada)).toBeNull()
    expect(await planOf(ada.workspaceId!)).toEqual(['free'])
    // Nothing of the free plan's is made at the provider.
    expect(Object.values(fake.state.subscriptions)).toHaveLength(1)
  })

  test('is queued for every workspace by the backfill, a page at a time', async () => {
    const workspaces = [await seedWorkspace(t), await seedWorkspace(t)]
    await Promise.all(workspaces.map((workspace, index) => asUser(t, { email: `owner-${index}@example.com`, workspace, workspaceRole: 'owner' })))
    await t.action(internalFn('backend:startFreePlan'), {})
    await drain()
    for (const workspace of workspaces) expect(await planOf(workspace), workspace).toEqual(['free'])
    expect(Object.values(fake.state.subscriptions)).toEqual([])
  })

  test('records none of its own events on the activity trail, and a paid plan\'s checkout and new subscription', async () => {
    const ada = await onFree()
    const billingEvents = async () => (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
      .page.filter(entry => entry.type.startsWith('billing.'))
    // The inbox of the workspace's owner, by the kinds of notification in it.
    const inbox = async () => (await t.query(components.backend.notifications.list, { userId: ada.userId, paginationOpts: { numItems: 50, cursor: null } })).page.map(item => item.type)
    // Its start and its credits: the free plan's own lifecycle, recorded nowhere, and so told to no one.
    expect(await billingEvents()).toEqual([])
    expect(await inbox()).toEqual([])
    await subscribePro(ada)
    const pro = productOf('pro')
    const recorded = await billingEvents()
    expect(recorded).toEqual(expect.arrayContaining([
      // The billing manager who opened it acted; the provider's side is the app's.
      expect.objectContaining({ type: 'billing.checkout_started', actor: expect.objectContaining({ kind: 'you' }), data: { productId: pro } }),
      expect.objectContaining({ type: 'billing.subscription_created', actor: expect.objectContaining({ kind: 'app' }), data: expect.objectContaining({ productId: pro, trialDays: 14 }) }),
    ]))
    // The trial's start charged nothing: no payment to record.
    expect(recorded.map(entry => entry.type)).not.toContain('billing.order_paid')
    // The new subscription alone reaches the inbox: the checkout is no notification.
    expect(await inbox()).toEqual(['billing.subscription_created'])
  })

  test('holds a workspace on a paid plan from deletion until the plan is set to end', async () => {
    const ada = await onFree()
    const refusal = () => t.query(fn<'query'>('workspaces:deletionRefusal'), { entityId: ada.workspaceId! })
    // The free plan bills nothing: no reason to keep the workspace.
    expect(await refusal()).toBeNull()
    await subscribePro(ada)
    expect(await refusal()).toBe('paid_subscription')
    const [paid] = Object.values(fake.state.subscriptions)
    fake.state.subscriptions[paid!.id]!.cancelAtPeriodEnd = true
    await fire('subscription.updated', paid!.id)
    expect(await refusal()).toBeNull()
  })

  test('is not started again for a workspace an account\'s erasure deleted', async () => {
    const ada = await onFree()
    const plan = await t.mutation(components.backend.account.forget, { userId: ada.userId })
    expect(plan.deleted).toEqual([ada.workspaceId])
    await t.action(internalFn('backend:eraseAccountData'), { userId: ada.userId, deleted: plan.deleted, left: plan.left, ...(plan.email ? { email: plan.email } : {}) })
    await drain()
    expect(await start(ada.workspaceId!)).toBe('gone')
    expect(await t.query(components.backend.billing.getByUser, { userId: ada.workspaceId! })).toBeNull()
  })

  test('deletes a customer an earlier release never keyed by the id the app mapped it to', async () => {
    const ada = await onFree()
    await subscribePro(ada)
    // A 0.1-era customer: mapped to the workspace, its external id never set at the provider.
    const customer = Object.values(fake.state.customers)[0]!
    customer.externalId = null
    const plan = await t.mutation(components.backend.account.forget, { userId: ada.userId })
    await t.action(internalFn('backend:eraseAccountData'), { userId: ada.userId, deleted: plan.deleted, left: plan.left })
    await drain()
    expect(customer).toMatchObject({ name: null, deletedAt: expect.any(Number) })
    expect(Object.values(fake.state.subscriptions).map(subscription => subscription.status)).toEqual(['canceled'])
    // Its revoke started no free plan for the deleted workspace.
    expect(await t.query(components.backend.billing.getByUser, { userId: ada.workspaceId! })).toBeNull()
  })

  test('records nothing more of a workspace an account\'s erasure deleted, whatever the provider sends after', async () => {
    const ada = await onFree()
    await subscribePro(ada)
    const pro = productOf('pro')
    const trail = async () => (await t.query(components.backend.audit.list, { view: { kind: 'all', viewerId: 'reader' }, paginationOpts: { numItems: 100, cursor: null } }))
      .page.filter(entry => entry.type.startsWith('billing.'))
    expect(await trail()).not.toEqual([])
    // The component's part first: the workspace's trail goes with it.
    const plan = await t.mutation(components.backend.account.forget, { userId: ada.userId })
    await drain()
    expect(await trail()).toEqual([])
    // Then its customer goes at the provider, which revokes the paid plan: those deliveries name the erased workspace, and record nothing.
    await t.action(internalFn('backend:eraseAccountData'), { userId: ada.userId, deleted: plan.deleted, left: plan.left })
    await drain()
    expect(Object.values(fake.state.subscriptions).some(subscription => subscription.productId === pro && subscription.status === 'canceled')).toBe(true)
    expect(await trail()).toEqual([])
    // Nor does the cache come back for it.
    expect(await t.query(components.backend.billing.getByUser, { userId: ada.workspaceId! })).toBeNull()
  })
})

describe('prices in the visitor\'s currency, end to end', () => {
  const pricing = (currency?: string) => t.query(fn<'query'>('backend:getPricing'), currency ? { currency } : {}) as Promise<Pricing>

  test('reads every price in the currency asked for, the catalog\'s own for one it does not price', async () => {
    const euros = await pricing('EUR')
    // The catalog's own first, whichever is shown: a switch whose options stay put.
    expect(euros).toMatchObject({ currency: 'eur', currencies: ['usd', 'eur'] })
    expect(euros.plans.find(plan => plan.key === 'pro')!.prices.month).toMatchObject({ amount: 2700, currency: 'eur' })
    expect(euros.plans.find(plan => plan.key === 'free')).toMatchObject({ free: true, prices: { month: { amount: 0 } } })
    expect(euros.packs[0]).toMatchObject({ amount: 3600, currency: 'eur' })
    const fallback = await pricing('gbp')
    expect(fallback).toMatchObject({ currency: 'usd', currencies: ['usd', 'eur'] })
    expect((await pricing()).packs[0]).toMatchObject({ amount: 4000, currency: 'usd' })
  })

  test('checks out in the currency asked for, and refuses one the catalog does not price', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const pack = (await pricing()).packs[0]!.productId
    await ada.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [pack], origin: SITE, successUrl: `${SITE}/pricing`, currency: 'EUR' })
    expect(Object.values(fake.state.checkouts).at(-1)).toMatchObject({ currency: 'eur' })
    expect(await refusal(ada.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [pack], origin: SITE, successUrl: `${SITE}/pricing`, currency: 'gbp' })))
      .toMatchObject({ code: 'invalid_input', data: { field: 'currency' } })
  })
})
