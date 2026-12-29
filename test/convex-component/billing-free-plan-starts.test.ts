/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { polarCall } from '../fixtures/polar-fake/client'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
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
} as Catalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

/** The billing setups the scaffold's backend.ts built. */
const built = vi.hoisted(() => ({ instances: {} as Record<'billing' | 'noFree' | 'unconfigured' | 'bare', Billing> }))

// The scaffold's `nuxt-backend/billing` (the built package) is the
// sources' here, so every line this suite runs counts against src/. Beside
// the scaffold's own billing, its setupBilling builds one whose catalog has
// no free plan, one with no access token, and one passed no workpool.
vi.mock('#hub/built-billing', async () => {
  const source = await import('#hub/billing')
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
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  [`${SCAFFOLD}variants.ts`]: async () => {
    const { billing, noFree, unconfigured, bare } = await instances()
    const created = (billing: Billing) => mutationGeneric({ args: { entityId: v.string(), personalOf: v.optional(v.string()) }, handler: async (ctx, { entityId, personalOf }) => {
      await billing.entityCreated(ctx, { kind: 'workspace', id: entityId, ...(personalOf ? { personalOf } : {}) })
      return null
    } })
    return {
      created: created(billing),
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
type Credits = { meters: Array<{ name?: string, balance: number }> } | null

/** The entity's entitlements as its start leaves them: `null` before the free plan started. */
const entitlements = (entityId: string) => t.query(components.backend.billing.getByUser as unknown as FunctionReference<'query', 'internal', { userId: string }, Record<string, unknown> | null>, { userId: entityId })
/** The caller's free-plan credits: its plan's month, once it started. */
const credits = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as Credits)?.meters.find(meter => meter.name === 'credits')?.balance ?? 0
const live = () => Object.values(fake.state.subscriptions).filter(subscription => subscription.status === 'active')

/** The caller's workspace, subscribed to Pro through a paid checkout on the fake provider. */
async function subscribed(caller: Caller): Promise<void> {
  const { url } = await caller.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: 'http://localhost:3000', successUrl: 'http://localhost:3000/pricing' }) as { url: string }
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
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await asUser(t, { email: 'grace@example.com' })
    for (const caller of [ada, grace]) await subscribed(caller)
    const [held, left] = [ada, grace].map(caller => live().find(subscription => fake.state.customers[subscription.customerId]?.externalId === caller.workspaceId))
    expect(held).toBeDefined()
    expect(left).toBeDefined()
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: grace.workspaceId! }, { field: 'userId', value: grace.userId }] } } as never)

    for (const subscription of [held!, left!]) {
      expect((await polarCall('PATCH', `subscriptions/${subscription.id}`, { revoke: true })).ok).toBe(true)
    }
    await fake.idle()
    await drain()

    expect(live()).toEqual([])
    // Back on the free plan, its month granted, while someone owns the workspace; nothing for the one no one does.
    expect(await credits(ada)).toBe(5)
    expect(((await entitlements(grace.workspaceId!))?.meters as Array<{ meterId: string }> | undefined)?.some(meter => meter.meterId === 'credits') ?? false).toBe(false)
  })
})

// A sign-in, and the deletion of a person's last workspace, make them a new
// personal one: its free month is the person's, whichever of them is open.
describe('the free month of a personal workspace', { timeout: 30_000 }, () => {
  const insert = (model: string, data: Record<string, unknown>) => t.mutation(components.backend.adapter.create, { input: { model, data } } as never) as Promise<{ _id: string }>

  /** The caller's account in another workspace. */
  const inside = (caller: Caller, workspaceId: string) => Object.assign(caller.withIdentity({ subject: caller.userId, sessionId: caller.sessionId, activeOrganizationId: workspaceId } as never), { userId: caller.userId, sessionId: caller.sessionId, workspaceId }) as unknown as Caller

  /** A personal workspace made for the caller, as the auth routes make and announce it. */
  async function opened(caller: Caller, { slug = `personal-${caller.userId.toLowerCase()}`, announced = true } = {}): Promise<Caller> {
    const { _id: workspaceId } = await insert('organization', { name: 'Personal workspace', slug, createdAt: Date.now() })
    await insert('member', { organizationId: workspaceId, userId: caller.userId, role: 'owner', createdAt: Date.now() })
    if (announced) await announce(caller, workspaceId)
    return inside(caller, workspaceId)
  }

  async function announce(caller: Caller, workspaceId: string): Promise<void> {
    await t.mutation(fn<'mutation'>('variants:created'), { entityId: workspaceId, personalOf: caller.userId })
    await settle()
  }

  /** Delete the caller's workspace, as the route does: its rows, and everything else of it. */
  async function deleted({ workspaceId }: Caller): Promise<void> {
    await t.mutation(components.backend.account.forget, { workspaceId: workspaceId! })
    await settle()
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: workspaceId! }] } } as never)
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'organization', where: [{ field: '_id', value: workspaceId! }] } } as never)
  }

  /** Run what is due now, and leave next month's run waiting. */
  async function settle(): Promise<void> {
    for (let round = 0; round < 20; round++) {
      await vi.advanceTimersByTimeAsync(1000)
      await t.finishInProgressScheduledFunctions()
    }
  }

  /** Let the clock reach the next month, and what waited for it run. */
  async function nextMonth(): Promise<void> {
    await vi.advanceTimersByTimeAsync(Date.UTC(2027, 3, 1) - Date.now())
    await settle()
  }

  beforeEach(() => {
    // Three days before the next month, so a session opened now is still live in it.
    vi.setSystemTime(Date.UTC(2027, 2, 29))
  })

  // The month after waits on a timer: it is not the next test's to run.
  afterEach(() => {
    vi.clearAllTimers()
  })

  test('is granted once a month, however often the workspace is deleted and made again', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await announce(ada, ada.workspaceId!)
    expect(await credits(ada)).toBe(5)

    let last = ada
    for (let round = 0; round < 2; round++) {
      await deleted(last)
      last = await opened(ada)
      // The new workspace is on the free plan, with nothing more to spend this month.
      expect(await entitlements(last.workspaceId!)).not.toBeNull()
      expect(await credits(last)).toBe(0)
    }

    // Asked again, the same answer; and the next month is granted by itself.
    await t.action(internalFn('backend:startFreePlan'), { entityId: last.workspaceId! })
    expect(await credits(last)).toBe(0)
    await nextMonth()
    expect(await credits(last)).toBe(5)
  })

  test('is the person\'s under any slug: a rename before the start changes nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await announce(ada, ada.workspaceId!)
    await deleted(ada)
    const renamed = await opened(ada, { slug: 'acme' })
    expect(await credits(renamed)).toBe(0)
    // Its later runs know it too: the month it takes is the person's.
    await nextMonth()
    expect(await credits(renamed)).toBe(5)
    await deleted(renamed)
    const another = await opened(ada, { announced: false })
    expect(await t.mutation(components.backend.billing.claimFreeMonth, { entityId: another.workspaceId!, month: '2027-04' })).toBe(false)
  })

  test('is told by the slug where a start names no one: the backfill, a plan that ended', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
    expect(await credits(ada)).toBe(5)
    await deleted(ada)
    const next = await opened(ada, { slug: `personal-${ada.userId.toLowerCase()}-0a1b2c3d`, announced: false })
    await t.action(internalFn('backend:startFreePlan'), { entityId: next.workspaceId! })
    expect(await credits(next)).toBe(0)
  })

  test('leaves every other workspace its own: one the person made, one they left to others, and another person\'s', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const grace = await asUser(t, { email: 'grace@example.com' })
    await announce(ada, ada.workspaceId!)
    await announce(grace, grace.workspaceId!)
    expect(await credits(grace)).toBe(5)

    const team = await opened(ada, { slug: 'acme', announced: false })
    await t.mutation(fn<'mutation'>('variants:created'), { entityId: team.workspaceId! })
    await settle()
    expect(await credits(team)).toBe(5)

    // Ada leaves her personal workspace to Grace: it keeps its months, and Ada's next one takes hers.
    await insert('member', { organizationId: ada.workspaceId!, userId: grace.userId, role: 'owner', createdAt: Date.now() })
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: ada.workspaceId! }, { field: 'userId', value: ada.userId }] } } as never)
    const next = await opened(ada, { slug: `personal-${ada.userId.toLowerCase()}-0a1b2c3d` })
    expect(await credits(next)).toBe(0)
    const kept = inside(grace, ada.workspaceId!)
    await t.run(ctx => built.instances.billing.spendCredits(ctx as never, { userId: kept.workspaceId!, meter: 'credits', value: 3 }))
    expect(await credits(kept)).toBe(2)
    await nextMonth()
    expect(await credits(next)).toBe(5)
    expect(await credits(kept)).toBe(5)
  })
})
