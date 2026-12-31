import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import { setupBilling } from '#hub/billing'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'
import type { Catalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'

// The server gates and the credit calls at their edges, against a mocked
// component and a provider API that must never be called: the quota
// counts in the component, what a gate takes as a quota, a feature or an
// amount, the refusal that names no plan, and the spend and refund calls
// with an entity or an event name missing; and the pricing read of a
// deployment whose catalog was never synced.

const ref = (name: string) => `ref:${name}`
/** The components an app passes. */
const components = {
  backend: {
    adapter: { findOne: ref('findOne') },
    // The modules every backend component has, which billing reads unguarded.
    account: { isDeleting: ref('account.isDeleting') },
    audit: { record: ref('audit.record') },
    flags: { get: ref('flags.get') },
    quotas: { usage: ref('quotas.usage'), claim: ref('quotas.claim'), release: ref('quotas.release') },
    referrals: { offerFor: ref('referrals.offerFor'), orderPaid: ref('referrals.orderPaid'), orderRefunded: ref('referrals.orderRefunded') },
    billing: Object.fromEntries(['getByUser', 'deleteByUser', 'debit', 'finalize', 'release'].map(name => [name, ref(name)])),
    ledger: { forgetEntity: ref('ledger.forgetEntity'), grantCredits: ref('ledger.grantCredits') },
    records: { invoiceFilesOf: ref('records.invoiceFilesOf') },
  },
} as never

/** Pro, by the month and by the year, with reports and three projects, and a pack of credits. */
const catalog: Catalog = {
  meters: { credits: {} },
  plans: { pro: { name: 'Pro', prices: { month: 1200, year: 12000 }, features: ['reports'], quotas: { projects: 3 } } },
  packs: { pack: { name: 'Pack', price: 500, credits: { meter: 'credits', units: 100 } } },
  quotas: { projects: { description: 'Projects' } },
}

const config = {
  email: { sendTemplate: async () => null },
  accessToken: 'oat_test',
  billTo: 'user',
  credits: { credits: { meterId: 'm_sum', property: 'amount' } },
  catalog,
  products: {
    sandbox: { polar: { products: { 'pro': 'prod_pro', 'pro:year': 'prod_pro_year', 'pack': 'prod_pack' }, meters: {} } },
  },
} as unknown as SetupBillingConfig

/** The account's cached grants: Pro, which allows three projects and grants reports. */
const grants = {
  activeProductIds: ['prod_pro_year', 'prod_pack'],
  benefits: [
    { id: 'g1', benefitId: 'b_quotas', type: 'feature_flag', metadata: { key: 'pro-quotas', quota_projects: 3 } },
    { id: 'g2', benefitId: 'b_reports', type: 'feature_flag', metadata: { key: 'reports' } },
  ],
  meters: [],
}

/** A mutation's context for u1, signed in (or nobody, with `identity: null`), whose component reads answer from the cache above. */
function makeCtx(identity: object | null = { subject: 'u1', email: 'u1@example.com', sessionId: 's1' }) {
  const runQuery = vi.fn(async (name: unknown, args?: unknown): Promise<unknown> => {
    if (name === 'ref:getByUser') return grants
    if (name === 'ref:quotas.usage') return { claimed: { projects: 1 }, stored: {} }
    if (name === 'ref:findOne') return { user: { role: 'user', banned: false }, session: { userId: 'u1' } }[(args as { model: string }).model] ?? null
    return null
  })
  const runMutation = vi.fn(async (name: unknown): Promise<unknown> => {
    if (name === 'ref:ledger.grantCredits') return { granted: true }
    if (name === 'ref:quotas.claim') return { used: 1, claimed: true }
    if (name === 'ref:quotas.release') return 0
    return null
  })
  return { runQuery, runMutation, auth: { getUserIdentity: vi.fn(async () => identity) } }
}

/** A refusal as the caller reads it, or `null` when the call went through. */
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error) ?? error)

let billing: ReturnType<typeof setupBilling>
/** The provider's API: no call here reaches it. */
let providerFetch: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  providerFetch = vi.fn(async () => new Response('{}', { status: 500 }))
  vi.stubGlobal('fetch', providerFetch)
  billing = setupBilling(components, config)
})

afterEach(() => vi.unstubAllGlobals())

describe('quotas, counted in the backend component', () => {
  it('claim and release in one component call each, against the limit the cached grants allow', async () => {
    const ctx = makeCtx()
    expect(await billing.getQuota(ctx as never, 'projects')).toEqual({ limit: 3, used: 1, description: 'Projects' })
    expect(await billing.requireQuota(ctx as never, 'projects', 2)).toEqual({ limit: 3, used: 3, description: 'Projects' })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:quotas.claim', { userId: 'u1', key: 'projects', amount: 2, limit: 3 })
    expect(await billing.releaseQuota(ctx as never, 'projects')).toEqual({ limit: 3, used: 0, description: 'Projects' })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:quotas.release', { userId: 'u1', key: 'projects', amount: 1 })
  })

  it('forget an entity with its cache row, which its counts go with', async () => {
    const ctx = makeCtx()
    await billing.forgetEntity(ctx as never, 'u1')
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:deleteByUser', { userId: 'u1' })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:ledger.forgetEntity', { entityId: 'u1' })
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:quotas.usage', expect.anything())
  })
})

describe('what a gate takes', () => {
  it('a quota or a feature that is no string is the app\'s mistake, named before anything is read', async () => {
    const ctx = makeCtx()
    const calls: Array<[string, () => Promise<unknown>, RegExp]> = [
      ['getQuota', () => billing.getQuota(ctx as never, 7 as never), /getQuota: the quota is its catalog key, a string, not 7/],
      ['requireQuota', () => billing.requireQuota(ctx as never, undefined as never), /requireQuota: .* not undefined/],
      ['releaseQuota', () => billing.releaseQuota(ctx as never, { key: 'projects' } as never), /releaseQuota: .* not \{"key":"projects"\}/],
      ['hasFeature', () => billing.hasFeature(ctx as never, 3 as never), /hasFeature: the feature is its catalog key \(or a benefit id\), a string, not 3/],
      ['requireFeature', () => billing.requireFeature(ctx as never, null as never), /requireFeature: .* not null/],
    ]
    for (const [name, call, message] of calls) {
      const error = await call().catch((thrown: unknown) => thrown)
      expect(error, name).toBeInstanceOf(TypeError)
      expect(String(error), name).toMatch(message)
    }
    expect(ctx.runQuery).not.toHaveBeenCalled()
  })

  it('an amount sent as text is refused like any that is no whole number, and a release must name its quota', async () => {
    expect(await refusal(billing.requireQuota(makeCtx() as never, 'projects', '2' as never))).toMatchObject({ code: 'invalid_input', data: { field: 'amount' } })
    expect(await refusal(billing.releaseQuota(makeCtx() as never, 'projects', Number.NaN))).toMatchObject({ code: 'invalid_input', data: { field: 'amount' } })
    expect(await refusal(billing.releaseQuota(makeCtx() as never, ''))).toMatchObject({ code: 'invalid_input', data: { field: 'quota' } })
  })
})

describe('feature gates', () => {
  it('refuse a feature nothing on sale includes without naming a plan or a pack, in an account\'s words', async () => {
    const refused = await billing.requireFeature(makeCtx() as never, 'sso').catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'feature_required', data: { feature: 'sso', plans: [], packs: [] } })
    expect(String((refused as Error).message)).toContain('This account\'s plan does not include "sso", and nothing on sale does')
    // The plan's own grants pass.
    await expect(billing.requireFeature(makeCtx() as never, 'reports')).resolves.toBeUndefined()
  })

  it('read a plan by its key whichever of its prices the entity holds, never a pack, and nothing for nobody', async () => {
    expect(await billing.activePlans(makeCtx() as never)).toEqual(['pro'])
    expect(await billing.activePlans(makeCtx(null) as never)).toEqual([])
    expect(await billing.hasFeature(makeCtx(null) as never, 'reports')).toBe(false)
  })
})

describe('a feature or a plan owned for good', () => {
  /** The packs above, a feature and a plan sold for good, and one taken off sale. */
  const forGood: Catalog = {
    ...catalog,
    plans: { free: { name: 'Free', prices: { month: 0 } }, ...catalog.plans },
    packs: {
      ...catalog.packs,
      export4k: { name: 'Export in 4K', price: 900, features: ['export_4k'] },
      lifetime: { name: 'Pro for life', price: 7900, plan: 'pro' },
      early: { name: 'Early bird', price: 4900, plan: 'pro', retired: true },
    },
  }
  const products = { 'free': 'local:plan:free', 'pro': 'prod_pro', 'pro:year': 'prod_pro_year', 'pack': 'prod_pack', 'export4k': 'prod_export', 'lifetime': 'prod_life', 'early': 'prod_early' }
  const selling = () => setupBilling(components, {
    ...config,
    catalog: forGood,
    products: { sandbox: { polar: { products, free: 'free', packs: ['pack', 'export4k', 'lifetime', 'early'], meters: {} } } },
  } as unknown as SetupBillingConfig)
  /** u1 on the free plan, who owns these packs. */
  const owning = (owned: string[]) => {
    const ctx = makeCtx()
    const answer = ctx.runQuery.getMockImplementation()!
    ctx.runQuery.mockImplementation(async (name, args) => (name === 'ref:getByUser' ? { activeProductIds: ['local:plan:free'], owned, benefits: [], meters: [] } : answer(name, args)))
    return ctx as never
  }

  it('reads as the plan, without the free one it replaces; a feature alone changes no plan', async () => {
    expect(await selling().activePlans(owning(['lifetime']))).toEqual(['pro'])
    expect(await selling().activePlans(owning(['export4k']))).toEqual(['free'])
  })

  it('goes on for the owners of a pack taken off sale', async () => {
    expect(await selling().activePlans(owning(['early']))).toEqual(['pro'])
    expect(await selling().hasFeature(owning(['early']), 'reports')).toBe(true)
  })

  it('names the packs that sell a missing feature, never a retired one', async () => {
    const refused = await selling().requireFeature(owning([]), 'export_4k').catch((error: unknown) => error)
    expect(getBackendError(refused)).toMatchObject({ code: 'feature_required', data: { feature: 'export_4k', plans: [], packs: ['export4k'] } })
    expect(await refusal(selling().requireFeature(owning([]), 'reports'))).toMatchObject({ data: { plans: ['pro'], packs: ['lifetime'] } })
  })
})

describe('credit calls with something missing', () => {
  it('a settle needs an event name: one given, or a configured meter\'s', async () => {
    const ctx = makeCtx()
    await expect(billing.settleSpend(ctx as never, { entityId: 'u1', externalId: 'x1', reserved: false, value: 1 })).rejects.toThrow(/settleSpend: pass `name`/)
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it('a refund goes to the caller\'s own entity when server code names none, and is refused for nobody', async () => {
    const ctx = makeCtx()
    await billing.refundCredits(ctx as never, { meter: 'credits', value: 2, externalId: 'gen_1' })
    // A grant of the ledger under the refund's key, so a retried refund credits once; the provider hears nothing.
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:ledger.grantCredits', { userId: 'u1', meterId: 'm_sum', amount: 2, externalId: 'refund:gen_1', source: 'grant', rollover: true, unspends: true })
    expect(providerFetch).not.toHaveBeenCalled()

    const nobody = makeCtx(null)
    expect(await refusal(billing.refundCredits(nobody as never, { meter: 'credits', value: 2 }))).toMatchObject({ code: 'unauthenticated' })
    expect(nobody.runMutation).not.toHaveBeenCalled()
  })

  it('a release hands back only a spend that reserved something', async () => {
    const ctx = makeCtx()
    await billing.releaseSpend(ctx as never, { entityId: 'u1', externalId: 'x1', reserved: false, value: 1 })
    expect(ctx.runMutation).not.toHaveBeenCalled()
    await billing.releaseSpend(ctx as never, { entityId: 'u1', externalId: 'x2', reserved: true, meterId: 'm_sum', value: 1 })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:release', { userId: 'u1', externalId: 'x2' })
  })
})

describe('getPricing', () => {
  it('answers nothing on sale on a deployment whose catalog was never synced, and reads no benefit for it', async () => {
    const unsynced = setupBilling(components, { ...config, products: undefined } as unknown as SetupBillingConfig)
    const ctx = makeCtx(null)
    const getPricing = unsynced.api.getPricing as unknown as { _handler: (ctx: unknown, args: object) => Promise<unknown> }
    expect(await getPricing._handler(ctx, {})).toEqual({ plans: [], packs: [], currencies: [], quotas: [{ key: 'projects', description: 'Projects' }], launched: true, capabilities: BILLING_CAPABILITIES.polar })
    expect(ctx.runQuery).not.toHaveBeenCalledWith('ref:getByUser', expect.anything())
  })
})

describe('billing not launched', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('names a production deployment with a token but no production catalog, and refuses its sales by that reason', async () => {
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    // The catalog has only its sandbox entry: `billing sync --prod` never ran.
    const unlaunched = setupBilling(components, config)
    expect(unlaunched.launch).toEqual({ launched: false, reason: 'no_catalog' })
    const getPricing = unlaunched.api.getPricing as unknown as { _handler: (ctx: unknown, args: object) => Promise<{ launched?: boolean }> }
    expect((await getPricing._handler(makeCtx(null), {})).launched).toBe(false)
    const refused = await refusal(unlaunched.checkout(makeCtx() as never, { plan: 'pro', origin: 'http://localhost:3000', successUrl: 'http://localhost:3000/pricing' }))
    expect(refused).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: 'not_launched' } })
    // A plan change to a paid plan is a sale too; nothing reaches the provider.
    expect(await refusal(unlaunched.changePlan(makeCtx() as never, { plan: 'pro' }))).toMatchObject({ code: 'unavailable', data: { reason: 'not_launched' } })
    expect(providerFetch).not.toHaveBeenCalled()
  })

  it('is launched everywhere else, its missing token still a setup error', () => {
    const sandbox = setupBilling(components, { ...config, accessToken: undefined } as unknown as SetupBillingConfig)
    expect(sandbox.launch).toEqual({ launched: true })
  })
})
