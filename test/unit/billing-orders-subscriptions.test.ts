import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { setupBilling } from '#hub/billing'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'
import type { Catalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'
import { CONSENT_METADATA_KEYS, consentOfOrder, DIGITAL_CONSENT, PLAN_CONSENT } from '../../src/convex/billing/consent'
import { CANCELLATION_COMMENT_MAX } from '../../src/convex/billing/subscriptions'
import type { Billing as BillingRead } from '#hub/billing-records'

/**
 * The subscription-lifecycle, order and checkout surface: what each call
 * sends to the provider's API, how it degrades without an access token,
 * which rate-limit key it burns, and what it reads from the billing
 * records. The provider is a fake of Polar's API behind a stubbed `fetch`,
 * and the component answers from the records each test holds.
 */

const components = {
  backend: {
    // The auth tables' adapter: the fresh member and role reads.
    adapter: { findOne: 'ref:findOne' },
    // The modules every backend component has, which billing reads unguarded.
    account: { isDeleting: 'ref:account.isDeleting' },
    audit: { record: 'ref:audit.record' },
    flags: { get: 'ref:flags.get' },
    quotas: { usage: 'ref:quotas.usage', claim: 'ref:quotas.claim', release: 'ref:quotas.release' },
    referrals: { offerFor: 'ref:referrals.offerFor', orderPaid: 'ref:referrals.orderPaid', orderRefunded: 'ref:referrals.orderRefunded' },
    billing: Object.fromEntries(['getByUser', 'upsert', 'userByCustomer', 'entityProfile', 'claimTrial', 'markTrialUsed', 'reserveDiscountCode', 'releaseDiscountCode', 'recordSubscriptionChange', 'subscriptionChanges'].map(name => [name, `ref:${name}`])),
    gifts: Object.fromEntries(['create', 'activePass', 'get'].map(name => [name, `ref:gifts.${name}`])),
    records: Object.fromEntries(['subscriptionsOf', 'customerOf', 'customerEntities', 'openCheckout', 'openCheckoutOf', 'recordCheckout', 'dropCheckout', 'ordersOf', 'orderOf', 'usageOf', 'keepInvoice', 'askRefund', 'refundNotMade', 'effectRecords', 'recordConsent'].map(name => [name, `ref:records.${name}`])),
    subscriptions: Object.fromEntries(['recordConsent', 'purchasedAt', 'isMarked', 'markOnce', 'withdrawablePacks'].map(name => [name, `ref:lifecycle.${name}`])),
    ledger: { setPlanState: 'ref:ledger.setPlanState' },
    consents: { latest: 'ref:consents.latest' },
  },
} as never

/** Nothing here pays a gift, so the email instance only has to be one. */
const email = { sendTemplate: async () => null }

/** Two monthly plans and a credit pack. */
const catalog: Catalog = {
  meters: { credits: {} },
  plans: { a: { name: 'A', prices: { month: 900 } }, b: { name: 'B', prices: { month: 1900 } } },
  packs: { pack: { name: 'Pack', price: 500, credits: { meter: 'credits', units: 100 } } },
}
const IDS = { a: 'prod_a', b: 'prod_b', pack: 'prod_pack' }

/**
 * Bills the signed-in user with a configured provider token, so the billing
 * entity is whatever {@link makeCtx}'s identity claims say — the same
 * claims-first resolution production uses, with no `resolveEntity` override.
 * The catalog sells two plans and a pack, and checkouts may return to `https://app`.
 */
function make(overrides: Partial<SetupBillingConfig> = {}) {
  return setupBilling(components, {
    email,
    accessToken: 'oat_test',
    billTo: 'user',
    catalog,
    products: { sandbox: { polar: { products: IDS, meters: {} } } },
    trustedOrigins: ['https://app'],
    ...overrides,
  } as SetupBillingConfig)
}

// A session's token, signed in just now (`authTime`), as a sensitive action such as a refund takes it.
const signedIn = { subject: 'u1', email: 'u1@example.com', emailVerified: true, activeOrganizationId: 'org-1', sessionId: 'session-1', authTime: Date.now() }

/** The records the component answers from: each entity's subscriptions, its customer, and any other read by name. */
const records = {
  subscriptions: {} as Record<string, Array<Record<string, unknown>>>,
  customer: 'cus_1' as string | null,
  answers: {} as Record<string, unknown>,
}

/**
 * The auth tables as the claims describe them, for the fresh reads: the
 * account holds the role its token names (unless `stored` says it was
 * changed since), and owns the workspace it acts for.
 */
function authTables(claims: Record<string, unknown> | null, stored: { role?: string } = {}) {
  return (ref: unknown, args: unknown): unknown => {
    if (ref !== 'ref:findOne') return undefined
    const model = (args as { model?: string } | undefined)?.model
    if (model === 'user') return claims ? { role: stored.role ?? claims.role ?? 'user', banned: false } : null
    if (model === 'session') return claims ? { userId: claims.subject } : null
    return model === 'member' && claims ? { role: 'owner' } : null
  }
}

/** What the component answers for `ref`: a test's own answer first, then the records, then the auth tables. */
function componentAnswer(claims: Record<string, unknown> | null, stored: { role?: string }, ref: unknown, args: unknown): unknown {
  const key = String(ref).replace(/^ref:/, '')
  if (key in records.answers) {
    const answer = records.answers[key]
    return typeof answer === 'function' ? (answer as (args: unknown) => unknown)(args) : answer
  }
  switch (key) {
    case 'subscriptionChanges': return []
    case 'records.subscriptionsOf': return records.subscriptions[(args as { entityId: string }).entityId] ?? []
    case 'records.customerOf': return records.customer
    case 'records.customerEntities': return []
    case 'records.openCheckout': return { kind: 'open' }
    // The owner's one trial is theirs to hold until a test says otherwise, and
    // a discount-code attempt is reserved: the component's answer for a fresh window.
    case 'claimTrial': return true
    case 'reserveDiscountCode': return { reserved: true, windowStart: 1_000 }
  }
  return authTables(claims, stored)(ref, args) ?? null
}

function makeCtx(claims: Record<string, unknown> | null = signedIn, stored: { role?: string } = {}) {
  return {
    runQuery: vi.fn(async (ref?: unknown, args?: unknown): Promise<unknown> => componentAnswer(claims, stored, ref, args)),
    runMutation: vi.fn(async (ref?: unknown, args?: unknown): Promise<unknown> => componentAnswer(claims, stored, ref, args)),
    auth: { getUserIdentity: vi.fn(async () => claims) },
  }
}

/** Invoke a registered action's implementation the way convex-test does. */
function invoke(fn: unknown) {
  return (ctx: unknown, args: unknown) =>
    (fn as unknown as (ctx: unknown, args: unknown) => Promise<unknown>)(ctx, args)
}

const DAY = 24 * 60 * 60 * 1000

/** One live subscription as the records hold it. */
const liveSubscription = {
  provider: 'polar',
  subscriptionId: 'sub_1',
  entityId: 'u1',
  productId: 'prod_a',
  status: 'active',
  cancelAtPeriodEnd: false,
  createdAt: Date.now() - 30 * DAY,
  currentPeriodStart: Date.now() - 5 * DAY,
  currentPeriodEnd: Date.now() + 25 * DAY,
  trialEnd: null as number | null,
  endedAt: null as number | null,
  amount: 900,
  currency: 'usd',
  pendingChange: null,
  resumesAt: null,
  providerUpdatedAt: Date.now() - 5 * DAY,
}
/** One that ended. */
const endedSubscription = { ...liveSubscription, subscriptionId: 'sub_old', status: 'ended', endedAt: Date.UTC(2026, 0, 1) }

function withSubscriptions(subscriptions: Array<Record<string, unknown>> = [liveSubscription], entityId = 'u1') {
  records.subscriptions[entityId] = subscriptions
}

/** One request to the fake Polar API. */
interface ApiCall { method: string, path: string, query: Record<string, string>, body: Record<string, unknown> }

/** The fake's state: every request, and an answer a test puts on one route (`METHOD path`). */
const api = {
  calls: [] as ApiCall[],
  answers: {} as Record<string, Response | ((call: ApiCall) => Response | unknown) | unknown>,
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const iso = (at: unknown) => typeof at === 'number' ? new Date(at).toISOString() : at ?? null

/** A held subscription as Polar answers it, with a PATCH's change applied. */
function polarSubscription(id: string, body: Record<string, unknown>) {
  const row = Object.values(records.subscriptions).flat().find(subscription => subscription.subscriptionId === id) ?? liveSubscription
  return {
    id,
    customer_id: 'cus_1',
    customer: { external_id: row.entityId },
    product_id: body.product_id ?? row.productId,
    status: body.revoke ? 'canceled' : row.status,
    cancel_at_period_end: body.cancel_at_period_end ?? row.cancelAtPeriodEnd,
    current_period_start: iso(row.currentPeriodStart),
    current_period_end: iso(row.currentPeriodEnd),
    trial_end: iso(row.trialEnd),
    ended_at: body.revoke ? new Date().toISOString() : null,
    amount: row.amount,
    currency: row.currency,
    modified_at: new Date().toISOString(),
  }
}

/** An order as Polar answers it. */
const polarOrder = { id: 'order_1', paid: true, customer_id: 'cus_1', total_amount: 2400, net_amount: 2400, refundable_amount: 2400, currency: 'usd', is_invoice_generated: true, created_at: '2026-01-02T03:04:05.000Z' }

/** Polar's API as far as these calls ask it, every request kept in `api.calls`. */
async function polarApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input))
  const path = url.pathname.replace(/^\/v1\//, '').replace(/\/$/, '')
  const call: ApiCall = { method: init?.method ?? 'GET', path, query: Object.fromEntries(url.searchParams), body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} }
  api.calls.push(call)
  const route = `${call.method} ${path}`
  const [, subscriptionId] = /^subscriptions\/(.+)$/.exec(path) ?? []
  const [, orderId, invoice] = /^orders\/([^/]+)(\/invoice)?$/.exec(path) ?? []
  if (route in api.answers || (subscriptionId && `${call.method} subscriptions` in api.answers)) {
    const answer = api.answers[route] ?? api.answers[`${call.method} subscriptions`]
    const made = typeof answer === 'function' ? (answer as (call: ApiCall) => unknown)(call) : answer
    return made instanceof Response ? made.clone() : json(made)
  }
  if (subscriptionId && (call.method === 'PATCH' || call.method === 'GET')) return json(polarSubscription(subscriptionId, call.body))
  if (route === 'POST customers') return json({ id: 'cus_team' })
  if (route === 'POST checkouts') return json({ id: 'co_1', url: 'https://checkout/1', client_secret: 'cs_1', expires_at: new Date(Date.now() + DAY).toISOString() })
  if (route === 'PATCH checkouts/client/cs_1') return json({})
  if (orderId && invoice && call.method === 'GET') return json({ url: 'https://invoices/1.pdf' })
  if (orderId && invoice && call.method === 'POST') return new Response(null, { status: 202 })
  if (orderId && call.method === 'GET') return json({ ...polarOrder, id: orderId })
  if (route === 'POST refunds') return json({ id: 'ref_1', order_id: call.body.order_id, status: 'succeeded', reason: call.body.reason, amount: call.body.amount, tax_amount: 0, currency: 'usd', created_at: new Date().toISOString() })
  if (/^GET customers\/[^/]+\/members$/.test(route)) return json({ items: [{ id: 'mem_owner', role: 'owner' }], pagination: { total_count: 1, max_page: 1 } })
  if (route === 'POST customer-sessions') return json({ customer_portal_url: 'https://portal/1' })
  if (route === 'DELETE discounts/disc_1') return new Response(null, { status: 204 })
  return json({ detail: 'Not found' }, 404)
}

/** The subscription PATCHes the API took, each its id and body. */
const patched = () => api.calls.filter(call => call.method === 'PATCH' && call.path.startsWith('subscriptions/')).map(call => [call.path.slice('subscriptions/'.length), call.body])
/** The checkouts the API was asked to open. */
const opened = () => api.calls.filter(call => call.method === 'POST' && call.path === 'checkouts').map(call => call.body)
const called = (method: string, path: string) => api.calls.filter(call => call.method === method && call.path === path)

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  records.subscriptions = {}
  records.customer = 'cus_1'
  records.answers = {}
  api.calls = []
  api.answers = {}
  vi.stubGlobal('fetch', vi.fn(polarApi))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('subscription lifecycle → the provider\'s subscription update', () => {
  it.each([
    ['settled at once', {}, 'invoice'],
    ['at the end of the period paid for, when the app asks', { atPeriodEnd: true }, 'next_period'],
  ] as const)('changePlan sends a dearer plan\'s product, %s', async (_, asked, sent) => {
    const billing = make()
    withSubscriptions()

    await billing.changePlan(makeCtx() as never, { plan: 'b', ...asked })

    expect(patched()).toEqual([['sub_1', { product_id: 'prod_b', proration_behavior: sent }]])
  })

  it.each([
    ['a dearer plan, at the price it is billed', { productId: 'prod_b', amount: 1900 }, 'next_period'],
    ['a dearer plan, billed in a currency the catalog does not price', { productId: 'prod_b', amount: 164_000, currency: 'inr' }, 'next_period'],
    ['the same plan at a price no longer sold', { productId: 'prod_b', amount: 500 }, 'invoice'],
    ['a plan the catalog does not name, at the price it is billed', { productId: 'prod_gone', amount: 1900 }, 'next_period'],
    // Dodo converts the price: what was paid can't be told, so the paid period runs out first.
    ['a plan the catalog does not name, billed in a currency it does not price', { productId: 'prod_gone', amount: 3388, currency: 'eur' }, 'next_period'],
    ['such a plan in its trial', { productId: 'prod_gone', amount: 3388, currency: 'eur', status: 'trialing', trialEnd: Date.now() + DAY }, 'invoice', { trial_end: 'now' }],
    ['a dearer plan in its trial, which nobody paid for', { productId: 'prod_b', amount: 1900, status: 'trialing', trialEnd: Date.now() + DAY }, 'invoice', { trial_end: 'now' }],
  ])('changePlan to a cheaper plan from %s is asked of the provider as it should be', async (_, held, sent, more?: { trial_end: string }) => {
    const billing = make()
    withSubscriptions([{ ...liveSubscription, ...held }])
    await billing.changePlan(makeCtx() as never, { plan: 'a' })
    expect(patched()).toEqual([['sub_1', { product_id: 'prod_a', proration_behavior: sent, ...more }]])
  })

  it.each([
    ['the provider says so', { status: 'active', trial_end: new Date(Date.now() - 1000).toISOString() }],
    ['its end is past, and the provider has not moved on yet', { status: 'trialing', trial_end: new Date(Date.now() - 1000).toISOString() }],
  ])('refuses a switch the page called a trial\'s once the trial is over (%s), and asks nothing of the provider', async (_, now) => {
    const billing = make()
    withSubscriptions([{ ...liveSubscription, status: 'trialing', trialEnd: Date.now() + DAY }])
    api.answers['GET subscriptions'] = () => ({ ...polarSubscription('sub_1', {}), ...now })
    await expect(billing.changePlan(makeCtx() as never, { plan: 'b' })).rejects.toMatchObject({ data: { code: 'invalid_input', field: 'subscriptionId', reason: 'trial_ended' } })
    expect(patched()).toEqual([])
  })

  it('refuses a switch to a credit pack\'s key, and to a plan no sync has loaded', async () => {
    const billing = make()
    withSubscriptions()

    for (const plan of ['pack', 'elsewhere']) {
      await expect(billing.changePlan(makeCtx() as never, { plan })).rejects.toMatchObject({ data: { code: 'invalid_input', field: 'plan' } })
    }
    expect(api.calls).toEqual([])
  })

  it('refuses a plan change to the plan the subscription is already on, before the provider', async () => {
    const billing = make()
    withSubscriptions()

    await expect(billing.changePlan(makeCtx() as never, { plan: 'a' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'plan', reason: 'current_plan' } })
    await expect(invoke(billing.api.changePlan)(makeCtx(), { plan: 'a' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'plan' } })
    expect(api.calls).toEqual([])

    await invoke(billing.api.changePlan)(makeCtx(), { plan: 'b' })
    expect(patched()).toEqual([['sub_1', { product_id: 'prod_b', proration_behavior: 'invoice' }]])
  })

  it('cancelSubscription defaults to the end of the paid period', async () => {
    const billing = make()
    withSubscriptions()

    await billing.cancelSubscription(makeCtx() as never, { reason: 'too_expensive', comment: 'over budget' })

    expect(patched()).toEqual([['sub_1', { cancel_at_period_end: true, customer_cancellation_reason: 'too_expensive', customer_cancellation_comment: 'over budget' }]])
  })

  it('cancelSubscription with atPeriodEnd: false revokes immediately', async () => {
    const billing = make()
    withSubscriptions()

    await billing.cancelSubscription(makeCtx() as never, { atPeriodEnd: false, reason: 'other' })

    expect(patched()).toEqual([['sub_1', { revoke: true, customer_cancellation_reason: 'other' }]])
  })

  it('cancelSubscription sends the comment trimmed, and refuses one longer than the panel allows', async () => {
    const billing = make()
    withSubscriptions()

    await billing.cancelSubscription(makeCtx() as never, { comment: '  over budget  ' })
    expect(patched().at(-1)![1]).toMatchObject({ customer_cancellation_comment: 'over budget' })

    api.calls = []
    await expect(billing.cancelSubscription(makeCtx() as never, { comment: 'x'.repeat(CANCELLATION_COMMENT_MAX + 1) }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'comment' } })
    expect(api.calls).toEqual([])
  })

  it('refuses a second cancellation and an uncancel with nothing to undo before the provider is asked', async () => {
    const billing = make()
    withSubscriptions([{ ...liveSubscription, cancelAtPeriodEnd: true }])
    // The provider takes one cancellation per period: a second is no outage to retry.
    await expect(billing.cancelSubscription(makeCtx() as never, { reason: 'unused' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'subscriptionId', reason: 'cancel_scheduled' } })
    // Revoking at once is still possible.
    await billing.cancelSubscription(makeCtx() as never, { atPeriodEnd: false })
    expect(patched()).toHaveLength(1)

    api.calls = []
    withSubscriptions()
    await expect(billing.uncancelSubscription(makeCtx() as never))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'subscriptionId', reason: 'no_cancel_scheduled' } })
    expect(api.calls).toEqual([])
  })

  it('refuses to change a subscription a former provider holds, and never asks the current one about it', async () => {
    const billing = make({ lifecycle: { withdrawal: true } })
    const former = { ...liveSubscription, provider: 'stripe', subscriptionId: 'sub_former', productId: 'price_a', createdAt: Date.now() - DAY, currentPeriodStart: Date.now() - DAY }
    withSubscriptions([former])
    const refused = { data: { code: 'invalid_input', field: 'subscriptionId', reason: 'former_provider' } }
    for (const options of [{}, { subscriptionId: 'sub_former' }]) {
      await expect(billing.cancelSubscription(makeCtx() as never, options)).rejects.toMatchObject(refused)
      await expect(billing.changePlan(makeCtx() as never, { plan: 'b', interval: 'month', ...options })).rejects.toMatchObject(refused)
      await expect(billing.pauseSubscription(makeCtx() as never, { ...options, resumesAt: new Date(Date.now() + 90 * DAY) })).rejects.toMatchObject(refused)
      await expect(billing.applyDiscount(makeCtx() as never, { entityId: 'u1', discount: null, ...options })).rejects.toMatchObject(refused)
    }
    // The withdrawal button is not shown for one it could not end.
    records.answers['lifecycle.withdrawablePacks'] = []
    expect(await invoke(billing.api.getWithdrawal)(makeCtx(), {})).toEqual({ periods: [] })
    expect(api.calls).toEqual([])

    // Beside one of the provider's own, it is not the one meant, and hides nothing.
    withSubscriptions([former, liveSubscription])
    await billing.cancelSubscription(makeCtx() as never)
    expect(patched().map(([id]) => id)).toEqual(['sub_1'])
    expect(await invoke(billing.api.getBilling)(makeCtx(), {})).toMatchObject({ subscription: { id: 'sub_1' } })
  })

  it('uncancelSubscription flips the cancel flag back off', async () => {
    const billing = make()
    withSubscriptions([{ ...liveSubscription, cancelAtPeriodEnd: true }])

    await billing.uncancelSubscription(makeCtx() as never)

    expect(patched()).toEqual([['sub_1', { cancel_at_period_end: false }]])
  })

  it('pauseSubscription pauses at period end until the date asked, and refuses a pause with none on Polar', async () => {
    const billing = make()
    withSubscriptions()
    const resumesAt = new Date('2026-10-01T00:00:00.000Z')

    await billing.pauseSubscription(makeCtx() as never, { resumesAt })

    expect(patched()).toEqual([['sub_1', { pause_at_period_end: true, resumes_at: resumesAt.toISOString() }]])
    await expect(billing.pauseSubscription(makeCtx() as never)).rejects.toMatchObject({ data: { code: 'unavailable', reason: 'provider_unsupported' } })
    expect(patched()).toHaveLength(1)
  })

  it('resumeSubscription takes back a pause that has not started: Polar resumes only a paused subscription', async () => {
    const billing = make()
    withSubscriptions()

    await billing.resumeSubscription(makeCtx() as never)

    expect(patched()).toEqual([['sub_1', { pause_at_period_end: false }]])
  })

  it('acts on a paused subscription — pause/resume statuses stay manageable', async () => {
    const billing = make()
    withSubscriptions([{ ...liveSubscription, subscriptionId: 'sub_paused', status: 'paused' }])

    await billing.resumeSubscription(makeCtx() as never)

    expect(patched()).toEqual([['sub_paused', { resume: true }]])
  })

  it('ignores ended subscriptions when picking the target', async () => {
    const billing = make()
    withSubscriptions([endedSubscription, liveSubscription])

    await billing.cancelSubscription(makeCtx() as never)

    expect(patched().map(([id]) => id)).toEqual(['sub_1'])
  })

  it('asks which subscription once an entity holds more than one', async () => {
    const billing = make({ multipleSubscriptions: true })
    withSubscriptions([liveSubscription, { ...liveSubscription, subscriptionId: 'sub_2', productId: 'prod_b' }])

    await expect(billing.cancelSubscription(makeCtx() as never)).rejects.toThrow(/pass `subscriptionId`/)

    await billing.cancelSubscription(makeCtx() as never, { subscriptionId: 'sub_2' })
    expect(patched().map(([id]) => id)).toEqual(['sub_2'])

    // One whose first payment never went through does not make two of a paid plan.
    withSubscriptions([{ ...liveSubscription, subscriptionId: 'sub_unpaid', status: 'incomplete' }, liveSubscription])
    await billing.cancelSubscription(makeCtx() as never)
    expect(patched().at(-1)![0]).toBe('sub_1')
  })

  it('reads the plan that runs, past one whose first payment never went through', async () => {
    const billing = make()
    const unpaid = { ...liveSubscription, subscriptionId: 'sub_unpaid', status: 'incomplete' }
    withSubscriptions([unpaid, liveSubscription])
    expect(await invoke(billing.api.getBilling)(makeCtx(), {})).toMatchObject({ subscription: { id: 'sub_1' } })
    withSubscriptions([unpaid])
    expect(await invoke(billing.api.getBilling)(makeCtx(), {})).toMatchObject({ subscription: null })
  })

  it('keeps what a former provider\'s plan gives through a refresh, until that plan ends', async () => {
    const billing = make()
    const reports = { benefitId: 'local:reports', type: 'feature_flag', metadata: { feature: 'reports' } }
    const written = async (subscriptions: Array<Record<string, unknown>>, cached: Record<string, unknown> | null) => {
      withSubscriptions(subscriptions)
      const calls: Array<Record<string, unknown>> = []
      const ctx = makeCtx() as unknown as { runQuery: (ref: string, args: unknown) => Promise<unknown>, runMutation: (ref: string, args: Record<string, unknown>) => Promise<unknown> }
      const { runQuery } = ctx
      ctx.runQuery = async (ref, args) => (ref === 'ref:getByUser' ? cached : runQuery(ref, args))
      ctx.runMutation = async (ref, args) => void (ref === 'ref:ledger.setPlanState' && calls.push(args))
      await invoke(billing.api.syncEntitlements)(ctx, {})
      return (calls[0]!.benefits as Array<{ benefitId: string }>).map(benefit => benefit.benefitId)
    }
    const former = { ...liveSubscription, provider: 'stripe', productId: 'price_former' }
    const cached = { activeProductIds: ['price_former'], benefits: [reports], meters: [] }
    expect(await written([former], cached)).toEqual(['local:reports'])
    // Nothing cached for that plan: nothing of another's is taken for it.
    expect(await written([former], { ...cached, activeProductIds: ['prod_a'] })).toEqual([])
    expect(await written([{ ...former, endedAt: Date.now() - 1, status: 'ended' }], cached)).not.toContain('local:reports')
  })

  it('refuses a subscriptionId from another billing account', async () => {
    const billing = make()
    withSubscriptions()

    await expect(
      billing.cancelSubscription(makeCtx() as never, { subscriptionId: 'sub_someone_else' }),
    ).rejects.toThrow(/not on this billing account/)
    expect(api.calls).toEqual([])
  })

  it('says so when there is nothing running to change', async () => {
    const billing = make()
    withSubscriptions([])

    await expect(billing.changePlan(makeCtx() as never, { plan: 'b' }))
      .rejects.toThrow(/has none running/)
  })

  it('reports a failed provider update in this package’s own words, never the provider\'s', async () => {
    const billing = make()
    withSubscriptions()
    api.answers['PATCH subscriptions'] = json({ error: 'SubscriptionLocked', detail: 'subscription locked for ada@example.com' }, 409)

    // The provider's own message can carry a response body, and these
    // failures render straight into the UI — so the caller sees a
    // package-shaped message.
    const refusal = await billing.resumeSubscription(makeCtx() as never).catch((error: unknown) => error)
    expect(refusal).toMatchObject({ message: expect.stringMatching(/\[nuxt-backend\] Billing is temporarily unavailable/), data: { code: 'unavailable', reason: 'provider_refused' } })
    expect(String((refusal as Error).message)).not.toContain('ada@example.com')
  })

  it('says a plan change whose card was declined is not paid, and leaves another refusal as it was', async () => {
    const billing = make()
    withSubscriptions()
    api.answers['PATCH subscriptions'] = json({ error: 'PaymentFailed', detail: 'Payment failed' }, 402)
    await expect(billing.changePlan(makeCtx() as never, { plan: 'b' })).rejects.toMatchObject({ data: { code: 'not_ready', reason: 'not_paid' } })
    await expect(billing.cancelSubscription(makeCtx() as never)).rejects.toMatchObject({ data: { code: 'unavailable', reason: 'provider_refused' } })
  })
})

describe('degradation without BILLING_ACCESS_TOKEN', () => {
  /** No `accessToken`, and the env var is unset in the test runner. */
  function unconfigured() {
    return setupBilling(components, { email, billTo: 'user', catalog, products: { sandbox: { polar: { products: IDS, meters: {} } } } } as SetupBillingConfig)
  }

  it.each([
    ['changePlan', (b: Billing, ctx: unknown) => b.changePlan(ctx as never, { plan: 'b' })],
    ['cancelSubscription', (b: Billing, ctx: unknown) => b.cancelSubscription(ctx as never)],
    ['uncancelSubscription', (b: Billing, ctx: unknown) => b.uncancelSubscription(ctx as never)],
    ['pauseSubscription', (b: Billing, ctx: unknown) => b.pauseSubscription(ctx as never, { resumesAt: new Date('2026-10-01T00:00:00.000Z') })],
    ['resumeSubscription', (b: Billing, ctx: unknown) => b.resumeSubscription(ctx as never)],
    ['refundOrder', (b: Billing, ctx: unknown) => b.refundOrder(ctx as never, { orderId: 'o1', reason: 'other' })],
  ])('%s fails loudly rather than silently doing nothing', async (_name, call) => {
    const billing = unconfigured()
    withSubscriptions()

    // An admin, so refundOrder gets past who is asking to the missing token.
    await expect(call(billing, makeCtx({ ...signedIn, role: 'admin' }))).rejects.toThrow(/BILLING_ACCESS_TOKEN/)
    expect(api.calls).toEqual([])
  })

  it('history reads degrade to null instead of throwing', async () => {
    const billing = unconfigured()
    const ctx = makeCtx()

    expect(await billing.getOrders(ctx as never)).toBeNull()
    expect(await billing.getInvoiceUrl(ctx as never, 'order_1')).toBeNull()
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:records.ordersOf', expect.anything())
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:records.orderOf', expect.anything())
    expect(api.calls).toEqual([])
  })

  it('history reads ask who is calling before they say billing is not configured', async () => {
    const billing = unconfigured()
    for (const read of [() => billing.getOrders(makeCtx(null) as never), () => billing.getInvoiceUrl(makeCtx(null) as never, 'order_1'), () => billing.getUsageHistory(makeCtx(null) as never)]) {
      await expect(read()).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    }
  })

  it('checkout fails loudly without a token', async () => {
    const billing = unconfigured()

    await expect(
      invoke(billing.api.createCheckout)(makeCtx(), {
        plan: 'a', origin: 'https://app', successUrl: 'https://app/done',
      }),
    ).rejects.toThrow(/BILLING_ACCESS_TOKEN/)
    expect(api.calls).toEqual([])
  })

  it('discount management fails loudly without a token', async () => {
    const billing = unconfigured()

    await expect(billing.discounts.list()).rejects.toThrow(/BILLING_ACCESS_TOKEN/)
    await expect(billing.discounts.remove('disc_1')).rejects.toThrow(/BILLING_ACCESS_TOKEN/)
    expect(api.calls).toEqual([])
  })
})

describe('rate limiting', () => {
  function limiter(ok = true) {
    return { limit: vi.fn(async () => ({ ok })) }
  }

  it('burns the billingSync limit keyed by the billing entity for a plan change, and by the caller for a cancellation', async () => {
    const rateLimiter = limiter()
    const billing = make({ rateLimiter })
    withSubscriptions()
    const ctx = makeCtx()

    // Spent before the plan is even looked up: this one is outside the catalog.
    await billing.changePlan(ctx as never, { plan: 'elsewhere' }).catch(() => null)
    expect(rateLimiter.limit).toHaveBeenLastCalledWith(ctx, 'billingSync', { key: 'u1', throws: true })
    await billing.cancelSubscription(ctx as never)
    // The caller's own subject: in a workspace, no one else's calls drain the bucket a way out spends.
    expect(rateLimiter.limit).toHaveBeenLastCalledWith(ctx, 'billingSync', { key: (await ctx.auth.getUserIdentity())!.subject, throws: true })
  })

  it.each([
    ['plan change', (b: Billing, ctx: unknown) => b.changePlan(ctx as never, { plan: 'b' })],
    ['invoice read', (b: Billing, ctx: unknown) => b.getInvoiceUrl(ctx as never, 'order_1')],
  ])('a tripped limit stops the %s before it reaches the provider', async (_name, call) => {
    const rateLimiter = limiter(false)
    const billing = make({ rateLimiter })
    withSubscriptions()
    const ctx = makeCtx()

    await expect(call(billing, ctx)).rejects.toThrow(/Too many/)
    expect(api.calls).toEqual([])
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:records.ordersOf', expect.anything())
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:records.orderOf', expect.anything())
  })

  it('reads the orders, the backend\'s own records, whatever the billingSync bucket says', async () => {
    const billing = make({ rateLimiter: limiter(false) })
    withSubscriptions()
    records.answers['records.ordersOf'] = { page: [], isDone: true, continueCursor: '' }
    const ctx = makeCtx()

    await billing.getOrders(ctx as never)
    expect(ctx.runQuery).toHaveBeenCalledWith('ref:records.ordersOf', expect.anything())
  })

  it('a structural limiter\'s wait that is no number is dropped, and the call still refuses as rate_limited', async () => {
    const billing = make({ rateLimiter: { limit: vi.fn(async () => ({ ok: false, retryAfter: Number.NaN })) } as never })
    withSubscriptions()

    await expect(billing.cancelSubscription(makeCtx() as never))
      .rejects.toMatchObject({ data: { code: 'rate_limited', limit: 'billingSync' } })
    expect(api.calls).toEqual([])
  })

  it('checkout is throttled on the same limit', async () => {
    const rateLimiter = limiter(false)
    const billing = make({ rateLimiter })

    await expect(
      invoke(billing.api.createCheckout)(makeCtx(), {
        plan: 'a', origin: 'https://app', successUrl: 'https://app/done',
      }),
    ).rejects.toThrow(/Too many checkouts/)
    expect(api.calls).toEqual([])
  })

  it('stays unthrottled with no limiter configured (the zero-config scaffold)', async () => {
    const billing = make()
    withSubscriptions()

    await billing.resumeSubscription(makeCtx() as never)

    expect(patched()).toHaveLength(1)
  })
})

describe('orders & invoices', () => {
  /** An order as the records keep it. */
  const order = { orderId: 'order_1', entityId: 'u1', customerId: 'cus_1', checkoutId: 'co_1', metadata: { openedBy: 'u1' }, reason: 'subscription_create', paidAt: Date.parse('2026-01-02T03:04:05.000Z'), periodStart: 1, periodEnd: 2, status: 'paid', amount: 2400, currency: 'usd', productId: 'prod_a', subscriptionId: 'sub_1', taxAmount: null, refundedAmount: 0, invoiceNumber: 'INV-1' }

  it('reads the entity’s own orders from the records, as plain JSON', async () => {
    const billing = make()
    records.answers['records.ordersOf'] = { page: [order], isDone: true, continueCursor: 'end' }
    const ctx = makeCtx()

    const page = await billing.getOrders(ctx as never, { limit: 25 })

    expect(ctx.runQuery).toHaveBeenCalledWith('ref:records.ordersOf', { entityId: 'u1', paginationOpts: { cursor: null, numItems: 25 } })
    // Field by field: the customer's and the checkout's ids, and what the checkout carried, stay on the server.
    expect(page!.items[0]).toStrictEqual({
      id: 'order_1',
      reason: 'subscription_create',
      status: 'paid',
      amount: 2400,
      taxAmount: null,
      refundedAmount: 0,
      currency: 'usd',
      paidAt: Date.parse('2026-01-02T03:04:05.000Z'),
      periodStart: 1,
      periodEnd: 2,
      productId: 'prod_a',
      name: 'A',
      subscriptionId: 'sub_1',
      invoiceNumber: 'INV-1',
      hasInvoice: true,
    })
    expect(page!.nextCursor).toBeUndefined()
    expect(api.calls).toEqual([])
  })

  it('clamps the page size and hands back a next cursor', async () => {
    const billing = make()
    records.answers['records.ordersOf'] = { page: [], isDone: false, continueCursor: 'next-1' }
    const ctx = makeCtx()

    const page = await billing.getOrders(ctx as never, { limit: 5000 })

    expect(ctx.runQuery).toHaveBeenCalledWith('ref:records.ordersOf', expect.objectContaining({ paginationOpts: { cursor: null, numItems: 100 } }))
    expect(page!.nextCursor).toBe('next-1')
  })

  it('follows a cursor back to the records', async () => {
    const billing = make()
    records.answers['records.ordersOf'] = { page: [], isDone: true, continueCursor: 'end' }
    const ctx = makeCtx()

    await billing.getOrders(ctx as never, { cursor: 'next-1' })

    expect(ctx.runQuery).toHaveBeenCalledWith('ref:records.ordersOf', expect.objectContaining({ paginationOpts: expect.objectContaining({ cursor: 'next-1' }) }))
  })

  it('returns an empty page — not null — when nothing was ever charged', async () => {
    const billing = make()
    records.answers['records.ordersOf'] = { page: [], isDone: true, continueCursor: 'end' }

    expect(await billing.getOrders(makeCtx() as never)).toStrictEqual({ items: [], pagination: { totalCount: 0, maxPage: 1 } })
    expect(api.calls).toEqual([])
  })

  it('getInvoiceUrl returns the provider URL for the entity’s own order', async () => {
    const billing = make()
    records.answers['records.orderOf'] = order

    expect(await billing.getInvoiceUrl(makeCtx() as never, 'order_1')).toStrictEqual({ url: 'https://invoices/1.pdf' })
  })

  it('getInvoiceUrl refuses an order of another billing account, and one the records do not hold, the same way', async () => {
    const billing = make()
    records.answers['records.orderOf'] = { ...order, entityId: 'org-0' }
    const foreign = await billing.getInvoiceUrl(makeCtx() as never, 'order_1').catch((error: unknown) => error) as { data: unknown, message: string }
    records.answers['records.orderOf'] = null
    const absent = await billing.getInvoiceUrl(makeCtx() as never, 'order_nope').catch((error: unknown) => error) as { data: unknown, message: string }

    expect(foreign.data).toEqual({ code: 'forbidden', reason: 'not_owner' })
    expect([absent.data, absent.message]).toEqual([foreign.data, foreign.message])
    expect(api.calls).toEqual([])
  })

  it('getInvoiceUrl asks for generation and reports “not yet” when no PDF exists', async () => {
    const billing = make()
    records.answers['records.orderOf'] = order
    api.answers['GET orders/order_1'] = { ...polarOrder, is_invoice_generated: false }

    expect(await billing.getInvoiceUrl(makeCtx() as never, 'order_1')).toBeNull()
    expect(called('POST', 'orders/order_1/invoice')).toHaveLength(1)
    expect(called('GET', 'orders/order_1/invoice')).toEqual([])
  })
})

describe('refunds', () => {
  const adminCtx = () => makeCtx({ ...signedIn, role: 'admin' })
  const order = { orderId: 'order_1', entityId: 'u1', paidAt: 1, status: 'paid', amount: 2400, currency: 'usd', productId: 'prod_pack', subscriptionId: null, taxAmount: null, refundedAmount: 0 }
  const refunds = () => called('POST', 'refunds').map(call => call.body)

  beforeEach(() => {
    records.answers['records.orderOf'] = order
    records.answers['records.askRefund'] = { state: 'asked', key: 'refund:order_1' }
  })

  it('refunds the whole refundable amount by default', async () => {
    const billing = make()

    const refund = await billing.refundOrder(adminCtx() as never, { orderId: 'order_1', reason: 'customer_request' })

    expect(refunds()).toEqual([{ order_id: 'order_1', amount: 2400, reason: 'customer_request', revoke_benefits: false }])
    expect(refund).toStrictEqual({
      id: 'ref_1',
      kind: 'refund',
      orderId: 'order_1',
      status: 'succeeded',
      reason: 'customer_request',
      amount: 2400,
      currency: 'usd',
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    })
  })

  it('passes an explicit partial amount and the reason through', async () => {
    const billing = make()

    await billing.refundOrder(adminCtx() as never, { orderId: 'order_1', amount: 500, reason: 'duplicate' })

    expect(refunds()).toEqual([expect.objectContaining({ amount: 500, reason: 'duplicate' })])
  })

  it('refuses an order with nothing left to refund', async () => {
    const billing = make()
    records.answers['records.orderOf'] = { ...order, refundedAmount: 2400 }
    records.answers['records.askRefund'] = { state: 'nothing_left' }

    await expect(billing.refundOrder(adminCtx() as never, { orderId: 'order_1', reason: 'other' }))
      .rejects.toThrow(/nothing left to refund/)
    expect(api.calls).toEqual([])
  })

  it('is admin-tier: a plain signed-in caller is refused', async () => {
    const billing = make()
    const ctx = makeCtx()

    await expect(billing.refundOrder(ctx as never, { orderId: 'order_1', reason: 'other' }))
      .rejects.toThrow(/for administrators/)
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:records.orderOf', expect.anything())
  })

  it('reads a comma-separated role', async () => {
    const billing = make()

    await billing.refundOrder(makeCtx({ ...signedIn, role: 'user,admin' }) as never, { orderId: 'order_1', reason: 'other' })

    expect(refunds()).toHaveLength(1)
  })

  it('reads the role fresh: a demoted admin is refused whatever their token says', async () => {
    const billing = make()
    const demoted = makeCtx({ ...signedIn, role: 'admin' }, { role: 'user' })

    await expect(billing.refundOrder(demoted as never, { orderId: 'order_1', reason: 'other' })).rejects.toThrow(/for administrators/)
    expect(demoted.runQuery).toHaveBeenCalledWith('ref:findOne', { model: 'user', where: [{ field: '_id', value: 'u1' }] })
    expect(demoted.runQuery).not.toHaveBeenCalledWith('ref:records.orderOf', expect.anything())
  })

  it('refuses an admin\'s impersonated session', async () => {
    const refusal = await make().refundOrder(makeCtx({ ...signedIn, role: 'admin', impersonatedBy: 'admin-2' }) as never, { orderId: 'order_1', reason: 'other' })
      .catch((error: unknown) => error)
    expect(getBackendError(refusal)).toMatchObject({ code: 'forbidden', data: { reason: 'impersonating' } })
    expect(api.calls).toEqual([])
  })

  it('takes a sign-in from the last ten minutes, asked of an admin only', async () => {
    const billing = make()
    const stale = { ...signedIn, authTime: Date.now() - 11 * 60_000 }
    const refusal = await billing.refundOrder(makeCtx({ ...stale, role: 'admin' }) as never, { orderId: 'order_1', reason: 'other' }).catch((error: unknown) => error)
    expect(getBackendError(refusal)).toMatchObject({ code: 'reauthentication_required' })
    // Someone who may not refund at all is told so, never asked to sign in again first.
    const plain = await billing.refundOrder(makeCtx(stale) as never, { orderId: 'order_1', reason: 'other' }).catch((error: unknown) => error)
    expect(getBackendError(plain)).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    expect(api.calls).toEqual([])
  })

  it('takes the one administrators list that `admin` names', async () => {
    // `finance` refunds here, and `admin` does not.
    await expect(make({ adminRoles: ['finance'] }).refundOrder(adminCtx() as never, { orderId: 'order_1', reason: 'other' }))
      .rejects.toThrow(/for administrators/)
    await make({ adminRoles: ['finance'] }).refundOrder(makeCtx({ ...signedIn, role: 'finance' }, { role: 'finance' }) as never, { orderId: 'order_1', reason: 'other' })
    expect(refunds()).toHaveLength(1)
  })
})

describe('discounts', () => {
  it('lists one page at a time and hands back a next cursor', async () => {
    const billing = make()
    api.answers['GET discounts'] = { items: Array.from({ length: 30 }, (_, index) => ({ id: `disc_${index}`, code: index === 0 ? 'SAVE10' : null, metadata: { key: index === 0 ? 'launch' : `other${index}` } })), pagination: { total_count: 30, max_page: 1 } }

    const page = await billing.discounts.list({ query: 'launch', limit: 10 })

    expect(page.items).toEqual([{ id: 'disc_0', code: 'SAVE10', key: 'launch' }])
    const all = await billing.discounts.list({ limit: 10 })
    expect(all.items).toHaveLength(10)
    expect(all.nextCursor).toBe('2')
    expect('create' in billing.discounts).toBe(false)
  })

  it('removes a discount by id', async () => {
    const billing = make()

    await billing.discounts.remove('disc_1')

    expect(called('DELETE', 'discounts/disc_1')).toHaveLength(1)
  })

  it('refuses a failed removal as unavailable, without the provider\'s words', async () => {
    const billing = make()
    api.answers['DELETE discounts/disc_x'] = json({ detail: 'not found' }, 422)

    const refusal = await billing.discounts.remove('disc_x').catch((error: unknown) => error)
    expect(refusal).toMatchObject({ data: { code: 'unavailable', service: 'billing', reason: 'provider_refused' } })
    expect(String(refusal)).not.toContain('not found')
  })
})

describe('checkout customization', () => {
  const landing = { origin: 'https://app', successUrl: 'https://app/done' }

  it('refuses a second plan while the entity holds one, before the provider hears of it', async () => {
    const billing = make()
    withSubscriptions([liveSubscription])

    const refused = await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'b', ...landing }).catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'forbidden', data: { reason: 'already_subscribed' }, message: 'This account already has a plan. Switch plans instead of subscribing again.' })
    expect(opened()).toEqual([])

    // A pack is still on sale.
    await invoke(billing.api.createCheckout)(makeCtx(), { pack: 'pack', ...landing })
    expect(opened()).toHaveLength(1)
  })

  it('sells a plan to an entity whose running one is at a former provider', async () => {
    const billing = make()
    withSubscriptions([{ ...liveSubscription, provider: 'stripe', subscriptionId: 'sub_former', productId: 'price_a' }])
    await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'b', ...landing })
    expect(opened()).toHaveLength(1)
  })

  it('sells a plan once the held one ended, and any plan with multipleSubscriptions', async () => {
    const ended = make()
    withSubscriptions([endedSubscription])
    await invoke(ended.api.createCheckout)(makeCtx(), { plan: 'b', ...landing })

    const multiple = make({ multipleSubscriptions: true })
    withSubscriptions([liveSubscription])
    await invoke(multiple.api.createCheckout)(makeCtx(), { plan: 'b', ...landing })
    expect(opened()).toHaveLength(2)
  })

  it.each([
    ['https://app/done', 'https://app/done?checkout_return=ret-1'],
    ['https://app/settings?tab=plan', 'https://app/settings?tab=plan&checkout_return=ret-1'],
    ['https://app/settings?tab=plan#billing', 'https://app/settings?tab=plan&checkout_return=ret-1#billing'],
    ['https://app/done?', 'https://app/done?checkout_return=ret-1'],
    // An app's own id, under the name the provider suggests, stays as written beside the package's.
    ['https://app/done?checkout_id={CHECKOUT_ID}', 'https://app/done?checkout_id={CHECKOUT_ID}&checkout_return=ret-1'],
    ['https://app/done?checkout_id=mine', 'https://app/done?checkout_id=mine&checkout_return=ret-1'],
    // One that already carries the package's parameter keeps it, moved last: an app's own parameters stay before it.
    ['https://app/done?checkout_return={CHECKOUT_ID}', 'https://app/done?checkout_return={CHECKOUT_ID}'],
    ['https://app/done?checkout_return={CHECKOUT_ID}&status=receipt#top', 'https://app/done?status=receipt&checkout_return={CHECKOUT_ID}#top'],
    // Its name encoded is the same parameter, moved last as written.
    ['https://app/done?%63heckout_return=return-1&status=receipt', 'https://app/done?status=receipt&%63heckout_return=return-1'],
    // A name that does not decode is no marker: it stays where it is.
    ['https://app/done?%E0%A4%A=1', 'https://app/done?%E0%A4%A=1&checkout_return=ret-1'],
  ])('sends %s back with the checkout\'s return id: %s', async (successUrl, sent) => {
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('ret-1' as never)
    const billing = make()
    await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'a', origin: 'https://app', successUrl })
    // The braces stay as written: never percent-encoded.
    expect(opened()[0]).toMatchObject({ success_url: sent })
  })

  it('pays in a currency the catalog prices the product in', async () => {
    const billing = make()
    await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'a', ...landing, currency: 'USD' })
    expect(opened()[0]).toMatchObject({ currency: 'usd' })
    const refused = await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'a', ...landing, currency: 'eur' }).catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'invalid_input', data: { field: 'currency' } })
  })

  it('opens the checkout for the entity\'s own customer, made first when there is none, with the locale and the return URL', async () => {
    const billing = make()

    const result = await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'a', ...landing, locale: 'fr' })

    expect(result).toStrictEqual({ url: 'https://checkout/1' })
    expect(opened()[0]).toMatchObject({
      products: ['prod_a'],
      customer_id: 'cus_1',
      // Back with the checkout's return id.
      success_url: expect.stringMatching(/^https:\/\/app\/done\?checkout_return=/),
      // The payload has a real `locale` field — no query-string patching.
      locale: 'fr',
      allow_discount_codes: true,
      metadata: expect.objectContaining({ entity_id: 'u1' }),
    })
    expect(opened()[0]).not.toHaveProperty('external_customer_id')

    // Before its first checkout the entity has no customer: it is made at the account's own address, whatever one the client sends.
    records.customer = null
    await invoke(billing.api.createCheckout)(makeCtx(), { plan: 'a', ...landing, prefill: { email: 'someone-else@example.com' } })
    expect(called('POST', 'customers').map(call => call.body)).toEqual([{ external_id: 'u1', email: 'u1@example.com', metadata: { entity_id: 'u1', kind: 'user' } }])
    expect(opened()[1]).toMatchObject({ customer_id: 'cus_team' })
    for (const field of ['external_customer_id', 'customer_email']) expect(opened()[1]).not.toHaveProperty(field)
  })

  it('allows discount codes by default and can turn them off', async () => {
    const billing = make()

    await invoke(billing.api.createCheckout)(makeCtx(), { ...landing, plan: 'a', allowDiscountCodes: false })

    expect(opened()[0]).toMatchObject({ allow_discount_codes: false })
    expect(opened()[0]).not.toHaveProperty('discount_id')
  })
})

describe('one trial per owner, across workspaces', () => {
  const sent = { plan: 'a', origin: 'https://app', successUrl: 'https://app/done' }
  const owner = { userId: 'u1', email: 'u1@example.com', name: 'Ada', emailVerified: true }

  function workspaceBilling(profile: Record<string, unknown>, extra: Partial<SetupBillingConfig> = {}) {
    const billing = make({ billTo: 'workspace', ...extra })
    records.customer = null
    records.answers.entityProfile = { name: 'Acme', owner, ownedEntityIds: ['org-0', 'org-1'], ...profile }
    return { billing, ctx: makeCtx() }
  }

  it('starts no second trial for an owner who trialed on any workspace they own', async () => {
    const { billing, ctx } = workspaceBilling({})
    withSubscriptions([{ ...endedSubscription, entityId: 'org-0', trialEnd: Date.UTC(2026, 0, 15) }], 'org-0')

    // Neither the product's own trial nor one the server grants.
    await billing.checkout(ctx as never, { ...sent, trial: { interval: 'day', count: 14 } })

    expect(ctx.runQuery).toHaveBeenCalledWith('ref:entityProfile', { entityId: 'org-1' })
    expect(opened()[0]).toMatchObject({ allow_trial: false, customer_id: 'cus_team' })
    // Its customer is made with the workspace's name and owner.
    expect(called('POST', 'customers').map(call => call.body)).toEqual([{ type: 'team', external_id: 'org-1', name: 'Acme', owner: { email: 'u1@example.com', name: 'Ada' }, metadata: { entity_id: 'org-1', kind: 'workspace' } }])
    expect(opened()[0]).not.toHaveProperty('trial_interval')
  })

  it('makes the workspace\'s customer with the address the app prefills, where it does', async () => {
    const { billing, ctx } = workspaceBilling({})
    await billing.checkout(ctx as never, { ...sent, prefill: { email: 'delivered+accounts@resend.dev' } })
    await billing.checkout(ctx as never, { ...sent, prefill: { name: 'Accounts' } })
    expect(called('POST', 'customers').map(call => call.body.owner)).toEqual([{ email: 'delivered+accounts@resend.dev' }, { email: 'u1@example.com', name: 'Accounts' }])
  })

  // The customer outlives the checkout: whoever holds its owner's address reaches it at Polar.
  it('leaves an address a client sent out of the workspace\'s customer', async () => {
    const { billing, ctx } = workspaceBilling({})
    await invoke(billing.api.createCheckout)(ctx, { ...sent, prefill: { email: 'someone-else@example.com' } })
    expect(called('POST', 'customers').map(call => call.body.owner)).toEqual([{ email: 'u1@example.com', name: 'Ada' }])
  })

  it('makes the workspace\'s customer with the billing address the app\'s own resolver names', async () => {
    const { billing, ctx } = workspaceBilling({}, { resolveEntity: async () => ({ id: 'org-1', kind: 'workspace', email: 'delivered+studio@resend.dev' }) })
    await billing.checkout(ctx as never, sent)
    expect(called('POST', 'customers').map(call => call.body)).toEqual([expect.objectContaining({ name: 'Acme', owner: { email: 'delivered+studio@resend.dev' } })])
  })

  it('keeps the plan\'s own trial for an owner who never had one', async () => {
    const { billing, ctx } = workspaceBilling({}, { catalog: { ...catalog, plans: { ...catalog.plans, a: { ...catalog.plans!.a!, trial: { interval: 'day', count: 14 } } } } })

    await invoke(billing.api.createCheckout)(ctx, sent)

    expect(opened()[0]).toMatchObject({ allow_trial: true, trial_interval: 'day', trial_interval_count: 14 })
  })

  // The trial record is the owner's, kept by their user id: deleting the
  // workspace that trialed, or handing it to someone else, leaves no
  // subscription behind to read, and still no second trial.
  it('starts no second trial when the owner\'s recorded trial outlived the workspace that ran it', async () => {
    const { billing, ctx } = workspaceBilling({ ownedEntityIds: ['org-1'] })
    records.answers.claimTrial = false

    await billing.checkout(ctx as never, { ...sent, trial: { interval: 'day', count: 7 } })

    expect(ctx.runMutation).toHaveBeenCalledWith('ref:claimTrial', { ownerUserId: 'u1', entityId: 'org-1', holdMs: 3_900_000 })
    expect(opened()[0]).toMatchObject({ allow_trial: false })
  })

  it('holds the owner\'s trial only for a checkout that offers one', async () => {
    const { billing, ctx } = workspaceBilling({})

    await invoke(billing.api.createCheckout)(ctx, sent)
    expect(ctx.runMutation).not.toHaveBeenCalledWith('ref:claimTrial', expect.anything())

    await billing.checkout(ctx as never, { ...sent, trial: { interval: 'day', count: 7 } })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:claimTrial', expect.objectContaining({ ownerUserId: 'u1', entityId: 'org-1' }))
  })
})

// The browser chooses which catalog product to buy and nothing else: what is
// sold, where the buyer lands and the metadata keys the package reads back
// are the server's. Each refusal names its field
// and comes before the provider is asked.
describe('server-authoritative checkout', () => {
  const sent = { plan: 'a', origin: 'https://app', successUrl: 'https://app/done' }

  /** The refusal a checkout with these extra arguments meets, and that the provider never heard of it. */
  async function refusal(extra: Record<string, unknown>, billing = make(), ctx: ReturnType<typeof makeCtx> = makeCtx()) {
    const error = await invoke(billing.api.createCheckout)(ctx, { ...sent, ...extra }).catch((caught: unknown) => caught)
    expect(api.calls).toEqual([])
    return (error as { data?: unknown }).data
  }

  it('sells only the catalog\'s items, one at a time, refusing on the field that names another', async () => {
    // One item: a plan and a pack together are two.
    expect(await refusal({ pack: 'pack' })).toEqual({ code: 'invalid_input', field: 'pack' })
    expect(await refusal({ plan: undefined, pack: 'elsewhere' })).toEqual({ code: 'invalid_input', field: 'pack' })
    expect(await refusal({ plan: 'elsewhere' })).toEqual({ code: 'invalid_input', field: 'plan' })
    expect(await refusal({ plan: undefined })).toEqual({ code: 'invalid_input', field: 'plan' })
    // The plan sells monthly only.
    expect(await refusal({ interval: 'year' })).toEqual({ code: 'invalid_input', field: 'interval' })
    // A pack sells by its own key.
    await invoke(make().api.createCheckout)(makeCtx(), { ...sent, plan: undefined, pack: 'pack' })
    expect(opened()[0]).toMatchObject({ products: ['prod_pack'] })
  })

  it('says how to sell a catalog plan with no id yet, and that no catalog sells nothing', async () => {
    // A key with no id for the provider billed is no product of the catalog yet: the refusal says how to sell it (review of A3b1).
    const unsynced = make({ catalog: { ...catalog, plans: { ...catalog.plans, c: { name: 'C', prices: { month: 2900 } } } } })
    const outside = await invoke(unsynced.api.createCheckout)(makeCtx(), { ...sent, plan: 'c' }).catch((caught: Error) => caught)
    expect((outside as Error).message).toContain('`npx nuxt-backend billing sync` has written its id for the provider BILLING_PROVIDER names')
    // No catalog at all sells nothing yet: the app's to fix, not the buyer's.
    expect(await refusal({}, make({ catalog: undefined, products: undefined }))).toMatchObject({ code: 'not_ready', reason: 'no_catalog' })
  })

  it('sends the buyer back only to the site or a trusted origin', async () => {
    expect(await refusal({ successUrl: 'https://attacker.example/landing' })).toEqual({ code: 'invalid_input', field: 'successUrl' })
    expect(await refusal({ origin: 'https://attacker.example' })).toEqual({ code: 'invalid_input', field: 'origin' })
    expect(await refusal({ successUrl: 'javascript:alert(1)' })).toEqual({ code: 'invalid_input', field: 'successUrl' })
    // Same host, another scheme: another origin.
    expect(await refusal({ successUrl: 'http://app/done' })).toEqual({ code: 'invalid_input', field: 'successUrl' })
  })

  it('trusts SITE_URL\'s origin, and local origins only when they are trusted', async () => {
    vi.stubEnv('SITE_URL', 'https://shop.example/path')
    const billing = make({ trustedOrigins: [] })
    const local = { origin: 'http://localhost:3001', successUrl: 'http://localhost:3001/done' }
    await invoke(billing.api.createCheckout)(makeCtx(), { ...sent, origin: 'https://shop.example', successUrl: 'https://shop.example/billing?ok=1' })
    expect(opened()).toHaveLength(1)
    api.calls = []
    expect(await refusal(local, billing)).toEqual({ code: 'invalid_input', field: 'origin' })
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    await expect(invoke(billing.api.createCheckout)(makeCtx(), { ...sent, ...local })).resolves.toEqual({ url: 'https://checkout/1' })
    // A .localhost name a local HTTPS proxy serves is as local as a loopback port.
    const proxied = { origin: 'https://nuxt-backend.localhost', successUrl: 'https://nuxt-backend.localhost/done' }
    await expect(invoke(billing.api.createCheckout)(makeCtx(), { ...sent, ...proxied })).resolves.toEqual({ url: 'https://checkout/1' })
    api.calls = []
    expect(await refusal({ origin: 'https://nuxt-backend.localhost.evil.com', successUrl: 'https://nuxt-backend.localhost.evil.com/done' }, billing)).toEqual({ code: 'invalid_input', field: 'origin' })
  })

  it('refuses the metadata keys the package reads back, in any case, and oversized metadata', async () => {
    for (const key of ['userId', 'UserID', 'gift', 'giftId', 'recipientEmail', 'purchaserUserId', 'giftRecipient', 'referralId', 'REFERRALID', 'utm_source']) {
      expect(await refusal({ metadata: { [key]: 'x' } }), key).toEqual({ code: 'invalid_input', field: 'metadata' })
    }
    expect(await refusal({ metadata: { ['k'.repeat(41)]: 'x' } })).toEqual({ code: 'invalid_input', field: 'metadata' })
    for (const key of ['entity_id]', 'a[b', '[']) expect(await refusal({ metadata: { [key]: 'x' } }), key).toEqual({ code: 'invalid_input', field: 'metadata' })
    expect(await refusal({ metadata: { note: 'x'.repeat(501) } })).toEqual({ code: 'invalid_input', field: 'metadata' })
    expect(await refusal({ metadata: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v'])) }))
      .toEqual({ code: 'invalid_input', field: 'metadata' })
  })

  it('takes no trial and no provider id from a client: its arguments name neither', () => {
    const args = Object.keys(JSON.parse((make().api.createCheckout as unknown as { exportArgs: () => string }).exportArgs()).value)
    expect(args).toContain('plan')
    for (const name of ['trial', 'discountId', 'productIds', 'subscriptionId']) expect(args).not.toContain(name)
  })

  it('records the digital-content consent of a pack by the server\'s clock, and refuses an unticked box', async () => {
    const pack = { plan: undefined, pack: 'pack' }
    expect(await refusal({ ...pack, digitalConsent: false })).toEqual({ code: 'invalid_input', field: 'digitalConsent' })
    // The proof's keys are the server's: a client that writes its own is refused.
    for (const key of Object.values(CONSENT_METADATA_KEYS)) expect(await refusal({ ...pack, metadata: { [key]: '2020-01-01' } })).toEqual({ code: 'invalid_input', field: 'metadata' })

    const before = Date.now()
    await invoke(make().api.createCheckout)(makeCtx(), { ...sent, ...pack, digitalConsent: true })
    const metadata = opened()[0]!.metadata as Record<string, string>
    const proof = consentOfOrder(metadata)!
    expect(proof.version).toBe(DIGITAL_CONSENT.version)
    expect(proof.at).toBeGreaterThanOrEqual(before)
    expect(proof.at).toBeLessThanOrEqual(Date.now())
    expect(metadata).toMatchObject({ entity_id: 'u1', openedBy: 'u1' })

    // Left out, the checkout carries none.
    await invoke(make().api.createCheckout)(makeCtx(), { ...sent, ...pack })
    expect(consentOfOrder(opened().at(-1)!.metadata as Record<string, string>)).toBeNull()
  })

  it('records a plan\'s consent with the checkout and its renewal proof, and refuses an unticked box and digital content\'s', async () => {
    for (const digitalConsent of [false, 'content']) expect(await refusal({ digitalConsent }), String(digitalConsent)).toEqual({ code: 'invalid_input', field: 'digitalConsent' })
    const proofs = (ctx: ReturnType<typeof makeCtx>) => ctx.runMutation.mock.calls.filter(([name]) => name === 'ref:lifecycle.recordConsent').map(([, args]) => args)
    const asked = makeCtx()
    await invoke(make().api.createCheckout)(asked, { ...sent, digitalConsent: true })
    expect(consentOfOrder(opened()[0]!.metadata as Record<string, string>)).toMatchObject({ version: PLAN_CONSENT.version, endsWithdrawal: false })
    expect(proofs(asked)).toEqual([expect.objectContaining({ startConsent: PLAN_CONSENT.version })])

    const plain = makeCtx()
    await invoke(make().api.createCheckout)(plain, sent)
    expect(proofs(plain)).toEqual([expect.not.objectContaining({ startConsent: expect.anything() })])
  })

  it('keeps the app\'s own metadata and flattens campaign attribution into utm_* keys', async () => {
    const billing = make()

    await invoke(billing.api.createCheckout)(makeCtx(), {
      ...sent,
      metadata: { plan_page: 'pricing' },
      utm: { source: '  newsletter ', medium: '', campaign: 'c'.repeat(150), content: 'hero', term: `${'t'.repeat(99)}🎨` },
    })

    expect(opened()[0]!.metadata).toStrictEqual({
      plan_page: 'pricing',
      // Who opened it, for an abandoned checkout's lifecycle email.
      openedBy: 'u1',
      utm_source: 'newsletter',
      utm_campaign: 'c'.repeat(100),
      utm_content: 'hero',
      utm_term: 't'.repeat(99),
      // The entity every delivery of the order carries back.
      entity_id: 'u1',
      // The checkout's own key, which tells what the app sold.
      checkout_key: expect.any(String),
    })
    // No trial the client could have asked for.
    expect(opened()[0]).not.toHaveProperty('trial_interval')
  })

  it('applies a discount code on the created session, through its client secret', async () => {
    const billing = make()

    const result = await invoke(billing.api.createCheckout)(makeCtx(), { ...sent, allowDiscountCodes: false, discountCode: ' LAUNCH20 ' })

    expect(result).toEqual({ url: 'https://checkout/1' })
    // A code applied up front needs codes allowed.
    expect(opened()[0]).toMatchObject({ allow_discount_codes: true })
    expect(called('PATCH', 'checkouts/client/cs_1').map(call => call.body)).toEqual([{ discount_code: 'LAUNCH20' }])
  })

  it('refuses a code the provider refuses as invalid_input, and a failure as unavailable', async () => {
    const billing = make()
    api.answers['PATCH checkouts/client/cs_1'] = json({ detail: 'LAUNCH20' }, 422)
    await expect(invoke(billing.api.createCheckout)(makeCtx(), { ...sent, discountCode: 'LAUNCH20' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'discountCode' } })

    api.answers['PATCH checkouts/client/cs_1'] = json({ detail: 'down' }, 503)
    await expect(invoke(billing.api.createCheckout)(makeCtx(), { ...sent, discountCode: 'LAUNCH20' }))
      .rejects.toMatchObject({ data: { code: 'unavailable', reason: 'provider_refused' } })

    api.calls = []
    expect(await refusal({ discountCode: 'X'.repeat(65) }, billing)).toEqual({ code: 'invalid_input', field: 'discountCode' })
  })

  it('lets server code grant a trial of at most 30 days, or remove the plan\'s own', async () => {
    const billing = make()
    const checkout = (trial: unknown) => billing.checkout(makeCtx() as never, { ...sent, trial: trial as never })

    await checkout({ interval: 'day', count: 30 })
    expect(opened().at(-1)).toMatchObject({ allow_trial: true, trial_interval: 'day', trial_interval_count: 30 })
    await checkout({ interval: 'week', count: 4 })
    expect(opened().at(-1)).toMatchObject({ allow_trial: true, trial_interval: 'day', trial_interval_count: 28 })
    await checkout(false)
    expect(opened().at(-1)).toMatchObject({ allow_trial: false })

    api.calls = []
    // A month is a calendar month at the provider, up to 31 days: no months.
    for (const trial of [{ interval: 'day', count: 31 }, { interval: 'week', count: 5 }, { interval: 'month' }, { interval: 'year' }, { interval: 'day', count: 0 }, { interval: 'day', count: 1.5 }, null, 'day']) {
      await expect(checkout(trial), JSON.stringify(trial)).rejects.toMatchObject({ data: { code: 'invalid_input', field: 'trial' } })
    }
    expect(opened()).toEqual([])
  })

  it('holds server checkouts to the catalog and the site too', async () => {
    const billing = make()
    await expect(billing.checkout(makeCtx() as never, { ...sent, plan: 'elsewhere' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'plan' } })
    await expect(billing.checkout(makeCtx() as never, { ...sent, successUrl: 'https://attacker.example' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'successUrl' } })
  })

  it('switches plans only to a catalog product, before the provider is asked', async () => {
    const billing = make()
    withSubscriptions()

    await expect(invoke(billing.api.changePlan)(makeCtx(), { plan: 'elsewhere' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'plan' } })
    // The plan sells monthly only.
    await expect(invoke(billing.api.changePlan)(makeCtx(), { plan: 'b', interval: 'year' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'interval' } })
    expect(api.calls).toEqual([])
  })

  it('opens the portal with a return URL only on the site', async () => {
    const billing = make()

    await expect(invoke(billing.api.createPortal)(makeCtx(), { returnUrl: 'https://attacker.example/back' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'returnUrl' } })
    expect(api.calls).toEqual([])

    // The same call back to the site opens the portal.
    await expect(invoke(billing.api.createPortal)(makeCtx(), { returnUrl: 'https://app/settings' })).resolves.toEqual({ url: 'https://portal/1' })
    expect(called('POST', 'customer-sessions').map(call => call.body)).toEqual([{ customer_id: 'cus_1', member_id: 'mem_owner', return_url: 'https://app/settings' }])
  })

  it('refuses a signed-out caller as unauthenticated before what it sent', async () => {
    expect(await refusal({ plan: 'elsewhere', successUrl: 'https://attacker.example' }, make(), makeCtx(null))).toMatchObject({ code: 'unauthenticated' })
  })

  it('refuses metadata values that are no strings, from server code too', async () => {
    const billing = make()
    await expect(billing.checkout(makeCtx() as never, { ...sent, metadata: { seats: 3 } as never }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'metadata' } })
    expect(api.calls).toEqual([])
  })

  // The provider answers "valid or not" for every code a checkout applies:
  // unlimited, that is a way to test codes one after another.
  it('counts each refused discount code against the entity, with or without an app limiter', async () => {
    const billing = make()
    const ctx = makeCtx()
    api.answers['PATCH checkouts/client/cs_1'] = json({ detail: 'refused' }, 422)
    const fetched = vi.mocked(globalThis.fetch)

    await expect(invoke(billing.api.createCheckout)(ctx, { ...sent, discountCode: 'GUESS1' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'discountCode' } })

    expect(ctx.runMutation).toHaveBeenCalledWith('ref:reserveDiscountCode', { userId: 'u1', max: 10, windowMs: 3_600_000 })
    // Reserved before the provider heard of the checkout, and kept: the provider refused the code.
    const reserved = ctx.runMutation.mock.calls.findIndex(([ref]) => ref === 'ref:reserveDiscountCode')
    expect(ctx.runMutation.mock.invocationCallOrder[reserved]!).toBeLessThan(fetched.mock.invocationCallOrder[0]!)
    expect(ctx.runMutation).not.toHaveBeenCalledWith('ref:releaseDiscountCode', expect.anything())
  })

  it('gives the attempt back when the provider accepts the code', async () => {
    const billing = make()
    const ctx = makeCtx()

    await expect(invoke(billing.api.createCheckout)(ctx, { ...sent, discountCode: 'LAUNCH20' })).resolves.toEqual({ url: 'https://checkout/1' })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:releaseDiscountCode', { userId: 'u1', windowStart: 1_000 })
  })

  it('gives the attempt back when the checkout fails before the code is tried, or the provider is down', async () => {
    const billing = make()
    api.answers['POST checkouts'] = json({ detail: 'down' }, 503)
    const failedCreate = makeCtx()
    await expect(invoke(billing.api.createCheckout)(failedCreate, { ...sent, discountCode: 'LAUNCH20' }))
      .rejects.toMatchObject({ data: { code: 'unavailable', reason: 'provider_refused' } })
    expect(called('PATCH', 'checkouts/client/cs_1')).toEqual([])
    expect(failedCreate.runMutation).toHaveBeenCalledWith('ref:releaseDiscountCode', { userId: 'u1', windowStart: 1_000 })

    delete api.answers['POST checkouts']
    api.answers['PATCH checkouts/client/cs_1'] = json({ detail: 'down' }, 503)
    const failedApply = makeCtx()
    await expect(invoke(billing.api.createCheckout)(failedApply, { ...sent, discountCode: 'LAUNCH20' }))
      .rejects.toMatchObject({ data: { code: 'unavailable' } })
    expect(failedApply.runMutation).toHaveBeenCalledWith('ref:releaseDiscountCode', { userId: 'u1', windowStart: 1_000 })
  })

  it('refuses a discount code while the entity waits out its refused codes, before any checkout', async () => {
    const ctx = makeCtx()
    records.answers.reserveDiscountCode = { reserved: false, retryAfter: 1_200_000 }

    expect(await refusal({ discountCode: 'GUESS11' }, make(), ctx)).toEqual({ code: 'rate_limited', limit: 'discountCode', retryAfter: 1_200_000 })
    // Without a code, the same entity checks out.
    await expect(invoke(make().api.createCheckout)(ctx, sent)).resolves.toEqual({ url: 'https://checkout/1' })
  })

  it('switches plans only to a recurring plan, never a credit pack', async () => {
    const billing = make()
    withSubscriptions()

    await expect(invoke(billing.api.changePlan)(makeCtx(), { plan: 'pack' }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field: 'plan' } })
    expect(api.calls).toEqual([])
  })

  it('warns at setup about a trusted origin without its scheme', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    make({ trustedOrigins: ['https://app', 'shop.example'] })
    expect(warned).toHaveBeenCalledTimes(1)
    expect(String(warned.mock.calls[0]![0])).toContain('billing.trusted_origin_invalid')
  })
})

describe('the free plan\'s start', () => {
  it('starts nothing for a kind billing does not bill', async () => {
    const billing = make()
    const ctx = { runQuery: vi.fn(async () => null), runMutation: vi.fn(async () => null), auth: { getUserIdentity: vi.fn(async () => null) } }
    expect(await invoke(billing.api.startFreePlan)(ctx, { entityId: 'org_1', kind: 'workspace' })).toBe('not_billed')
    expect(api.calls).toEqual([])
  })
})

describe('multipleSubscriptions', () => {
  const first = liveSubscription
  const second = { ...liveSubscription, subscriptionId: 'sub_2', status: 'trialing', productId: 'prod_b', trialEnd: Date.now() + 7 * DAY }

  /** The entity's billing as `getBilling` reads it, over these records. */
  async function readBilling(billing: Billing, subscriptions: Array<Record<string, unknown>>) {
    withSubscriptions(subscriptions)
    return await invoke(billing.api.getBilling)(makeCtx(), {}) as BillingRead
  }

  it('keeps one subscription by default, in catalog keys', async () => {
    const billing = make()

    const result = await readBilling(billing, [first])

    expect(result.subscription).toMatchObject({ id: 'sub_1', plan: 'a', interval: 'month', status: 'active', pendingChange: null, resumesAt: null })
    // The neutral subscription names no provider product.
    expect(result.subscription).not.toHaveProperty('productId')
    expect(result.subscriptions).toEqual([result.subscription])
    expect(result.plan).toBe('a')
  })

  it.each(['stripe', 'dodo', 'creem'] as const)('names the paid plan %s still bills after the app changed its provider, and reads it as no plan of this one', async (provider) => {
    const former = { ...first, provider, subscriptionId: 'sub_former', productId: 'price_b_year' }
    const billing = make({ products: { sandbox: { polar: { products: IDS, meters: {} }, [provider]: { products: { 'b:year': 'price_b_year' }, superseded: { price_a_old: 'a' }, meters: {} } } } } as never)
    expect(await readBilling(billing, [former])).toMatchObject({ subscription: null, subscriptions: [], former: { provider, plan: 'b', endsAt: null } })
    // Beside a plan bought here since: both are paid.
    expect(await readBilling(billing, [former, first])).toMatchObject({ subscription: { id: 'sub_1' }, former: { provider, plan: 'b' } })
    // By an id the catalog replaced there, or one the app holds no more.
    expect((await readBilling(billing, [{ ...former, productId: 'price_a_old' }])).former).toMatchObject({ plan: 'a' })
    expect((await readBilling(billing, [{ ...former, productId: 'price_gone' }])).former).toMatchObject({ plan: null })
    // One set to end is over once its date passes; a trial past its end went on there.
    const endsAt = Date.now() + DAY
    expect((await readBilling(billing, [{ ...former, cancelAtPeriodEnd: true, currentPeriodEnd: endsAt }])).former).toEqual({ provider, plan: 'b', endsAt })
    expect((await readBilling(billing, [{ ...former, status: 'trialing', trialEnd: Date.now() - DAY }])).former).toMatchObject({ plan: 'b' })
  })

  it('names no former plan where none is paid: over, unpaid, free or this provider\'s own', async () => {
    const billing = make()
    const former = { ...first, provider: 'stripe', subscriptionId: 'sub_former', productId: 'price_a' }
    for (const row of [first, { ...former, status: 'ended', endedAt: Date.now() - DAY }, { ...former, status: 'incomplete' }, { ...former, amount: 0 }, { ...former, extra: true }, { ...former, cancelAtPeriodEnd: true, currentPeriodEnd: Date.now() - DAY }]) {
      expect((await readBilling(billing, [row])).former).toBeNull()
    }
  })

  it('lists every live one, the current one first and readable on its own', async () => {
    const billing = make({ multipleSubscriptions: true })

    const result = await readBilling(billing, [first, second])

    // Each row is mapped exactly as the single read maps its one, so both modes hand the UI the same shape.
    expect(result.subscriptions).toEqual([
      expect.objectContaining({ id: 'sub_1', pendingChange: null, resumesAt: null, plan: 'a', interval: 'month' }),
      expect.objectContaining({ id: 'sub_2', pendingChange: null, resumesAt: null, plan: 'b', interval: 'month', status: 'trialing' }),
    ])
    // Single-plan consumers keep reading the one current subscription.
    expect(result.subscription).toMatchObject({ id: 'sub_1', status: 'active' })
    expect(result.plan).toBe('a')
  })

  it('counts a paused subscription as live', async () => {
    const billing = make({ multipleSubscriptions: true })

    const result = await readBilling(billing, [{ ...first, subscriptionId: 'sub_p', status: 'paused' }])

    expect(result.subscriptions).toHaveLength(1)
    expect(result.subscription).toMatchObject({ status: 'paused' })
  })

  it('still reads no subscription — the free plan, none in this catalog — when nothing is live', async () => {
    for (const billing of [make(), make({ multipleSubscriptions: true })]) {
      for (const held of [[endedSubscription], []]) {
        expect(await readBilling(billing, held)).toMatchObject({ subscription: null, subscriptions: [], plan: null, pass: null })
      }
    }
  })

  it('excludes a trial the records have not caught up on yet', async () => {
    const billing = make({ multipleSubscriptions: true })

    // The records follow the provider's deliveries, so they can lag the
    // trial-end transition — the single-subscription read drops these, and
    // both modes have to agree on what subscribed means.
    expect((await readBilling(billing, [{ ...first, subscriptionId: 'sub_t', status: 'trialing', trialEnd: Date.parse('2020-01-01T00:00:00.000Z') }])).subscription).toBeNull()

    const live = await readBilling(billing, [{ ...first, subscriptionId: 'sub_t', status: 'trialing', trialEnd: Date.parse('2099-01-01T00:00:00.000Z') }])
    expect(live.subscription?.id).toBe('sub_t')
    expect(live.subscription?.trialEnd).toBe(Date.parse('2099-01-01T00:00:00.000Z'))
  })

  it('returns null for a claimless caller either way', async () => {
    for (const billing of [make(), make({ multipleSubscriptions: true })]) {
      withSubscriptions([first])
      expect(await invoke(billing.api.getBilling)(makeCtx(null), {})).toBeNull()
    }
  })
})

describe('scheduled changes: a plan change and a resume date', () => {
  const appliesAt = new Date('2099-02-01T00:00:00.000Z')
  const resumesAt = new Date('2099-03-01T00:00:00.000Z')
  const modifiedAt = new Date('2099-01-15T00:00:00.000Z')

  it('keeps what the update response says, so a scheduled change reads back before its webhook', async () => {
    const billing = make()
    withSubscriptions()
    api.answers['PATCH subscriptions'] = ({ body }: ApiCall) => ({ ...polarSubscription('sub_1', {}), pending_update: { product_id: body.product_id, applies_at: appliesAt.toISOString() } })
    const ctx = makeCtx()

    await billing.changePlan(ctx as never, { plan: 'b' })

    expect(ctx.runMutation).toHaveBeenCalledWith('ref:recordSubscriptionChange', {
      subscriptionId: 'sub_1',
      userId: 'u1',
      pendingChange: { productId: 'prod_b', appliesAt: appliesAt.getTime() },
      resumesAt: null,
      modifiedAt: expect.any(Number),
    })
  })

  it('keeps the resume date of a pause, and no plan change for an update that changes no product', async () => {
    const billing = make()
    withSubscriptions()
    const ctx = makeCtx()

    await billing.pauseSubscription(ctx as never, { resumesAt })

    expect(ctx.runMutation).toHaveBeenCalledWith('ref:recordSubscriptionChange', {
      subscriptionId: 'sub_1',
      userId: 'u1',
      pendingChange: null,
      resumesAt: resumesAt.getTime(),
      modifiedAt: expect.any(Number),
    })
  })

  it('joins the recorded change onto the subscriptions getBilling reads, in catalog keys and epoch ms', async () => {
    const second = { ...liveSubscription, subscriptionId: 'sub_2', productId: 'prod_b' }
    records.answers.subscriptionChanges = [{ subscriptionId: 'sub_1', pendingChange: { productId: 'prod_b', appliesAt: appliesAt.getTime() }, resumesAt: resumesAt.getTime(), modifiedAt: modifiedAt.getTime() }]
    const joined = { pendingChange: { plan: 'b', interval: 'month', appliesAt: appliesAt.getTime() }, resumesAt: resumesAt.getTime() }

    withSubscriptions([liveSubscription, endedSubscription])
    const single = makeCtx()
    const current = await invoke(make().api.getBilling)(single, {}) as BillingRead
    expect(current.subscription).toMatchObject({ id: 'sub_1', ...joined })
    // By the ids the read holds, never a capped scan of the entity's rows.
    expect(single.runQuery).toHaveBeenCalledWith('ref:subscriptionChanges', { subscriptionIds: ['sub_1'] })

    withSubscriptions([liveSubscription, second])
    const multiple = makeCtx()
    const all = (await invoke(make({ multipleSubscriptions: true }).api.getBilling)(multiple, {}) as BillingRead).subscriptions
    expect(multiple.runQuery).toHaveBeenCalledWith('ref:subscriptionChanges', { subscriptionIds: ['sub_1', 'sub_2'] })
    expect(all[0]).toMatchObject({ id: 'sub_1', ...joined })
    // A subscription nothing was recorded for reads as nothing scheduled.
    expect(all[1]).toMatchObject({ id: 'sub_2', pendingChange: null, resumesAt: null })
  })

  it('drops a record the subscription moved on from, or whose date has passed', async () => {
    const billing = make()
    const synced = Date.parse('2099-01-20T00:00:00.000Z')
    withSubscriptions([{ ...liveSubscription, providerUpdatedAt: synced }])
    const read = async (change: Record<string, unknown>) => {
      records.answers.subscriptionChanges = [{ subscriptionId: 'sub_1', ...change }]
      return (await invoke(billing.api.getBilling)(makeCtx(), {}) as BillingRead).subscription
    }
    const scheduled = { pendingChange: { productId: 'prod_b', appliesAt: appliesAt.getTime() }, resumesAt: resumesAt.getTime() }

    // Recorded before the subscription's last change: the subscription moved on.
    expect(await read({ ...scheduled, modifiedAt: modifiedAt.getTime() })).toMatchObject({ pendingChange: null, resumesAt: null })
    // Recorded at the subscription's own time: current.
    expect(await read({ ...scheduled, modifiedAt: synced })).toMatchObject({ pendingChange: { plan: 'b' } })
    // A change whose date has passed has applied; a resume date that passed, resumed.
    const past = Date.parse('2020-01-01T00:00:00.000Z')
    expect(await read({ pendingChange: { productId: 'prod_b', appliesAt: past }, resumesAt: past, modifiedAt: synced }))
      .toMatchObject({ pendingChange: null, resumesAt: null })
  })

  it('never fails an applied change when its record cannot be written, and logs it', async () => {
    const billing = make()
    withSubscriptions()
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failure = new Error('write conflict')
    records.answers.recordSubscriptionChange = () => {
      throw failure
    }

    await expect(billing.changePlan(makeCtx() as never, { plan: 'b' })).resolves.toMatchObject({ id: 'sub_1' })
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('[nuxt-backend] billing.subscription_change_unrecorded:'), failure)
  })
})

describe('usage history', () => {
  /** A spend as the records keep it. */
  const spend = { externalId: 'gen_1', at: Date.parse('2026-02-03T04:05:06.000Z'), name: 'credits', amount: 4, meterId: 'm_sum' }

  function metered(overrides: Partial<SetupBillingConfig> = {}) {
    return make({ credits: { credits: { meterId: 'm_sum', property: 'amount', unit: 'credit' } }, ...overrides } as Partial<SetupBillingConfig>)
  }

  it('reads the entity’s own spends from the records, scoped to the named meter', async () => {
    const billing = metered()
    records.answers['records.usageOf'] = { page: [spend], isDone: true, continueCursor: 'end' }
    const ctx = makeCtx()

    const page = await billing.getUsageHistory(ctx as never, { meter: 'credits', limit: 25, startTimestamp: new Date(Date.UTC(2026, 1, 1)), endTimestamp: new Date(Date.UTC(2026, 1, 28)) })

    expect(ctx.runQuery).toHaveBeenCalledWith('ref:records.usageOf', {
      userId: 'u1',
      meterId: 'm_sum',
      since: Date.UTC(2026, 1, 1),
      until: Date.UTC(2026, 1, 28) + 1,
      paginationOpts: { cursor: null, numItems: 25 },
    })
    // Dates are ISO strings, and each spend's amount is its units.
    expect(page!.items[0]).toStrictEqual({
      id: 'gen_1',
      timestamp: '2026-02-03T04:05:06.000Z',
      name: 'credits',
      units: 4,
      unit: 'credit',
      metadata: { meterId: 'm_sum' },
    })
    expect(api.calls).toEqual([])
  })

  it('reads every meter without one named, and is an empty page — not null — for an entity that never spent', async () => {
    const billing = metered()
    records.answers['records.usageOf'] = { page: [], isDone: true, continueCursor: 'end' }
    const ctx = makeCtx()

    expect(await billing.getUsageHistory(ctx as never)).toStrictEqual({ items: [], pagination: { totalCount: 0, maxPage: 1 } })
    expect(ctx.runQuery).toHaveBeenCalledWith('ref:records.usageOf', { userId: 'u1', paginationOpts: { cursor: null, numItems: expect.any(Number) } })
  })

  it('hands back a next cursor while more pages exist', async () => {
    const billing = metered()
    records.answers['records.usageOf'] = { page: [spend], isDone: false, continueCursor: 'next-3' }

    const page = await billing.getUsageHistory(makeCtx() as never, { cursor: 'next-2' })

    expect(page!.nextCursor).toBe('next-3')
  })
})

describe('registered actions', () => {
  it('every lifecycle/order function is registered for the client', () => {
    for (const name of [
      'changePlan', 'cancelPlanChange', 'cancelSubscription', 'uncancelSubscription',
      'pauseSubscription', 'resumeSubscription', 'listOrders', 'getInvoiceUrl', 'refundOrder',
    ] as const) {
      expect(make().api[name], name).toBeDefined()
    }
  })

  it('pauseSubscription takes epoch milliseconds on the wire', async () => {
    const billing = make()
    withSubscriptions()

    await invoke(billing.api.pauseSubscription)(makeCtx(), { resumesAt: Date.UTC(2026, 9, 1) })

    expect(patched()).toEqual([['sub_1', { pause_at_period_end: true, resumes_at: new Date(Date.UTC(2026, 9, 1)).toISOString() }]])
  })

  // The package's lifecycle functions cover the provider's own
  // one-subscription change and cancel actions.
  it('billing.api keeps the package\'s own actions alone', () => {
    expect(Object.keys(make().api).sort()).toEqual([
      'acceptSaveOffer', 'cancelGift', 'cancelPlanChange', 'cancelSubscription', 'changeGiftRecipient', 'changePlan', 'claimGift', 'createCheckout', 'createGiftCheckout',
      'createPortal', 'getAdminBilling', 'getAdminRevenue', 'getBilling', 'getCancelFlow', 'getCredits', 'getFeatures', 'getInvoiceUrl', 'getPricing',
      'getWithdrawal', 'handOverCustomer', 'listGifts', 'listOrders', 'listUsageEvents', 'pauseSubscription', 'refundOrder', 'rescheduleGift', 'resendGift', 'resumeSubscription',
      'resyncEntitlements', 'runBillingEffects', 'runGiftSweep', 'startFreePlan', 'syncEntitlements', 'uncancelSubscription', 'withdraw',
    ])
  })

  it('the lifecycle actions resolve nothing from the client but the target id', async () => {
    const billing = make()
    withSubscriptions()

    // No userId argument exists — the entity always comes from the caller's
    // own identity, so a client cannot cancel someone else's plan.
    expect(await invoke(billing.api.cancelSubscription)(makeCtx(), { atPeriodEnd: true })).toEqual({ canceled: true, endsAt: liveSubscription.currentPeriodEnd })
    expect(patched().map(([id]) => id)).toEqual(['sub_1'])
  })
})
