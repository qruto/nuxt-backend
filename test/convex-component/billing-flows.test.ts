/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, internalMutationGeneric, internalQueryGeneric, makeFunctionReference, mutationGeneric, queryGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import type { Billing as BillingRead } from '#hub/billing-records'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { registrationBackend } from '../helpers/registration-backend'

// The billing flows end to end on the fake provider: the scaffold an app
// gets, with a sandbox access token set, makes every provider call over
// `fetch` to the fake provider, and the fake provider's signed webhooks reach
// the scaffold's own `/billing/events` route, whose outbox runs as the
// deployment's scheduler runs it. Nothing is faked between the two:
// checkout to the entitlement cache, credits reserved, settled and mirrored
// to the provider's meter, a plan change and a cancellation, a trial ended
// by the fake provider's clock, and an invoice generated asynchronously.
// Then every state the billing section of /settings follows: a trial, a
// failed payment, a pause, a cancellation set for the period's end with its
// reason, a scheduled plan change undone, the checkout's return on the way
// back, and the native benefits a plan grants. And a plan's quotas, counted
// in the mutation that makes the thing. The gifts of packs run in
// commerce-suite.ts, on every provider.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
const FAKE = 'https://127.0.0.1:4747'
// Where the fake provider posts: routed into the test deployment's http router.
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog as code, as the scaffold's billing.catalog.ts declares it. Hoisted above the imports, for its mock.
const CATALOG: Catalog = vi.hoisted(() => ({
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    // The Studio recipe: 500 credits included every month, then a usage price on the same meter.
    pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 500 }, usage: [{ meter: 'credits', unitAmount: 5, cap: 5000 }], features: ['priority'], quotas: { projects: 10, exports: 2 } },
    team: { name: 'Team', prices: { month: 9900 }, features: ['priority', 'sso'], quotas: { projects: 'unlimited', exports: 5 } },
    starter: { name: 'Starter', prices: { month: 900 }, trial: { interval: 'day', count: 7 } },
  },
  packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } },
  features: { priority: { description: 'Priority support' }, sso: { description: 'Single sign-on' } },
  quotas: { projects: { description: 'projects' }, exports: { description: 'exports' } },
}) satisfies Catalog)
vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

// What `billing sync` writes as the fake provider's entry: its ids are the same
// on every machine (checked against a real sync in beforeEach).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { pro: product('pro'), team: product('team'), starter: product('starter'), credits500: product('credits500') },
        plans: { pro: { month: product('pro') }, team: { month: product('team') }, starter: { month: product('starter') } },
        packs: ['credits500'],
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
        quotas: { projects: 'projects', exports: 'exports' },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
// A gift's email to its recipient goes out with a key on the deployment (a test address takes it in test mode).
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'fake-suite-secret-0123456789abcdefghijklmnop')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  // A metered feature of the app's own: spends credits through the scaffold's billing.
  [`${SCAFFOLD}metered.ts`]: async () => {
    const { billing } = await registrationBackend<{ billing: { spendCredits: (ctx: unknown, event: { meter: string, value: number, allowOverage?: boolean }) => Promise<void> } }>()
    return { spend: actionGeneric({ args: { value: v.number(), allowOverage: v.optional(v.boolean()) }, handler: (ctx, { value, allowOverage }) => billing.spendCredits(ctx, { meter: 'credits', value, allowOverage }) }) }
  },
  // Functions behind a plan's feature, on the member builder with a feature, built on the scaffold's billing and limits.
  [`${SCAFFOLD}gated.ts`]: async () => {
    // The fixture runs the build; its `billing` is typed as the sources' `Billing`, as every `nuxt-backend/*` import is here.
    const { billing, limits } = await registrationBackend<{ billing: Billing, limits: unknown }>()
    // The package as the app runs it: the scaffold's backend and this tier share one build.
    // By a name the type check leaves alone: the alias points at dist, which has no types of its own here.
    const built = '#hub/built-functions'
    const { createFunctions } = await import(/* @vite-ignore */ built) as typeof import('#hub/functions')
    const builders = { query: queryGeneric, mutation: mutationGeneric, action: actionGeneric }
    const { workspace } = createFunctions(builders, { components: componentsGeneric() as never, billing: billing as never, rateLimiter: limits as never, limits: { authed: 'write', workspace: 'write' } })
    return {
      sso: workspace.query({ feature: 'sso', args: {}, returns: v.string(), handler: async ctx => ctx.workspace.id }),
      prioritySupport: workspace.action({ feature: 'priority', args: {}, returns: v.string(), handler: async () => 'ran' }),
      has: queryGeneric({ args: { feature: v.string() }, handler: (ctx, { feature }) => billing.hasFeature(ctx, feature) }),
      require: mutationGeneric({ args: { feature: v.string() }, handler: async (ctx, { feature }) => {
        await billing.requireFeature(ctx, feature)
        return null
      } }),
      // An entity the server chose itself, as a cron or a webhook handler checks one: no caller at all.
      hasFor: internalQueryGeneric({ args: { userId: v.string(), feature: v.string() }, handler: (ctx, { userId, feature }) => billing.hasFeature(ctx, feature, { userId }) }),
      requireFor: internalMutationGeneric({ args: { userId: v.string(), feature: v.string() }, handler: async (ctx, { userId, feature }) => {
        await billing.requireFeature(ctx, feature, { userId })
        return null
      } }),
    }
  },
  // A plan's quotas, counted where an app makes and removes the thing.
  [`${SCAFFOLD}projects.ts`]: async () => {
    // The fixture runs the build; its `billing` is typed as the sources' `Billing`, as every `nuxt-backend/*` import is here.
    const { billing } = await registrationBackend<{ billing: Billing }>()
    const vQuota = { quota: v.optional(v.string()), amount: v.optional(v.number()) }
    return {
      create: mutationGeneric({ args: vQuota, handler: (ctx, { quota, amount }) => billing.requireQuota(ctx, quota ?? 'projects', amount) }),
      remove: mutationGeneric({ args: vQuota, handler: (ctx, { quota, amount }) => billing.releaseQuota(ctx, quota ?? 'projects', amount) }),
      // Claimed, then the write after it fails: the claim goes with it.
      createThenFail: mutationGeneric({ args: {}, handler: async (ctx) => {
        await billing.requireQuota(ctx, 'projects')
        throw new Error('the insert failed')
      } }),
      inAction: actionGeneric({ args: {}, handler: ctx => billing.requireQuota(ctx, 'projects') }),
      // A query's context passes the types' structural check, never the runtime one.
      inQuery: queryGeneric({ args: {}, handler: ctx => billing.requireQuota(ctx as never, 'projects') }),
      quota: queryGeneric({ args: { quota: v.string() }, handler: (ctx, { quota }) => billing.getQuota(ctx, quota) }),
      createFor: internalMutationGeneric({ args: { userId: v.string() }, handler: (ctx, { userId }) => billing.requireQuota(ctx, 'projects', 1, { userId }) }),
      forget: internalMutationGeneric({ args: { userId: v.string() }, handler: async (ctx, { userId }) => {
        await billing.forgetEntity(ctx, userId)
        return null
      } }),
    }
  },
  // A plan change the app's server schedules for the period's end: a client may not ask for that.
  [`${SCAFFOLD}plans.ts`]: async () => {
    const { billing } = await registrationBackend<{ billing: { changePlan: (ctx: unknown, options: { plan: string, interval: 'month' | 'year', atPeriodEnd: true }) => Promise<unknown> } }>()
    return { changeAtPeriodEnd: actionGeneric({ args: { plan: v.string(), interval: v.union(v.literal('month'), v.literal('year')) }, handler: async (ctx, args) => {
      await billing.changePlan(ctx, { ...args, atPeriodEnd: true })
      return null
    } }) }
  },
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

beforeAll(() => {
  // Only the timers: scheduled follow-up work (a gift's email) never runs, and
  // the fake provider's own deliveries still go out on setImmediate.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
  for (const level of ['log', 'info', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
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
  // As `nuxt-backend dev` does: the endpoint with the deployment's secret, then the catalog.
  fake.ensureEndpoint(ENDPOINT, SECRET)
  ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

/** Let the fake provider's deliveries land, then run the outbox they filled, as the deployment's scheduler would. */
async function settle(): Promise<void> {
  await fake.idle()
  await t.action(makeFunctionReference<'action'>('backend:runBillingEffects'), {})
  await fake.idle()
}

/** Pay a checkout on its page, then let its events land. */
async function pay(url: string): Promise<string | null> {
  const response = await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await settle()
  return response.headers.get('location')
}

type Caller = Awaited<ReturnType<typeof asUser>>

/** The feature keys the caller's plan grants, as `useFeatures` reads them. */
async function features(caller: Caller): Promise<string[]> {
  const read = await caller.query(fn<'query'>('backend:getFeatures'), {}) as { benefits: Array<{ metadata: { key?: string } }> } | null
  return (read?.benefits ?? []).flatMap(benefit => benefit.metadata.key ?? []).sort()
}

/** The caller's credit balance, as `useCredits` reads it. */
async function balance(caller: Caller): Promise<number | undefined> {
  return (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
}

const checkout = (plan: string) => ({ plan, origin: SITE, successUrl: `${SITE}/billing?checkout_id={CHECKOUT_ID}` })

async function subscribed(plan = 'pro') {
  const ada = await asUser(t, { email: 'ada@example.com' })
  const { url } = await ada.action(fn<'action'>('backend:createCheckout'), checkout(plan))
  expect(url).toMatch(`${FAKE}/checkout/`)
  expect(await pay(url)).toMatch(`${SITE}/billing?checkout_id=`)
  return ada
}

describe('billing on the fake provider, end to end', () => {
  test('a catalog synced to the fake provider is the generated `sandbox` entry, and the deployment sells it from the catalog in code', async () => {
    const { products: catalog } = await import('../fixtures/registration/backend/billing.generated') as { products: { sandbox: { polar: unknown } } }
    expect(ids).toEqual(catalog.sandbox.polar)
    const pricing = await t.query(fn<'query'>('backend:getPricing'), {}) as { plans: Array<{ key: string, name: string }>, packs: Array<{ key: string, name: string }> }
    expect(pricing.plans.find(plan => plan.key === 'pro')?.name).toBe('Pro')
    expect(pricing.packs.find(pack => pack.key === 'credits500')?.name).toBe('500 credits')
  })

  test('a paid checkout fills the entitlement cache: the plan, its features and its credits', async () => {
    const ada = await subscribed()
    const subscription = await current(ada)
    expect(subscription).toMatchObject({ plan: 'pro', status: 'active' })
    // The plan's feature, and its credits' own benefit key.
    expect(await features(ada)).toEqual(['priority', 'pro-credits', 'pro-quotas'])
    expect(await balance(ada)).toBe(500)
  })

  test('credits are reserved and settled in the ledger, and only what they could not cover reaches the provider\'s meter', async () => {
    const ada = await subscribed()
    await ada.action(fn<'action'>('metered:spend'), { value: 7 })
    expect(await balance(ada)).toBe(493)
    // Covered by the plan's credits: the ledger settles it, and nothing is ingested for the usage price to bill.
    await settle()
    expect(fake.state.events).toEqual([])
    // A refresh reads the same balance back.
    await ada.action(fn<'action'>('backend:syncEntitlements'), {})
    expect(await balance(ada)).toBe(493)
    // The ledger alone granted the plan's credits: the provider's meter was credited nothing.
    expect(Object.values(fake.state.customerMeters).every(meter => meter.credited === 0)).toBe(true)
    // More than the balance is refused before anything reaches the provider.
    const refused = await ada.action(fn<'action'>('metered:spend'), { value: 1000 }).catch((error: unknown) => getBackendError(error))
    expect(refused).toMatchObject({ code: 'insufficient_credits' })
  })

  test('the Studio recipe ingests the overage alone: using its 500 credits sends nothing, using 520 sends 20', async () => {
    const ada = await subscribed()
    await ada.action(fn<'action'>('metered:spend'), { value: 500, allowOverage: true })
    await settle()
    expect(fake.state.events).toEqual([])
    await ada.action(fn<'action'>('metered:spend'), { value: 20, allowOverage: true })
    await settle()
    expect(await balance(ada)).toBe(-20)
    expect(fake.state.events).toEqual([expect.objectContaining({ name: 'credits', metadata: expect.objectContaining({ amount: 20 }) })])
  })

  test('a plan change and a cancellation reach the cache through the subscription webhooks', async () => {
    const ada = await subscribed()
    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'team' })
    await settle()
    expect(await current(ada)).toMatchObject({ plan: 'team' })
    expect(await features(ada)).toEqual(['priority', 'sso', 'team-quotas'])
    await ada.action(fn<'action'>('backend:cancelSubscription'), {})
    await settle()
    expect(await current(ada)).toMatchObject({ cancelAtPeriodEnd: true })
    await ada.action(fn<'action'>('backend:uncancelSubscription'), {})
    await ada.action(fn<'action'>('backend:cancelSubscription'), { atPeriodEnd: false })
    await settle()
    expect(await features(ada)).toEqual([])
  })

  test('a trial ends on the fake provider\'s clock: the subscription turns active and its first period is charged', async () => {
    const ada = await subscribed('starter')
    expect(await current(ada)).toMatchObject({ status: 'trialing' })
    const response = await fake.handle(new Request(`${FAKE}/_fake/clock`, { method: 'POST', body: JSON.stringify({ action: 'end-trial' }) }))
    expect(await response.json()).toEqual({ changed: 1 })
    await settle()
    expect(await current(ada)).toMatchObject({ status: 'active' })
    expect(Object.values(fake.state.orders).map(order => [order.billingReason, order.subtotalAmount])).toEqual(expect.arrayContaining([['subscription_create', 0], ['subscription_cycle', 900]]))
  })

  test('the portal opens on the fake provider, and an invoice is there the second time it is asked for', async () => {
    const ada = await subscribed()
    const { url } = await ada.action(fn<'action'>('backend:createPortal'), { returnUrl: `${SITE}/billing` }) as { url: string }
    expect(url).toMatch(`${FAKE}/portal/`)
    const { items } = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ id: string }> }
    expect(await ada.action(fn<'action'>('backend:getInvoiceUrl'), { orderId: items[0]!.id })).toBeNull()
    expect(await ada.action(fn<'action'>('backend:getInvoiceUrl'), { orderId: items[0]!.id })).toEqual({ url: `${FAKE}/invoices/${items[0]!.id}` })
  })
})

/** Move the fake provider's clock for every subscription due: a renewal, a trial's end, a failed payment. */
async function clock(action: 'renew' | 'end-trial' | 'fail-payment'): Promise<void> {
  await fake.handle(new Request(`${FAKE}/_fake/clock`, { method: 'POST', body: JSON.stringify({ action }) }))
  await settle()
}

/** The caller's current subscription, as `useBilling` reads it. */
const current = async (caller: Caller) => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as BillingRead | null)?.subscription ?? null

describe('the billing section\'s states, on the fake provider', () => {
  test('a checkout comes back with its return, whatever success URL the caller sent', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/settings#plan` })
    expect(await pay(url)).toMatch(new RegExp(`^${RegExp.escape(SITE)}/settings\\?checkout_return=[\\w-]+#plan$`))
  })

  test('an app\'s own checkout_id comes back filled in beside the package\'s return', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/thanks?checkout_id={CHECKOUT_ID}` })
    const checkoutId = url.split('/').at(-1)!
    expect(await pay(url)).toMatch(new RegExp(`^${RegExp.escape(`${SITE}/thanks?checkout_id=${checkoutId}`)}&checkout_return=[\\w-]+$`))
  })

  test('a trial reads as trialing until its end, and a failed payment as past due until a renewal pays', async () => {
    const ada = await subscribed('starter')
    expect(await current(ada)).toMatchObject({ status: 'trialing', trialEnd: expect.any(Number) })
    await clock('end-trial')
    await clock('fail-payment')
    // Past due is still the plan: the section asks for a new payment method, not a new plan.
    expect(await current(ada)).toMatchObject({ status: 'past_due', plan: 'starter' })
    await clock('renew')
    expect(await current(ada)).toMatchObject({ status: 'active' })
  })

  test('a cancellation carries its reason to the provider, once, and keeping the plan clears it', async () => {
    const ada = await subscribed()
    await ada.action(fn<'action'>('backend:cancelSubscription'), { reason: 'too_expensive', comment: 'Over budget this quarter' })
    await settle()
    const held = () => Object.values(fake.state.subscriptions)[0]!
    expect(await current(ada)).toMatchObject({ cancelAtPeriodEnd: true })
    expect(held()).toMatchObject({ customerCancellationReason: 'too_expensive', customerCancellationComment: 'Over budget this quarter' })
    // The provider takes one cancellation: a second, with another reason, is refused, and says so
    // rather than as an outage to retry.
    const again = await ada.action(fn<'action'>('backend:cancelSubscription'), { reason: 'unused' }).catch((error: unknown) => getBackendError(error))
    expect(again).toMatchObject({ code: 'invalid_input', data: { field: 'subscriptionId', reason: 'cancel_scheduled' } })
    await ada.action(fn<'action'>('backend:uncancelSubscription'), {})
    await settle()
    expect(await current(ada)).toMatchObject({ cancelAtPeriodEnd: false })
    expect(held()).toMatchObject({ customerCancellationReason: null })
    // Nothing left to undo.
    const none = await ada.action(fn<'action'>('backend:uncancelSubscription'), {}).catch((error: unknown) => getBackendError(error))
    expect(none).toMatchObject({ code: 'invalid_input', data: { field: 'subscriptionId', reason: 'no_cancel_scheduled' } })
  })

  test('refuses a client that says when its switch is settled, before the provider is asked', async () => {
    const ada = await subscribed()
    const calls = vi.fn(globalThis.fetch)
    vi.stubGlobal('fetch', calls)
    for (const settled of [{ atPeriodEnd: true }, { proration: 'next_period' }, { proration: 'invoice' }]) {
      await expect(ada.action(fn<'action'>('backend:changePlan'), { plan: 'team', ...settled })).rejects.toThrow(`Unexpected field \`${Object.keys(settled)[0]}\``)
    }
    expect(calls).not.toHaveBeenCalled()
    expect(await current(ada)).toMatchObject({ plan: 'pro', pendingChange: null })
  })

  test('a plan change scheduled for the period\'s end reads back, and cancelling it keeps the plan', async () => {
    const ada = await subscribed()
    await ada.action(fn<'action'>('plans:changeAtPeriodEnd'), { plan: 'team', interval: 'month' })
    await settle()
    expect((await current(ada))?.pendingChange).toMatchObject({ plan: 'team' })
    await ada.action(fn<'action'>('backend:cancelPlanChange'), {})
    await settle()
    expect(await current(ada)).toMatchObject({ plan: 'pro', pendingChange: null })
    // Nothing left to cancel: refused before the provider is asked.
    const none = await ada.action(fn<'action'>('backend:cancelPlanChange'), {}).catch((error: unknown) => getBackendError(error))
    expect(none).toMatchObject({ code: 'invalid_input', data: { field: 'subscriptionId', reason: 'no_change_scheduled' } })
    // The period ends on the plan it had.
    await clock('renew')
    expect(await current(ada)).toMatchObject({ plan: 'pro' })
  })

  test('a pause that has not started is taken back at no charge, and the plan renews', async () => {
    const ada = await subscribed()
    const resumesAt = Date.now() + 60 * 24 * 3600_000
    await ada.action(fn<'action'>('backend:pauseSubscription'), { resumesAt })
    await settle()
    expect(await current(ada)).toMatchObject({ status: 'active', resumesAt })
    const charges = Object.keys(fake.state.orders).length
    await ada.action(fn<'action'>('backend:resumeSubscription'), {})
    await settle()
    expect(await current(ada)).toMatchObject({ status: 'active', resumesAt: null })
    expect(Object.keys(fake.state.orders)).toHaveLength(charges)
    await clock('renew')
    expect(await current(ada)).toMatchObject({ status: 'active' })
  })

  test('a pause takes effect when the period ends, and resuming starts a new, charged period', async () => {
    const ada = await subscribed()
    // A pause on Polar ends on a date.
    await ada.action(fn<'action'>('backend:pauseSubscription'), { resumesAt: Date.now() + 60 * 24 * 3600_000 })
    await clock('renew')
    expect(await current(ada)).toMatchObject({ status: 'paused' })
    const charges = Object.keys(fake.state.orders).length
    await ada.action(fn<'action'>('backend:resumeSubscription'), {})
    await settle()
    expect(await current(ada)).toMatchObject({ status: 'active' })
    expect(Object.keys(fake.state.orders)).toHaveLength(charges + 1)
  })
})

describe('feature gates on the server, on the fake provider', () => {
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))

  test('a workspace on no plan is refused feature_required, with the plans on sale that include the feature, in pricing order', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await ada.query(fn<'query'>('gated:has'), { feature: 'priority' })).toBe(false)
    expect(await refusal(ada.mutation(fn<'mutation'>('gated:require'), { feature: 'priority' })))
      .toMatchObject({ code: 'feature_required', data: { feature: 'priority', plans: ['pro', 'team'] } })
    expect(await refusal(ada.query(fn<'query'>('gated:sso'), {}))).toMatchObject({ code: 'feature_required', data: { feature: 'sso', plans: ['team'] } })
    // A key no plan on sale grants names none.
    expect(await refusal(ada.mutation(fn<'mutation'>('gated:require'), { feature: 'audit' }))).toMatchObject({ code: 'feature_required', data: { plans: [] } })
  })

  test('a paid plan unlocks its features and no other, for every member, and a plan change moves the gate', async () => {
    const ada = await subscribed()
    expect(await ada.query(fn<'query'>('gated:has'), { feature: 'priority' })).toBe(true)
    expect(await ada.action(fn<'action'>('gated:prioritySupport'), {})).toBe('ran')
    expect(await refusal(ada.query(fn<'query'>('gated:sso'), {}))).toMatchObject({ code: 'feature_required', data: { plans: ['team'] } })
    // The keys useFeatures() matches in the browser are the keys the server matches.
    expect(await features(ada)).toEqual(['priority', 'pro-credits', 'pro-quotas'])
    // One name per benefit: not another metadata value (every managed benefit carries managedBy), nor its id.
    expect(await ada.query(fn<'query'>('gated:has'), { feature: 'nuxt-backend' })).toBe(false)
    const priorityId = Object.values(fake.state.benefits).find(benefit => benefit.metadata.key === 'priority')!.id
    expect(await ada.query(fn<'query'>('gated:has'), { feature: priorityId })).toBe(false)
    // A member of the workspace shares its plan.
    const grace = await asUser(t, { email: 'grace@example.com', workspace: ada.workspaceId })
    expect(await grace.action(fn<'action'>('gated:prioritySupport'), {})).toBe('ran')

    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'team' })
    await settle()
    expect(await ada.query(fn<'query'>('gated:sso'), {})).toBe(ada.workspaceId)
  })

  test('reads the entitlement cache, never the provider, on a pass and on a refusal', async () => {
    const ada = await subscribed()
    const delegate = globalThis.fetch
    const calls = vi.fn(delegate)
    vi.stubGlobal('fetch', calls)
    expect(await ada.action(fn<'action'>('gated:prioritySupport'), {})).toBe('ran')
    expect(await refusal(ada.mutation(fn<'mutation'>('gated:require'), { feature: 'sso' }))).toMatchObject({ code: 'feature_required' })
    expect(calls).not.toHaveBeenCalled()
  })

  test('refuses who may not act at all for that, never as feature_required', async () => {
    expect(await t.query(fn<'query'>('gated:has'), { feature: 'priority' })).toBe(false)
    expect(await refusal(t.query(fn<'query'>('gated:sso'), {}))).toMatchObject({ code: 'unauthenticated' })
    const loner = await asUser(t, { email: 'loner@example.com', workspace: false })
    expect(await refusal(loner.mutation(fn<'mutation'>('gated:require'), { feature: 'priority' }))).toMatchObject({ code: 'no_workspace' })
  })

  test('a member removed from a paid workspace, whose token still names it, is refused as no member, never offered an upgrade', async () => {
    const ada = await subscribed()
    const grace = await asUser(t, { email: 'grace@example.com', workspace: ada.workspaceId })
    expect(await grace.query(fn<'query'>('gated:has'), { feature: 'priority' })).toBe(true)
    await t.mutation(components.backend.adapter.deleteOne, {
      input: { model: 'member', where: [{ field: 'userId', value: grace.userId }, { field: 'organizationId', value: ada.workspaceId! }] },
    } as never)
    expect(await grace.query(fn<'query'>('gated:has'), { feature: 'priority' })).toBe(false)
    for (const call of [
      grace.mutation(fn<'mutation'>('gated:require'), { feature: 'priority' }),
      grace.action(fn<'action'>('gated:prioritySupport'), {}),
      grace.query(fn<'query'>('gated:sso'), {}),
    ]) {
      expect(await refusal(call)).toMatchObject({ code: 'forbidden', data: { reason: 'not_member' } })
    }
  })

  test('with { userId }, checks the entity the server chose, whoever calls: a paid workspace has its features, another is refused with the plans', async () => {
    const ada = await subscribed()
    const bob = await asUser(t, { email: 'bob@example.com' })
    // No identity at all: the entity is the server's choice, not the caller's.
    expect(await t.query(fn<'query'>('gated:hasFor'), { userId: ada.workspaceId!, feature: 'priority' })).toBe(true)
    expect(await t.query(fn<'query'>('gated:hasFor'), { userId: ada.workspaceId!, feature: 'sso' })).toBe(false)
    expect(await t.query(fn<'query'>('gated:hasFor'), { userId: bob.workspaceId!, feature: 'priority' })).toBe(false)
    // A caller of its own changes nothing: bob, on no plan, asks about ada's workspace.
    expect(await bob.query(fn<'query'>('gated:hasFor'), { userId: ada.workspaceId!, feature: 'priority' })).toBe(true)
    expect(await t.mutation(fn<'mutation'>('gated:requireFor'), { userId: ada.workspaceId!, feature: 'priority' })).toBeNull()
    expect(await refusal(t.mutation(fn<'mutation'>('gated:requireFor'), { userId: bob.workspaceId!, feature: 'priority' })))
      .toMatchObject({ code: 'feature_required', data: { feature: 'priority', plans: ['pro', 'team'] } })
  })

  test('an empty feature is none: no for hasFeature, invalid_input for requireFeature', async () => {
    const ada = await subscribed()
    expect(await ada.query(fn<'query'>('gated:has'), { feature: '' })).toBe(false)
    expect(await refusal(ada.mutation(fn<'mutation'>('gated:require'), { feature: '' }))).toMatchObject({ code: 'invalid_input', data: { field: 'feature' } })
  })
})

describe('plan quotas, on the fake provider', () => {
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
  const quotas = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getFeatures'), {}) as { quotas: Record<string, unknown> } | null)?.quotas
  /** The projects quota as every read answers it: named as the catalog's description says. */
  const projects = (limit: number | 'unlimited', used: number) => ({ limit, used, description: 'projects' })
  const exports = (limit: number, used: number) => ({ limit, used, description: 'exports' })

  test('a workspace on no plan holds none of any quota: every declared one reads 0, and a claim is refused with the plans that allow one', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await quotas(ada)).toEqual({ projects: projects(0, 0), exports: exports(0, 0) })
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), {})))
      .toMatchObject({ code: 'quota_exceeded', data: { quota: 'projects', limit: 0, used: 0, amount: 1, plans: ['pro', 'team'] } })
    expect(await ada.query(fn<'query'>('projects:quota'), { quota: 'projects' })).toEqual(projects(0, 0))
  })

  test('a plan\'s limit counts each claim in the creating mutation, refuses the one past it with the plans that allow more, and a release makes room again', async () => {
    const ada = await subscribed()
    expect(await ada.mutation(fn<'mutation'>('projects:create'), { amount: 9 })).toEqual(projects(10, 9))
    expect(await ada.mutation(fn<'mutation'>('projects:create'), {})).toEqual(projects(10, 10))
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), {})))
      .toMatchObject({ code: 'quota_exceeded', data: { quota: 'projects', limit: 10, used: 10, amount: 1, plans: ['team'] } })
    expect(await quotas(ada)).toEqual({ projects: projects(10, 10), exports: exports(2, 0) })
    // A member shares the workspace's count.
    const grace = await asUser(t, { email: 'grace@example.com', workspace: ada.workspaceId })
    expect(await grace.mutation(fn<'mutation'>('projects:remove'), { amount: 3 })).toEqual(projects(10, 7))
    expect(await grace.mutation(fn<'mutation'>('projects:create'), { amount: 3 })).toEqual(projects(10, 10))
    // A release never goes below nothing, so it never opens room the plan did not give.
    expect(await ada.mutation(fn<'mutation'>('projects:remove'), { amount: 50 })).toEqual(projects(10, 0))
    expect(await ada.mutation(fn<'mutation'>('projects:create'), { amount: 10 })).toEqual(projects(10, 10))
  })

  test('a refused claim counts nothing, and neither does one whose mutation fails after it', async () => {
    const ada = await subscribed()
    await refusal(ada.mutation(fn<'mutation'>('projects:create'), { amount: 11 }))
    await refusal(ada.mutation(fn<'mutation'>('projects:createThenFail'), {}))
    expect(await ada.query(fn<'query'>('projects:quota'), { quota: 'projects' })).toEqual(projects(10, 0))
  })

  test('a plan change moves the limit, and unlimited allows any number, only where the catalog says so', async () => {
    const ada = await subscribed()
    await ada.mutation(fn<'mutation'>('projects:create'), { amount: 10 })
    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'team' })
    await settle()
    expect(await ada.mutation(fn<'mutation'>('projects:create'), { amount: 500 })).toEqual(projects('unlimited', 510))
    // Its other quota is still a number.
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), { quota: 'exports', amount: 6 }))).toMatchObject({ code: 'quota_exceeded', data: { limit: 5, plans: [] } })
    // Back down below what is held: the paid period keeps its limit, then nothing more fits until enough is released.
    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro' })
    await settle()
    expect(await quotas(ada)).toMatchObject({ projects: { limit: 'unlimited', used: 510 } })
    await clock('renew')
    expect(await quotas(ada)).toMatchObject({ projects: { limit: 10, used: 510 } })
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), {}))).toMatchObject({ code: 'quota_exceeded', data: { limit: 10, used: 510, plans: ['team'] } })
  })

  test('reads the entitlement cache and its own counts, never the provider, on a claim and on a refusal', async () => {
    const ada = await subscribed()
    const calls = vi.fn(globalThis.fetch)
    vi.stubGlobal('fetch', calls)
    await ada.mutation(fn<'mutation'>('projects:create'), { amount: 10 })
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), {}))).toMatchObject({ code: 'quota_exceeded' })
    expect(calls).not.toHaveBeenCalled()
  })

  test('keeps each count in the backend component, one per entity and quota, and a release never takes it below zero', async () => {
    const ada = await subscribed()
    await ada.mutation(fn<'mutation'>('projects:create'), { amount: 3 })
    await ada.mutation(fn<'mutation'>('projects:create'), { quota: 'exports', amount: 2 })
    expect(await ada.mutation(fn<'mutation'>('projects:remove'), { amount: 5 })).toEqual(projects(10, 0))
    expect(await t.query(components.backend.quotas.usage, { userId: ada.workspaceId! })).toEqual({ claimed: { projects: 0, exports: 2 }, stored: {} })
    // The room a repeated release would open is not there: the plan's ten, no more.
    expect(await ada.mutation(fn<'mutation'>('projects:create'), { amount: 10 })).toEqual(projects(10, 10))
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), {}))).toMatchObject({ code: 'quota_exceeded', data: { used: 10 } })
  })

  test('refuses an action, a quota that counts people and an amount that is no whole number, and a caller who may not act, as they are', async () => {
    const ada = await subscribed()
    await expect(ada.action(fn<'action'>('projects:inAction'), {})).rejects.toThrow(/in the mutation that makes or removes the thing/)
    await expect(ada.query(fn<'query'>('projects:inQuery'), {})).rejects.toThrow(/not in an action or a query/)
    await expect(ada.mutation(fn<'mutation'>('projects:create'), { quota: 'members' })).rejects.toThrow(/counts people/)
    await expect(ada.query(fn<'query'>('projects:quota'), { quota: 'seats' })).rejects.toThrow(/never priced per seat/)
    for (const amount of [0, -1, 1.5]) {
      expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), { amount }))).toMatchObject({ code: 'invalid_input', data: { field: 'amount' } })
    }
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), { quota: '' }))).toMatchObject({ code: 'invalid_input', data: { field: 'quota' } })
    expect(await refusal(t.mutation(fn<'mutation'>('projects:create'), {}))).toMatchObject({ code: 'unauthenticated' })
    expect(await t.query(fn<'query'>('projects:quota'), { quota: 'projects' })).toEqual(projects(0, 0))
  })

  test('with { userId }, counts the entity the server chose, and forgetting an entity clears its counts', async () => {
    const ada = await subscribed()
    expect(await t.mutation(fn<'mutation'>('projects:createFor'), { userId: ada.workspaceId! })).toEqual(projects(10, 1))
    expect(await ada.query(fn<'query'>('projects:quota'), { quota: 'projects' })).toEqual(projects(10, 1))
    await t.mutation(fn<'mutation'>('projects:forget'), { userId: ada.workspaceId! })
    // The plan comes back with the provider's next delivery, its renewal: its count starts from nothing.
    await clock('renew')
    expect(await ada.query(fn<'query'>('projects:quota'), { quota: 'projects' })).toEqual(projects(10, 0))
  })

  test('what storage keeps under a quota key is the same number every read shows, beside the claims the app counts itself', async () => {
    const ada = await subscribed()
    expect(await ada.mutation(fn<'mutation'>('projects:create'), { amount: 2 })).toEqual(projects(10, 2))
    // Storage registers its file count under the catalog's key with each file it keeps; its holder is the billing entity.
    const keep = () => t.mutation(components.backend.storage.store, {
      bytes: new ArrayBuffer(8),
      contentType: 'image/png',
      owner: { userId: ada.userId!, workspaceId: ada.workspaceId! },
      holder: ada.workspaceId!,
      limits: {},
      counters: { files: 'projects' },
    })
    await keep()
    await keep()
    await keep()
    expect(await quotas(ada)).toEqual({ projects: projects(10, 5), exports: exports(2, 0) })
    expect(await ada.query(fn<'query'>('projects:quota'), { quota: 'projects' })).toEqual(projects(10, 5))
    // A claim of the app's own fits what is left, and a release gives back only its own.
    expect(await ada.mutation(fn<'mutation'>('projects:create'), { amount: 5 })).toEqual(projects(10, 10))
    expect(await refusal(ada.mutation(fn<'mutation'>('projects:create'), {})))
      .toMatchObject({ code: 'quota_exceeded', data: { quota: 'projects', limit: 10, used: 10, amount: 1, plans: ['team'] } })
    expect(await ada.mutation(fn<'mutation'>('projects:remove'), { amount: 50 })).toEqual(projects(10, 3))
  })

  test('getPricing lists each plan\'s quotas, and keeps the benefit carrying them out of its features', async () => {
    const { plans } = await t.query(fn<'query'>('backend:getPricing'), {}) as { plans: Array<{ key: string, quotas: unknown, features: string[] }> }
    expect(plans.map(plan => [plan.key, plan.quotas, plan.features])).toEqual([
      ['pro', { projects: 10, exports: 2 }, ['Priority support']],
      ['team', { projects: 'unlimited', exports: 5 }, ['Priority support', 'Single sign-on']],
      ['starter', {}, []],
    ])
  })
})
