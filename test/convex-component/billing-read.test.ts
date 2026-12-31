/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { Billing } from '#hub/billing-records'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { polarCall } from '../fixtures/polar-fake/client'
import { signingSecret } from '../helpers/secrets'

// The billing read and the actions keyed by catalog key, end to end on the
// fake provider through the scaffold an app gets: `getBilling` answers the
// entity's plan, its subscription in catalog keys, what the provider can do,
// its credits and the checkout it left open; `createCheckout` and
// `changePlan` take a plan (at an interval) or a pack, and refuse a key the
// catalog does not sell before the provider hears of it; `listGifts` lists
// the gifts a person received, and the ones they sent.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4749'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock:
// a free plan, a plan priced monthly and yearly, one priced yearly only, and a pack.
const { CATALOG } = vi.hoisted(() => ({ CATALOG: {
  currency: 'usd',
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 10 } },
    pro: { name: 'Pro', prices: { month: 2900, year: 29000 }, credits: { meter: 'credits', units: 500 } },
    basic: { name: 'Basic', prices: { year: 9000 }, credits: { meter: 'credits', units: 100 } },
  },
  packs: { credits500: { name: '500 credits', price: 4000, credits: { meter: 'credits', units: 500 } } },
} as Catalog }))

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

// What `billing sync` writes as the fake provider's entry (checked against the real sync below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { 'free': product('free'), 'pro': product('pro'), 'pro:year': product('pro:year'), 'basic:year': product('basic:year'), 'credits500': product('credits500') },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
        plans: { free: { month: product('free') }, pro: { month: product('pro'), year: product('pro:year') }, basic: { year: product('basic:year') } },
        free: 'free',
        packs: ['credits500'],
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'billing-read-suite-secret-0123456789abcdefghijkl')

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
  ;({ ids } = await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} }))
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

const billing = (caller: Caller) => caller.query(fn<'query'>('backend:getBilling'), {}) as Promise<Billing | null>
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
const checkout = (caller: Caller, item: Record<string, unknown>) =>
  caller.action(fn<'action'>('backend:createCheckout'), { ...item, origin: SITE, successUrl: `${SITE}/pricing` }) as Promise<{ url: string }>

/** Run the queue until nothing is left, then let the deliveries land. */
async function drain(): Promise<void> {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  await fake.idle()
}

/** Pay a checkout on its page, then let its events land. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await fake.idle()
  await t.action(internalFn('backend:runBillingEffects'), {})
  await fake.idle()
}

/** Ada, owner of her workspace, on the free plan. */
async function onFree(): Promise<Caller> {
  const ada = await asUser(t, { email: 'ada@example.com' })
  expect(await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })).toBe('started')
  await drain()
  return ada
}

/** The checkouts the fake provider opened. */
const opened = () => Object.values(fake.state.checkouts)

describe('getBilling', () => {
  test('answers nothing to a signed-out caller', async () => {
    expect(await t.query(fn<'query'>('backend:getBilling'), {})).toBeNull()
  })

  test('reads the free plan as the plan, with no subscription, the provider\'s capabilities and the plan\'s credits', async () => {
    const ada = await onFree()
    expect(await billing(ada)).toEqual({
      provider: 'polar',
      capabilities: BILLING_CAPABILITIES.polar,
      canManage: true,
      // No plan of this catalog has a trial.
      canTrial: false,
      saveOffers: false,
      softOptIn: false,
      plan: 'free',
      subscription: null,
      subscriptions: [],
      pass: null,
      owned: [],
      covered: { plans: [], packs: [] },
      former: null,
      credits: [expect.objectContaining({ meter: 'credits', balance: 10 })],
      checkout: null,
    })
  })

  test('names the checkout left open by its catalog key, until it is paid', async () => {
    const ada = await onFree()
    const { url } = await checkout(ada, { plan: 'pro', interval: 'year' })
    const open = (await billing(ada))!.checkout
    expect(open).toEqual({ plan: 'pro', interval: 'year', url, expiresAt: expect.any(Number) })
    expect(open!.expiresAt).toBeGreaterThan(Date.now())
    // A pack's checkout, opened after, is the one named.
    const pack = await checkout(ada, { pack: 'credits500' })
    expect((await billing(ada))!.checkout).toEqual({ pack: 'credits500', url: pack.url, expiresAt: expect.any(Number) })
    await pay(pack.url)
    expect((await billing(ada))!.checkout).toMatchObject({ plan: 'pro', interval: 'year', url })
  })

  test('reads a paid plan\'s subscription in catalog keys, epoch ms and the neutral status', async () => {
    const ada = await onFree()
    await pay((await checkout(ada, { plan: 'pro', interval: 'year' })).url)
    const read = (await billing(ada))!
    expect(read.plan).toBe('pro')
    expect(read.subscription).toMatchObject({
      plan: 'pro',
      interval: 'year',
      status: 'active',
      cancelAtPeriodEnd: false,
      amount: 29000,
      currency: 'usd',
      startedAt: expect.any(Number),
      currentPeriodStart: expect.any(Number),
      currentPeriodEnd: expect.any(Number),
      trialEnd: null,
      endedAt: null,
      pendingChange: null,
    })
    expect(read.subscription).not.toHaveProperty('productId')
    expect(read.subscription!.currentPeriodEnd! - read.subscription!.currentPeriodStart).toBeGreaterThan(360 * 86_400_000)
    expect(read.subscriptions).toEqual([read.subscription])
    expect(read.credits).toEqual([expect.objectContaining({ meter: 'credits', balance: 6000 })])
  })

  // The sandbox run of 2026-12-29 read "Plan Free", with nothing to cancel, for someone the provider went on charging.
  // One at nothing (an old free product, a full discount) bars a checkout too, so it has to show as well.
  test.each([1000, 0])('reads a plan the catalog does not name, at %i, as the one held, which its buyer can switch from and cancel', async (priceAmount) => {
    const ada = await onFree()
    await pay((await checkout(ada, { plan: 'pro' })).url)
    const { id } = (await billing(ada))!.subscription!
    // The buyer picked another product of the organization in the provider's portal; a plan deleted from the catalog reads the same.
    const made = await polarCall<{ id: string }>('POST', 'products', { name: 'Old Pro', recurringInterval: 'month', prices: [{ amountType: 'fixed', priceAmount, priceCurrency: 'usd' }] })
    if (!made.ok) throw made.error
    expect(await polarCall('PATCH', `subscriptions/${id}`, { productId: made.value.id })).toMatchObject({ ok: true })
    await drain()
    const held = (await billing(ada))!
    expect(held).toMatchObject({ plan: made.value.id, subscription: { id, plan: made.value.id, interval: null, status: 'active', amount: priceAmount }, canManage: true })
    expect(held.subscription).not.toHaveProperty('free')

    expect(await ada.action(fn<'action'>('backend:cancelSubscription'), {})).toMatchObject({ canceled: true })
    await drain()
    expect((await billing(ada))!.subscription).toMatchObject({ id, cancelAtPeriodEnd: true })
    await ada.action(fn<'action'>('backend:uncancelSubscription'), {})
    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro' })
    await drain()
    expect((await billing(ada))!).toMatchObject({ plan: 'pro', subscription: { id, plan: 'pro', interval: 'month' } })
  })
})

// A3d review: the open checkout's link is a way to pay, so getBilling named it to anyone who could read the billing.
describe('getBilling\'s open checkout', () => {
  test('is named only to the manager who opened it, in person', async () => {
    const ada = await onFree()
    const { url } = await checkout(ada, { plan: 'pro' })
    const member = await asUser(t, { email: 'member@example.com', workspace: ada.workspaceId!, workspaceRole: 'member' })
    const manager = await asUser(t, { email: 'manager@example.com', workspace: ada.workspaceId!, workspaceRole: 'admin' })
    expect((await billing(ada))!.checkout).toMatchObject({ plan: 'pro', url })
    // A member reads the billing, never the link; a second manager has a checkout of their own to open.
    expect(await billing(member)).toMatchObject({ canManage: false, checkout: null })
    expect(await billing(manager)).toMatchObject({ canManage: true, checkout: null })
  })

  test('is named to no administrator visiting the account', async () => {
    const admin = await asUser(t, { email: 'admin@example.com', role: 'admin' })
    const visited = await asUser(t, { email: 'visited@example.com', impersonatedBy: admin.userId })
    const opened = { provider: 'polar' as const, entityId: visited.workspaceId!, productId: ids.products!.pro!, checkoutId: 'chk_visit', url: `${FAKE}/checkout/chk_visit`, expiresAt: Date.now() + 3_600_000 }
    await t.mutation(components.backend.records.recordCheckout, { ...opened, key: 'key_visit', openedBy: visited.userId })
    expect(await billing(visited)).toMatchObject({ canManage: false, checkout: null })
    // The same row, for an owner in person, is named: the visit is what hides it.
    const owner = await asUser(t, { email: 'owner@example.com' })
    await t.mutation(components.backend.records.recordCheckout, { ...opened, entityId: owner.workspaceId!, key: 'key_owner', checkoutId: 'chk_owner', openedBy: owner.userId })
    expect((await billing(owner))!.checkout).toMatchObject({ plan: 'pro', interval: 'month' })
  })
})

describe('two workspaces of one owner', () => {
  test('each pay for a plan of their own, as a customer of their own, whose portal opens', async () => {
    const ada = await onFree()
    const secondId = await seedWorkspace(t, { name: 'Second studio' })
    await t.mutation((components.backend as unknown as { adapter: { create: FunctionReference<'mutation', 'internal'> } }).adapter.create, { input: { model: 'member', data: { organizationId: secondId, userId: ada.userId, role: 'owner', createdAt: Date.now() } } } as never)
    const second = Object.assign(t.withIdentity({ subject: ada.userId, issuer: 'https://convex.test', email: ada.email, emailVerified: true, activeOrganizationId: secondId, sessionId: ada.sessionId }), { userId: ada.userId, email: ada.email, workspaceId: secondId, sessionId: ada.sessionId }) as unknown as Caller
    await pay((await checkout(ada, { plan: 'pro' })).url)
    // Two products at once, before the workspace has its customer: both check out with the one made first.
    const [plan, pack] = await Promise.all([checkout(second, { plan: 'pro' }), checkout(second, { pack: 'credits500' })])
    await pay(plan.url)
    await pay(pack.url)
    await drain()
    for (const caller of [ada, second]) expect((await billing(caller))!.subscription).toMatchObject({ plan: 'pro', status: 'active' })
    const customers = Object.values(fake.state.customers)
    expect(customers.map(customer => [customer.externalId, customer.type, customer.email])).toEqual([[ada.workspaceId, 'team', null], [secondId, 'team', null]])
    expect(customers[1]).toMatchObject({ name: 'Second studio' })
    expect(Object.values(fake.state.members).map(member => [member.role, member.email])).toEqual([['owner', 'ada@example.com'], ['owner', 'ada@example.com']])
    expect(Object.values(fake.state.orders).map(order => order.customerId)).toEqual([customers[0]!.id, customers[1]!.id, customers[1]!.id])
    expect(await second.action(fn<'action'>('backend:createPortal'), {})).toEqual({ url: expect.stringContaining(FAKE) })
  })

  test('are owned at the provider by the workspace\'s owner, whoever opens the first checkout', async () => {
    const ada = await onFree()
    const manager = await asUser(t, { email: 'manager@example.com', workspace: ada.workspaceId!, workspaceRole: 'admin' })
    // Left unpaid by one manager, then paid by the owner: the receipts are not the first one's.
    await checkout(manager, { plan: 'pro' })
    await pay((await checkout(ada, { plan: 'pro' })).url)
    expect(Object.values(fake.state.members).map(member => member.email)).toEqual(['ada@example.com'])
    expect(await manager.action(fn<'action'>('backend:createPortal'), {})).toEqual({ url: expect.stringContaining(FAKE) })
  })
})

describe('createCheckout, by catalog key', () => {
  test('opens a plan\'s monthly price when no interval is named, the other price by its interval, and a pack by its key', async () => {
    const ada = await onFree()
    await checkout(ada, { plan: 'pro' })
    await checkout(ada, { plan: 'pro', interval: 'year' })
    await checkout(ada, { pack: 'credits500' })
    expect(opened().map(entry => entry.productId)).toEqual([ids.products!.pro, ids.products!['pro:year'], ids.products!.credits500])
  })

  test('opens a plan priced at one interval only at that price, unnamed', async () => {
    const ada = await onFree()
    await checkout(ada, { plan: 'basic' })
    expect(opened().map(entry => entry.productId)).toEqual([ids.products!['basic:year']])
  })

  test('refuses what the catalog does not sell, on the field that names it, before the provider is asked', async () => {
    const ada = await onFree()
    expect(await refusal(checkout(ada, { plan: 'free' }))).toMatchObject({ code: 'invalid_input', data: { field: 'plan', reason: 'free_plan' } })
    expect(await refusal(checkout(ada, { plan: 'enterprise' }))).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
    expect(await refusal(checkout(ada, {}))).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
    expect(await refusal(checkout(ada, { plan: 'basic', interval: 'month' }))).toMatchObject({ code: 'invalid_input', data: { field: 'interval' } })
    expect(await refusal(checkout(ada, { pack: 'credits9000' }))).toMatchObject({ code: 'invalid_input', data: { field: 'pack' } })
    // A plan's key is no pack, and one checkout sells one item.
    expect(await refusal(checkout(ada, { pack: 'pro' }))).toMatchObject({ code: 'invalid_input', data: { field: 'pack' } })
    expect(await refusal(checkout(ada, { plan: 'pro', pack: 'credits500' }))).toMatchObject({ code: 'invalid_input', data: { field: 'pack' } })
    // A provider id is no catalog key.
    expect(await refusal(checkout(ada, { plan: ids.products!.pro }))).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
    expect(opened()).toEqual([])
  })
})

describe('changePlan, by catalog key', () => {
  async function subscribedPro(): Promise<Caller> {
    const ada = await onFree()
    await pay((await checkout(ada, { plan: 'pro' })).url)
    expect((await billing(ada))!.subscription).toMatchObject({ plan: 'pro', interval: 'month' })
    return ada
  }

  test('moves the subscription to a plan priced at one interval, unnamed', async () => {
    const ada = await subscribedPro()
    const [subscription] = Object.values(fake.state.subscriptions)
    await ada.action(fn<'action'>('backend:changePlan'), { plan: 'basic' })
    await drain()
    expect(fake.state.subscriptions[subscription!.id]!.productId).toBe(ids.products!['basic:year'])
  })

  test('refuses what the catalog does not sell, before the provider is asked', async () => {
    const ada = await subscribedPro()
    const [subscription] = Object.values(fake.state.subscriptions)
    const change = (args: Record<string, unknown>) => refusal(ada.action(fn<'action'>('backend:changePlan'), args))
    expect(await change({ plan: 'free' })).toMatchObject({ code: 'invalid_input', data: { field: 'plan', reason: 'free_plan' } })
    expect(await change({ plan: 'enterprise' })).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
    expect(await change({ plan: 'basic', interval: 'month' })).toMatchObject({ code: 'invalid_input', data: { field: 'interval' } })
    expect(await change({ plan: 'credits500' })).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
    await drain()
    expect(fake.state.subscriptions[subscription!.id]!.productId).toBe(ids.products!.pro)
  })

  // A3d review: the key was resolved before the caller was checked, so anyone could probe the catalog's keys.
  test('asks who is calling before it reads the key: signed out, or a member who may not change the plan, learns nothing of the catalog', async () => {
    const ada = await subscribedPro()
    const member = await asUser(t, { email: 'member@example.com', workspace: ada.workspaceId!, workspaceRole: 'member' })
    for (const plan of ['basic', 'enterprise']) {
      expect(await refusal(t.action(fn<'action'>('backend:changePlan'), { plan }))).toMatchObject({ code: 'unauthenticated' })
      expect(await refusal(member.action(fn<'action'>('backend:changePlan'), { plan }))).toMatchObject({ code: 'forbidden' })
    }
  })

  // A3d review: the refusal named the provider's product id, and dropped the reason.
  test('refuses the plan the subscription is on already in the plan\'s key, with its reason', async () => {
    const ada = await subscribedPro()
    const thrown = await ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro' }).then(() => null, (error: unknown) => error as Error)
    expect(getBackendError(thrown)).toMatchObject({ code: 'invalid_input', data: { field: 'plan', reason: 'current_plan' } })
    expect(thrown!.message).toContain('`pro`')
    expect(thrown!.message).not.toContain(ids.products!.pro)
  })
})

describe('listGifts', () => {
  test('lists the gifts addressed to the caller, and the ones the caller sent, apart', async () => {
    const grace = await asUser(t, { email: 'grace@example.com' })
    const ada = await asUser(t, { email: 'ada@example.com' })
    const giftId = await t.mutation(components.backend.gifts.create, {
      recipientEmail: 'ada@example.com',
      purchaserUserId: grace.userId,
      purchaserEntityId: grace.workspaceId,
      purchaserName: 'Grace Hopper',
      pack: 'credits500',
      productIds: [ids.products!.credits500!],
    })
    await t.mutation(components.backend.gifts.markPaid, { giftId })
    const list = (caller: Caller, direction: 'received' | 'sent') => caller.query(fn<'query'>('backend:listGifts'), { direction }) as Promise<Array<{ id: string, status: string }> | null>
    // Paid, it waits for its delivery: the purchaser sees it, its recipient not yet.
    expect(await list(ada, 'received')).toEqual([])
    expect(await list(grace, 'sent')).toMatchObject([{ id: giftId, item: 'credits500', status: 'scheduled' }])
    await t.mutation(components.backend.gifts.markDelivered, { giftId })
    expect(await list(ada, 'received')).toMatchObject([{ id: giftId, pack: 'credits500', status: 'paid', purchaserName: 'Grace Hopper' }])
    expect(await list(ada, 'sent')).toEqual([])
    expect(await list(grace, 'sent')).toMatchObject([{ id: giftId, item: 'credits500', status: 'delivered' }])
    expect(await list(grace, 'received')).toEqual([])
    // Signed out, nothing either way; and a direction it does not know is refused by its validator.
    expect(await t.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toBeNull()
    expect(await t.query(fn<'query'>('backend:listGifts'), { direction: 'sent' })).toBeNull()
    await expect(ada.query(fn<'query'>('backend:listGifts'), { direction: 'both' })).rejects.toThrow(/Validator error/)
  })
})
