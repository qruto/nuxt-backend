/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { defineJobQueue, setupAi } from '#hub/ai'
import { setupBilling } from '#hub/billing'
import { getBackendError } from '#hub/errors'
import { setupRateLimiter } from '#hub/rate-limit'
import { asUser, backendTest } from 'nuxt-backend/test'
import { seedLegacyRow, seedSubscription } from '../helpers/billing-records'

// The catalog in code says what a plan gives. A deploy that changes it holds
// for everyone on the plan at once: no delivery, no sync and no resync runs
// between the write under the old catalog and the read under the new one.
// Each deploy is billing set up on its own catalog over the same component,
// as one deployment is before and after a push.

const PRO = { name: 'Pro', prices: { month: 1200 }, features: ['export'], quotas: { projects: 3 } }
const EXTRA = { name: 'More room', prices: { month: 500 }, quotas: { projects: 10 } }
const FREE = { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } }
const BEFORE: Catalog = {
  meters: { credits: { property: 'amount' } },
  plans: { free: FREE, pro: PRO, extra: EXTRA },
  features: { export: { description: 'Exports in full resolution' }, fast_lane: { description: 'A faster queue' } },
  quotas: { projects: { description: 'projects' } },
}
const { pro: _pro, ...WITHOUT_PRO } = BEFORE.plans!

/** The catalogs each deploy runs, by the module its functions are in. */
const DEPLOYS = {
  before: BEFORE,
  /** Pro allows more, gains a feature, and the free plan gives more credits. */
  raised: { ...BEFORE, plans: { ...BEFORE.plans, pro: { ...PRO, features: ['export', 'fast_lane'], quotas: { projects: 5 } }, free: { ...FREE, credits: { meter: 'credits', units: 50 } } } },
  /** Pro allows less, and loses its feature. */
  lowered: { ...BEFORE, plans: { ...BEFORE.plans, pro: { ...PRO, features: [], quotas: { projects: 1 } } } },
  /** Pro is sold to nobody new, and allows more. */
  retired: { ...BEFORE, plans: { ...BEFORE.plans, pro: { ...PRO, quotas: { projects: 4 }, retired: true } } },
  /** Pro is gone from the catalog. */
  gone: { ...BEFORE, plans: WITHOUT_PRO },
  /** The add-on allows more. */
  roomier: { ...BEFORE, plans: { ...BEFORE.plans, extra: { ...EXTRA, quotas: { projects: 12 } } } },
} satisfies Record<string, Catalog>
type Deploy = keyof typeof DEPLOYS

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const ids = { products: { pro: 'prod_pro', extra: 'prod_extra' } }
const rateLimiter = setupRateLimiter(components as never)

/** One deploy's functions: the package's own over its catalog, and an app's that gate, count and queue. */
function deployed(catalog: Catalog) {
  const billing = setupBilling(components as never, {
    email: { sendTemplate: async () => null } as never,
    accessToken: 'test-billing-token',
    multipleSubscriptions: true,
    catalog,
    products: { sandbox: { polar: ids } },
  })
  const jobs = defineJobQueue(components as never, { ai: setupAi(components as never, { billing, rateLimiter }), tiers: { priority: { feature: 'fast_lane', headStart: 60_000 }, standard: {} } })
  return {
    sync: billing.api.syncEntitlements,
    startFreePlan: billing.api.startFreePlan,
    features: billing.api.getFeatures,
    credits: billing.api.getCredits,
    has: queryGeneric({ args: { feature: v.string() }, handler: (ctx, { feature }) => billing.hasFeature(ctx, feature) }),
    need: queryGeneric({ args: { feature: v.string() }, handler: async (ctx, { feature }) => void await billing.requireFeature(ctx, feature) }),
    quota: queryGeneric({ args: {}, handler: ctx => billing.getQuota(ctx, 'projects') }),
    make: mutationGeneric({ args: { amount: v.number() }, handler: (ctx, { amount }) => billing.requireQuota(ctx, 'projects', amount) }),
    remove: mutationGeneric({ args: { amount: v.number() }, handler: (ctx, { amount }) => billing.releaseQuota(ctx, 'projects', amount) }),
    draw: jobs.define({ meter: false, args: {}, handler: async () => null }),
    enqueue: mutationGeneric({ args: { deploy: v.string() }, handler: async (ctx, { deploy }) => (await jobs.enqueue(ctx, makeFunctionReference<'mutation'>(`${deploy}:draw`) as never, {})).jobId }),
  }
}

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  ...Object.fromEntries(Object.entries(DEPLOYS).map(([name, catalog]) => [`./${name}.js`, () => Promise.resolve(deployed(catalog))])),
})

type Caller = Awaited<ReturnType<typeof asUser>>
interface Features { plans: string[], benefits: Array<{ benefitId: string, name?: string, kind: string, metadata?: Record<string, unknown> }>, quotas: Record<string, unknown> }

/** The calls of one deploy, as a signed-in caller. */
const on = (deploy: Deploy, caller: Caller) => {
  const query = <T>(name: string, args: Record<string, unknown> = {}) => caller.query(makeFunctionReference<'query'>(`${deploy}:${name}`), args) as Promise<T>
  const mutation = <T>(name: string, args: Record<string, unknown> = {}) => caller.mutation(makeFunctionReference<'mutation'>(`${deploy}:${name}`), args) as Promise<T>
  return {
    sync: () => caller.action(makeFunctionReference<'action'>(`${deploy}:sync`), {}),
    features: () => query<Features>('features'),
    balance: async () => (await query<{ meters: Array<{ balance: number }> }>('credits')).meters[0]?.balance,
    has: (feature: string) => query<boolean>('has', { feature }),
    refusal: (feature: string) => query('need', { feature }).then(() => null, (error: unknown) => getBackendError(error)),
    quota: () => query('quota'),
    make: (amount = 1) => mutation('make', { amount }),
    refused: (amount = 1) => mutation('make', { amount }).then(() => null, (error: unknown) => getBackendError(error)),
    remove: (amount = 1) => mutation('remove', { amount }),
    /** The tier a job queued now waits in. */
    tier: async () => (await t.query(components.backend.jobs.get as unknown as FunctionReference<'query'>, { jobId: await mutation<string>('enqueue', { deploy }) }) as { tier?: string }).tier,
  }
}

let t: TestConvex<ReturnType<typeof defineSchema>>
const fetched = vi.fn(async () => {
  throw new Error('nothing may be asked of a provider')
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  vi.setSystemTime(Date.UTC(2026, 10, 10, 12))
  vi.stubGlobal('fetch', fetched)
  t = testApp()
})

afterEach(() => {
  expect(fetched).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A member of a workspace on `plans`, its plan and benefits cached under the catalog before the change. */
async function subscribed(...plans: Array<'pro' | 'extra'>): Promise<Caller> {
  const ada = await asUser(t)
  for (const plan of plans) await seedSubscription(t, ada.workspaceId!, { subscriptionId: `sub_${plan}`, customerId: 'cus_ada', productId: ids.products[plan] })
  await on('before', ada).sync()
  return ada
}

const projects = (limit: number, used: number) => ({ limit, used, description: 'projects' })

describe('a deploy that changes what a plan gives', () => {
  test('a raised limit holds for everyone on the plan', async () => {
    const ada = await subscribed('pro')
    await on('before', ada).make(3)
    expect(await on('before', ada).refused()).toMatchObject({ code: 'quota_exceeded', data: { limit: 3, used: 3 } })

    expect(await on('raised', ada).quota()).toEqual(projects(5, 3))
    expect((await on('raised', ada).features()).quotas).toEqual({ projects: projects(5, 3) })
    expect(await on('raised', ada).make(2)).toEqual(projects(5, 5))
  })

  test('a lowered limit does too: what is held stays, and a claim is refused until enough is released', async () => {
    const ada = await subscribed('pro')
    await on('before', ada).make(3)

    expect(await on('lowered', ada).quota()).toEqual(projects(1, 3))
    expect(await on('lowered', ada).refused()).toMatchObject({ code: 'quota_exceeded', data: { limit: 1, used: 3 } })
    expect(await on('lowered', ada).remove(3)).toEqual(projects(1, 0))
    expect(await on('lowered', ada).make()).toEqual(projects(1, 1))
  })

  test('a feature added to the plan is granted, by its name', async () => {
    const ada = await subscribed('pro')
    expect(await on('before', ada).has('fast_lane')).toBe(false)

    expect(await on('raised', ada).has('fast_lane')).toBe(true)
    expect(await on('raised', ada).refusal('fast_lane')).toBeNull()
    expect((await on('raised', ada).features()).benefits.map(({ name, kind, metadata }) => [name, kind, metadata?.key])).toEqual([
      ['Exports in full resolution', 'feature', 'export'],
      ['A faster queue', 'feature', 'fast_lane'],
      ['Pro limits', 'feature', 'pro-quotas'],
    ])
  })

  test('a feature the plan drops is refused', async () => {
    const ada = await subscribed('pro')
    expect(await on('before', ada).has('export')).toBe(true)

    expect(await on('lowered', ada).has('export')).toBe(false)
    expect(await on('lowered', ada).refusal('export')).toMatchObject({ code: 'feature_required', data: { feature: 'export', plans: [] } })
    expect((await on('lowered', ada).features()).benefits.map(benefit => benefit.metadata?.key)).toEqual(['pro-quotas'])
  })

  test('a job joins the tier the plan has now', async () => {
    const ada = await subscribed('pro')
    expect(await on('before', ada).tier()).toBe('standard')
    expect(await on('raised', ada).tier()).toBe('priority')
    // The plan cached with the feature, then a deploy that drops it.
    await on('raised', ada).sync()
    expect(await on('lowered', ada).tier()).toBe('standard')
  })
})

describe('a plan beside the one that changed', () => {
  test('a retired plan is read from the catalog as well, for those still on it', async () => {
    const ada = await subscribed('pro')
    expect(await on('retired', ada).quota()).toEqual(projects(4, 0))
    expect(await on('retired', ada).has('export')).toBe(true)
  })

  test('a plan gone from the catalog gives what it gave when it was cached', async () => {
    const ada = await subscribed('pro')
    expect(await on('gone', ada).quota()).toEqual(projects(3, 0))
    expect((await on('gone', ada).features()).benefits.map(benefit => benefit.name)).toEqual(['Exports in full resolution', 'Pro limits'])
  })

  test('an add-on gives its own beside the plan\'s, and the most either allows is the limit', async () => {
    const ada = await subscribed('pro', 'extra')
    expect(await on('before', ada).quota()).toEqual(projects(10, 0))
    expect(await on('lowered', ada).quota()).toEqual(projects(10, 0))
    expect(await on('roomier', ada).quota()).toEqual(projects(12, 0))
    // The plan gone from the catalog keeps its cached feature; the add-on is still read live.
    expect(await on('gone', ada).quota()).toEqual(projects(10, 0))
    expect(await on('gone', ada).has('export')).toBe(true)
  })

  test('a 0.6 row: the plan\'s benefits are the catalog\'s, not the copy cached from Polar, and one made by hand stays', async () => {
    const ada = await asUser(t)
    const benefit = (benefitId: string, metadata: Record<string, string | number>) => ({ id: `grant_${benefitId}`, benefitId, type: 'feature_flag', metadata })
    await seedLegacyRow(t, 'billingEntitlements', {
      userId: ada.workspaceId!, activeProductIds: ['prod_pro'], meters: [], updatedAt: 0,
      benefits: [
        benefit('ben_export', { managedBy: 'nuxt-backend', key: 'export' }),
        benefit('ben_quotas', { managedBy: 'nuxt-backend', key: 'pro-quotas', quota_projects: 3 }),
        benefit('ben_beta', { key: 'beta' }),
      ],
    })
    expect(await on('lowered', ada).quota()).toEqual(projects(1, 0))
    expect(await on('lowered', ada).has('export')).toBe(false)
    expect(await on('lowered', ada).has('beta')).toBe(true)
  })
})

describe('a deploy that changes a plan\'s credits', () => {
  const start = (deploy: Deploy, entityId: string) => t.action(makeFunctionReference<'action'>(`${deploy}:startFreePlan`) as unknown as FunctionReference<'action', 'internal'>, { entityId, kind: 'workspace' })

  test('moves no balance: the new amount starts with the next period', async () => {
    const ada = await asUser(t)
    await start('before', ada.workspaceId!)
    expect(await on('before', ada).balance()).toBe(20)

    // Deployed, synced and run again within the month: what the month gave stays what it gave.
    expect(await on('raised', ada).balance()).toBe(20)
    await on('raised', ada).sync()
    await start('raised', ada.workspaceId!)
    expect(await on('raised', ada).balance()).toBe(20)

    vi.setSystemTime(Date.UTC(2026, 11, 2, 12))
    await start('raised', ada.workspaceId!)
    expect(await on('raised', ada).balance()).toBe(50)
  })
})
