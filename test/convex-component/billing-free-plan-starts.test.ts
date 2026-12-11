/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { PolarCore } from '@polar-sh/sdk/core.js'
import { subscriptionsUpdate } from '@polar-sh/sdk/funcs/subscriptionsUpdate.js'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { BillingCatalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { Billing } from '../../src/convex/billing/types/surface'
import { asUser, defineBackendTestApp, seedWorkspace } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { registrationBackend, REGISTRATION_BACKEND } from '../helpers/registration-backend'

// The free plan's start from the package's sources, where an app is set up
// short of the scaffold: a catalog with no free plan, a deployment with no
// access token, an app that mounts no workpool. And at its scale and its
// end: the backfill past its first page, and a revoke for a workspace no one
// owns any more, which starts nothing. The free plan is the app's own: a
// start asks the provider nothing, and shows as the entity's entitlements
// and its plan's monthly credits.

const SCAFFOLD = '../fixtures/registration/backend/'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4763'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 5 } },
    pro: { name: 'Pro', prices: { month: 2900 } },
  },
} as BillingCatalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

/** The billing setups the scaffold's backend.ts built. */
const built = vi.hoisted(() => ({ instances: {} as Record<'billing' | 'noFree' | 'unconfigured' | 'bare', Billing> }))

// The scaffold's `nuxt-backend/billing` (the built package) is the
// sources' here, so every line this suite runs counts against src/. Beside
// the scaffold's own billing, its setupBilling builds one whose catalog has
// no free plan, one with no access token, and one passed no workpool.
vi.mock('#dist/billing', async () => {
  const source = await import('nuxt-backend/billing')
  // The sources schedule the package's functions by name, and defineBackend names the build's: every one is `backend:<name>`.
  const { nameFunctionsUnderBackend } = await import('../../src/convex/core/function-names')
  nameFunctionsUnderBackend()
  const setupBilling: typeof source.setupBilling = (components, config) => {
    const { free: _free, ...plans } = config.catalog!.plans!
    // The generic components resolve any name, the workpool's included: an app without it passes only this.
    const { backend } = components as unknown as Record<string, unknown>
    const unpooled = { backend }
    built.instances = {
      billing: source.setupBilling(components, config),
      noFree: source.setupBilling(components, { ...config, catalog: { ...config.catalog, plans } }),
      unconfigured: source.setupBilling(components, { ...config, accessToken: '' }),
      bare: source.setupBilling(unpooled as never, config),
    }
    return built.instances.billing
  }
  return { ...source, setupBilling }
})

vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro') },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'free-plan-starts-suite-secret-0123456789abcdefgh')

const instances = async () => {
  await import(/* @vite-ignore */ REGISTRATION_BACKEND)
  return built.instances
}

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = defineBackendTestApp(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  [`${SCAFFOLD}variants.ts`]: async () => {
    const { noFree, unconfigured, bare } = await instances()
    const created = (billing: Billing) => mutationGeneric({ args: { entityId: v.string() }, handler: async (ctx, { entityId }) => {
      await billing.entityCreated(ctx, { kind: 'workspace', id: entityId })
      return null
    } })
    return {
      startWithoutFreePlan: noFree.api.startFreePlan,
      startUnconfigured: unconfigured.api.startFreePlan,
      createdWithoutFreePlan: created(noFree),
      createdWithoutPool: created(bare),
    }
  },
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

beforeAll(async () => {
  // The clock too: the workpool's loop schedules itself by it, and drains only while it stands still.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  // Loaded once, before any function runs: defineBackend builds the one billing every packaged function reads.
  const { billing } = await registrationBackend<{ billing: unknown }>()
  expect(billing).toBe(built.instances.billing)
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
type Credits = { meters: Array<{ name?: string, balance: number }> } | null

/** The entity's entitlements as its start leaves them: `null` before the free plan started. */
const entitlements = (entityId: string) => t.query(components.backend.billing.getByUser as unknown as FunctionReference<'query', 'internal', { userId: string }, Record<string, unknown> | null>, { userId: entityId })
/** The caller's free-plan credits: its plan's month, once it started. */
const credits = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as Credits)?.meters.find(meter => meter.name === 'credits')?.balance ?? 0
const live = () => Object.values(fake.state.subscriptions).filter(subscription => subscription.status === 'active')

/** The caller's workspace, subscribed to Pro through a paid checkout on the fake provider. */
async function subscribed(caller: Caller): Promise<void> {
  const { url } = await caller.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [ids.products.pro!], origin: 'http://localhost:3000', successUrl: 'http://localhost:3000/pricing' }) as { url: string }
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await fake.idle()
  await drain()
}

/** Run the queue (the workpool and the scheduler) until nothing is left, then let the deliveries land. */
async function drain(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  await fake.idle()
}

describe('the free plan, where the app is set up short of the scaffold', { timeout: 30_000 }, () => {
  test('starts nothing where the catalog has no free plan: a start grants nothing, and a new workspace or the backfill queues nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await asUser(t, { email: 'grace@example.com' })
    // Called by name, the start runs the credit cycle of whatever plan the workspace holds: here none.
    expect(await t.action(internalFn('variants:startWithoutFreePlan'), { entityId: ada.workspaceId! })).toBe('started')
    expect(await credits(ada)).toBe(0)
    await t.mutation(fn<'mutation'>('variants:createdWithoutFreePlan'), { entityId: grace.workspaceId! })
    expect(await t.action(internalFn('variants:startWithoutFreePlan'), {})).toBeNull()
    await drain()
    expect(await entitlements(grace.workspaceId!)).toBeNull()
    expect(Object.values(fake.state.customers)).toEqual([])
    expect(Object.values(fake.state.subscriptions)).toEqual([])
  })

  test('asks the provider nothing on a deployment with no access token, nor for the kind of entity billing does not bill', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    // The free plan is the app's own: it starts with no token, its month granted.
    expect(await t.action(internalFn('variants:startUnconfigured'), { entityId: ada.workspaceId! })).toBe('started')
    expect(await credits(ada)).toBe(5)
    expect(await t.action(internalFn('backend:startFreePlan'), { entityId: ada.userId, kind: 'user' })).toBe('not_billed')
    expect(await entitlements(ada.userId)).toBeNull()
    expect(Object.values(fake.state.customers)).toEqual([])
    expect(Object.values(fake.state.subscriptions)).toEqual([])
  })

  test('is queued on the scheduler for a new workspace in an app that mounts no workpool', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.mutation(fn<'mutation'>('variants:createdWithoutPool'), { entityId: ada.workspaceId! })
    await drain()
    expect(await credits(ada)).toBe(5)
  })
})

describe('the free plan at scale and at its end', { timeout: 30_000 }, () => {
  test('reaches every workspace in the backfill, past its first page of a hundred', { timeout: 60_000 }, async () => {
    const workspaces: string[] = []
    for (let n = 0; n < 101; n++) workspaces.push(await seedWorkspace(t))
    const first = await asUser(t, { email: 'first@example.com', workspace: workspaces[0], workspaceRole: 'owner' })
    const last = await asUser(t, { email: 'last@example.com', workspace: workspaces.at(-1), workspaceRole: 'owner' })

    expect(await t.action(internalFn('backend:startFreePlan'), {})).toBeNull()
    await drain()

    // One of the two owned workspaces is on each page; a workspace nobody owns is no entity to start.
    expect(await credits(first)).toBe(5)
    expect(await credits(last)).toBe(5)
    expect(await entitlements(workspaces[1]!)).toBeNull()
    expect(Object.values(fake.state.subscriptions)).toEqual([])
  })

  test('is not started again when the plan of a workspace no one owns any more ends, and is for one still owned', async () => {
    const polar = new PolarCore({ accessToken: 'polar_oat_fake', server: 'sandbox' })
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await asUser(t, { email: 'grace@example.com' })
    for (const caller of [ada, grace]) await subscribed(caller)
    const [held, left] = [ada, grace].map(caller => live().find(subscription => fake.state.customers[subscription.customerId]?.externalId === caller.workspaceId))
    expect(held).toBeDefined()
    expect(left).toBeDefined()
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: grace.workspaceId! }, { field: 'userId', value: grace.userId }] } } as never)

    for (const subscription of [held!, left!]) {
      expect((await subscriptionsUpdate(polar, { id: subscription.id, subscriptionUpdate: { revoke: true } })).ok).toBe(true)
    }
    await fake.idle()
    await drain()

    expect(live()).toEqual([])
    // Back on the free plan, its month granted, while someone owns the workspace; nothing for the one no one does.
    expect(await credits(ada)).toBe(5)
    expect(((await entitlements(grace.workspaceId!))?.meters as Array<{ meterId: string }> | undefined)?.some(meter => meter.meterId === 'credits') ?? false).toBe(false)
  })
})
