/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, httpActionGeneric, httpRouter, makeFunctionReference, mutationGeneric, queryGeneric, type FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import { stableId } from '../fixtures/polar-fake/state'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { setupBilling } from '#hub/billing'
import { setupReferrals } from '#hub/referrals'
import type { CatalogIds } from '#hub/billing-records'
import { setupEmail } from '#hub/email'
import type { AdminReferrals, ReferralProgram, Referrals } from '#hub/referrals'
import type { MutationCtx } from '../../src/convex/components/backend/_generated/server'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { catalogItem } from '../helpers/catalog-item'

// The referral program's own code, as an app builds it from the package's
// sources: the hold an order starts or does not start (a gift's order, a
// free one, a checkout tagged with the program's own keys, a payment on the
// referrer's workspace), the refunds that void it, and the sweep's grant at
// its end — the order read from the billing records, the pack granted
// through the credit ledger, never twice, never to a referrer who is gone —
// on the fake provider. Programs the catalog can't back, one with no rewards, and one
// beside an app's own entity resolver show what the program does without
// a reward to give.

const SITE = 'http://localhost:3000'
const FAKE = 'https://127.0.0.1:4791'
const ENDPOINT = 'https://referral-rewards.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

const CATALOG: Catalog = {
  currency: 'usd',
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: { pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 } } },
  packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } },
  discounts: {
    friend: { name: 'A friend\'s welcome', percentOff: 25, duration: 'once', products: { plans: ['pro'] } },
    promo: { name: 'Spring promo', percentOff: 10, duration: 'once', code: 'SPRING10', products: { plans: ['pro'] } },
  },
}

const product = (key: string) => stableId('product', key)
/** What `billing sync` writes for the catalog on the fake provider (checked against the real sync in `beforeEach`). */
const GENERATED: CatalogIds = {
  products: { pro: product('pro'), credits500: product('credits500') },
  plans: { pro: { month: product('pro') } },
  packs: ['credits500'],
  meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
  discounts: {
    friend: { id: stableId('discount', 'friend'), name: 'A friend\'s welcome', percentOff: 25, duration: 'once', productIds: [product('pro')] },
    promo: { id: stableId('discount', 'promo'), name: 'Spring promo', code: 'SPRING10', percentOff: 10, duration: 'once', productIds: [product('pro')] },
  },
}

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'referral-rewards-secret-0123456789abcdefghijkl')

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const email = setupEmail(components as never)
const catalog = { sandbox: { polar: GENERATED } }
const billing = setupBilling(components as never, { email, catalog: CATALOG, products: catalog })
/** The app's program: a discount for the friend, a pack for the referrer, one reward a month across the program. */
const referrals = setupReferrals(components as never, {
  billing,
  rewards: { referred: { discount: 'friend' }, referrer: { pack: 'credits500' } },
  hold: 19 * DAY,
  caps: { perMonth: 1 },
})
/** A program whose rewards the catalog can't back: a discount redeemed by code, and a pack it doesn't sell. */
const unbacked = setupReferrals(components as never, { billing, rewards: { referred: { discount: 'promo' }, referrer: { pack: 'nosuchpack' } }, hold: 20.4 * DAY })
/** A program that only attributes sign-ups. */
const attribution = setupReferrals(components as never, { billing })
/** A program that pays the referrer in free months of their plan. */
const months = setupReferrals(components as never, { billing, rewards: { referrer: { months: 1 } }, hold: 19 * DAY })
/** A program beside a billing setup with the app's own entity resolver: it can only attribute sign-ups. */
const ownResolver = setupBilling(components as never, {
  email,
  catalog: CATALOG, products: catalog,
  resolveEntity: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    return identity ? { kind: 'user', id: identity.subject, email: String(identity.email ?? '') } : null
  },
})
const resolved = setupReferrals(components as never, { billing: ownResolver })

/** The badge a share page shows, read from a query (never made there) and from a mutation. */
const badgeRead = queryGeneric({ args: { userId: v.string() }, handler: (ctx, { userId }) => referrals.codeFor(ctx, userId) })
const badgeMade = mutationGeneric({ args: { userId: v.string() }, handler: (ctx, { userId }) => referrals.codeFor(ctx, userId) })

const http = httpRouter()
http.route({ path: '/billing/events', method: 'POST', handler: httpActionGeneric((ctx, request) => billing.webhookHandler(ctx as never, request)) })

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './billing.js': () => Promise.resolve(billing.api),
  './referrals.js': () => Promise.resolve({ ...referrals.api, badgeRead, badgeMade }),
  './unbacked.js': () => Promise.resolve(unbacked.api),
  './attribution.js': () => Promise.resolve(attribution.api),
  './months.js': () => Promise.resolve(months.api),
  './resolved.js': () => Promise.resolve(resolved.api),
  './http.js': () => Promise.resolve({ default: http }),
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake

// The first calls of a cold run compile the whole backend.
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
  const { ids } = await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })
  expect(ids).toEqual(GENERATED)
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

type Caller = Awaited<ReturnType<typeof asUser>>
type Claim = { claimed: true } | { claimed: false, reason: string }

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
const codeOf = async (caller: Caller, program = 'referrals') => (await caller.mutation(fn<'mutation'>(`${program}:ensureReferralCode`), {}) as { code: string }).code
const claim = (caller: Caller, code: string, program = 'referrals') => caller.mutation(fn<'mutation'>(`${program}:claimReferral`), { code }) as Promise<Claim>
const mine = (caller: Caller) => caller.query(fn<'query'>('referrals:getReferrals'), {}) as Promise<Referrals>
const sweep = (program = 'referrals', args: Record<string, unknown> = { op: 'sweep' }) => t.action(internalFn(`${program}:runReferralSweep`), args)
const consoleOf = async (args: Record<string, unknown> = {}) => (await asUser(t, { role: 'admin', workspace: false })).query(fn<'query'>('referrals:getAdminReferrals'), args) as Promise<AdminReferrals>

/** Let the fake provider's deliveries land, then run the outbox they filled, as the deployment's scheduler would. */
async function settle(): Promise<void> {
  await fake.idle()
  await t.action(internalFn('billing:runBillingEffects'), {})
  await fake.idle()
}

/** Pay a checkout on its page, then let its events land. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await settle()
}

const link = (caller: Caller, key: string, extra: Record<string, unknown> = {}) =>
  caller.action(fn<'action'>('billing:createCheckout'), { ...catalogItem(key), origin: SITE, successUrl: `${SITE}/billing`, ...extra }) as Promise<{ url: string }>

/** The order a paid checkout left at the provider. */
const orderOf = (url: string) => Object.values(fake.state.orders).find(order => url.endsWith(order.checkoutId ?? '-'))!

/** A friend who signs up through a code and claims it. */
async function friendOf(code: string, address: string, program = 'referrals') {
  const friend = await asUser(t, { email: address })
  expect(await claim(friend, code, program)).toEqual({ claimed: true })
  return friend
}

/** The friend's first paid checkout of Pro, and the order it left. */
async function payPro(friend: Caller) {
  const { url } = await link(friend, 'pro')
  await pay(url)
  return orderOf(url)
}

/** Run a function on the backend component's own tables: convex-test has the call and does not type it on the app's instance. */
const inBackend = <Result>(run: (ctx: MutationCtx) => Promise<Result>) =>
  (t as unknown as { runInComponent: (path: string, run: (ctx: MutationCtx) => Promise<Result>) => Promise<Result> }).runInComponent('backend', run)

/** The credits a referrer's workspace holds, as the entitlement cache has them: what a referral's pack reward leaves. */
const creditsOf = async (caller: Caller) => (await t.query(components.backend.billing.getByUser, { userId: caller.workspaceId! }))?.meters[0]?.balance ?? 0

/** Ask the provider to refund part of an order, as its dashboard would. */
async function refund(orderId: string, amount: number): Promise<void> {
  await fake.handle(new Request(`${FAKE}/v1/refunds`, {
    method: 'POST',
    headers: { 'authorization': 'Bearer polar_oat_fake', 'content-type': 'application/json' },
    body: JSON.stringify({ order_id: orderId, reason: 'customer_request', amount }),
  }))
  await settle()
}

describe('the hold', () => {
  test('starts on the friend\'s first real purchase: a gift they claim (free) or buy (a gift\'s order) starts nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    // The friend paid for a pack before following the link, the same day: no referral yet, nothing to hold.
    const friend = await asUser(t, { email: 'delivered+friend@resend.dev' })
    await pay((await link(friend, 'credits500')).url)
    expect(await claim(friend, code)).toEqual({ claimed: true })
    // A gift from someone else, claimed at no cost.
    const giver = await asUser(t, { email: 'giver@example.com' })
    await pay((await link(giver, 'credits500')).url)
    await pay((await giver.action(fn<'action'>('billing:createGiftCheckout'), { pack: 'credits500', recipientEmail: 'delivered+friend@resend.dev', origin: SITE, successUrl: SITE }) as { url: string }).url)
    const [received] = await friend.query(fn<'query'>('billing:listGifts'), { direction: 'received' }) as Array<{ id: string }>
    expect(await friend.action(fn<'action'>('billing:claimGift'), { giftId: received!.id })).toEqual({ url: null })
    await settle()
    // A gift the friend buys for another: paid, but a gift's order.
    await pay((await friend.action(fn<'action'>('billing:createGiftCheckout'), { pack: 'credits500', recipientEmail: 'delivered+other@resend.dev', origin: SITE, successUrl: SITE }) as { url: string }).url)
    expect(await mine(ada)).toMatchObject({ claimed: 1, held: 0 })
    // Their own plan is the purchase that counts.
    await payPro(friend)
    expect(await mine(ada)).toMatchObject({ claimed: 0, held: 1 })
  })

  test('is never skipped by a checkout the client tags with the program\'s own keys: such a checkout is refused', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const friend = await friendOf(await codeOf(ada), 'grace@example.com')
    for (const metadata of [{ referralId: 'ref_1' }, { ReferralId: 'ref_1' }, { giftId: 'gift_1' }, { phase: 'reward' }]) {
      expect(await refusal(link(friend, 'pro', { metadata }))).toMatchObject({ code: 'invalid_input', data: { field: 'metadata' } })
    }
    expect(Object.values(fake.state.checkouts).filter(checkout => checkout.productId === product('pro'))).toEqual([])
    // Metadata of the app's own still goes through, and the payment holds the referral.
    const { url } = await link(friend, 'pro', { metadata: { campaign: 'spring' } })
    await pay(url)
    expect(orderOf(url).metadata).toMatchObject({ campaign: 'spring' })
    expect(await mine(ada)).toMatchObject({ claimed: 0, held: 1 })
  })

  test('is the same customer paying when the friend pays on a workspace the referrer belongs to: the referral is voided', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const friend = await friendOf(await codeOf(ada), 'grace@example.com')
    await t.mutation(components.backend.adapter.create, { input: { model: 'member', data: { organizationId: friend.workspaceId!, userId: ada.userId, role: 'member', createdAt: Date.now() } } } as never)
    await payPro(friend)
    expect(await mine(ada)).toMatchObject({ claimed: 0, held: 0, rewarded: 0 })
    expect((await consoleOf({ referrerId: ada.userId })).history).toEqual([expect.objectContaining({ state: 'voided', voidedFor: 'self_referral' })])
  })
})

describe('a refund', () => {
  test('of any part of the order during the hold voids the referral; one after the reward takes nothing back', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    const grace = await friendOf(code, 'grace@example.com')
    const graceOrder = await payPro(grace)
    // A dollar of the $9 the friend paid.
    await refund(graceOrder.id, 100)
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 0 })
    expect((await consoleOf({ referrerId: ada.userId })).history).toEqual([expect.objectContaining({ state: 'voided', voidedFor: 'refunded' })])

    const linus = await friendOf(code, 'linus@example.com')
    const linusOrder = await payPro(linus)
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await settle()
    expect(await mine(ada)).toMatchObject({ rewarded: 1 })
    await refund(linusOrder.id, 900)
    expect(await mine(ada)).toMatchObject({ rewarded: 1 })
    expect(await creditsOf(ada)).toBe(500)
  })
})

describe('the grant', () => {
  test('of a pack lands in the referrer\'s credits once, however often the sweep runs', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await payPro(await friendOf(await codeOf(ada), 'grace@example.com'))
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await settle()
    const [referral] = (await mine(ada)).referrals
    await sweep()
    await sweep('referrals', { referralId: referral!.id })
    await settle()
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 1 })
    expect(await creditsOf(ada)).toBe(500)
  })

  // The referral was voided as if the account were erased, and the reward lost.
  test('is paid to a referrer whose personal workspace others joined, and waits a day at a time for one who owns none', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await payPro(await friendOf(await codeOf(ada), 'grace@example.com'))
    const mate = await asUser(t, { email: 'mate@example.com', workspace: ada.workspaceId!, workspaceRole: 'member' })
    expect(mate.workspaceId).toBe(ada.workspaceId)
    const role = (value: string) => t.mutation(components.backend.adapter.updateMany, { input: { model: 'member', where: [{ field: 'userId', value: ada.userId }], update: { role: value } }, paginationOpts: { cursor: null, numItems: 10 } } as never)
    await role('member')
    vi.setSystemTime(Date.now() + 21 * DAY)
    await sweep()
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
    await role('owner')
    vi.setSystemTime(Date.now() + DAY + HOUR)
    await sweep()
    await settle()
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 1 })
    expect(await creditsOf(ada)).toBe(500)
  })

  test('is not paid to a referrer banned before the hold ends: the referral is voided, and its slot goes to the next one', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const bob = await asUser(t, { email: 'bob@example.com' })
    await payPro(await friendOf(await codeOf(ada), 'grace@example.com'))
    await payPro(await friendOf(await codeOf(bob), 'linus@example.com'))
    await t.mutation(components.backend.adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: ada.userId }], update: { banned: true } } } as never)
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await settle()
    // One reward a month: Ada's slot, taken and given back, is Bob's.
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 0 })
    expect(await mine(bob)).toMatchObject({ held: 0, rewarded: 1 })
    expect((await consoleOf({ referrerId: ada.userId })).history).toEqual([expect.objectContaining({ state: 'voided', voidedFor: 'account_erased' })])
    expect(await creditsOf(bob)).toBe(500)
    expect(await creditsOf(ada)).toBe(0)
  })

  test('is paid to a referrer whose ban ran out, and for an order paid under the app\'s former provider', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await payPro(await friendOf(await codeOf(ada), 'grace@example.com'))
    await t.mutation(components.backend.adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: ada.userId }], update: { banned: true, banExpires: Date.now() + DAY } } } as never)
    const former = await inBackend(async (ctx) => {
      const orders = await ctx.db.query('billingOrders').collect()
      for (const order of orders) await ctx.db.patch('billingOrders', order._id, { provider: 'stripe' })
      return orders.length
    })
    expect(former).toBe(1)
    vi.setSystemTime(Date.now() + 20 * DAY)
    await sweep()
    await settle()
    expect(await mine(ada)).toMatchObject({ held: 0, rewarded: 1 })
    expect(await creditsOf(ada)).toBe(500)
  })

  test('of free months waits for the end of a paid plan\'s period: the referral stays held, the referrer\'s renewal where it was', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await payPro(ada)
    const subscription = Object.values(fake.state.subscriptions).find(entry => fake.state.customers[entry.customerId]!.externalId === ada.workspaceId)!
    const renewal = subscription.currentPeriodEnd
    await payPro(await friendOf(await codeOf(ada, 'months'), 'grace@example.com', 'months'))
    vi.setSystemTime(Date.now() + 20 * DAY)
    const [referral] = (await mine(ada)).referrals
    await sweep('months', { referralId: referral!.id })
    await settle()
    expect(subscription.currentPeriodEnd).toBe(renewal)
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
    // Not taken up again before the period ends.
    await sweep('months')
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
  })

  test('of free months needs a plan of the catalog to hold and a free plan to return to', async () => {
    // This catalog offers neither: no plan with `gift`, no free plan.
    const ada = await asUser(t, { email: 'ada@example.com' })
    await payPro(await friendOf(await codeOf(ada, 'months'), 'grace@example.com', 'months'))
    vi.setSystemTime(Date.now() + 20 * DAY)
    const [referral] = (await mine(ada)).referrals
    expect(await refusal(sweep('months', { referralId: referral!.id }))).toMatchObject({ code: 'not_ready', data: { reason: 'no_catalog' } })
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
  })

  test('is made for one referral when the sweep is asked for it, and for no other', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const bob = await asUser(t, { email: 'bob@example.com' })
    await payPro(await friendOf(await codeOf(ada), 'grace@example.com'))
    await payPro(await friendOf(await codeOf(bob), 'linus@example.com'))
    vi.setSystemTime(Date.now() + 20 * DAY)
    const [bobs] = (await mine(bob)).referrals
    await sweep('referrals', { referralId: bobs!.id })
    await settle()
    expect(await mine(bob)).toMatchObject({ rewarded: 1 })
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
  })
})

describe('a program without a reward to give', () => {
  test('shows no offer the catalog can\'t back, records the claim, and holds the reward a day at a time until it can', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const view = await ada.mutation(fn<'mutation'>('unbacked:ensureReferralCode'), {}) as { code: string, program: ReferralProgram }
    expect(view.program).toEqual({ referred: null, referrer: null, holdDays: 20, caps: { perReferrer: null, perMonth: null } })
    expect(await t.query(fn<'query'>('unbacked:getReferralPreview'), { code: view.code })).toMatchObject({ program: { referred: null, referrer: null } })
    const friend = await friendOf(view.code, 'grace@example.com', 'unbacked')
    // The promotion's code is never put on the friend's checkout.
    const { url } = await link(friend, 'pro')
    await pay(url)
    expect(orderOf(url)).toMatchObject({ discountId: null, discountAmount: 0, subtotalAmount: 1200 })
    expect(await mine(ada)).toMatchObject({ held: 1 })
    vi.setSystemTime(Date.now() + 21 * DAY)
    await sweep('unbacked')
    expect(await mine(ada)).toMatchObject({ held: 1, rewarded: 0 })
    expect(await creditsOf(ada)).toBe(0)
    // Not taken up again within the day.
    vi.setSystemTime(Date.now() + 12 * HOUR)
    await sweep('unbacked')
    expect(await mine(ada)).toMatchObject({ held: 1 })
  })

  test('that only attributes sign-ups closes the referral at the end of the hold, rewarding nobody', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const view = await ada.mutation(fn<'mutation'>('attribution:ensureReferralCode'), {}) as { code: string, program: ReferralProgram }
    expect(view.program).toEqual({ referred: null, referrer: null, holdDays: 30, caps: { perReferrer: null, perMonth: null } })
    await payPro(await friendOf(view.code, 'grace@example.com', 'attribution'))
    vi.setSystemTime(Date.now() + 31 * DAY)
    await sweep('attribution')
    await settle()
    expect(await mine(ada)).toMatchObject({ claimed: 1, held: 0, rewarded: 0 })
    expect(await creditsOf(ada)).toBe(0)
  })

  test('beside an app\'s own entity resolver refuses a referrer\'s reward at setup, which would have no entity of theirs to go to, and still attributes sign-ups', async () => {
    for (const referrer of [{ pack: 'credits500' }, { months: 1 }]) {
      expect(() => setupReferrals(components as never, { billing: ownResolver, rewards: { referrer } })).toThrow(/referrals\.rewards\.referrer .*`billing\.resolveEntity`/)
    }
    const ada = await asUser(t, { email: 'ada@example.com' })
    const friend = await friendOf(await codeOf(ada, 'resolved'), 'grace@example.com', 'resolved')
    await payPro(friend)
    expect(await mine(ada)).toMatchObject({ held: 1 })
    vi.mocked(console.error).mockClear()
    vi.setSystemTime(Date.now() + 31 * DAY)
    await sweep('resolved')
    // Closed at the end of the hold, rewarding nobody: no sweep step fails on it, hour after hour.
    expect(await mine(ada)).toMatchObject({ claimed: 1, held: 0, rewarded: 0 })
    expect(await creditsOf(ada)).toBe(0)
    expect(vi.mocked(console.error).mock.calls.flat().map(String).join('\n')).not.toContain('referrals.sweep_task_failed')
  })
})

describe('the console and a share page\'s badge', () => {
  test('an administrator reads one referrer\'s referrals, with the program they were made under', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const bob = await asUser(t, { email: 'bob@example.com' })
    await friendOf(await codeOf(ada), 'grace@example.com')
    await friendOf(await codeOf(bob), 'linus@example.com')
    const view = await consoleOf({ referrerId: bob.userId })
    expect(view.history.map(row => row.referrerId)).toEqual([bob.userId])
    expect(view.program).toEqual({
      referred: { kind: 'discount', name: 'A friend\'s welcome', percentOff: 25 },
      referrer: { kind: 'pack', name: '500 credits' },
      holdDays: 19,
      caps: { perReferrer: null, perMonth: 1 },
    })
    // Without a referrer, the program's totals and its top referrers, and no one's history.
    const whole = await consoleOf()
    expect(whole.history).toEqual([])
    expect(whole.totals).toMatchObject({ claimed: 2, held: 0 })
    expect(whole.top.map(row => row.referrerId).sort()).toEqual([ada.userId, bob.userId].sort())
  })

  test('an administrator voids a flagged referral in person; anyone else reads no console and resolves nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const code = await codeOf(ada)
    // A claim on a code five others claimed within the hour is flagged.
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) await friendOf(code, `${name}@example.com`)
    const admin = await asUser(t, { email: 'root@example.com', role: 'admin', workspace: false })
    const [flagged] = (await admin.query(fn<'query'>('referrals:getAdminReferrals'), {}) as AdminReferrals).flagged
    expect(flagged).toMatchObject({ flags: ['burst'], state: 'claimed' })
    expect(await refusal(ada.query(fn<'query'>('referrals:getAdminReferrals'), {}))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    expect(await refusal(ada.mutation(fn<'mutation'>('referrals:resolveReferral'), { id: flagged!.id, resolution: 'void' }))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    expect(await admin.mutation(fn<'mutation'>('referrals:resolveReferral'), { id: flagged!.id, resolution: 'void' })).toEqual({ resolved: true })
    expect(await admin.mutation(fn<'mutation'>('referrals:resolveReferral'), { id: flagged!.id, resolution: 'release' })).toEqual({ resolved: false })
    const view = await admin.query(fn<'query'>('referrals:getAdminReferrals'), { referrerId: ada.userId }) as AdminReferrals
    expect(view.flagged).toEqual([])
    expect(view.history.find(row => row.id === flagged!.id)).toMatchObject({ state: 'voided', voidedFor: 'administrator' })
    expect(view.totals).toMatchObject({ claimed: 5, voided: 1, flagged: 0 })
  })

  test('the badge carries the person\'s code: made from a mutation, only read from a query, and none once sharing is off', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await t.query(fn<'query'>('referrals:badgeRead'), { userId: ada.userId })).toBeNull()
    const code = await t.mutation(fn<'mutation'>('referrals:badgeMade'), { userId: ada.userId })
    expect(code).toBe(await codeOf(ada))
    expect(await t.query(fn<'query'>('referrals:badgeRead'), { userId: ada.userId })).toBe(code)
    await ada.mutation(fn<'mutation'>('referrals:setReferralSharing'), { share: false })
    expect(await t.query(fn<'query'>('referrals:badgeRead'), { userId: ada.userId })).toBeNull()
    expect(await t.mutation(fn<'mutation'>('referrals:badgeMade'), { userId: ada.userId })).toBeNull()
  })
})
