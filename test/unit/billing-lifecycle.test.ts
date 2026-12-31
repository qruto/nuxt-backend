import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupBilling } from '#hub/billing'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'
import type { Catalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'
import { isIpAddress } from '../../src/convex/core/ip'
import { type BillingLifecycleOps, refuseInvalidLifecycle, remindsItself } from '../../src/convex/billing/lifecycle'
import { withdrawalEnds } from '../../src/convex/billing/withdrawal'
import { trialAddress } from '../../src/convex/billing/welcome'

// The subscription lifecycle against a mocked component and a fake of
// Polar's API: the save offers of the cancel flow, the withdrawal button,
// the checkout's consent proof and IP, the steps the billing pipeline runs
// for a paid order, an expired checkout and a renewal (called on the
// lifecycle the setup made), the soft opt-in, and the admin's Billing tab.

/** The lifecycle the last `setupBilling` call made: what the billing pipeline's effects call. */
const made = vi.hoisted(() => ({ lifecycle: undefined as BillingLifecycleOps | undefined }))
vi.mock('../../src/convex/billing/lifecycle', async (original) => {
  const source = await original<typeof import('../../src/convex/billing/lifecycle')>()
  return { ...source, createLifecycle: (...args: Parameters<typeof source.createLifecycle>) => made.lifecycle = source.createLifecycle(...args) }
})

const ref = (name: string) => `ref:${name}`
const components = {
  backend: {
    adapter: { findOne: ref('findOne'), findMany: ref('findMany') },
    // The modules every backend component has, which billing reads unguarded.
    account: { isDeleting: ref('account.isDeleting') },
    audit: { record: ref('audit.record') },
    flags: { get: ref('flags.get') },
    quotas: { usage: ref('quotas.usage'), claim: ref('quotas.claim'), release: ref('quotas.release') },
    referrals: { offerFor: ref('referrals.offerFor'), orderPaid: ref('referrals.orderPaid'), orderRefunded: ref('referrals.orderRefunded') },
    billing: Object.fromEntries(['getByUser', 'upsert', 'userByCustomer', 'entityProfile', 'claimTrial', 'markTrialUsed', 'reserveDiscountCode', 'releaseDiscountCode', 'recordSubscriptionChange', 'subscriptionChanges'].map(name => [name, ref(name)])),
    gifts: Object.fromEntries(['create', 'activePass', 'get', 'trialPassTaken', 'startTrialPass', 'registerSweep'].map(name => [name, ref(`gifts.${name}`)])),
    subscriptions: Object.fromEntries(['recordOffer', 'lastOffer', 'takeOffer', 'releaseOffer', 'recordConsent', 'confirmConsent', 'purchasedAt', 'isMarked', 'markOnce', 'recordWithdrawal', 'refundLeft', 'settleWithdrawal', 'withdrawalOf', 'withdrawablePacks', 'withdrawPack', 'lifecycleConsole'].map(name => [name, ref(`lifecycle.${name}`)])),
    records: Object.fromEntries(['subscriptionsOf', 'customerOf', 'openCheckout', 'openCheckoutOf', 'recordCheckout', 'dropCheckout'].map(name => [name, ref(`records.${name}`)])),
    ledger: { setPlanState: ref('ledger.setPlanState') },
    packs: { owned: ref('packs.owned') },
    consents: { latest: ref('consents.latest') },
    cancellations: { latest: ref('cancellations.latest') },
  },
} as never

const DAY = 24 * 60 * 60 * 1000
const signedIn = { subject: 'u1', email: 'u1@example.com', emailVerified: true, sessionId: 'session-1' }

const sent: Array<{ name: string, data: Record<string, unknown> }> = []
const email = {
  sendTemplate: vi.fn(async (_ctx: unknown, name: string, data: Record<string, unknown>) => {
    sent.push({ name, data })
    return null
  }),
}

/** Pro and Starter by the month, in euros, and a pack. */
const catalog: Catalog = {
  currency: 'eur',
  meters: { credits: {} },
  plans: { pro: { name: 'Pro', prices: { month: 2900 } }, starter: { name: 'Starter', prices: { month: 900 } } },
  packs: { pack: { name: 'Pack', price: 500, credits: { meter: 'credits', units: 100 } } },
}

function make(lifecycle: SetupBillingConfig['lifecycle'], extra: Partial<SetupBillingConfig> = {}) {
  return setupBilling(components, {
    email,
    accessToken: 'oat_test',
    billTo: 'user',
    trustedOrigins: ['https://app'],
    lifecycle,
    catalog,
    products: {
      sandbox: { polar: {
        products: { pro: 'prod_pro', starter: 'prod_starter', pack: 'prod_pack' },
        meters: {},
        discounts: {
          stay30: { id: 'disc_stay', name: 'Stay with us', percentOff: 30, duration: 'repeating', months: 3, productIds: ['prod_pro'] },
          public10: { id: 'disc_public', name: 'Ten off', code: 'TEN', percentOff: 10, duration: 'once', productIds: ['prod_pro'] },
        },
      } },
    },
    ...extra,
  } as SetupBillingConfig)
}

const periodEnd = Date.UTC(2027, 1, 1)

/** A subscription as the records hold it: Pro by the month, bought 90 days ago. */
const pro = {
  provider: 'polar',
  subscriptionId: 'sub_1',
  entityId: 'u1',
  productId: 'prod_pro',
  status: 'active',
  cancelAtPeriodEnd: false,
  createdAt: Date.now() - 90 * DAY,
  currentPeriodStart: Date.now() - 10 * DAY,
  currentPeriodEnd: periodEnd,
  trialEnd: null,
  endedAt: null,
  amount: 2900,
  currency: 'usd',
  pendingChange: null,
  resumesAt: null,
  providerUpdatedAt: Date.now() - DAY,
}

/** The entity's subscriptions the records hold. */
let held: Array<Record<string, unknown>> = []
const withSubscriptions = (rows: Array<Record<string, unknown>>) => {
  held = rows
}

/** A context whose component answers come from `answers` by reference name. */
function makeCtx(answers: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown]> = []
  const answer = (name: unknown, args: unknown) => {
    calls.push([String(name), args])
    const key = String(name).replace(/^ref:/, '')
    if (key === 'findOne' && (args as { model?: string }).model === 'session') return { userId: 'u1' }
    if (key in answers) return typeof answers[key] === 'function' ? (answers[key] as (args: unknown) => unknown)(args) : answers[key]
    if (key === 'findOne') return (args as { model?: string }).model === 'user' ? { role: 'user', banned: false, email: 'u1@example.com' } : null
    if (key === 'subscriptionChanges') return []
    if (key === 'records.subscriptionsOf') return held
    if (key === 'lifecycle.withdrawablePacks' || key === 'packs.owned') return []
    if (key === 'records.customerOf') return 'cus_1'
    if (key === 'records.openCheckout') return { kind: 'open' }
    return null
  }
  return {
    calls,
    runQuery: vi.fn(async (name: unknown, args: unknown) => answer(name, args)),
    runMutation: vi.fn(async (name: unknown, args: unknown) => answer(name, args)),
    auth: { getUserIdentity: vi.fn(async () => signedIn) },
  }
}

const invoke = (fn: unknown) => (ctx: unknown, args: unknown) => (fn as (ctx: unknown, args: unknown) => Promise<unknown>)(ctx, args)

/** One request to the fake Polar API. */
interface ApiCall { method: string, path: string, body: Record<string, unknown> }
const api = { calls: [] as ApiCall[], refuse: false }
const iso = (at: unknown) => typeof at === 'number' ? new Date(at).toISOString() : at ?? null

/** A held subscription as Polar answers it, with a PATCH's change applied. */
function polarSubscription(id: string, body: Record<string, unknown>) {
  const row = held.find(subscription => subscription.subscriptionId === id) ?? pro
  return {
    id,
    customer_id: 'cus_1',
    customer: { external_id: row.entityId },
    product_id: body.product_id ?? row.productId,
    status: body.revoke ? 'canceled' : row.status,
    cancel_at_period_end: body.cancel_at_period_end ?? row.cancelAtPeriodEnd,
    current_period_start: iso(row.currentPeriodStart),
    current_period_end: iso(row.currentPeriodEnd),
    ended_at: body.revoke ? new Date().toISOString() : null,
    amount: row.amount,
    currency: row.currency,
    modified_at: new Date().toISOString(),
  }
}

/** Polar's API as far as the lifecycle and the checkout ask it, every request kept in `api.calls`. */
async function polarApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input))
  const path = url.pathname.replace(/^\/v1\//, '').replace(/\/$/, '')
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
  const method = init?.method ?? 'GET'
  api.calls.push({ method, path, body })
  if (api.refuse) return new Response(JSON.stringify({ detail: 'nope' }), { status: 500 })
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
  const [, subscriptionId] = /^subscriptions\/(.+)$/.exec(path) ?? []
  if (subscriptionId && method === 'PATCH') return json(polarSubscription(subscriptionId, body))
  if (path === 'checkouts' && method === 'POST') return json({ id: 'co_1', url: 'https://checkout/1', client_secret: 'cs_1', expires_at: new Date(Date.now() + DAY).toISOString() })
  return new Response('{}', { status: 404 })
}

/** The subscription PATCHes the API took, each its id and body. */
const patched = () => api.calls.filter(call => call.method === 'PATCH' && call.path.startsWith('subscriptions/')).map(call => [call.path.slice('subscriptions/'.length), call.body])
/** The checkouts the API was asked to open. */
const opened = () => api.calls.filter(call => call.method === 'POST' && call.path === 'checkouts').map(call => call.body)

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sent.length = 0
  held = []
  api.calls = []
  api.refuse = false
  vi.stubGlobal('fetch', vi.fn(polarApi))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('the cancel flow\'s save offers', () => {
  const offers = { saveOffers: { too_expensive: { discount: 'stay30' }, unused: { pause: { months: 2 as const } }, missing_features: { downgrade: 'starter' } } }

  it('answers the offer for the reason instead of cancelling, and asks the provider nothing', async () => {
    const billing = make(offers)
    withSubscriptions([pro])
    const ctx = makeCtx({ 'lifecycle.recordOffer': 'offer_1' })

    const outcome = await invoke(billing.api.cancelSubscription)(ctx, { reason: 'too_expensive' })

    expect(outcome).toEqual({ offer: { id: 'offer_1', reason: 'too_expensive', kind: 'discount', discount: 'stay30', name: 'Stay with us', percentOff: 30, duration: 'repeating', months: 3 } })
    expect(api.calls).toEqual([])
    expect(ctx.calls).toContainEqual(['ref:lifecycle.recordOffer', { entityId: 'u1', subscriptionId: 'sub_1', reason: 'too_expensive', offer: { kind: 'discount', discount: 'stay30' }, since: expect.any(Number) }])
  })

  it('makes a pause end with the period and a downgrade apply at its end', async () => {
    const billing = make(offers)
    withSubscriptions([pro])
    const pause = await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'o' }), { reason: 'unused' }) as { offer: { kind: string, resumesAt: number } }
    expect(pause.offer).toMatchObject({ kind: 'pause', months: 2, plan: 'pro', resumesAt: Date.UTC(2027, 3, 1) })
    const downgrade = await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'o' }), { reason: 'missing_features' })
    expect(downgrade).toMatchObject({ offer: { kind: 'downgrade', plan: 'starter', appliesAt: periodEnd } })
  })

  it('cancels in one step with offer: false, for a reason without an offer, and where an offer is barred', async () => {
    const billing = make(offers)
    const cancels = async (subscription: Record<string, unknown>, args: object, answers: Record<string, unknown> = {}) => {
      api.calls = []
      withSubscriptions([subscription])
      const outcome = await invoke(billing.api.cancelSubscription)(makeCtx(answers), args)
      expect(outcome).toEqual({ canceled: true, endsAt: periodEnd })
      expect(patched()).toEqual([['sub_1', expect.objectContaining({ cancel_at_period_end: true })]])
    }
    await cancels(pro, { reason: 'too_expensive', offer: false })
    await cancels(pro, { reason: 'other' })
    // One save offer per customer in 12 months, also when another cancellation made it a moment ago.
    await cancels(pro, { reason: 'too_expensive' }, { 'lifecycle.lastOffer': Date.now() - DAY })
    await cancels(pro, { reason: 'too_expensive' }, { 'lifecycle.recordOffer': null })
    // None on a trial or a past-due plan.
    await cancels({ ...pro, status: 'trialing', trialEnd: periodEnd }, { reason: 'too_expensive' })
    await cancels({ ...pro, status: 'past_due' }, { reason: 'too_expensive' })
  })

  it('makes no offer inside the withdrawal period while the withdrawal button is on', async () => {
    const billing = make({ ...offers, withdrawal: true })
    withSubscriptions([{ ...pro, createdAt: Date.now() - DAY }])
    expect(await invoke(billing.api.cancelSubscription)(makeCtx(), { reason: 'too_expensive' })).toMatchObject({ canceled: true })
  })

  it('tells the cancel flow ahead which reasons an offer could stand for, by the same rules, and nothing to anyone else', async () => {
    const read = async (billing: ReturnType<typeof make>, subscriptions: Array<Record<string, unknown>>, answers: Record<string, unknown> = {}, args: object = {}) => {
      withSubscriptions(subscriptions)
      return invoke(billing.api.getCancelFlow)(makeCtx(answers), args)
    }
    const all = { offers: true, reasons: ['too_expensive', 'unused', 'missing_features'] }
    const none = { offers: false, reasons: [] }
    expect(await read(make(offers), [pro])).toEqual(all)
    expect(await read(make(offers), [pro], {}, { subscriptionId: 'sub_1' })).toEqual(all)
    // A discount that does not apply to the plan makes none.
    expect(await read(make({ saveOffers: { too_expensive: { discount: 'public10' }, unused: { pause: { months: 1 } } } }), [pro])).toEqual({ offers: true, reasons: ['unused'] })
    expect(await read(make({}), [pro])).toEqual(none)
    expect(await read(make(offers), [pro], { 'lifecycle.lastOffer': Date.now() - DAY })).toEqual(none)
    expect(await read(make(offers), [{ ...pro, status: 'trialing', trialEnd: periodEnd }])).toEqual(none)
    expect(await read(make(offers), [{ ...pro, cancelAtPeriodEnd: true }])).toEqual(none)
    expect(await read(make({ ...offers, withdrawal: true }), [{ ...pro, createdAt: Date.now() - DAY }])).toEqual(none)
    // Nothing to cancel, or a subscription of someone else's: none, and no throw from a read.
    expect(await read(make(offers), [])).toEqual(none)
    expect(await read(make(offers), [pro], {}, { subscriptionId: 'sub_other' })).toEqual(none)
    // Signed out: nothing.
    withSubscriptions([pro])
    const ctx = makeCtx()
    ctx.auth.getUserIdentity.mockResolvedValue(null as never)
    expect(await invoke(make(offers).api.getCancelFlow)(ctx, {})).toBeNull()
  })

  it('makes no offer of a discount that does not apply to the plan, or that has a code', async () => {
    const billing = make({ saveOffers: { too_expensive: { discount: 'public10' }, unused: { discount: 'gone' } } })
    withSubscriptions([pro])
    expect(await invoke(billing.api.cancelSubscription)(makeCtx(), { reason: 'too_expensive' })).toMatchObject({ canceled: true })
    expect(await invoke(billing.api.cancelSubscription)(makeCtx(), { reason: 'unused' })).toMatchObject({ canceled: true })
  })

  it('applies an accepted pause through the lifecycle operation, and refuses an offer it did not make', async () => {
    const billing = make(offers)
    withSubscriptions([pro])
    const resumesAt = Date.UTC(2027, 3, 1)
    const ctx = makeCtx({ 'lifecycle.takeOffer': { id: 'offer_1', entityId: 'u1', subscriptionId: 'sub_1', reason: 'unused', offer: { kind: 'pause', months: 2, resumesAt }, madeAt: Date.now() } })

    await invoke(billing.api.acceptSaveOffer)(ctx, { offerId: 'offer_1' })

    expect(patched()).toEqual([['sub_1', { pause_at_period_end: true, resumes_at: new Date(resumesAt).toISOString() }]])
    const refused = await invoke(billing.api.acceptSaveOffer)(makeCtx(), { offerId: 'nope' }).catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'invalid_input', data: { field: 'offer' } })
  })

  it('gives an offer back when the provider refuses it', async () => {
    const billing = make(offers)
    withSubscriptions([pro])
    api.refuse = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ctx = makeCtx({ 'lifecycle.takeOffer': { id: 'offer_1', entityId: 'u1', subscriptionId: 'sub_1', reason: 'too_expensive', offer: { kind: 'discount', discount: 'stay30' }, madeAt: Date.now() } })

    await expect(invoke(billing.api.acceptSaveOffer)(ctx, { offerId: 'offer_1' })).rejects.toBeDefined()
    expect(patched()).toEqual([['sub_1', { discount_id: 'disc_stay' }]])
    expect(ctx.calls).toContainEqual(['ref:lifecycle.releaseOffer', { offerId: 'offer_1' }])
  })

  it('refuses a lifecycle the provider could not keep, as setupBilling runs', () => {
    expect(() => refuseInvalidLifecycle({ saveOffers: { bored: { pause: { months: 2 } } } as never })).toThrow('none of the provider\'s cancellation reasons')
    expect(() => refuseInvalidLifecycle({ saveOffers: { unused: { pause: { months: 6 } } } as never })).toThrow('a pause lasts 1 to 3 months')
  })
})

describe('the withdrawal period', () => {
  // The buyer's own end: midnight after the 14th day that follows the purchase day, moved past a weekend, in their time zone.
  const endFor = (boughtAt: number, zoneHours: number): number => {
    const day = new Date(boughtAt + zoneHours * 3_600_000)
    day.setUTCHours(0, 0, 0, 0)
    let last = day.getTime() + 14 * DAY
    while ([0, 6].includes(new Date(last).getUTCDay())) last += DAY
    return last + DAY - zoneHours * 3_600_000
  }

  it('does not count the purchase day, and ends with the last day, not at the hour of the purchase', () => {
    // Monday 2 November 2026, 09:00 UTC: the 14th day is Monday 16, over at UTC-12 at 12:00 UTC on the 17th.
    expect(new Date(withdrawalEnds(Date.UTC(2026, 10, 2, 9))).toISOString()).toBe('2026-11-17T12:00:00.000Z')
  })

  it('moves an end on a Saturday or a Sunday to Monday', () => {
    expect(new Date(withdrawalEnds(Date.UTC(2026, 9, 31, 9))).toISOString()).toBe('2026-11-17T12:00:00.000Z')
    expect(new Date(withdrawalEnds(Date.UTC(2026, 10, 1, 9))).toISOString()).toBe('2026-11-17T12:00:00.000Z')
  })

  it('never ends before the buyer\'s own period, in any time zone', () => {
    for (let hour = 0; hour < 14 * 24; hour++) {
      const boughtAt = Date.UTC(2026, 10, 2, hour, 30)
      for (let zone = -12; zone <= 14; zone++) expect(withdrawalEnds(boughtAt), `${hour}h, UTC${zone}`).toBeGreaterThanOrEqual(endFor(boughtAt, zone))
    }
  })
})

describe('the withdrawal button', () => {
  it('reads the latest purchase with the end of its period, without reading the clock, and nothing with the button off', async () => {
    const started = Date.now() - 2 * DAY
    withSubscriptions([{ ...pro, createdAt: started, currentPeriodStart: started }])
    const on = make({ withdrawal: true })
    expect(await invoke(on.api.getWithdrawal)(makeCtx(), {})).toEqual({ periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: started, endsAt: withdrawalEnds(started) }] })
    expect(await invoke(make({}).api.getWithdrawal)(makeCtx(), {})).toEqual({ periods: [] })
    // A period that ended is answered with its end, which the button compares with the clock: the query's answer never goes stale.
    const old = Date.now() - 20 * DAY
    withSubscriptions([{ ...pro, createdAt: old }])
    expect(await invoke(on.api.getWithdrawal)(makeCtx(), {})).toEqual({ periods: [expect.objectContaining({ startedAt: old, endsAt: withdrawalEnds(old) })] })
    // Stored later than the period it is in: bought by that period's start at the latest.
    withSubscriptions([{ ...pro, createdAt: started, currentPeriodStart: old }])
    expect(await invoke(on.api.getWithdrawal)(makeCtx(), {})).toMatchObject({ periods: [{ startedAt: old }] })
  })

  it('runs the 14 days from the purchase: a plan bought later than its subscription started counts from its checkout', async () => {
    const bought = Date.now() - 2 * DAY
    // The subscription began 90 days ago; its plan's checkout was paid two days ago.
    withSubscriptions([pro])
    const billing = make({ withdrawal: true })
    const answers = { 'lifecycle.purchasedAt': bought, 'lifecycle.recordWithdrawal': true }
    expect(await invoke(billing.api.getWithdrawal)(makeCtx(answers), {})).toEqual({ periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: bought, endsAt: withdrawalEnds(bought) }] })
    await invoke(billing.api.withdraw)(makeCtx(answers), {})
    expect(patched()).toEqual([['sub_1', { revoke: true }]])
  })

  it('ends the subscription at once, records the withdrawal and sends the receipt', async () => {
    withSubscriptions([{ ...pro, createdAt: Date.now() - DAY }])
    const billing = make({ withdrawal: true })
    const ctx = makeCtx({ 'lifecycle.recordWithdrawal': true })

    const { withdrawnAt } = await invoke(billing.api.withdraw)(ctx, {}) as { withdrawnAt: number }

    expect(patched()).toEqual([['sub_1', { revoke: true }]])
    expect(ctx.calls).toContainEqual(['ref:lifecycle.recordWithdrawal', { entityId: 'u1', subscriptionId: 'sub_1', userId: 'u1', productId: 'prod_pro', at: withdrawnAt }])
    expect(sent).toEqual([{ name: 'withdrawalReceipt', data: { email: 'u1@example.com', kind: 'plan', item: 'Pro', withdrawnAt, refund: null } }])
  })

  it('refuses a withdrawal outside the period, or already made', async () => {
    withSubscriptions([{ ...pro, createdAt: Date.now() - 20 * DAY }])
    const billing = make({ withdrawal: true })
    const refused = await invoke(billing.api.withdraw)(makeCtx(), {}).catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'invalid_input', data: { reason: 'withdrawal_closed' } })
    withSubscriptions([{ ...pro, createdAt: Date.now() - DAY }])
    const again = await invoke(billing.api.withdraw)(makeCtx({ 'lifecycle.withdrawalOf': { at: 1, userId: 'u1' } }), {}).catch((error: unknown) => error)
    expect(getBackendError(again)).toMatchObject({ code: 'invalid_input', data: { reason: 'withdrawal_closed' } })
    expect(api.calls).toEqual([])
  })
})

describe('the checkout', () => {
  const landing = { origin: 'https://app', successUrl: 'https://app/done' }

  it('forwards the visitor\'s IP, names who opened it, and keeps the renewal consent shown', async () => {
    const billing = make({})
    const ctx = makeCtx({ 'consents.latest': { kind: 'terms', version: '2026-10-01', granted: true, at: 1 } })

    await invoke(billing.api.createCheckout)(ctx, { plan: 'pro', customerIpAddress: '203.0.113.7', ...landing })

    expect(opened()[0]).toMatchObject({ customer_ip_address: '203.0.113.7', metadata: { openedBy: 'u1' } })
    // A location hint for Polar's session, and nothing else: no metadata, no record, no activity, no rate limit reads it.
    expect(JSON.stringify(opened()[0]!.metadata)).not.toContain('203.0.113.7')
    expect(JSON.stringify(ctx.calls)).not.toContain('203.0.113.7')
    // The terms the catalog sells the plan at, as the checkout showed them.
    expect(ctx.calls).toContainEqual(['ref:lifecycle.recordConsent', { checkoutId: 'co_1', entityId: 'u1', userId: 'u1', productId: 'prod_pro', amount: 2900, currency: 'eur', interval: 'month', intervalCount: 1, termsVersion: '2026-10-01' }])
  })

  it('refuses an address that is no IP, before the provider hears of it', async () => {
    const refused = await invoke(make({}).api.createCheckout)(makeCtx(), { plan: 'pro', customerIpAddress: 'localhost; drop', ...landing }).catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'invalid_input', data: { field: 'customerIpAddress' } })
    expect(api.calls).toEqual([])
    expect(['203.0.113.7', '2001:db8::1', '::ffff:192.0.2.1'].every(isIpAddress)).toBe(true)
    expect(['256.1.1.1', 'example.com', '1::2::3'].some(isIpAddress)).toBe(false)
    // Hex and colons alone are no address (review of A3b1).
    expect(['::', '2001:0db8:0000:0000:0000:ff00:0042:8329', 'fe80::1:2:3:4:5:6', '::1.2.3.4', '1:2:3:4:5:6:1.2.3.4'].every(isIpAddress)).toBe(true)
    expect([':', '1:', 'abc:def', ':1', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7::8', '12345::', '::1.2.3', '1.2.3.4::', '::ffff:1.2.3.4:5'].some(isIpAddress)).toBe(false)
  })
})

describe('the lifecycle\'s pipeline steps', () => {
  it('records an expired checkout once, with who opened it, only when abandonedCheckout is on', async () => {
    make({ abandonedCheckout: true })
    const ctx = makeCtx({ 'lifecycle.markOnce': true })
    await made.lifecycle!.abandonCheckout(ctx as never, { id: 'co_1', externalCustomerId: 'u1', productId: 'prod_pro', metadata: { openedBy: 'u9' } })
    expect(ctx.calls).toContainEqual(['ref:lifecycle.markOnce', { key: 'checkout:co_1' }])
    make({})
    const off = makeCtx()
    await made.lifecycle!.abandonCheckout(off as never, { id: 'co_1', externalCustomerId: 'u1', productId: 'prod_pro' })
    expect(off.calls.some(([name]) => name.includes('markOnce'))).toBe(false)
  })

  it('confirms a checkout\'s consent proof with the subscription its paid order names, and nothing without both', async () => {
    make({})
    const paidAt = Date.UTC(2026, 9, 27)
    const ctx = makeCtx()
    await made.lifecycle!.confirmConsent(ctx as never, { subscriptionId: 'sub_1', checkoutId: 'co_1', at: paidAt })
    expect(ctx.calls).toContainEqual(['ref:lifecycle.confirmConsent', { checkoutId: 'co_1', subscriptionId: 'sub_1', at: paidAt, provider: 'polar' }])
    // A pack's order names no subscription, and a renewal's no checkout.
    const none = makeCtx()
    await made.lifecycle!.confirmConsent(none as never, { subscriptionId: null, checkoutId: 'co_2', at: paidAt })
    await made.lifecycle!.confirmConsent(none as never, { subscriptionId: 'sub_1', checkoutId: null, at: paidAt })
    expect(none.calls).toEqual([])
  })

  /** Pro as the reads show it, eleven months and more after its purchase. */
  /** A subscription as the billing reads answer it: Pro by the month, bought 340 days ago. */
  const yearOld = { id: 'sub_1', provider: 'polar' as const, entityId: 'u1', status: 'active' as const, productId: 'prod_pro', product: { interval: 'month' } as never, cancelAtPeriodEnd: false, amount: 2900, currency: 'usd', createdAt: Date.now() - 340 * DAY, updatedAt: Date.now() - 340 * DAY, currentPeriodStart: periodEnd - 30 * DAY, currentPeriodEnd: periodEnd, trialEnd: null, endedAt: null, pendingChange: null, resumesAt: null }

  it('links the renewal reminder to the settings page where nuxt.config moved it', async () => {
    vi.stubEnv('SITE_URL', 'https://app.example.com')
    make({ renewalReminders: true }, { paths: { settings: '/account/billing' } })
    await made.lifecycle!.remindRenewal(makeCtx() as never, 'u1', yearOld)
    expect(sent).toEqual([expect.objectContaining({ name: 'renewalReminder', data: expect.objectContaining({ manageUrl: 'https://app.example.com/account/billing' }) })])
  })

  it('sends the yearly renewal reminder on a monthly plan past eleven months, once', async () => {
    vi.stubEnv('SITE_URL', 'https://app.example.com')
    make({ renewalReminders: true })
    const remind = (subscription: typeof yearOld, answers: Record<string, unknown>) => made.lifecycle!.remindRenewal(makeCtx(answers) as never, 'u1', subscription)
    await remind(yearOld, {})
    expect(sent).toEqual([{ name: 'renewalReminder', data: { email: 'u1@example.com', plan: 'Pro', amount: 2900, currency: 'usd', interval: 'month', intervalCount: 1, renewsAt: periodEnd, manageUrl: 'https://app.example.com/settings' } }])
    sent.length = 0
    // Marked this year already, too young, bought a month ago on an older subscription, or a cycle the provider reminds about itself.
    await remind(yearOld, { 'lifecycle.isMarked': true })
    await remind({ ...yearOld, createdAt: Date.now() - 30 * DAY }, {})
    await remind(yearOld, { 'lifecycle.purchasedAt': Date.now() - 30 * DAY })
    await remind({ ...yearOld, product: { interval: 'year' } as never }, {})
    expect(sent).toEqual([])
  })

  it('leaves the renewal reminder due when an email could not be sent, and sends it on the next run under the same key', async () => {
    vi.stubEnv('SITE_URL', 'https://app.example.com')
    make({ renewalReminders: true })
    const marked = (ctx: { calls: unknown[][] }) => ctx.calls.filter(([name]) => name === 'ref:lifecycle.markOnce')
    email.sendTemplate.mockRejectedValueOnce(new Error('the email could not be sent'))
    const failed = makeCtx()
    await expect(made.lifecycle!.remindRenewal(failed as never, 'u1', yearOld)).rejects.toThrow('could not be sent')
    expect(marked(failed)).toEqual([])
    const retried = makeCtx()
    await made.lifecycle!.remindRenewal(retried as never, 'u1', yearOld)
    expect(sent).toHaveLength(1)
    expect(marked(retried)).toEqual([['ref:lifecycle.markOnce', { key: 'renewal:sub_1', every: 330 * DAY }]])
    // A manager the first run did reach gets no second email: both runs name it by one key.
    const keys = email.sendTemplate.mock.calls.slice(-2).map(call => (call as unknown[])[3])
    expect(keys[0]).toMatchObject({ idempotencyKey: `nuxt-backend:renewal-reminder:sub_1:${yearOld.currentPeriodStart}:u1` })
    expect(keys[1]).toEqual(keys[0])
  })

  it.each([
    ['has ended', { status: 'canceled' as const, endedAt: Date.now() }],
    ['is set to end', { cancelAtPeriodEnd: true }],
  ])('sends no renewal reminder for a subscription that %s, and marks none as sent', async (_case, now) => {
    vi.stubEnv('SITE_URL', 'https://app.example.com')
    make({ renewalReminders: true })
    const ctx = makeCtx()
    await made.lifecycle!.remindRenewal(ctx as never, 'u1', { ...yearOld, ...now } as never)
    expect(sent).toEqual([])
    expect(ctx.calls).toEqual([])
  })
})

describe('the soft opt-in at checkout', () => {
  const landing = { origin: 'https://app', successUrl: 'https://app/done' }
  const joined: Array<Record<string, unknown>> = []
  const preferences = {
    topics: { news: { name: 'News', description: 'What is new.', subscribedByDefault: false, softOptIn: true } },
    softOptIn: vi.fn(async (_ctx: unknown, customer: Record<string, unknown>) => {
      joined.push(customer)
    }),
  }
  const withTopics = () => make({}, { email: { ...email, preferences } as never })
  /** A paid order as the pipeline hands it to the step: a checkout's first charge. */
  const paid = (metadata: Record<string, string>, extra: { reason?: 'subscription_cycle', amount?: number } = {}) => ({ checkoutId: 'co_1', reason: 'subscription_create' as const, amount: 2900, metadata, ...extra })
  const run = async (data: ReturnType<typeof paid>, answers: Record<string, unknown> = {}) => {
    const ctx = makeCtx(answers)
    await made.lifecycle!.softOptIn(ctx as never, data)
    return ctx
  }

  beforeEach(() => {
    joined.length = 0
  })

  it('tells the page to show the box while a topic takes it', async () => {
    const access = (billing: ReturnType<typeof make>) => invoke(billing.api.getBilling)(makeCtx(), {}) as Promise<{ softOptIn: boolean }>
    expect(await access(withTopics())).toMatchObject({ softOptIn: true })
    expect(await access(make({}))).toMatchObject({ softOptIn: false })
  })

  it('carries the box in the checkout\'s metadata, only where it showed, and a client may not write the key', async () => {
    await invoke(withTopics().api.createCheckout)(makeCtx(), { plan: 'pro', emailOptOut: true, ...landing })
    expect(opened()[0]).toMatchObject({ metadata: { openedBy: 'u1', emailOptOut: 'true' } })
    await invoke(withTopics().api.createCheckout)(makeCtx(), { plan: 'pro', ...landing })
    expect(opened()[1]!.metadata).not.toHaveProperty('emailOptOut')
    const forged = await invoke(withTopics().api.createCheckout)(makeCtx(), { plan: 'pro', metadata: { emailOptOut: 'false' }, ...landing }).catch((error: unknown) => error)
    expect(getBackendError(forged)).toMatchObject({ code: 'invalid_input' })
  })

  it('joins the person who opened a paid checkout to the topics, once per checkout, with the checkout', async () => {
    withTopics()
    const ctx = await run(paid({ openedBy: 'u1', emailOptOut: 'false' }), { 'lifecycle.isMarked': false })
    expect(ctx.calls).toContainEqual(['ref:lifecycle.markOnce', { key: 'soft-opt-in:co_1' }])
    expect(joined).toEqual([{ email: 'u1@example.com', userId: 'u1', objected: false, checkoutId: 'co_1' }])
    // A redelivery, or the same checkout's next order, joins nothing again.
    await run(paid({ openedBy: 'u1', emailOptOut: 'false' }), { 'lifecycle.isMarked': true })
    expect(joined).toHaveLength(1)
  })

  it('leaves a join that failed due, so the step\'s next run makes it', async () => {
    withTopics()
    preferences.softOptIn.mockRejectedValueOnce(new Error('conflict'))
    const ctx = makeCtx({ 'lifecycle.isMarked': false })
    await expect(made.lifecycle!.softOptIn(ctx as never, paid({ openedBy: 'u1', emailOptOut: 'false' }))).rejects.toThrow('conflict')
    expect(ctx.calls.map(([name]) => name)).not.toContain('ref:lifecycle.markOnce')
  })

  it('joins nobody who objected, saw no box, renews, or paid nothing', async () => {
    const answers = { 'lifecycle.markOnce': true }
    withTopics()
    await run(paid({ openedBy: 'u1', emailOptOut: 'true' }), answers)
    await run(paid({ openedBy: 'u1' }), answers)
    await run(paid({ openedBy: 'u1', emailOptOut: 'false' }, { reason: 'subscription_cycle' }), answers)
    await run(paid({ openedBy: 'u1', emailOptOut: 'false' }, { amount: 0 }), answers)
    make({})
    await run(paid({ openedBy: 'u1', emailOptOut: 'false' }), answers)
    expect(joined).toEqual([])
  })
})

describe('the Billing tab', () => {
  it('reads the lifecycle\'s records for an administrator, each product named, and nothing for anyone else', async () => {
    const rows = {
      saveOffers: [{ id: 'off_1', entityId: 'org_1', subscriptionId: 'sub_1', reason: 'too_expensive', offer: { kind: 'pause', months: 2, resumesAt: 1 }, madeAt: 10 }],
      withdrawals: [{ entityId: 'org_1', subscriptionId: 'sub_2', userId: 'u2', productId: 'prod_pro', at: 20 }, { entityId: 'org_1', orderId: 'ord_1', userId: 'u2', productId: 'prod_pack', at: 15, refund: { amount: 250, currency: 'eur', status: 'open' } }],
      consents: [{ entityId: 'org_1', subscriptionId: 'sub_1', productId: 'prod_starter', amount: 900, currency: 'eur', interval: 'month', intervalCount: 1, userId: 'u1', consentedAt: 30 }],
    }
    const admin = makeCtx({ 'lifecycle.lifecycleConsole': rows, 'cancellations.latest': [
      { id: 'c_1', kind: 'ordinary', name: 'Ada', email: 'ada@example.com', contract: 'Pro plan', receivedAt: 40, settledAt: 41, userId: 'u1', entityId: 'org_1', subscriptionId: 'sub_1', productId: 'prod_pro', scheduled: true, endsAt: 50 },
      { id: 'c_2', kind: 'cause', reason: 'Down', name: 'Mo', email: 'mo@example.com', contract: 'Pro', endsOn: '2027-06-30', receivedAt: 35, settledAt: 36, left: 'no_plan' },
    ], 'findOne': { role: 'admin', banned: false, email: 'root@example.com' } })
    const read = await invoke(make({}).api.getAdminBilling)(admin, { entityId: ' org_1 ' })
    expect(admin.calls).toContainEqual(['ref:lifecycle.lifecycleConsole', { entityId: 'org_1' }])
    expect(read).toEqual({
      saveOffers: [{ id: 'off_1', entityId: 'org_1', subscriptionId: 'sub_1', reason: 'too_expensive', kind: 'pause', months: 2, plan: null, discount: null, madeAt: 10, acceptedAt: null }],
      withdrawals: [{ entityId: 'org_1', subscriptionId: 'sub_2', orderId: null, userId: 'u2', plan: 'Pro', at: 20, refund: null }, { entityId: 'org_1', subscriptionId: null, orderId: 'ord_1', userId: 'u2', plan: 'Pack', at: 15, refund: { amount: 250, currency: 'eur', status: 'open' } }],
      cancellations: [
        { id: 'c_1', kind: 'ordinary', reason: null, name: 'Ada', email: 'ada@example.com', contract: 'Pro plan', endsOn: null, receivedAt: 40, entityId: 'org_1', subscriptionId: 'sub_1', plan: 'Pro', scheduled: true, endsAt: 50, left: null },
        { id: 'c_2', kind: 'cause', reason: 'Down', name: 'Mo', email: 'mo@example.com', contract: 'Pro', endsOn: '2027-06-30', receivedAt: 35, entityId: null, subscriptionId: null, plan: null, scheduled: false, endsAt: null, left: 'no_plan' },
      ],
      consents: [{ entityId: 'org_1', subscriptionId: 'sub_1', userId: 'u1', plan: 'Starter', amount: 900, currency: 'eur', interval: 'month', intervalCount: 1, termsVersion: null, startConsent: null, consentedAt: 30 }],
    })
    const member = makeCtx({ 'lifecycle.lifecycleConsole': rows })
    const refused = await invoke(make({}).api.getAdminBilling)(member, {}).catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    expect(member.calls.some(([name]) => name.includes('lifecycleConsole'))).toBe(false)
  })
})

describe('the lifecycle\'s rules', () => {
  it('leaves to the provider every cycle of six months or more', () => {
    expect(remindsItself('month')).toBe(false)
    expect(remindsItself('month', 6)).toBe(true)
    expect(remindsItself('week', 24)).toBe(false)
    expect(remindsItself('day', 180)).toBe(true)
    expect(remindsItself('year')).toBe(true)
  })

  it('counts a reverse trial by the address with plus tags and dots taken out', () => {
    expect(trialAddress(' A.na+trial@Example.com ')).toBe('ana@example.com')
    expect(trialAddress('ana@example.com')).toBe('ana@example.com')
    expect(trialAddress('a.na+trial@example.com', 'production')).toBe('ana@example.com')
  })

  it('keeps a sandbox address whole outside production, so each sandbox identity is a person of its own', () => {
    for (const environment of ['development', 'preview', 'sandbox', undefined] as const) {
      expect(trialAddress(' Delivered+Pia@Resend.dev ', environment)).toBe('delivered+pia@resend.dev')
      expect(trialAddress('delivered+gus@resend.dev', environment)).not.toBe(trialAddress('delivered+pia@resend.dev', environment))
      // Any other address keeps the rule.
      expect(trialAddress('a.na+trial@example.com', environment)).toBe('ana@example.com')
    }
    // Production keeps the rule for them too: one person behind every tag.
    expect(trialAddress('delivered+pia@resend.dev', 'production')).toBe('delivered@resend.dev')
    expect(trialAddress('delivered+gus@resend.dev', 'production')).toBe('delivered@resend.dev')
  })

  it('reads the deployment\'s BACKEND_ENVIRONMENT when no environment is given', () => {
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    expect(trialAddress('delivered+pia@resend.dev')).toBe('delivered@resend.dev')
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    expect(trialAddress('delivered+pia@resend.dev')).toBe('delivered+pia@resend.dev')
  })
})
