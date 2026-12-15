/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, queryGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { BillingCatalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { asUser, defineBackendTestApp } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { registrationBackend } from '../helpers/registration-backend'

// Billing per account (`billTo: 'user'`) from the package's sources, on the
// fake provider: every account starts on its own free plan, the app's own,
// with no customer at the provider; the backfill pages the accounts, not
// their workspaces; the entitlement resync pages them too, and rebuilds every
// account's cache from the records; and a quota refuses in an account's words.

const SCAFFOLD = '../fixtures/registration/backend/'
const FAKE = 'http://127.0.0.1:4764'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  plans: {
    free: { name: 'Free', prices: { month: 0 }, quotas: { projects: 1 } },
    pro: { name: 'Pro', prices: { month: 2900 }, quotas: { projects: 10 } },
  },
  quotas: { projects: { description: 'Projects' } },
} as BillingCatalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

/** The billing setup the scaffold's backend.ts built. */
const built = vi.hoisted(() => ({ billing: null as unknown }))

// The scaffold's `nuxt-backend/billing` (the built package) is the
// sources' here, so every line this suite runs counts against src/, and
// its billing is per account.
vi.mock('#dist/billing', async () => {
  const source = await import('nuxt-backend/billing')
  // The sources schedule the package's functions by name, and defineBackend names the build's: every one is `backend:<name>`.
  const { nameFunctionsUnderBackend } = await import('../../src/convex/core/function-names')
  nameFunctionsUnderBackend()
  const setupBilling: typeof source.setupBilling = (components, config) => {
    const billing = source.setupBilling(components, { ...config, billTo: 'user' })
    built.billing = billing
    return billing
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
        meters: {},
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        quotas: { projects: 'Projects' },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'billing-accounts-suite-secret-0123456789abcdefgh')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = defineBackendTestApp(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  [`${SCAFFOLD}projects.ts`]: async () => {
    const { billing } = await registrationBackend<{ billing: Billing }>()
    return { create: mutationGeneric({ args: {}, handler: ctx => billing.requireQuota(ctx, 'projects') }) }
  },
  // The backend component's entitlement cache, read and emptied as a test sees it.
  [`${SCAFFOLD}cache.ts`]: async () => {
    const components = componentsGeneric() as unknown as { backend: { billing: { getByUser: FunctionReference<'query', 'internal'>, clear: FunctionReference<'mutation', 'internal'> } } }
    return {
      read: queryGeneric({ args: { userId: v.string() }, handler: (ctx, { userId }) => ctx.runQuery(components.backend.billing.getByUser, { userId }) }),
      clear: mutationGeneric({ args: {}, handler: ctx => ctx.runMutation(components.backend.billing.clear, {}) }),
    }
  },
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

beforeAll(async () => {
  // The clock too: the workpool's loop schedules itself by it, and drains only while it stands still.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  // Loaded once, before any function runs: defineBackend builds the one billing every packaged function reads.
  const { billing } = await registrationBackend<{ billing: unknown }>()
  expect(billing).toBe(built.billing)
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
  vi.mocked(console.warn).mockClear()
})

const start = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
const cached = (userId: string) => t.query(fn<'query'>('cache:read'), { userId }) as Promise<{ activeProductIds: string[] } | null>
/** The free plan's product: the app's own, which no provider holds. */
const FREE = 'local:plan:free'

describe('the free plan, per account', { timeout: 30_000 }, () => {
  test('starts the account on the app\'s own free plan, with no customer or subscription at the provider', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })

    expect(await start(ada.userId)).toBe('started')
    await fake.idle()

    expect(await cached(ada.userId)).toMatchObject({ activeProductIds: [FREE] })
    expect(Object.values(fake.state.customers)).toEqual([])
    expect(Object.values(fake.state.subscriptions)).toEqual([])
    // Started again, it is the same plan.
    expect(await start(ada.userId)).toBe('subscribed')
  })

  test('starts nothing for an account that no longer exists', async () => {
    expect(await start('j57f8h3a5mv0rq0ktbq7tv4n7d7sgk3e')).toBe('gone')
    expect(Object.values(fake.state.customers)).toEqual([])
  })

  test('is queued for every account by the backfill, never for their workspaces', async () => {
    const accounts = [await asUser(t, { email: 'ada@example.com' }), await asUser(t, { email: 'grace@example.com' })]

    await t.action(internalFn('backend:startFreePlan'), {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await fake.idle()

    for (const account of accounts) {
      expect(await cached(account.userId), account.email).toMatchObject({ activeProductIds: [FREE] })
      expect(await cached(account.workspaceId!), account.email).toBeNull()
    }
    expect(Object.values(fake.state.customers)).toEqual([])
  })
})

describe('the entitlement resync, per account', { timeout: 30_000 }, () => {
  test('rebuilds every account\'s cache from the records, a page at a time, on the queue', async () => {
    const accounts = [await asUser(t, { email: 'ada@example.com' }), await asUser(t, { email: 'grace@example.com' })]
    for (const account of accounts) expect(await start(account.userId)).toBe('started')
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await fake.idle()
    // The cache is lost: missed webhooks, a restored backup.
    await t.mutation(fn<'mutation'>('cache:clear'), {})
    for (const account of accounts) expect(await cached(account.userId)).toBeNull()

    expect(await t.action(internalFn('backend:resyncEntitlements'), {})).toEqual({ queued: 2, more: false })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    for (const account of accounts) expect(await cached(account.userId), account.email).toMatchObject({ activeProductIds: [FREE] })
  })

  test('reads one account again: one never billed is on the free plan', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await t.action(internalFn('backend:resyncEntitlements'), { entityId: ada.userId })).toBe('synced')
    expect(await cached(ada.userId)).toMatchObject({ activeProductIds: [FREE] })
  })
})

describe('quotas, per account', { timeout: 30_000 }, () => {
  test('refuse a claim past the free plan\'s limit in the account\'s words, naming the plan that allows more', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await start(ada.userId)).toBe('started')
    await fake.idle()

    expect(await ada.mutation(fn<'mutation'>('projects:create'), {})).toEqual({ limit: 1, used: 1, description: 'Projects' })
    const refused = await ada.mutation(fn<'mutation'>('projects:create'), {}).catch((error: unknown) => error)

    expect(getBackendError(refused)).toMatchObject({ code: 'quota_exceeded', data: { quota: 'projects', limit: 1, used: 1, amount: 1, plans: ['pro'] } })
    expect((refused as Error).message).toContain('This account\'s plan allows 1 projects and 1 is used, so 1 more does not fit; pro allows enough.')
  })
})
