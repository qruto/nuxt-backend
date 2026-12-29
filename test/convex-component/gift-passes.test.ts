/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { Catalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { AUTH_TIME_CLAIM } from '#hub/constants'
import { addMonths } from '../../src/convex/billing/passes'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import type { Billing, Subscription } from '#hub/billing-records'

// Gifts end to end on the fake provider, through the scaffold an app gets: a
// gift dated for later is paid at once and delivered on its date; the
// purchaser resends it, changes its recipient and date, and cancels it for a
// refund; and a plan pass: bought once as a one-time product, claimed by a
// workspace on the free plan, which then holds the plan with no card and no
// subscription at the provider, is told a week before it ends, and goes back
// to the free plan on its day.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
const FAKE = 'https://127.0.0.1:4751'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000

// The catalog the scaffold's billing.catalog.ts holds in this suite, hoisted for its mock.
const CATALOG: Catalog = vi.hoisted(() => ({
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } },
    pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 }, features: ['priority'], gift: { months: [1, 3, 12] } },
  },
  packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } },
  features: { priority: { description: 'Priority support' } },
}) satisfies Catalog)
vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

// What `billing sync` writes as the fake provider's entry (checked against the real sync below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro'), credits500: product('credits500') },
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        packs: ['credits500'],
        passes: { pro: { months: { 1: product('pro-gift-1'), 3: product('pro-gift-3'), 12: product('pro-gift-12') } } },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'gift-passes-suite-secret-0123456789abcdefghijklmn')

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
  // The clock too: a pass is followed through months, and the fake provider reads the same clock.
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
  ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

type Caller = Awaited<ReturnType<typeof asUser>>
type Sent = { id: string, status: string, item: string, plan?: string, months?: number, deliverAt?: number, deliveredAt?: number }
type Received = { id: string, status: string, plan?: string, months?: number }
type Current = Subscription | null

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
const sent = (caller: Caller) => caller.query(fn<'query'>('backend:listGifts'), { direction: 'sent' }) as Promise<Sent[] | null>
const received = (caller: Caller) => caller.query(fn<'query'>('backend:listGifts'), { direction: 'received' }) as Promise<Received[] | null>
const current = async (caller: Caller): Promise<Current> => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.subscription ?? null
const sweep = () => t.action(internalFn('backend:runGiftSweep'), { op: 'sweep' })
const startFree = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
const granted = (externalId: string) => t.query(components.backend.ledger.grantedTo, { externalId })
/** The catalog features the caller holds, its credit grants left out. */
const features = async (caller: Caller): Promise<string[]> => {
  const read = await caller.query(fn<'query'>('backend:getFeatures'), {}) as { benefits: Array<{ metadata: { key?: string } }> } | null
  return (read?.benefits ?? []).flatMap(benefit => benefit.metadata.key ?? []).filter(key => key in CATALOG.features!).sort()
}
const gift = (item: Record<string, unknown>) => ({ ...item, origin: SITE, successUrl: `${SITE}/gifts` })
/** The last order of a product at the provider. */
const lastOrderOf = (productId: string) => Object.values(fake.state.orders).filter(entry => entry.productId === productId).at(-1)!

/**
 * Run what the deployment scheduled for now, a few seconds' worth, and let
 * the provider's events land: the events' outbox, the deliveries. The credit
 * cycle schedules each month's next, so the queue never runs dry.
 */
async function settle(): Promise<void> {
  for (let step = 0; step < 5; step++) {
    vi.advanceTimersByTime(1000)
    await t.finishInProgressScheduledFunctions()
  }
  await fake.idle()
}

/** Pay a checkout on its page, then let its events land and run. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await settle()
}

/** The same account on a session signed in `ago` ms ago. */
const signedInAgo = (caller: Caller, ago: number) => t.withIdentity({ subject: caller.userId, issuer: 'https://convex.test', email: caller.email, emailVerified: true, activeOrganizationId: caller.workspaceId, sessionId: caller.sessionId, [AUTH_TIME_CLAIM]: Date.now() - ago })

/** A purchaser who has paid for something already, as a gift needs. */
async function purchaser() {
  const ada = await asUser(t, { email: 'ada@example.com' })
  const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits500', origin: SITE, successUrl: `${SITE}/billing` })
  await pay(url)
  return ada
}

/** Send a gift and pay for it. */
async function send(ada: Caller, item: Record<string, unknown>) {
  const { url } = await ada.action(fn<'action'>('backend:createGiftCheckout'), gift(item))
  await pay(url)
  const [sentGift] = (await sent(ada))!
  return sentGift!
}

/** A recipient whose workspace is on the free plan. */
async function onFree(email: string): Promise<Caller> {
  const recipient = await asUser(t, { email })
  expect(await startFree(recipient.workspaceId!)).toBe('started')
  await settle()
  return recipient
}

describe('the catalog\'s gift as a pass', () => {
  test('billing sync makes a one-time purchase product per length, at the months\' price, and no plan product beside the plan\'s own', async () => {
    const { products: catalog } = await import('../fixtures/registration/backend/billing.generated') as { products: { sandbox: { polar: unknown } } }
    expect(ids).toEqual(catalog.sandbox.polar)
    expect(Object.keys(ids.products).sort()).toEqual(['credits500', 'free', 'pro'])
    const product = (months: number) => Object.values(fake.state.products).find(entry => entry.id === ids.passes!.pro!.months[String(months)])!
    expect([1, 3, 12].map(months => product(months).recurringInterval)).toEqual([null, null, null])
    // The months at the monthly price; a year without a yearly price is twelve of them.
    expect([1, 3, 12].map(months => product(months).prices[0]!.priceAmount)).toEqual([1200, 3600, 14_400])
    // A purchase product grants nothing itself: the pass it buys holds the plan.
    expect([1, 3, 12].map(months => product(months).benefitIds)).toEqual([[], [], []])
  })
})

describe('a gift dated for later', () => {
  test('is paid at once and delivered on its date: out of the recipient\'s sight, then theirs, claimed once it is', async () => {
    const ada = await purchaser()
    const deliverAt = Date.now() + 3 * DAY
    const bought = await send(ada, { pack: 'credits500', recipientEmail: 'delivered+later@resend.dev', message: 'Happy birthday', deliverAt })
    expect(bought).toMatchObject({ status: 'scheduled', item: 'credits500', deliverAt })
    const recipient = await asUser(t, { email: 'delivered+later@resend.dev' })
    expect(await received(recipient)).toEqual([])
    expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id }))).toMatchObject({ code: 'not_ready', data: { reason: 'not_delivered' } })
    // The sweep does nothing before the date, and delivers it on it.
    await sweep()
    expect((await sent(ada))![0]).toMatchObject({ status: 'scheduled' })
    vi.setSystemTime(deliverAt + 1000)
    await sweep()
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered', deliveredAt: expect.any(Number) })
    expect((await received(recipient))!.map(entry => entry.status)).toEqual(['paid'])
    expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id })).toEqual({ url: null })
    await settle()
    expect((await sent(ada))![0]).toMatchObject({ status: 'claimed' })
    expect(await granted(`gift:${bought.id}`)).toBe(recipient.workspaceId)
  })

  test('is refused past a year ahead, and a date nearly now is no date', async () => {
    const ada = await purchaser()
    expect(await refusal(ada.action(fn<'action'>('backend:createGiftCheckout'), gift({ pack: 'credits500', recipientEmail: 'delivered+far@resend.dev', deliverAt: Date.now() + 400 * DAY }))))
      .toMatchObject({ code: 'invalid_input', data: { field: 'deliverAt' } })
    const now = await send(ada, { pack: 'credits500', recipientEmail: 'delivered+now@resend.dev', deliverAt: Date.now() + 1000 })
    expect(now.status).toBe('delivered')
  })

  test('moves with the purchaser: a new date, a mistyped address changed, the notice resent no more than once an hour', async () => {
    const ada = await purchaser()
    const bought = await send(ada, { pack: 'credits500', recipientEmail: 'delivered+typo@resend.dev', deliverAt: Date.now() + 5 * DAY })
    const later = Date.now() + 9 * DAY
    await ada.action(fn<'action'>('backend:rescheduleGift'), { giftId: bought.id, deliverAt: later })
    await ada.action(fn<'action'>('backend:changeGiftRecipient'), { giftId: bought.id, recipientEmail: 'delivered+right@resend.dev' })
    expect((await sent(ada))![0]).toMatchObject({ status: 'scheduled', deliverAt: later, recipientEmail: 'delivered+right@resend.dev' })
    // Not delivered yet: nothing to resend.
    expect(await refusal(ada.action(fn<'action'>('backend:resendGift'), { giftId: bought.id }))).toMatchObject({ code: 'not_ready', data: { reason: 'not_delivered' } })
    // A date now delivers it at once.
    await ada.action(fn<'action'>('backend:rescheduleGift'), { giftId: bought.id, deliverAt: Date.now() })
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered' })
    expect(await refusal(ada.action(fn<'action'>('backend:resendGift'), { giftId: bought.id }))).toMatchObject({ code: 'rate_limited', data: { limit: 'giftNotice' } })
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
    await ada.action(fn<'action'>('backend:resendGift'), { giftId: bought.id })
    // The old address no longer claims it; the new one does.
    const old = await asUser(t, { email: 'delivered+typo@resend.dev' })
    expect(await refusal(old.action(fn<'action'>('backend:claimGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'not_recipient' } })
    const right = await asUser(t, { email: 'delivered+right@resend.dev' })
    expect(await right.action(fn<'action'>('backend:claimGift'), { giftId: bought.id })).toEqual({ url: null })
    // A claimed gift can be neither changed nor cancelled.
    expect(await refusal(signedInAgo(ada, 0).action(fn<'action'>('backend:cancelGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_claimed' } })
  })

  test('is cancelled for a full refund behind a recent sign-in, and its recipient is refused', async () => {
    const ada = await purchaser()
    const bought = await send(ada, { pack: 'credits500', recipientEmail: 'delivered+cancel@resend.dev' })
    // The same account on a session signed in two hours ago.
    const stale = signedInAgo(ada, 2 * 60 * 60 * 1000)
    expect(await refusal(stale.action(fn<'action'>('backend:cancelGift'), { giftId: bought.id }))).toMatchObject({ code: 'reauthentication_required' })
    await signedInAgo(ada, 0).action(fn<'action'>('backend:cancelGift'), { giftId: bought.id })
    await settle()
    expect((await sent(ada))![0]).toMatchObject({ status: 'refunded' })
    // The gift's order, the pack's own product bought after Ada's first.
    const order = lastOrderOf(ids.products.credits500!)
    expect(Object.values(fake.state.refunds).some(entry => entry.orderId === order.id && entry.amount === 2000)).toBe(true)
    const recipient = await asUser(t, { email: 'delivered+cancel@resend.dev' })
    expect(await received(recipient)).toEqual([])
    expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
  })

  test('is the recipient\'s once a claim started, and no claim starts while the purchaser cancels it', async () => {
    const ada = await purchaser()
    const bought = await send(ada, { pack: 'credits500', recipientEmail: 'delivered+race@resend.dev' })
    const recipient = await asUser(t, { email: 'delivered+race@resend.dev' })
    // The purchaser's cancellation holds the gift: the recipient's claim grants nothing meanwhile.
    const until = Date.now() + 60_000
    expect(await t.mutation(components.backend.gifts.beginCancel, { giftId: bought.id, until })).toBe(true)
    expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
    expect(await granted(`gift:${bought.id}`)).toBeNull()
    await t.mutation(components.backend.gifts.refuseCancel, { giftId: bought.id, until })
    // A claim the recipient started makes the gift theirs: it can be neither cancelled nor re-addressed.
    await t.mutation(components.backend.gifts.startClaim, { giftId: bought.id, userId: recipient.userId, entityId: recipient.workspaceId!, email: 'delivered+race@resend.dev', provider: 'polar' })
    expect(await refusal(signedInAgo(ada, 0).action(fn<'action'>('backend:cancelGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_claimed' } })
    expect(await refusal(ada.action(fn<'action'>('backend:changeGiftRecipient'), { giftId: bought.id, recipientEmail: 'delivered+other@resend.dev' }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_claimed' } })
    expect(Object.values(fake.state.refunds)).toEqual([])
  })

  test('is limited to five a day for one address', async () => {
    const ada = await purchaser()
    for (let n = 0; n < 5; n++) await send(ada, { pack: 'credits500', recipientEmail: 'delivered+flood@resend.dev' })
    expect(await refusal(ada.action(fn<'action'>('backend:createGiftCheckout'), gift({ pack: 'credits500', recipientEmail: 'delivered+flood@resend.dev' }))))
      .toMatchObject({ code: 'forbidden', data: { reason: 'gift_refused' } })
  })
})

describe('a plan pass', { timeout: 30_000 }, () => {
  async function passFor(ada: Caller, email: string, months = 3) {
    return await send(ada, { plan: 'pro', months, recipientEmail: email })
  }

  test('is refused for a length the plan does not offer, a plan that is not giftable, and months on a pack', async () => {
    const ada = await purchaser()
    const attempt = (item: Record<string, unknown>) => refusal(ada.action(fn<'action'>('backend:createGiftCheckout'), gift({ recipientEmail: 'delivered+x@resend.dev', ...item })))
    expect(await attempt({ plan: 'pro', months: 2 })).toMatchObject({ code: 'invalid_input', data: { field: 'months' } })
    expect(await attempt({ plan: 'free', months: 1 })).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
    expect(await attempt({ plan: 'pro' })).toMatchObject({ code: 'invalid_input', data: { field: 'months' } })
    expect(await attempt({ pack: 'credits500', months: 3 })).toMatchObject({ code: 'invalid_input', data: { field: 'months' } })
  })

  test('is bought once, claimed by a workspace on the free plan, and holds the plan until its end, with no card', async () => {
    const ada = await purchaser()
    const bought = await passFor(ada, 'delivered+pass@resend.dev')
    expect(bought).toMatchObject({ status: 'delivered', item: 'pro', plan: 'pro', months: 3 })
    // Bought as its length's one-time product, at three months' price.
    expect(lastOrderOf(ids.passes!.pro!.months['3']!)).toMatchObject({ status: 'paid', subtotalAmount: 3600 })
    const recipient = await onFree('delivered+pass@resend.dev')
    expect(await features(recipient)).toEqual([])
    expect((await received(recipient))![0]).toMatchObject({ plan: 'pro', months: 3, status: 'paid' })
    const claimedAt = Date.now()
    expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id, workspaceId: recipient.workspaceId })).toEqual({ url: null })
    await settle()
    const row = await current(recipient)
    // The plan's product, held by the pass: no subscription at the provider, no card.
    expect(row).toMatchObject({ id: `pass:${bought.id}`, plan: 'pro', status: 'active', pass: { plan: 'pro', months: 3 } })
    expect(row?.free).toBeUndefined()
    expect(Math.abs(row!.pass!.endsAt - addMonths(claimedAt, 3))).toBeLessThan(5000)
    expect(await features(recipient)).toEqual(['priority'])
    expect(Object.values(fake.state.subscriptions)).toEqual([])
    expect((await sent(ada))![0]).toMatchObject({ status: 'claimed' })
  })

  test('is held by the claim on its way: a second claim or a cancellation is refused, and nothing is claimed', async () => {
    const ada = await purchaser()
    const bought = await passFor(ada, 'delivered+held@resend.dev')
    const recipient = await onFree('delivered+held@resend.dev')
    // A claim into another workspace holds the gift right now.
    const elsewhere = { giftId: bought.id, userId: recipient.userId, entityId: 'org-elsewhere', until: Date.now() + 60_000 }
    expect(await t.mutation(components.backend.gifts.reservePass, { ...elsewhere, email: 'delivered+held@resend.dev', provider: 'polar' })).toBe('reserved')
    expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_claimed' } })
    expect(await refusal(signedInAgo(ada, 0).action(fn<'action'>('backend:cancelGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_claimed' } })
    expect(await current(recipient)).toBeNull()
    expect(Object.values(fake.state.refunds)).toEqual([])
    // That claim did not finish and let go: this one goes through.
    await t.mutation(components.backend.gifts.releasePass, elsewhere)
    await recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id })
    expect(await current(recipient)).toMatchObject({ id: `pass:${bought.id}`, plan: 'pro' })
  })

  test('is cancelled for a refund of its purchase before it is claimed, and its recipient is refused', async () => {
    const ada = await purchaser()
    const bought = await passFor(ada, 'delivered+refund@resend.dev', 1)
    await signedInAgo(ada, 0).action(fn<'action'>('backend:cancelGift'), { giftId: bought.id })
    await settle()
    expect((await sent(ada))![0]).toMatchObject({ status: 'refunded' })
    const order = lastOrderOf(ids.passes!.pro!.months['1']!)
    expect(Object.values(fake.state.refunds).some(entry => entry.orderId === order.id && entry.amount === 1200)).toBe(true)
    const recipient = await onFree('delivered+refund@resend.dev')
    expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
    expect(await current(recipient)).toBeNull()
  })

  test('is followed to its end: told a week before, back on the free plan on its day', async () => {
    const ada = await purchaser()
    const bought = await passFor(ada, 'delivered+end@resend.dev', 1)
    const recipient = await onFree('delivered+end@resend.dev')
    await recipient.action(fn<'action'>('backend:claimGift'), { giftId: bought.id })
    await settle()
    const endsAt = (await current(recipient))!.pass!.endsAt
    // A week before the end, its billing managers are told once.
    vi.setSystemTime(endsAt - 6 * DAY)
    await sweep()
    const [pass] = await t.query(components.backend.gifts.listByPurchaser, { purchaserUserId: ada.userId })
    expect(pass).toMatchObject({ plan: 'pro', passNoticedAt: expect.any(Number) })
    expect(pass).not.toHaveProperty('passEndedAt')
    // Its day: the sweep ends it, and the workspace is back on the free plan.
    vi.setSystemTime(endsAt + 1000)
    await sweep()
    await settle()
    expect(await current(recipient)).toBeNull()
    expect(await features(recipient)).toEqual([])
    expect((await t.query(components.backend.gifts.listByPurchaser, { purchaserUserId: ada.userId }))[0]).toMatchObject({ passEndedAt: expect.any(Number) })
  })
})

describe('a gift bought on a deployment the provider sends no webhooks to', () => {
  /** Turn every endpoint off or on: off, the provider delivers nothing, as to a local deployment. */
  const webhooks = (enabled: boolean) => {
    for (const endpoint of Object.values(fake.state.endpoints)) endpoint.enabled = enabled
  }
  /** Buy a gift and pay for it; answers the id its return carries back (the gift's), and the provider's checkout. */
  async function buy(ada: Caller, item: Record<string, unknown>): Promise<{ returnId: string, checkoutId: string }> {
    const { url } = await ada.action(fn<'action'>('backend:createGiftCheckout'), gift(item))
    const paid = await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
    await settle()
    const back = new URL(paid.headers.get('location')!)
    expect(`${back.origin}${back.pathname}`).toBe(`${SITE}/gifts`)
    return { returnId: back.searchParams.get('checkout_return')!, checkoutId: new URL(url).pathname.split('/').at(-1)! }
  }
  /** The purchaser's return from checkout, as the client's checkout-return plugin makes it. */
  const comeBack = async (caller: Caller, { returnId }: { returnId: string }) => {
    await caller.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: returnId })
    await settle()
  }
  const orderOf = (checkoutId: string) => Object.values(fake.state.orders).find(order => order.checkoutId === checkoutId)!
  const fire = async (type: string, id: string) => {
    await fake.handle(new Request(`${FAKE}/_fake/fire`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ type, id }) }))
    await settle()
  }

  test('is settled by the purchaser\'s return from its checkout: paid, delivered, and theirs to receive', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+offline@resend.dev' })
    const recipient = await asUser(t, { email: 'delivered+offline@resend.dev' })
    expect(await received(recipient)).toEqual([])

    await comeBack(ada, bought)
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered', item: 'credits500' })
    expect((await received(recipient))![0]).toMatchObject({ status: 'paid' })
  })

  test('settles a plan pass by the return too, for its recipient to claim', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { plan: 'pro', months: 1, recipientEmail: 'delivered+offpass@resend.dev' })

    await comeBack(ada, bought)
    const [pass] = (await sent(ada))!
    expect(pass).toMatchObject({ status: 'delivered', plan: 'pro', months: 1 })
    const recipient = await onFree('delivered+offpass@resend.dev')
    expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId: pass!.id })).toEqual({ url: null })
    expect(await current(recipient)).toMatchObject({ pass: { plan: 'pro', months: 1 } })
  })

  test('settles once, whichever of the return and the webhook comes first', async () => {
    const ada = await purchaser()
    webhooks(false)
    const first = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+twice@resend.dev' })
    await comeBack(ada, first)
    const [settled] = (await sent(ada))!
    // The webhook lands after the return settled it: nothing more.
    webhooks(true)
    await fire('order.paid', orderOf(first.checkoutId).id)
    expect((await sent(ada))![0]).toEqual(settled)

    // The webhook settles it first, and the return after it does nothing more.
    const second = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+webhook@resend.dev' })
    const delivered = (await sent(ada))!.find(entry => entry.status === 'delivered' && entry.id !== settled!.id)!
    await comeBack(ada, second)
    expect((await sent(ada))!.find(entry => entry.id === delivered.id)).toEqual(delivered)
    const recipient = await asUser(t, { email: 'delivered+webhook@resend.dev' })
    expect(await received(recipient)).toHaveLength(1)
  })

  test('leaves an order whose payment is still processing to its webhook, and settles it once it is paid', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+processing@resend.dev' })
    orderOf(bought.checkoutId).status = 'pending'
    const warned = vi.mocked(console.warn).mock.calls.length
    await comeBack(ada, bought)
    expect(await sent(ada)).toEqual([])
    // Not read as a paid order that named the wrong gift either: nothing is said of it.
    expect(vi.mocked(console.warn).mock.calls.slice(warned).map(call => String(call[0]))).not.toContainEqual(expect.stringContaining('gift_unverified'))

    // Paid a moment later, its webhook settles it.
    vi.setSystemTime(Date.now() + 60_000)
    Object.assign(orderOf(bought.checkoutId), { status: 'paid', modifiedAt: Date.now() })
    webhooks(true)
    await fire('order.paid', orderOf(bought.checkoutId).id)
    // Its effects run at the outbox's next wake, seconds on.
    await settle()
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered' })
  })

  test('settles an order whose payment was still processing at the next return, with no webhook at all', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+later@resend.dev' })
    orderOf(bought.checkoutId).status = 'pending'
    await comeBack(ada, bought)
    expect(await sent(ada)).toEqual([])
    // Paid a moment later; the buyer comes back again, and the checkout is still open to read.
    vi.setSystemTime(Date.now() + 60_000)
    Object.assign(orderOf(bought.checkoutId), { status: 'paid', modifiedAt: Date.now() })
    await comeBack(ada, bought)
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered' })
  })

  test('logs why a completed checkout\'s order could not be read as paid', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+why@resend.dev' })
    orderOf(bought.checkoutId).status = 'pending'
    const warned = vi.mocked(console.warn).mock.calls.length
    await comeBack(ada, bought)
    expect(vi.mocked(console.warn).mock.calls.slice(warned).map(call => String(call[0]))).toContainEqual(expect.stringContaining('billing.return_unread'))
  })

  test('settles by its purchaser\'s return with a team workspace active: the checkout is found by its key, not the workspace', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+team@resend.dev' })
    const team = await seedWorkspace(t, { name: 'Studio team' })
    await t.mutation((components.backend as unknown as { adapter: { create: FunctionReference<'mutation', 'internal'> } }).adapter.create, { input: { model: 'member', data: { organizationId: team, userId: ada.userId, role: 'owner', createdAt: Date.now() } } } as never)
    const inTeam = t.withIdentity({ subject: ada.userId, issuer: 'https://convex.test', email: ada.email, emailVerified: true, activeOrganizationId: team, sessionId: ada.sessionId, [AUTH_TIME_CLAIM]: Date.now() })
    await inTeam.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: bought.returnId })
    await settle()
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered' })
  })

  test('opened and left is expired on its own past its lifetime, with no webhook and no return', async () => {
    const ada = await purchaser()
    webhooks(false)
    const { url } = await ada.action(fn<'action'>('backend:createGiftCheckout'), gift({ pack: 'credits500', recipientEmail: 'delivered+left@resend.dev' }))
    const checkoutId = new URL(url).pathname.split('/').at(-1)!
    // The key it is recorded under: the gift's, which its metadata names.
    const key = `gift:${(fake.state.checkouts[checkoutId]!.metadata as Record<string, string>).giftId}`
    expect(await t.query(components.backend.records.checkoutOf, { key })).toMatchObject({ status: 'open' })
    // The outbox runner the checkout scheduled wakes past its expiry, and asks the provider.
    vi.advanceTimersByTime(fake.state.checkouts[checkoutId]!.expiresAt + 20 * 60_000 - Date.now())
    await settle()
    expect(await t.query(components.backend.records.checkoutOf, { key })).toMatchObject({ status: 'expired' })
  })

  test('paid but still processing is never handed out again, and past its lifetime is asked about hourly, not at every run', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    webhooks(false)
    const open = () => ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits500', origin: SITE, successUrl: `${SITE}/billing` }) as Promise<{ url: string }>
    const { url } = await open()
    const checkoutId = new URL(url).pathname.split('/').at(-1)!
    const paid = await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
    const key = new URL(paid.headers.get('location')!, FAKE).searchParams.get('checkout_return')!
    await settle()
    orderOf(checkoutId).status = 'pending'
    // A second click while the payment clears: refused, never the paid page again.
    const refused = await open().then(() => null, (error: unknown) => getBackendError(error))
    expect(refused).toMatchObject({ code: 'not_ready' })
    expect(JSON.stringify(refused)).toContain('not_paid')

    // Past its lifetime, the outbox's sweep asks once, then leaves it an hour.
    const asked: string[] = []
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const target = String(input instanceof Request ? input.url : input)
      if (target.includes(`/checkouts/${checkoutId}`)) asked.push(target)
      return inner(input, init)
    })
    vi.setSystemTime(fake.state.checkouts[checkoutId]!.expiresAt + 60 * 60_000)
    await t.action(internalFn('backend:runBillingEffects'), {})
    expect(asked).toHaveLength(1)
    await t.action(internalFn('backend:runBillingEffects'), {})
    expect(asked).toHaveLength(1)

    // A bank debit may take two weeks: the checkout stays held, and is then let go with no word of an abandonment.
    const lapsed = Date.now()
    const held = async (days: number) => {
      while (Date.now() < lapsed + days * 24 * 60 * 60_000) {
        vi.setSystemTime(Date.now() + 24 * 60 * 60_000)
        await t.action(internalFn('backend:runBillingEffects'), {})
      }
      return (await t.query(components.backend.records.checkoutOf, { key }))?.status
    }
    expect(await held(5)).toBe('open')
    expect(await held(15)).toBe('expired')
  })

  test('settles only the caller\'s own gift', async () => {
    const ada = await purchaser()
    webhooks(false)
    const bought = await buy(ada, { pack: 'credits500', recipientEmail: 'delivered+mine@resend.dev' })
    const other = await asUser(t, { email: 'grace@example.com' })
    await other.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: bought.returnId })
    await settle()
    expect(await sent(ada)).toEqual([])
    await comeBack(ada, bought)
    expect((await sent(ada))![0]).toMatchObject({ status: 'delivered' })
  })
})
