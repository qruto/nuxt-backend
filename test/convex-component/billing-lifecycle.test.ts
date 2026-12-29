/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import { convexTest, type TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import schema from '#hub/component-schema'
import { ENDED_CONTRACT_RETENTION_MS, MAINTENANCE_TASKS, RENEWAL_CONSENT_RETENTION_MS } from '../../src/convex/components/backend/maintenance'
import { ERASURE_PARTICIPANTS } from '../../src/convex/components/backend/account'
import { SAVE_OFFER_OPEN_MS } from '../../src/convex/components/backend/subscriptions'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import type { Billing, Subscription } from '#hub/billing-records'

// The billing lifecycle (LIFECYCLE): the component's own records, taken once
// each, and the reverse trial on the fake provider: billing sync makes
// nothing for it, and a new workspace holds the plan for the trial's days on
// the app's own records, then is on the free plan.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4752'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } },
    pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 }, features: ['priority'], trial: { interval: 'day', count: 14, pass: true } },
  },
  features: { priority: { description: 'Priority support' } },
} as Catalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro') },
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'lifecycle-suite-secret-0123456789abcdefghijklmnop')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})
const modules = import.meta.glob('../../src/convex/components/backend/**/*.ts')

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const lifecycle = makeFunctionReference

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('the lifecycle records', () => {
  const component = () => convexTest(schema, modules)
  const m = (name: string) => lifecycle<'mutation'>(`subscriptions:${name}`) as FunctionReference<'mutation'>
  const q = (name: string) => lifecycle<'query'>(`subscriptions:${name}`) as FunctionReference<'query'>

  beforeEach(() => vi.setSystemTime(new Date('2027-01-05T10:00:00Z')))

  test('an offer is taken once, by the entity it was made to, while it is open', async () => {
    const t = component()
    const offer = { kind: 'pause' as const, months: 2, resumesAt: Date.now() + 90 * DAY }
    const id = await t.mutation(m('recordOffer'), { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'unused', offer, since: Date.now() - 365 * DAY }) as string
    expect(await t.query(q('lastOffer'), { entityId: 'org_1', since: Date.now() - 365 * DAY })).toBe(Date.now())
    // One offer in the window: a second cancellation at the same time gets none.
    expect(await t.mutation(m('recordOffer'), { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'too_expensive', offer, since: Date.now() - 365 * DAY })).toBeNull()
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_2' })).toBeNull()
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_1' })).toMatchObject({ subscriptionId: 'sub_1', offer })
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_1' })).toBeNull()
    // Given back when the provider refused it, it can be taken again, but not once the flow's sitting is over.
    await t.mutation(m('releaseOffer'), { offerId: id })
    vi.setSystemTime(Date.now() + SAVE_OFFER_OPEN_MS + 1)
    expect(await t.mutation(m('takeOffer'), { offerId: id, entityId: 'org_1' })).toBeNull()
    expect(await t.mutation(m('takeOffer'), { offerId: 'not-an-id', entityId: 'org_1' })).toBeNull()
  })

  test('a step is marked once per window, a withdrawal once per subscription', async () => {
    const t = component()
    expect(await t.mutation(m('markOnce'), { key: 'checkout:co_1' })).toBe(true)
    expect(await t.mutation(m('markOnce'), { key: 'checkout:co_1' })).toBe(false)
    const renewal = { key: 'renewal:sub_1', every: 330 * DAY }
    expect(await t.query(q('isMarked'), renewal)).toBe(false)
    expect(await t.mutation(m('markOnce'), { key: 'renewal:sub_1', every: 330 * DAY })).toBe(true)
    expect(await t.query(q('isMarked'), renewal)).toBe(true)
    vi.setSystemTime(Date.now() + 331 * DAY)
    expect(await t.query(q('isMarked'), renewal)).toBe(false)
    expect(await t.mutation(m('markOnce'), { key: 'renewal:sub_1', every: 330 * DAY })).toBe(true)
    const withdrawal = { entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: Date.now() }
    expect(await t.mutation(m('recordWithdrawal'), withdrawal)).toBe(true)
    expect(await t.mutation(m('recordWithdrawal'), withdrawal)).toBe(false)
    expect(await t.query(q('withdrawalOf'), { subscriptionId: 'sub_1' })).toEqual({ at: withdrawal.at, userId: 'u1' })
  })

  test('a consent proof is confirmed by its subscription; one that started nothing is deleted after two days', async () => {
    const t = component()
    const proof = { entityId: 'org_1', userId: 'u1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1, termsVersion: '2026-10-01' }
    await t.mutation(m('recordConsent'), { ...proof, checkoutId: 'co_kept' })
    await t.mutation(m('recordConsent'), { ...proof, checkoutId: 'co_left' })
    expect(await t.mutation(m('confirmConsent'), { checkoutId: 'co_kept', subscriptionId: 'sub_1', at: Date.now() })).toBe(true)
    expect(await t.mutation(m('confirmConsent'), { checkoutId: 'co_kept', subscriptionId: 'sub_1', at: Date.now() })).toBe(false)
    const { entityId: _entity, ...kept } = proof
    expect(await t.query(q('consents'), { entityId: 'org_1' })).toEqual([{ ...kept, subscriptionId: 'sub_1', consentedAt: Date.now() }])
    await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, Date.now() + 3 * DAY))
    expect((await t.run(ctx => ctx.db.query('billingRenewalConsents').collect())).map(row => row.checkoutId)).toEqual(['co_kept'])
  })

  test('a consent proof stays while its subscription runs, then until three years after the consent or one after the end', async () => {
    const t = component()
    const start = Date.now()
    const year = ENDED_CONTRACT_RETENTION_MS
    const proof = { entityId: 'org_1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1 }
    for (const name of ['long', 'short', 'erased']) {
      await t.mutation(m('recordConsent'), { ...proof, checkoutId: `co_${name}` })
      await t.mutation(m('confirmConsent'), { checkoutId: `co_${name}`, subscriptionId: `sub_${name}`, at: start })
    }
    const subscription = { provider: 'stripe' as const, customerId: 'cus_1', entityId: 'org_1', productId: 'prod_pro', status: 'active' as const, cancelAtPeriodEnd: false, currentPeriodStart: start, currentPeriodEnd: null, trialEnd: null, endedAt: null, amount: 2900, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: start, createdAt: start }
    const ended = (at: number) => ({ status: 'ended' as const, endedAt: at })
    const ids = await t.run(async ctx => ({
      long: await ctx.db.insert('billingSubscriptions', { ...subscription, subscriptionId: 'sub_long' }),
      short: await ctx.db.insert('billingSubscriptions', { ...subscription, subscriptionId: 'sub_short', ...ended(start + year / 2) }),
    }))
    const sweep = async (at: number) => {
      await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, at))
      return (await t.run(ctx => ctx.db.query('billingRenewalConsents').collect())).map(row => row.checkoutId)
    }
    const threeYears = start + RENEWAL_CONSENT_RETENTION_MS
    // The plan that ended in its first year: its three years are the later date.
    expect(await sweep(threeYears - DAY)).toEqual(['co_long', 'co_short', 'co_erased'])
    expect(await sweep(threeYears + DAY)).toEqual(['co_long', 'co_erased'])
    // A second pass on the same day reads neither kept proof again.
    expect(await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, threeYears + DAY))).toEqual({ pruned: 0, done: true })
    // Four years on, the running plan's proof is still there; the one whose subscription left the records had its year.
    expect(await sweep(threeYears + year + 2 * DAY)).toEqual(['co_long'])
    // It ends five years in, and the proof goes a year later, not before.
    const end = start + 5 * year
    await t.run(ctx => ctx.db.patch('billingSubscriptions', ids.long, ended(end)))
    expect(await sweep(end + 30 * DAY)).toEqual(['co_long'])
    expect(await sweep(end + year - DAY)).toEqual(['co_long'])
    expect(await sweep(end + year + DAY)).toEqual([])
  })

  test('the proof of a plan erased with its account after a first review stays a year more', async () => {
    const t = component()
    const start = Date.now()
    const threeYears = start + RENEWAL_CONSENT_RETENTION_MS
    const sweep = async (at: number) => {
      await t.run(ctx => MAINTENANCE_TASKS.billingConsents(ctx as never, at))
      return (await t.run(ctx => ctx.db.query('billingRenewalConsents').collect())).map(row => row.checkoutId)
    }
    await t.mutation(m('recordConsent'), { entityId: 'org_1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1, checkoutId: 'co_1' })
    await t.mutation(m('confirmConsent'), { checkoutId: 'co_1', subscriptionId: 'sub_1', at: start })
    await t.run(ctx => ctx.db.insert('billingSubscriptions', { provider: 'stripe', subscriptionId: 'sub_1', customerId: 'cus_1', entityId: 'org_1', productId: 'prod_pro', status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: start, currentPeriodEnd: null, trialEnd: null, endedAt: null, amount: 2900, currency: 'usd', pendingChange: null, resumesAt: null, free: false, activated: true, providerUpdatedAt: start, createdAt: start }))
    expect(await sweep(threeYears + DAY)).toEqual(['co_1'])
    // Eleven months later the workspace is deleted, and its plan with it.
    await t.run(async (ctx) => {
      const erasure = { alias: 'erased:1', deleted: ['org_1'] }
      await ERASURE_PARTICIPANTS.billing(ctx as never, erasure as never)
      await ERASURE_PARTICIPANTS.billingProofs(ctx as never, erasure as never)
    })
    expect(await sweep(threeYears + 366 * DAY + DAY)).toEqual(['co_1'])
    expect(await sweep(threeYears + 366 * DAY + 364 * DAY)).toEqual(['co_1'])
    expect(await sweep(threeYears + 366 * DAY + 367 * DAY)).toEqual([])
  })
})

describe('the Billing tab', () => {
  const component = () => convexTest(schema, modules)
  const m = (name: string) => lifecycle<'mutation'>(`subscriptions:${name}`) as FunctionReference<'mutation'>
  const q = (name: string) => lifecycle<'query'>(`subscriptions:${name}`) as FunctionReference<'query'>

  beforeEach(() => vi.setSystemTime(new Date('2027-01-05T10:00:00Z')))

  test('lists the offers, withdrawals and confirmed consent proofs newest first, all of them or one entity\'s', async () => {
    const t = component()
    const since = Date.now() - 365 * DAY
    await t.mutation(m('recordOffer'), { entityId: 'org_1', subscriptionId: 'sub_1', reason: 'unused', offer: { kind: 'pause', months: 2 }, since })
    vi.setSystemTime(Date.now() + DAY)
    const taken = await t.mutation(m('recordOffer'), { entityId: 'org_2', subscriptionId: 'sub_2', reason: 'too_expensive', offer: { kind: 'discount', discount: 'stay30' }, since }) as string
    await t.mutation(m('takeOffer'), { offerId: taken, entityId: 'org_2' })
    await t.mutation(m('recordWithdrawal'), { entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: Date.now() })
    const proof = { userId: 'u1', productId: 'prod_pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1 }
    await t.mutation(m('recordConsent'), { ...proof, entityId: 'org_1', checkoutId: 'co_1' })
    await t.mutation(m('recordConsent'), { ...proof, entityId: 'org_2', checkoutId: 'co_2' })
    await t.mutation(m('recordConsent'), { ...proof, entityId: 'org_2', checkoutId: 'co_left' })
    await t.mutation(m('confirmConsent'), { checkoutId: 'co_1', subscriptionId: 'sub_1', at: Date.now() - 1000 })
    await t.mutation(m('confirmConsent'), { checkoutId: 'co_2', subscriptionId: 'sub_2', at: Date.now() })

    const all = await t.query(q('lifecycleConsole'), {}) as { saveOffers: Array<Record<string, unknown>>, withdrawals: unknown[], consents: Array<Record<string, unknown>> }
    expect(all.saveOffers.map(row => [row.entityId, row.acceptedAt !== undefined])).toEqual([['org_2', true], ['org_1', false]])
    expect(all.withdrawals).toEqual([{ entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: Date.now() }])
    // The checkout that started nothing is no proof.
    expect(all.consents.map(row => row.subscriptionId)).toEqual(['sub_2', 'sub_1'])

    const one = await t.query(q('lifecycleConsole'), { entityId: 'org_1' }) as typeof all
    expect(one.saveOffers.map(row => row.entityId)).toEqual(['org_1'])
    expect(one.consents.map(row => row.subscriptionId)).toEqual(['sub_1'])
    expect((await t.query(q('lifecycleConsole'), { entityId: 'org_9' }) as typeof all).withdrawals).toEqual([])
  })
})

describe('the reverse trial', () => {
  let t: TestConvex<ReturnType<typeof defineSchema>>
  let fake: PolarFake
  let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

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
    await fake.idle()
  })

  afterEach(async () => {
    await fake.idle()
    fake.close()
    vi.unstubAllGlobals()
  })

  type Current = Subscription | null
  const current = async (caller: Awaited<ReturnType<typeof asUser>>): Promise<Current> => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.subscription ?? null
  const startFree = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
  const drain = async () => {
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await fake.idle()
  }

  test('billing sync makes nothing for the trial, and the plan sells with no trial of its own', async () => {
    expect(ids.passes).toBeUndefined()
    expect(Object.keys(fake.state.products).length).toBe(2)
    const pro = Object.values(fake.state.products).find(product => product.id === ids.products.pro)!
    expect(pro.trialInterval ?? null).toBeNull()
  })

  test('holds the plan on a new workspace for the trial\'s days, asking the provider nothing, then the free plan', async () => {
    const ana = await asUser(t, { email: 'delivered@resend.dev' })
    await startFree(ana.workspaceId!)
    const held = (await current(ana))!
    expect(held).toMatchObject({ plan: 'pro', pass: { plan: 'pro', trial: true } })
    expect(held.pass!.endsAt - held.pass!.startedAt).toBeLessThanOrEqual(14 * DAY)
    expect(held.pass!.endsAt - held.pass!.startedAt).toBeGreaterThan(14 * DAY - 1000)
    expect(await t.query(components.backend.gifts.activePass, { entityId: ana.workspaceId! })).toMatchObject({ plan: 'pro', trial: true, endsAt: held.pass!.endsAt })
    expect(await ana.query(fn<'query'>('backend:getCredits'), {})).toEqual({ meters: [expect.objectContaining({ name: 'credits', balance: 500 })] })
    expect(Object.keys(fake.state.subscriptions)).toEqual([])
    // Its day: the gift sweep ends it, and the workspace is on the free plan.
    vi.setSystemTime(held.pass!.endsAt + 1000)
    await t.action(internalFn('backend:runGiftSweep'), { op: 'sweep' })
    await drain()
    expect(await current(ana)).toBeNull()
    expect(await t.query(components.backend.gifts.activePass, { entityId: ana.workspaceId! })).toBeNull()
    expect(await ana.query(fn<'query'>('backend:getCredits'), {})).toEqual({ meters: [expect.objectContaining({ name: 'credits', balance: 20 })] })
    expect(Object.keys(fake.state.subscriptions)).toEqual([])
  })
})
