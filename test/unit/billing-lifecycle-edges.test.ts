import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import { setupBilling } from '#hub/billing'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'
import type { Catalog } from '#hub/catalog'
import { type BillingLifecycleOps, remindsItself } from '../../src/convex/billing/lifecycle'

// The lifecycle's edges, against a mocked component and a fake of Polar's
// API (as billing-lifecycle.test.ts runs it): the save offers the server
// declines to make and the ones it carries out, a withdrawal whose receipt
// can't go, a consent proof that can't be kept, an abandoned checkout known
// only by its customer, and who the soft opt-in leaves out.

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
    subscriptions: Object.fromEntries(['recordOffer', 'lastOffer', 'takeOffer', 'releaseOffer', 'recordConsent', 'confirmConsent', 'purchasedAt', 'isMarked', 'markOnce', 'recordWithdrawal', 'refundLeft', 'dropWithdrawal', 'settleWithdrawal', 'withdrawalOf', 'withdrawablePacks', 'withdrawPack', 'lifecycleConsole'].map(name => [name, ref(`lifecycle.${name}`)])),
    records: Object.fromEntries(['subscriptionsOf', 'customerOf', 'openCheckout', 'recordCheckout', 'dropCheckout'].map(name => [name, ref(`records.${name}`)])),
    ledger: { setPlanState: ref('ledger.setPlanState') },
    consents: { latest: ref('consents.latest') },
    pipeline: { planChange: ref('pipeline.planChange') },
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
const recorded: Array<{ type: string, data?: unknown, actor?: unknown, subjectId?: string }> = []
const audit = { recordBackendEvent: vi.fn(async (_ctx: unknown, event: { type: string }) => void recorded.push(event)) }

/** Free, Pro by the month and the year, Starter by the month, a retired plan, and a pack. */
const catalog: Catalog = {
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 } },
    pro: { name: 'Pro', prices: { month: 2900, year: 29000 } },
    starter: { name: 'Starter', prices: { month: 900 } },
    legacy: { name: 'Legacy', prices: { month: 1900 }, retired: true },
  },
  packs: { addon: { name: 'Priority add-on', price: 500, credits: { meter: 'credits', units: 100 } } },
}

function make(lifecycle: SetupBillingConfig['lifecycle'], extra: Partial<SetupBillingConfig> = {}) {
  return setupBilling(components, {
    email,
    audit,
    accessToken: 'oat_test',
    billTo: 'user',
    trustedOrigins: ['https://app'],
    lifecycle,
    catalog,
    products: {
      sandbox: { polar: {
        products: { 'pro': 'prod_pro', 'pro:year': 'prod_pro_year', 'starter': 'prod_starter', 'legacy': 'prod_legacy', 'addon': 'prod_addon' },
        meters: {},
        discounts: {
          flat5: { id: 'disc_flat', name: 'Five off', amountOff: { usd: 500 }, duration: 'once', productIds: ['prod_pro'] },
        },
      } },
    },
    ...extra,
  } as SetupBillingConfig)
}

/** A context whose component answers come from `answers` by reference name. */
function makeCtx(answers: Record<string, unknown> = {}, identity: object | null = signedIn) {
  const calls: Array<[string, unknown]> = []
  const answer = (name: unknown, args: unknown) => {
    calls.push([String(name), args])
    const key = String(name).replace(/^ref:/, '')
    if (key === 'findOne' && (args as { model?: string }).model === 'session') return { userId: 'u1' }
    if (key in answers) return typeof answers[key] === 'function' ? (answers[key] as (args: unknown) => unknown)(args) : answers[key]
    if (key === 'findOne') return (args as { model?: string }).model === 'user' ? { role: 'user', banned: false, email: 'u1@example.com' } : null
    if (key === 'subscriptionChanges') return []
    if (key === 'records.subscriptionsOf') return held
    if (key === 'lifecycle.withdrawablePacks') return []
    if (key === 'records.customerOf') return 'cus_1'
    if (key === 'records.openCheckout') return { kind: 'open' }
    return null
  }
  return {
    calls,
    runQuery: vi.fn(async (name: unknown, args: unknown) => answer(name, args)),
    runMutation: vi.fn(async (name: unknown, args: unknown) => answer(name, args)),
    auth: { getUserIdentity: vi.fn(async () => identity) },
  }
}

const invoke = (fn: unknown) => (ctx: unknown, args: unknown) => (fn as (ctx: unknown, args: unknown) => Promise<unknown>)(ctx, args)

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
  currentPeriodEnd: periodEnd as number | null,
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
function withSubscriptions(subscriptions: Array<Record<string, unknown>>) {
  held = subscriptions
}

/** One request to the fake Polar API. */
interface ApiCall { method: string, path: string, body: Record<string, unknown> }
const api = { calls: [] as ApiCall[], cancel: 200, read: null as string | null }
const iso = (at: unknown) => typeof at === 'number' ? new Date(at).toISOString() : at ?? null

/** Polar's API as far as the lifecycle and the checkout ask it, every request kept in `api.calls`. */
async function polarApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input))
  const path = url.pathname.replace(/^\/v1\//, '').replace(/\/$/, '')
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
  const method = init?.method ?? 'GET'
  api.calls.push({ method, path, body })
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
  const [, subscriptionId] = /^subscriptions\/(.+)$/.exec(path) ?? []
  if (subscriptionId && method === 'PATCH') {
    const row = held.find(subscription => subscription.subscriptionId === subscriptionId) ?? pro
    if (api.cancel !== 200) return new Response('{}', { status: api.cancel })
    return json({ id: subscriptionId, customer_id: 'cus_1', customer: { external_id: row.entityId }, product_id: row.productId, status: body.revoke ? 'canceled' : row.status, cancel_at_period_end: body.cancel_at_period_end ?? row.cancelAtPeriodEnd, current_period_start: iso(row.currentPeriodStart), current_period_end: iso(row.currentPeriodEnd), ended_at: body.revoke ? new Date().toISOString() : null, amount: row.amount, currency: row.currency, modified_at: new Date().toISOString() })
  }
  if (subscriptionId && api.read) return json({ id: subscriptionId, customer_id: 'cus_1', customer: { external_id: 'u1' }, product_id: 'prod_pro', status: api.read, cancel_at_period_end: false, created_at: iso(pro.createdAt), current_period_start: iso(pro.currentPeriodStart), current_period_end: iso(periodEnd), ended_at: null, amount: 2900, currency: 'usd', modified_at: new Date().toISOString() })
  if (path === 'checkouts' && method === 'POST') return json({ id: 'co_1', url: 'https://checkout/1', client_secret: 'cs_1', expires_at: new Date(Date.now() + DAY).toISOString() })
  return new Response('{}', { status: 404 })
}

/** The subscription PATCHes the API took, each its id and body. */
const patched = () => api.calls.filter(call => call.method === 'PATCH' && call.path.startsWith('subscriptions/')).map(call => [call.path.slice('subscriptions/'.length), call.body])

const errorLines = () => vi.mocked(console.error).mock.calls.map(call => String(call[0]))

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sent.length = 0
  Object.assign(api, { cancel: 200, read: null })
  recorded.length = 0
  held = []
  api.calls = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(polarApi))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('save offers', () => {
  it('makes no downgrade to the plan the subscription is on, to a retired plan or to the free plan: the cancellation goes through', async () => {
    withSubscriptions([pro])
    for (const downgrade of ['pro', 'legacy', 'free', 'gone']) {
      const billing = make({ saveOffers: { missing_features: { downgrade } } })
      const outcome = await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'offer_1' }), { reason: 'missing_features' })
      expect(outcome, downgrade).toEqual({ canceled: true, endsAt: periodEnd })
    }
  })

  it('offers no plan that costs more than the one held as a downgrade', async () => {
    withSubscriptions([{ ...pro, productId: 'prod_starter', amount: 900 }])
    const billing = make({ saveOffers: { missing_features: { downgrade: 'pro' } } })
    expect(await invoke(billing.api.getCancelFlow)(makeCtx(), {})).toEqual({ offers: false, reasons: [] })
    expect(await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'offer_1' }), { reason: 'missing_features' })).toMatchObject({ canceled: true })
  })

  it('makes no pause on a plan with no running period to follow', async () => {
    withSubscriptions([{ ...pro, currentPeriodEnd: null }])
    const billing = make({ saveOffers: { unused: { pause: { months: 1 } } } })
    expect(await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'offer_1' }), { reason: 'unused' })).toMatchObject({ canceled: true })
  })

  it('offers a yearly subscriber a cheaper plan the catalog prices only by the month at its monthly price', async () => {
    withSubscriptions([{ ...pro, productId: 'prod_pro_year', amount: 29000 }])
    const billing = make({ saveOffers: { missing_features: { downgrade: 'starter' } } })
    const ctx = makeCtx({ 'lifecycle.recordOffer': 'offer_1' })
    expect(await invoke(billing.api.cancelSubscription)(ctx, { reason: 'missing_features' })).toEqual({ offer: { id: 'offer_1', reason: 'missing_features', kind: 'downgrade', plan: 'starter', appliesAt: periodEnd } })
    expect(ctx.calls).toContainEqual(['ref:lifecycle.recordOffer', expect.objectContaining({ offer: { kind: 'downgrade', plan: 'starter', productId: 'prod_starter' } })])
  })

  it('offers a cheaper plan on Creem too, which the backend keeps for the end of the period', async () => {
    vi.stubEnv('BILLING_PROVIDER', 'creem')
    const asked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
      return new Response(JSON.stringify({ id: 'sub_1', customer: { id: 'cus_1' }, product: { id: 'prod_pro' }, items: [{ units: 1 }], status: 'active', current_period_start_date: iso(pro.currentPeriodStart), current_period_end_date: iso(periodEnd), created_at: iso(pro.createdAt), updated_at: iso(pro.providerUpdatedAt), metadata: { entity_id: 'u1' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    try {
      withSubscriptions([{ ...pro, provider: 'creem' }])
      const billing = make({ saveOffers: { missing_features: { downgrade: 'starter' } } }, { accessToken: 'creem_test_1', products: { sandbox: { creem: { products: { 'pro': 'prod_pro', 'pro:year': 'prod_pro_year', 'starter': 'prod_starter', 'addon': 'prod_addon' }, meters: {} } } } })
      expect(await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'offer_1' }), { reason: 'missing_features' })).toEqual({ offer: { id: 'offer_1', reason: 'missing_features', kind: 'downgrade', plan: 'starter', appliesAt: periodEnd } })
      const ctx = makeCtx({ 'lifecycle.takeOffer': { subscriptionId: 'sub_1', reason: 'missing_features', offer: { kind: 'downgrade', plan: 'starter', productId: 'prod_starter' } } })
      await invoke(billing.api.acceptSaveOffer)(ctx, { offerId: 'offer_1' })
      expect(ctx.calls).toContainEqual(['ref:pipeline.planChange', expect.objectContaining({ provider: 'creem', subscriptionId: 'sub_1', fromProductId: 'prod_pro', productId: 'prod_starter', appliesAt: periodEnd })])
      // Read, and changed in nothing.
      expect(asked.filter(call => !call.startsWith('GET'))).toEqual([])
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it('shows a flat discount by the amount it takes off, with no percentage or months of its own', async () => {
    withSubscriptions([pro])
    const billing = make({ saveOffers: { too_expensive: { discount: 'flat5' } } })
    const outcome = await invoke(billing.api.cancelSubscription)(makeCtx({ 'lifecycle.recordOffer': 'offer_1' }), { reason: 'too_expensive' })
    expect(outcome).toEqual({ offer: { id: 'offer_1', reason: 'too_expensive', kind: 'discount', discount: 'flat5', name: 'Five off', amountOff: { usd: 500 }, duration: 'once' } })
  })

  it('carries out an accepted downgrade as a plan change at the period\'s end, and records that it was taken', async () => {
    withSubscriptions([pro])
    const billing = make({ saveOffers: { missing_features: { downgrade: 'starter' } } })
    const taken = { id: 'offer_1', entityId: 'u1', subscriptionId: 'sub_1', reason: 'missing_features', offer: { kind: 'downgrade', plan: 'starter', productId: 'prod_starter' }, madeAt: Date.now() }

    await invoke(billing.api.acceptSaveOffer)(makeCtx({ 'lifecycle.takeOffer': taken }), { offerId: 'offer_1' })

    expect(patched()).toEqual([['sub_1', { product_id: 'prod_starter', proration_behavior: 'next_period' }]])
    expect(recorded).toContainEqual(expect.objectContaining({ type: 'billing.save_offer_accepted', data: { reason: 'missing_features', offer: 'downgrade' } }))
  })
})

describe('the withdrawal', () => {
  const recent = { ...pro, createdAt: Date.now() - DAY, currentPeriodStart: Date.now() - DAY }

  it('stands when its receipt can\'t be sent: the subscription ends, the withdrawal is kept, and the failure is logged', async () => {
    withSubscriptions([recent])
    email.sendTemplate.mockRejectedValueOnce(new Error('provider down'))
    const ctx = makeCtx({ 'lifecycle.recordWithdrawal': true })

    expect(await invoke(make({ withdrawal: true }).api.withdraw)(ctx, {})).toEqual({ withdrawnAt: expect.any(Number) })

    expect(patched()).toEqual([['sub_1', { revoke: true }]])
    expect(ctx.calls.some(([name]) => name === 'ref:lifecycle.recordWithdrawal')).toBe(true)
    expect(errorLines()).toContainEqual(expect.stringContaining('billing.withdrawal_receipt_failed'))
  })

  describe('when the provider does not end the subscription', () => {
    const withdraw = async (cancel: number, read: string | null) => {
      Object.assign(api, { cancel, read })
      withSubscriptions([recent])
      const ctx = makeCtx({ 'lifecycle.recordWithdrawal': true })
      const outcome = await invoke(make({ withdrawal: true }).api.withdraw)(ctx, {}).catch((error: unknown) => error)
      return { outcome, names: ctx.calls.map(([name]) => name) }
    }
    const dropped = 'ref:lifecycle.dropWithdrawal'

    it('takes the withdrawal back when it refuses, or did not answer and the subscription runs', async () => {
      for (const [status, read] of [[422, null], [503, 'active']] as const) {
        const { outcome, names } = await withdraw(status, read)
        expect(getBackendError(outcome)).toMatchObject({ code: 'unavailable' })
        expect(names.indexOf(dropped)).toBeGreaterThan(names.indexOf('ref:lifecycle.recordWithdrawal'))
      }
      expect(sent).toEqual([])
      expect(recorded.filter(event => event.type === 'billing.contract_withdrawn')).toEqual([])
    })

    it('keeps the withdrawal, its event and its receipt when the answer was lost but the subscription ended', async () => {
      const { outcome, names } = await withdraw(503, 'canceled')
      expect(outcome).toEqual({ withdrawnAt: expect.any(Number) })
      expect(names).not.toContain(dropped)
      expect(sent).toHaveLength(1)
      expect(recorded).toContainEqual(expect.objectContaining({ type: 'billing.contract_withdrawn' }))
      expect(errorLines()).toEqual([])
    })

    it('keeps it and says so when nobody can read whether the subscription ended', async () => {
      const { outcome, names } = await withdraw(503, null)
      expect(outcome).toEqual({ withdrawnAt: expect.any(Number) })
      expect(names).not.toContain(dropped)
      expect(sent).toHaveLength(1)
      expect(errorLines()).toContainEqual(expect.stringContaining('billing.withdrawal_unconfirmed'))
    })
  })

  it('tells each address `notify` names once of a refund that is theirs to send, and raises an alert', async () => {
    withSubscriptions([recent])
    const ctx = makeCtx({ 'lifecycle.recordWithdrawal': true, 'lifecycle.settleWithdrawal': { due: 2175, currency: 'usd', orders: [] } })
    const { withdrawnAt } = await invoke(make({ withdrawal: { notify: ['billing@acme.com', ' Billing@acme.com', 'legal@acme.com'] } }).api.withdraw)(ctx, {}) as { withdrawnAt: number }
    expect(ctx.calls).toContainEqual(['ref:lifecycle.settleWithdrawal', { provider: 'polar', subscriptionId: 'sub_1', since: recent.createdAt, period: { start: recent.currentPeriodStart, end: recent.currentPeriodEnd }, currency: 'usd', trial: false }])
    expect(ctx.calls.filter(([name]) => name === 'ref:lifecycle.refundLeft')).toEqual([['ref:lifecycle.refundLeft', { provider: 'polar' }]])
    expect(sent.filter(mail => mail.name === 'withdrawalRefundDue')).toEqual(['billing@acme.com', 'legal@acme.com'].map(address => ({
      name: 'withdrawalRefundDue', data: { email: address, item: 'Pro', id: 'sub_1', withdrawnAt, refund: { amount: 2175, currency: 'usd' }, reason: 'no_consent' },
    })))
  })

  it('stands, and still tells the next address, when one can\'t be told, and says so in the log', async () => {
    withSubscriptions([recent])
    email.sendTemplate.mockResolvedValueOnce(undefined as never).mockRejectedValueOnce(new Error('provider down'))
    expect(await invoke(make({ withdrawal: { notify: ['billing@acme.com', 'legal@acme.com'] } }).api.withdraw)(makeCtx({ 'lifecycle.recordWithdrawal': true }), {})).toEqual({ withdrawnAt: expect.any(Number) })
    expect(errorLines()).toContainEqual(expect.stringContaining('billing.withdrawal_unsettled'))
    expect(sent).toEqual([{ name: 'withdrawalRefundDue', data: expect.objectContaining({ email: 'legal@acme.com', refund: null, reason: 'unknown' }) }])
  })

  it('tells nobody but the buyer where nothing is due', async () => {
    withSubscriptions([recent])
    const ctx = makeCtx({ 'lifecycle.recordWithdrawal': true, 'lifecycle.settleWithdrawal': { due: 0, currency: 'usd', orders: [] } })
    await invoke(make({ withdrawal: { notify: 'billing@acme.com' } }).api.withdraw)(ctx, {})
    expect(sent.map(mail => mail.name)).toEqual(['withdrawalReceipt'])
    expect(ctx.calls.some(([name]) => name === 'ref:lifecycle.refundLeft')).toBe(false)
  })

  it('says in the log when an address `notify` names gets no email, and nothing when it does', async () => {
    withSubscriptions([recent])
    const withdraw = () => invoke(make({ withdrawal: { notify: 'billing@acme.com' } }).api.withdraw)(makeCtx({ 'lifecycle.recordWithdrawal': true }), {})
    // The receipt, then the team's.
    email.sendTemplate.mockResolvedValueOnce('email_1' as never).mockResolvedValueOnce('email_2' as never)
    await withdraw()
    expect(errorLines().join()).not.toContain('billing.withdrawal_unsettled')
    email.sendTemplate.mockResolvedValueOnce('email_1' as never).mockResolvedValueOnce(null)
    await withdraw()
    expect(errorLines()).toContainEqual(expect.stringMatching(/billing\.withdrawal_unsettled.*sub_1.*could not be told/))
  })

  it('tells the team that the amount is not known when it can\'t be read', async () => {
    withSubscriptions([recent])
    const ctx = makeCtx({ 'lifecycle.recordWithdrawal': true })
    const run = ctx.runMutation
    ctx.runMutation = (async (fn: unknown, args: unknown) => {
      if (fn === 'ref:lifecycle.settleWithdrawal') throw new Error('too many reads')
      return (run as (fn: unknown, args: unknown) => unknown)(fn, args)
    }) as never
    await invoke(make({ withdrawal: { notify: 'billing@acme.com' } }).api.withdraw)(ctx, {})
    expect(sent).toContainEqual({ name: 'withdrawalRefundDue', data: expect.objectContaining({ refund: null, reason: 'unknown' }) })
    expect(errorLines()).toContainEqual(expect.stringContaining('could not be worked out'))
  })

  it('refuses a `notify` that is no address as the backend is defined', () => {
    expect(() => make({ withdrawal: { notify: 'Billing <billing@acme.com>' } })).toThrow(/`notify` holds "billing <billing@acme.com>", which is not an email address/)
  })

  it('sends no receipt to a caller whose sign-in carries no email', async () => {
    withSubscriptions([recent])
    const { email: _email, ...noEmail } = signedIn
    await invoke(make({ withdrawal: true }).api.withdraw)(makeCtx({ 'lifecycle.recordWithdrawal': true }, noEmail), {})
    expect(patched()).toEqual([['sub_1', { revoke: true }]])
    expect(sent).toEqual([])
  })

  it('names a product the catalog sells as no plan by its own name, in the period and on the receipt', async () => {
    withSubscriptions([{ ...recent, productId: 'prod_addon' }])
    const billing = make({ withdrawal: true })
    expect(await invoke(billing.api.getWithdrawal)(makeCtx(), {})).toMatchObject({ periods: [{ subscriptionId: 'sub_1', plan: null, name: 'Priority add-on' }] })
    await invoke(billing.api.withdraw)(makeCtx({ 'lifecycle.recordWithdrawal': true }), {})
    expect(sent).toEqual([{ name: 'withdrawalReceipt', data: expect.objectContaining({ item: 'Priority add-on' }) }])
  })

  it('reads the latest purchase first when the entity holds two, in whichever order they are listed', async () => {
    const older = { ...pro, subscriptionId: 'sub_old', createdAt: Date.now() - 5 * DAY, currentPeriodStart: Date.now() - 5 * DAY }
    const newer = { ...pro, subscriptionId: 'sub_new', productId: 'prod_starter', createdAt: Date.now() - DAY, currentPeriodStart: Date.now() - DAY }
    for (const order of [[older, newer], [newer, older]]) {
      withSubscriptions(order)
      expect(await invoke(make({ withdrawal: true }).api.getWithdrawal)(makeCtx(), {})).toMatchObject({ periods: [{ subscriptionId: 'sub_new', plan: 'starter' }, { subscriptionId: 'sub_old' }] })
    }
  })
})

describe('the renewal consent proof', () => {
  it('is never what fails a checkout: a proof that can\'t be kept is logged, and the checkout opens', async () => {
    withSubscriptions([])
    const ctx = makeCtx({ 'lifecycle.recordConsent': () => {
      throw new Error('component down')
    } })

    const opened = await invoke(make({}).api.createCheckout)(ctx, { plan: 'pro', origin: 'https://app', successUrl: 'https://app/done' })

    expect(opened).toMatchObject({ url: 'https://checkout/1' })
    expect(errorLines()).toContainEqual(expect.stringContaining('billing.consent_unrecorded'))
  })
})

describe('the lifecycle\'s pipeline steps', () => {
  it('finds an abandoned checkout\'s entity by its customer when the checkout names no external id', async () => {
    make({ abandonedCheckout: true })
    const ctx = makeCtx({ 'userByCustomer': 'u1', 'lifecycle.markOnce': true })
    await made.lifecycle!.abandonCheckout(ctx as never, { id: 'co_1', customerId: 'cus_1', amount: 2900 })
    expect(ctx.calls).toContainEqual(['ref:userByCustomer', { customerId: 'cus_1' }])
    // No product on the checkout, no one who opened it: the event says so rather than guessing.
    expect(recorded).toEqual([expect.objectContaining({ type: 'billing.checkout_abandoned', actor: null, subjectId: 'u1', data: { productId: 'unknown' } })])
  })

  it('records nothing of an abandoned checkout no entity is known for, nor of a free one', async () => {
    make({ abandonedCheckout: true })
    const unknown = makeCtx({ 'lifecycle.markOnce': true })
    await made.lifecycle!.abandonCheckout(unknown as never, { id: 'co_2', customerId: 'cus_unknown', amount: 2900 })
    const free = makeCtx({ 'lifecycle.markOnce': true })
    await made.lifecycle!.abandonCheckout(free as never, { id: 'co_3', externalCustomerId: 'u1', amount: 0 })
    for (const ctx of [unknown, free]) expect(ctx.calls.some(([name]) => name === 'ref:lifecycle.markOnce')).toBe(false)
    expect(recorded).toEqual([])
  })

  it('joins nobody to the soft opt-in\'s topics whose account has no email to write to', async () => {
    const softOptIn = vi.fn(async () => {})
    make({}, { email: { ...email, preferences: { topics: { news: { name: 'News', description: 'News.', subscribedByDefault: false, softOptIn: true } }, softOptIn } } as never })
    const order = { checkoutId: 'co_1', reason: 'purchase' as const, amount: 2900, metadata: { openedBy: 'u1', emailOptOut: 'false' } }
    await made.lifecycle!.softOptIn(makeCtx({ 'lifecycle.markOnce': true, 'findOne': { role: 'user', banned: false } }) as never, order)
    expect(softOptIn).not.toHaveBeenCalled()
  })
})

describe('the lifecycle\'s rules', () => {
  it('leaves to the provider\'s own reminder a cycle it can\'t name', () => {
    expect(remindsItself('quarter')).toBe(true)
    expect(remindsItself(null)).toBe(true)
  })
})
