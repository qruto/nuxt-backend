/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'
import type { Pricing, Billing, Subscription } from '#hub/billing-records'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { catalogItem } from '../helpers/catalog-item'

// Pricing on the fake provider, end to end: a catalog with monthly and
// yearly prices, a retired plan and two packs is synced to the fake provider,
// and the public `getPricing` reads the catalog in code by the ids the sync
// wrote, as the pricing page does. A retired plan is refused at checkout and
// as a plan change; a switch from the yearly price to the monthly one waits
// for the paid year's end; a benefit edited at the provider changes nothing
// the pricing shows.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4748'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog, and the same once `legacy` is retired: what the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const { CATALOG, RETIRED } = vi.hoisted(() => {
  const CATALOG: Catalog = {
    meters: { credits: { eventName: 'credits', property: 'amount' } },
    plans: {
      pro: { name: 'Pro', prices: { month: 2900, year: 29000 }, credits: { meter: 'credits', units: 500 }, features: ['priority'], quotas: { projects: 'unlimited' }, trial: { interval: 'day', count: 14 } },
      legacy: { name: 'Legacy', prices: { month: 1900 } },
    },
    packs: {
      credits100: { name: '100 credits', price: 1000, credits: { meter: 'credits', units: 100 } },
      credits500: { name: '500 credits', price: 4000, credits: { meter: 'credits', units: 500 } },
    },
    features: { priority: { description: 'Priority support' } },
    quotas: { projects: { description: 'projects' } },
  }
  const RETIRED: Catalog = { ...CATALOG, plans: { ...CATALOG.plans, legacy: { ...CATALOG.plans!.legacy!, retired: true } } }
  return { CATALOG, RETIRED }
})

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: RETIRED }))

// What `billing sync` writes once `legacy` is retired: the fake provider's ids are
// the same on every machine (checked against the real syncs below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { 'pro': product('pro'), 'pro:year': product('pro:year'), 'legacy': product('legacy'), 'credits100': product('credits100'), 'credits500': product('credits500') },
        plans: { pro: { month: product('pro'), year: product('pro:year') }, legacy: { month: product('legacy') } },
        retired: ['legacy'],
        packs: ['credits100', 'credits500'],
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
        quotas: { projects: 'projects' },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'pricing-suite-secret-0123456789abcdefghijklmnopqr')

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake

beforeAll(() => {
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
  fake.ensureEndpoint(ENDPOINT, SECRET)
  const sync = (catalog: Catalog) => syncBillingCatalog(catalog, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })
  // Sold first, then retired: the second sync archives what the first created.
  await sync(CATALOG)
  const { ids, log } = await sync(RETIRED)
  const { products: catalog } = await import('../fixtures/registration/backend/billing.generated') as { products: { sandbox: { polar: unknown } } }
  expect(ids).toEqual(catalog.sandbox.polar)
  expect(log).toContainEqual(expect.objectContaining({ action: 'archived', key: 'legacy' }))
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

const pricing = () => t.query(fn<'query'>('backend:getPricing'), {}) as Promise<Pricing>

/** Pay a checkout on its page, then let its events land. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await fake.idle()
}

/** Ada, subscribed to the catalog's `key` through a paid checkout. */
async function subscribed(key: string) {
  const ada = await asUser(t, { email: 'ada@example.com' })
  const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { ...catalogItem(key), origin: SITE, successUrl: `${SITE}/pricing` }) as { url: string }
  await pay(url)
  return ada
}

type Caller = Awaited<ReturnType<typeof asUser>>
type Current = Subscription | null
const current = async (caller: Caller): Promise<Current> => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.subscription ?? null
const balance = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance

describe('pricing on the fake provider, end to end', () => {
  test('is public, and reads every plan price, trial and credit grant off the live products', async () => {
    const { plans, quotas } = await pricing()
    const pro = plans.find(plan => plan.key === 'pro')!
    expect(pro).toMatchObject({ name: 'Pro', retired: false, features: ['Priority support'] })
    // The keys a feature gate names the plan by: its feature, and each price's credit benefit.
    expect(pro.featureKeys).toEqual(expect.arrayContaining(['priority']))
    expect(pro.featureKeys).not.toContain('nuxt-backend')
    expect(pro.prices.month).toMatchObject({ amount: 2900, currency: 'usd', monthly: 2900, trial: { interval: 'day', count: 14 }, credits: { meter: 'credits', units: 500, rollover: false } })
    // A year's worth of credits, once a year, and what twelve months would have cost more.
    expect(pro.prices.year).toMatchObject({ amount: 29000, monthly: 29000 / 12, savings: 16, credits: { units: 6000 } })
    // The plan's limits by key, and what each key counts, for the page to name them.
    expect(pro.quotas).toEqual({ projects: 'unlimited' })
    expect(quotas).toEqual([{ key: 'projects', description: 'projects' }])
    // The retired plan is listed, marked, for its subscribers' card alone.
    expect(plans.find(plan => plan.key === 'legacy')).toMatchObject({ retired: true, prices: { month: { amount: 1900 } } })
  })

  test('compares the packs credit for credit, and leaves the gift twins out', async () => {
    const { packs } = await pricing()
    expect(packs.map(pack => pack.key)).toEqual(['credits100', 'credits500'])
    expect(packs[0]).toMatchObject({ perCredit: 10, isBestValue: false })
    expect(packs[0]).not.toHaveProperty('lessPerCredit')
    expect(packs[1]).toMatchObject({ perCredit: 8, lessPerCredit: 20, isBestValue: true })
  })

  test('refuses a checkout of a retired plan, and sells its siblings', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const { plans } = await pricing()
    expect(plans.find(plan => plan.key === 'legacy')?.retired).toBe(true)
    const refused = await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'legacy', origin: SITE, successUrl: `${SITE}/pricing` })
      .catch((error: unknown) => getBackendError(error))
    expect(refused).toMatchObject({ code: 'invalid_input', data: { field: 'plan', reason: 'retired' } })
    const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', interval: 'year', origin: SITE, successUrl: `${SITE}/pricing` }) as { url: string }
    expect(url).toMatch(`${FAKE}/checkout/`)
  })

  test('refuses a plan change to a retired plan as retired, before the provider hears of it', async () => {
    const { plans } = await pricing()
    expect(plans.find(plan => plan.key === 'legacy')?.retired).toBe(true)
    const ada = await subscribed('pro')
    const changes = Object.keys(fake.state.subscriptions).length
    const refused = await ada.action(fn<'action'>('backend:changePlan'), { plan: 'legacy' })
      .catch((error: unknown) => getBackendError(error))
    expect(refused).toMatchObject({ code: 'invalid_input', data: { field: 'plan', reason: 'retired' } })
    await fake.idle()
    expect(Object.keys(fake.state.subscriptions)).toHaveLength(changes)
    expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month' })
  })

  test('switches a yearly subscriber to the monthly price only when the paid year ends, keeping the year\'s credits and the money', async () => {
    const { plans } = await pricing()
    expect(plans.find(plan => plan.key === 'pro')!.prices).toMatchObject({ month: expect.anything(), year: expect.anything() })
    const ada = await subscribed('pro:year')
    // Its trial gives a month's credits, and its first payment the year's.
    expect(await balance(ada)).toBe(500)
    await fake.handle(new Request(`${FAKE}/_fake/clock`, { method: 'POST', body: JSON.stringify({ action: 'end-trial' }) }))
    await fake.idle()
    expect(await balance(ada)).toBe(6000)
    const orders = Object.keys(fake.state.orders).length

    // Not asked to wait, it is scheduled all the same.
    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro', interval: 'month' })
    await fake.idle()

    expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', pendingChange: { plan: 'pro', interval: 'month' } })
    expect(await balance(ada)).toBe(6000)
    // Nothing charged or credited back.
    expect(Object.keys(fake.state.orders)).toHaveLength(orders)

    // Undone, the year runs on.
    await ada.action(fn<'action'>('backend:cancelPlanChange'), {})
    await fake.idle()
    expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', pendingChange: null })
  })

  test('reads the catalog in code: the credits come from it, with no credit benefit at the provider to edit', async () => {
    // The ledger alone grants credits: `billing sync` puts none on the provider's products.
    expect(Object.values(fake.state.benefits).filter(benefit => benefit.type === 'meter_credit')).toEqual([])
    const pack = (await pricing()).packs.find(pack => pack.key === 'credits500')!
    expect(pack.credits!.units).toBe(500)
    expect(pack.perCredit).toBe(8)
  })
})
