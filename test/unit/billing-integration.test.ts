import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import type { Catalog, Reservation } from 'nuxt-backend/billing'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { BillingEntityCtx } from '../../src/convex/billing/types/setup'
import { setupBilling } from '#hub/billing'
import { setupEmail } from '#hub/email'
import { backendError, getBackendError } from '#hub/errors'
import { RECENT_SIGN_IN_TTL } from '#hub/functions'

// `setupBilling` over a stand-in of the backend component and of Polar's
// API: every component function is a named reference (`billing.debit`,
// `records.customerOf`, ...) that a fake context answers, and `fetch` is
// stubbed for Polar's sandbox. The credit ledger, the entity resolution and
// the provider boundary are what these pin; the flows through the real
// component and the webhook pipeline are the commerce suite's
// (test/convex-component/commerce-suite.ts).

/** A component function reference: its path under `components.backend`, as an own property so two references compare by it. */
function refAt(path: string[]): unknown {
  const name = path.join('.')
  return new Proxy({ ref: name }, {
    get: (target, key) => {
      if (key === Symbol.toPrimitive || key === 'toString') return () => name
      if (key === 'ref') return target.ref
      // Never a thenable: a reference is no promise.
      if (key === 'then' || typeof key === 'symbol') return undefined
      return refAt([...path, key])
    },
  })
}

const components = { backend: refAt([]) } as never

/** Every call a context's `runQuery` or `runMutation` took, by the reference's name. */
const calls = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.map(([ref, args]) => [String(ref), args] as const)
const called = (fn: ReturnType<typeof vi.fn>, name: string) => calls(fn).filter(([ref]) => ref === name).map(([, args]) => args)

const CATALOG: Catalog = {
  currency: 'usd',
  meters: { credits: {} },
  plans: { pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 400 }, features: ['priority_queue'] } },
  packs: { credits500: { name: '500 credits', price: 500, credits: { meter: 'credits', units: 500 } } },
  features: { priority_queue: { description: 'Your strips start drawing first' } },
}

// The app's email instance: billing only checks it is one.
const email = setupEmail(components)
const config = {
  email,
  // A token stands in for a configured deployment: the provider is the stubbed fetch.
  accessToken: 'oat_test',
  catalog: CATALOG,
  // What the app sells (a plan and a credit pack), and where a buyer may land.
  products: { sandbox: { polar: { products: { pro: 'p1', credits500: 'p_pack' }, meters: {} } }, production: { polar: { products: { pro: 'p1', credits500: 'p_pack' }, meters: {} } } },
  trustedOrigins: ['https://app'],
} as never

interface MakeCtxOptions {
  /** Result(s) for `billing.debit`: an array is consumed per call. */
  debit?: object | object[]
  /** The caller's role in `org-1`, read fresh; `null` for someone no longer a member. Default `'owner'`. */
  memberRole?: string | null
  /** Whether `billing.finalize` found the reservation still open. Default `true`. */
  finalized?: boolean
  /** The entity's customer at the provider, as `records.customerOf` answers. */
  customer?: string | null
  /** The entity's stored subscriptions, as `records.subscriptionsOf` answers. */
  subscriptions?: Array<Record<string, unknown>>
  /** The entity's entitlement cache row, as `billing.getByUser` answers. */
  row?: Record<string, unknown> | null
}

/**
 * The auth tables as the adapter answers `findOne` for one caller: their
 * account (`null` once deleted), their live session, their role in each workspace they
 * belong to — no row for any other — and what each role a workspace made (`made`) holds.
 */
function authTables(memberships: Record<string, string>, account: { role?: string, banned?: boolean } | null = { role: 'user', banned: false }, made: Record<string, string[]> = {}) {
  return (ref: unknown, args: unknown) => {
    if (String(ref) !== 'adapter.findOne') return undefined
    const { model, where = [] } = (args ?? {}) as { model?: string, where?: Array<{ field: string, value: unknown }> }
    if (model === 'user') return account
    if (model === 'session') return { userId: 'u1' }
    if (model === 'organizationRole') {
      const permissions = made[where.find(clause => clause.field === 'role')?.value as string]
      return permissions ? { name: 'Made', permissions } : null
    }
    const workspace = where.find(clause => clause.field === 'organizationId')?.value as string
    return model === 'member' && memberships[workspace] ? { role: memberships[workspace] } : null
  }
}

/** A caller who holds `role` in `org-1`, the workspace the test claims name, and no other; `null` for one removed from it. */
function memberRead(role: string | null) {
  return authTables(role === null ? {} : { 'org-1': role })
}

/** The component's answers to reads billing makes, for an entity with `options`' records. */
function componentReads({ customer = null, subscriptions = [], row = null }: MakeCtxOptions, auth: (ref: unknown, args: unknown) => unknown) {
  return async (ref: unknown, args?: unknown): Promise<unknown> => {
    const fromAuth = auth(ref, args)
    if (fromAuth !== undefined) return fromAuth
    switch (String(ref)) {
      case 'records.customerOf': return customer
      case 'records.customerEntities': return []
      case 'records.subscriptionsOf': return subscriptions
      case 'records.invoiceFilesOf': return []
      case 'packs.owned': return []
      case 'billing.getByUser': return row
      case 'account.isDeleting': return false
      default: return null
    }
  }
}

function makeCtx(options: MakeCtxOptions = {}) {
  const { debit, memberRole = 'owner', finalized = true } = options
  const debitResults = Array.isArray(debit) ? [...debit] : debit === undefined ? [] : [debit]
  const runQuery = vi.fn(componentReads(options, memberRead(memberRole)))
  const runMutation = vi.fn(async (ref: unknown): Promise<unknown> => {
    switch (String(ref)) {
      case 'billing.debit': return debitResults.length > 1 ? debitResults.shift() : debitResults[0] ?? { ok: true, balance: 99 }
      case 'billing.finalize': return { settled: finalized, released: 0, balance: 0, balanceBefore: 0 }
      case 'ledger.grantCredits': return { granted: true, balance: 0 }
      case 'records.openCheckout': return { kind: 'open' }
      case 'billing.claimTrial': return true
      default: return null
    }
  })
  return { runQuery, runMutation }
}

/** One request Polar's API took. */
interface PolarCall { method: string, path: string, body: Record<string, unknown> }

let polar: PolarCall[]
/** Polar's answer to each request, by `METHOD path`: a 404 for any it does not name. */
let answers: Record<string, () => Response>

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

let billing: Billing

beforeEach(() => {
  vi.clearAllMocks()
  polar = []
  // The owner member a workspace's portal opens as.
  answers = {
    'GET customers/cus_1/members': () => json({ items: [{ id: 'mem_owner', role: 'owner' }] }),
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host !== 'sandbox-api.polar.sh') throw new Error(`unexpected fetch to ${url.host}`)
    const call: PolarCall = { method: init.method ?? 'GET', path: url.pathname.replace('/v1/', '').replace(/\/$/, ''), body: typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {} }
    polar.push(call)
    return answers[`${call.method} ${call.path}`]?.() ?? json({ error: 'ResourceNotFound' }, 404)
  }))
  billing = setupBilling(components, config)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** The entity's Pro subscription, as the records hold it. */
const proSubscription = (fields: Record<string, unknown> = {}) => ({
  subscriptionId: 'sub_1', entityId: 'u1', productId: 'p1', status: 'active', cancelAtPeriodEnd: false,
  currentPeriodStart: Date.now() - 60_000, currentPeriodEnd: Date.now() + 30 * 86_400_000, trialEnd: null, endedAt: null,
  amount: 1200, currency: 'usd', pendingChange: null, resumesAt: null, providerUpdatedAt: Date.now() - 60_000, createdAt: Date.now() - 60_000,
  ...fields,
})

describe('getCustomerState', () => {
  it('reads the entity\'s customer, its live plan, the benefits the catalog gives it and the ledger\'s meters, asking the provider nothing', async () => {
    const meters = [{ meterId: 'credits', consumedUnits: 2, creditedUnits: 10, balance: 8 }]
    const ctx = makeCtx({ customer: 'cus_1', subscriptions: [proSubscription()], row: { meters } })

    const state = await billing.getCustomerState(ctx as never, { userId: 'u1' })

    expect(called(ctx.runQuery, 'records.customerOf')).toEqual([{ entityId: 'u1', provider: 'polar' }])
    expect(state.customerId).toBe('cus_1')
    expect(state.activeProductIds).toEqual(['p1'])
    // In neutral words: a feature, and the plan's credits.
    expect(state.benefits).toStrictEqual([
      { id: 'local:feature:priority_queue', benefitId: 'local:feature:priority_queue', type: 'feature_flag', kind: 'feature', name: 'Your strips start drawing first', metadata: { key: 'priority_queue' } },
      { id: 'local:credits:pro', benefitId: 'local:credits:pro', type: 'meter_credit', kind: 'credits', name: '400 credits', metadata: { key: 'pro-credits' } },
    ])
    expect(state.meters).toBe(meters)
    expect(polar).toEqual([])
  })

  it('leaves a subscription out once it ended, and keeps a trial past its end until the provider says what became of it', async () => {
    const stateOf = async (subscription: Record<string, unknown>) => (await billing.getCustomerState(makeCtx({ customer: 'cus_1', subscriptions: [proSubscription(subscription)] }) as never, { userId: 'u1' })).activeProductIds
    expect(await stateOf({ status: 'ended', endedAt: Date.now() - 1000 })).toEqual([])
    expect(await stateOf({ status: 'trialing', trialEnd: Date.now() - 1000 })).toEqual([proSubscription({}).productId])
  })

  it('returns an empty state when the records link no provider customer to the entity', async () => {
    const state = await billing.getCustomerState(makeCtx() as never, { userId: 'u1' })

    expect(state).toStrictEqual({ customerId: null, activeProductIds: [], owned: [], benefits: [], meters: [] })
    expect(polar).toEqual([])
  })
})

describe('spendCredits', () => {
  /** A billing whose `credits` meter guards spends: a count meter, or a sum meter on `amount`. */
  const metered = (meter: Record<string, unknown> = { meterId: 'm1' }) => setupBilling(components, { ...(config as object), credits: { credits: meter } } as never)

  it('refuses as not_ready (not_synced) when the balance never synced and may not refresh here', async () => {
    const refusal = await metered().reserveCredits(makeCtx({ debit: { ok: false, reason: 'no-row' } }) as never, { userId: 'org-1', meter: 'credits', allowRefresh: false })
      .catch((error: unknown) => error)
    expect(getBackendError(refusal)).toMatchObject({ code: 'not_ready', data: { reason: 'not_synced' } })
  })

  it('blocks the spend when the guarded meter balance is insufficient', async () => {
    const ctx = makeCtx({ debit: { ok: false, balance: 1, reason: 'insufficient' } })

    await expect(
      billing.spendCredits(ctx as never, { userId: 'u1', name: 'credits', meterId: 'm1', value: 5 }),
    ).rejects.toThrow(/Insufficient credits — balance 1, need 5/)
    // Nothing was reserved, so nothing to release, and no spend recorded.
    expect(called(ctx.runMutation, 'billing.release')).toEqual([])
    expect(called(ctx.runMutation, 'billing.finalize')).toEqual([])
    expect(polar).toEqual([])
  })

  it('reserves, then settles and records the spend in one call, with no provider request on the way', async () => {
    const ctx = makeCtx({ debit: { ok: true, balance: 7 }, customer: 'cus_1' })

    await billing.spendCredits(ctx as never, { userId: 'u1', name: 'credits', meterId: 'm1', value: 1, externalId: 'spend-1' })

    expect(called(ctx.runMutation, 'billing.debit')).toEqual([{ userId: 'u1', meterId: 'm1', amount: 1, externalId: 'spend-1' }])
    // One transaction closes the hold and writes the usage row, so a crash never leaves one without the other.
    expect(called(ctx.runMutation, 'billing.finalize')).toEqual([{ userId: 'u1', externalId: 'spend-1', finalAmount: 1, spend: expect.objectContaining({ meterId: 'm1', name: 'credits', amount: 1 }) }])
    expect(called(ctx.runMutation, 'billing.release')).toEqual([])
    // The mirror reports it to Polar's meter later, from the outbox.
    expect(polar).toEqual([])
  })

  it('forwards allowOverage to the debit so a pay-as-you-go meter can go negative', async () => {
    const ctx = makeCtx({ debit: { ok: true, balance: -3 } })

    await billing.spendCredits(ctx as never, {
      userId: 'u1',
      name: 'credits',
      meterId: 'm1',
      allowOverage: true,
      externalId: 'spend-overage',
    })

    expect(called(ctx.runMutation, 'billing.debit')).toEqual([{
      userId: 'u1',
      meterId: 'm1',
      amount: 1,
      externalId: 'spend-overage',
      allowOverage: true,
    }])
  })

  it('settles at the final amount when the actual spend came in under the estimate', async () => {
    const ctx = makeCtx({ debit: { ok: true, balance: 5 } })
    const named = metered({ meterId: 'm_sum', property: 'amount' })

    const reservation = await named.reserveCredits(ctx as never, { userId: 'u1', meter: 'credits', value: 10, externalId: 'est-1' })
    await named.settleSpend(ctx as never, reservation, { finalAmount: 4 })

    // The spend records the actual amount, and the reservation closes at it —
    // the estimate stays the ceiling.
    expect(called(ctx.runMutation, 'billing.finalize')).toEqual([{ userId: 'u1', externalId: 'est-1', finalAmount: 4, spend: expect.objectContaining({ meterId: 'm_sum', amount: 4 }) }])
  })

  it('settles above the estimate at the estimate: a second, unguarded debit never happens', async () => {
    const ctx = makeCtx()
    const reservation: Reservation = { entityId: 'u1', externalId: 'cap-1', reserved: true, meterId: 'm1', value: 3 }
    await billing.settleSpend(ctx as never, reservation, { name: 'credits', finalAmount: 9 })
    expect(called(ctx.runMutation, 'billing.finalize')).toEqual([expect.objectContaining({ userId: 'u1', externalId: 'cap-1', finalAmount: 3 })])
    expect(called(ctx.runMutation, 'billing.debit')).toEqual([])
  })

  it('takes nothing again when the reservation was gone by the time it settled', async () => {
    // Settled before: the component answers that nothing was left to charge.
    const ctx = makeCtx({ finalized: false })
    await billing.settleSpend(ctx as never, { entityId: 'u1', externalId: 'job-1', reserved: true, meterId: 'm1', value: 3 }, { name: 'credits' })
    expect(called(ctx.runMutation, 'billing.debit')).toEqual([])
  })

  it('releases a reservation, and nothing for a spend that reserved none', async () => {
    const ctx = makeCtx()
    await billing.releaseSpend(ctx as never, { entityId: 'u1', externalId: 'job-2', reserved: true, meterId: 'm1', value: 5 })
    await billing.releaseSpend(ctx as never, { entityId: 'u1', externalId: 'job-3', reserved: false, value: 5 })
    expect(called(ctx.runMutation, 'billing.release')).toEqual([{ userId: 'u1', externalId: 'job-2' }])
  })

  it('self-heals a cold cache: refreshes entitlements from the records and retries the reservation once', async () => {
    const ctx = makeCtx({ debit: [{ ok: false, balance: 0, reason: 'no-row' }, { ok: true, balance: 4 }], customer: 'cus_1', subscriptions: [proSubscription()] })

    await billing.spendCredits(ctx as never, { userId: 'u1', name: 'credits', meterId: 'm1' })

    // The cold cache triggered one refresh (the plan state) before the successful retry.
    expect(called(ctx.runMutation, 'ledger.setPlanState')).toEqual([expect.objectContaining({ userId: 'u1', customerId: 'cus_1', activeProductIds: ['p1'] })])
    const order = calls(ctx.runMutation).map(([ref]) => ref)
    expect(order.filter(ref => ref === 'billing.debit')).toHaveLength(2)
    expect(order.indexOf('ledger.setPlanState')).toBeLessThan(order.lastIndexOf('billing.debit'))
    expect(called(ctx.runMutation, 'billing.finalize')).toHaveLength(1)
    expect(polar).toEqual([])
  })

  it('spends by configured meter name: a sum meter takes the amount', async () => {
    const named = metered({ meterId: 'm_sum', property: 'amount' })
    const ctx = makeCtx({ debit: { ok: true, balance: 10 } })

    await named.spendCredits(ctx as never, { userId: 'u1', meter: 'credits', value: 5 })

    expect(called(ctx.runMutation, 'billing.debit')).toEqual([expect.objectContaining({ meterId: 'm_sum', amount: 5 })])
    expect(called(ctx.runMutation, 'billing.finalize')).toEqual([expect.objectContaining({ spend: expect.objectContaining({ name: 'credits', meterId: 'm_sum', amount: 5 }) })])
  })

  it('rejects multi-credit spends on configured count meters and unknown meter names', async () => {
    const named = setupBilling(components, {
      ...(config as object),
      credits: { actions: { meterId: 'm_count' } },
    } as never)

    await expect(
      named.spendCredits(makeCtx() as never, { userId: 'u1', meter: 'actions', value: 3 }),
    ).rejects.toThrow(/counts events/)
    // Refused as a catalog not synced yet, which the pages word for people.
    const unknown = named.spendCredits(makeCtx() as never, { userId: 'u1', meter: 'nope' })
    await expect(unknown).rejects.toThrow(/Unknown credit meter 'nope'/)
    await expect(unknown).rejects.toMatchObject({ data: { code: 'not_ready', reason: 'no_catalog' } })
  })

  it('refunds a sum meter as a grant of the ledger, once per refund key, and rejects count meters', async () => {
    const named = setupBilling(components, {
      ...(config as object),
      credits: {
        credits: { meterId: 'm_sum', property: 'amount' },
        actions: { meterId: 'm_count' },
      },
    } as never)
    const ctx = makeCtx()

    await named.refundCredits(ctx as never, { userId: 'u1', meter: 'credits', value: 3, externalId: 'gen-1' })

    expect(called(ctx.runMutation, 'ledger.grantCredits')).toEqual([{ userId: 'u1', meterId: 'm_sum', amount: 3, externalId: 'refund:gen-1', source: 'grant', rollover: true, unspends: true }])
    expect(polar).toEqual([])

    await expect(
      named.refundCredits(makeCtx() as never, { userId: 'u1', meter: 'actions', value: 1 }),
    ).rejects.toThrow(/only sum meters/)
  })
})

// A negative spend credits the cached balance and records usage that
// grants credits; a NaN leaves the balance NaN, after which every `balance <
// amount` guard is false and every spend passes. Amounts are refused at every
// entry point, before the cache or the ledger sees them.
describe('credit amounts are finite and above zero', () => {
  const invalid = [
    ['negative', -5],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ] as const

  it.each(invalid)('spendCredits refuses a %s value', async (_label, value) => {
    const ctx = makeCtx()

    await expect(billing.spendCredits(ctx as never, { userId: 'u1', name: 'credits', meterId: 'm1', value }))
      .rejects.toThrow(/spendCredits: `value` must be a finite number above zero/)
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it.each(invalid)('reserveCredits refuses a %s value on an unguarded spend as well', async (_label, value) => {
    const ctx = makeCtx()

    await expect(billing.reserveCredits(ctx as never, { userId: 'u1', value })).rejects.toThrow(/must be a finite number above zero/)
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  // A reservation is plain serializable data — it can arrive from another
  // function, or from a bug — so settling checks it before closing on it.
  it.each(invalid)('settleSpend refuses a forged reservation whose value is %s', async (_label, value) => {
    const ctx = makeCtx()
    const forged: Reservation = { entityId: 'u1', externalId: 'forged', reserved: true, meterId: 'm1', value }

    await expect(billing.settleSpend(ctx as never, forged, { name: 'credits' }))
      .rejects.toThrow(/settleSpend: the reservation's `value` must be a finite number above zero/)
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it.each([
    ['negative', -1],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('settleSpend refuses a %s finalAmount', async (_label, finalAmount) => {
    const ctx = makeCtx()
    const reservation: Reservation = { entityId: 'u1', externalId: 'r1', reserved: true, meterId: 'm1', value: 10 }

    await expect(billing.settleSpend(ctx as never, reservation, { name: 'credits', finalAmount }))
      .rejects.toThrow(/settleSpend: `finalAmount` must be a finite number of zero or more/)
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it('settleSpend at a final amount of zero records nothing and hands the whole reservation back', async () => {
    const ctx = makeCtx()
    const reservation: Reservation = { entityId: 'u1', externalId: 'free', reserved: true, meterId: 'm1', value: 10 }

    await billing.settleSpend(ctx as never, reservation, { name: 'credits', finalAmount: 0 })

    expect(calls(ctx.runMutation)).toEqual([['billing.finalize', { userId: 'u1', externalId: 'free', finalAmount: 0 }]])
  })

  it.each(invalid)('refundCredits refuses a %s value — a negative refund would be a charge', async (_label, value) => {
    const named = setupBilling(components, {
      ...(config as object),
      credits: { credits: { meterId: 'm_sum', property: 'amount' } },
    } as never)
    const ctx = makeCtx()

    await expect(named.refundCredits(ctx as never, { userId: 'u1', meter: 'credits', value }))
      .rejects.toThrow(/refundCredits: `value` must be a finite number above zero/)
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })
})

// `email` is required by type, but a caller outside `defineBackend` can still
// hand it over undefined — which, unchecked, fails only when a gift is paid.
describe('billing checks its email at runtime', () => {
  it.each([
    ['missing', undefined],
    ['not an email instance', {}],
    ['one whose sendTemplate is not a function', { sendTemplate: 'nope' }],
  ])('throws at setup when `email` is %s, naming defineBackend', (_label, value) => {
    expect(() => setupBilling(components, { ...(config as object), email: value } as never))
      .toThrow(/was given none\. Build billing with `defineBackend\(\{ billing \}\)`/)
  })

  it('takes the app’s setupEmail instance', () => {
    expect(() => setupBilling(components, { email: setupEmail(components) })).not.toThrow()
  })
})

describe('forgetEntity', () => {
  it('deletes the entity’s entitlement cache row and its ledger through the component', async () => {
    const ctx = makeCtx()
    await billing.forgetEntity(ctx as never, 'u1')
    expect(called(ctx.runMutation, 'billing.deleteByUser')).toEqual([{ userId: 'u1' }])
    expect(called(ctx.runMutation, 'ledger.forgetEntity')).toEqual([{ entityId: 'u1' }])
  })
})

/** A registered function's implementation, the seam convex-test drives too. */
const handlerOf = (fn: unknown) => (fn as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler

describe('getCredits', () => {
  // The ledger keeps every meter the entity was ever credited on. One the
  // catalog has since retired comes back nameless — and a client asking
  // for "the balance" takes the first meter, so the configured ones lead.
  it('returns configured meters first, each named, unknown ones after', async () => {
    const named = setupBilling(components, {
      ...(config as object),
      credits: { credits: { meterId: 'm_current', unit: { one: 'page', other: 'pages' } } },
      billTo: 'user',
    } as never)
    const ctx = {
      auth: { getUserIdentity: async () => ({ subject: 'u1', email: 'a@b.com', sessionId: 's1' }) },
      runQuery: vi.fn(componentReads({
        row: {
          customerId: 'cus_1',
          activeProductIds: [],
          benefits: [],
          meters: [
            { meterId: 'm_retired', balance: 0, creditedUnits: 0, consumedUnits: 0 },
            { meterId: 'm_current', balance: 50, creditedUnits: 50, consumedUnits: 0 },
          ],
        },
      }, authTables({}))),
    }

    const result = await handlerOf(named.api.getCredits)(ctx, {}) as { meters: Array<{ meterId: string, name?: string, balance: number }> }

    expect(result.meters.map(meter => meter.meterId)).toStrictEqual(['m_current', 'm_retired'])
    // With the unit the catalog names, for the packaged labels.
    expect(result.meters[0]).toMatchObject({ name: 'credits', balance: 50, unit: { one: 'page', other: 'pages' } })
    expect(result.meters[1]!.name).toBeUndefined()
    expect(result.meters[1]).not.toHaveProperty('unit')
  })

  // How the packaged pages tell a customer at zero from an app with no credits.
  it('answers a declared meter nothing was credited on at 0, and none where the catalog declares none', async () => {
    const ctx = {
      auth: { getUserIdentity: async () => ({ subject: 'u1', email: 'a@b.com', sessionId: 's1' }) },
      runQuery: vi.fn(componentReads({}, authTables({}))),
    }
    const read = (fields: object) => handlerOf(setupBilling(components, { ...(config as object), ...fields, billTo: 'user' } as never).api.getCredits)(ctx, {})
    expect(await read({ credits: { credits: { meterId: 'm_credits' } } })).toEqual({ meters: [{ meterId: 'm_credits', name: 'credits', balance: 0, creditedUnits: 0, consumedUnits: 0 }] })
    expect(await read({ catalog: { plans: { pro: { name: 'Pro', prices: { month: 1200 } } } } })).toEqual({ meters: [] })
  })
})

describe('resyncEntitlements', () => {
  const handler = (instance: Billing) => (instance.api.resyncEntitlements as unknown as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler
  const ctx = () => ({ runQuery: vi.fn(), runMutation: vi.fn(), runAction: vi.fn(), scheduler: { runAfter: vi.fn() }, auth: { getUserIdentity: vi.fn(async () => null) } })

  // With `billTo: 'user'` an app's own resolver may bill a team of its own
  // tables: paging the accounts would read entities that are not its, and
  // say every one was read again.
  it('pages nothing for an app that bills entities of its own, and says so', async () => {
    const own = setupBilling(components, { ...(config as object), billTo: 'user', resolveEntity: vi.fn(async () => null) } as never)
    const run = ctx()
    await expect(handler(own)(run, {})).resolves.toBe('custom_entities')
    expect(run.runQuery).not.toHaveBeenCalled()
    expect(run.scheduler.runAfter).not.toHaveBeenCalled()
  })
})

describe('billing entity resolution (billTo)', () => {
  function identityCtx(claims: Record<string, unknown> | null, memberships: Record<string, string> = { 'org-1': 'owner' }, made: Record<string, string[]> = {}) {
    const member = authTables(memberships, undefined, made)
    return {
      runQuery: vi.fn(componentReads({}, member)),
      runMutation: makeCtx().runMutation,
      auth: { getUserIdentity: vi.fn(async () => claims && { sessionId: 's1', ...claims }) },
    }
  }

  /** A billing whose `credits` meter guards spends, so each spend names its entity in the debit. */
  function setup(overrides: Partial<Parameters<typeof setupBilling>[1]> = {}) {
    return setupBilling(components, { ...(config as object), credits: { credits: { meterId: 'm1' } }, ...overrides } as never)
  }

  /** The entities a context's spends debited. */
  const debited = (ctx: { runMutation: ReturnType<typeof vi.fn> }) => called(ctx.runMutation, 'billing.debit').map(args => (args as { userId: string }).userId)
  const checkoutArgs = { plan: 'pro', origin: 'https://app', successUrl: 'https://app/done' }

  it('bills the active workspace by default (zero config)', async () => {
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' })
    await setup().spendCredits(ctx as never, { meter: 'credits' })
    expect(debited(ctx)).toEqual(['org-1'])
  })

  it('bills the signed-in user with billTo: "user"', async () => {
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' })
    await setup({ billTo: 'user' }).spendCredits(ctx as never, { meter: 'credits' })
    expect(debited(ctx)).toEqual(['u1'])
  })

  it('an explicit userId wins over identity resolution', async () => {
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' })
    await setup().spendCredits(ctx as never, { userId: 'org-override', meter: 'credits' })
    expect(debited(ctx)).toEqual(['org-override'])
  })

  it('refuses a spend that names no meter, which would charge nothing', async () => {
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' })
    await expect(setup().spendCredits(ctx as never, { name: 'credits', value: 5 })).rejects.toThrow(/name the `meter`/)
    expect(debited(ctx)).toEqual([])
  })

  it('refuses a caller nobody signed in as, with no explicit userId, as unauthenticated', async () => {
    const instance = setup()
    await expect(instance.spendCredits(identityCtx(null) as never, { name: 'credits' }))
      .rejects.toMatchObject({ data: { code: 'unauthenticated' }, message: expect.stringMatching(/no billing entity/) })
    await expect(instance.refundCredits(identityCtx(null) as never, { meter: 'credits', value: 1 }))
      .rejects.toMatchObject({ data: { code: 'unauthenticated' } })
  })

  it('org mode without an active workspace claim yields no entity', async () => {
    await expect(
      setup().spendCredits(identityCtx({ subject: 'u1' }) as never, { name: 'credits' }),
    ).rejects.toMatchObject({ data: { code: 'no_workspace' }, message: expect.stringMatching(/needs an active workspace/) })
  })

  it('reads the caller\'s membership fresh, and refuses a removed member or an impersonating admin a spend', async () => {
    const instance = setup()
    // The token still names the workspace; the member table no longer does.
    const removed = { ...identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' }), runQuery: vi.fn(componentReads({}, memberRead(null))) }
    await expect(instance.spendCredits(removed as never, { meter: 'credits' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_member' } })
    expect(called(removed.runQuery, 'adapter.findOne')).toContainEqual({
      model: 'member',
      where: [{ field: 'organizationId', value: 'org-1' }, { field: 'userId', value: 'u1' }],
    })
    expect(await handlerOf(instance.api.getCredits)(removed, {})).toBeNull()

    const impersonated = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1', impersonatedBy: 'admin-1' })
    await expect(instance.spendCredits(impersonated as never, { meter: 'credits' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'impersonating' } })
    // Reading is not spending: the impersonating admin still sees the balance.
    await handlerOf(instance.api.getCredits)(impersonated, {})
    expect(called(impersonated.runQuery, 'billing.getByUser')).toEqual([{ userId: 'org-1' }])
    expect(debited(removed)).toEqual([])
    expect(debited(impersonated)).toEqual([])
  })

  it('one resolveEntity serves the reactive reads, spends and checkout alike', async () => {
    const resolveEntity = vi.fn(async () => ({ kind: 'workspace' as const, id: 'team-7', email: 'billing@team.test' }))
    const instance = setup({ resolveEntity })
    // A workspace the resolver picks: the caller owns it.
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' }, { 'team-7': 'owner' })

    // A spend bills the resolver's entity, not the active workspace claim.
    await instance.spendCredits(ctx as never, { meter: 'credits' })
    expect(debited(ctx)).toEqual(['team-7'])

    // The reactive read looks up the same entity's cache row.
    await handlerOf(instance.api.getCredits)(ctx, {})
    expect(called(ctx.runQuery, 'billing.getByUser')).toEqual([{ userId: 'team-7' }])

    // Checkout looks up the same entity's provider customer and checks out as it.
    answers['POST checkouts'] = () => json({ id: 'chk_1', url: 'https://sandbox.polar.sh/checkout/chk_1', client_secret: 'polar_c_1', expires_at: new Date(Date.now() + 86_400_000).toISOString() })
    answers['POST customers'] = () => json({ id: 'cus_team' })
    const checkout = await handlerOf(instance.api.createCheckout)(ctx, checkoutArgs)
    expect(checkout).toStrictEqual({ url: 'https://sandbox.polar.sh/checkout/chk_1' })
    expect(polar.find(call => call.path === 'customers')).toMatchObject({ body: { type: 'team', external_id: 'team-7', owner: { email: 'billing@team.test' } } })
    expect(called(ctx.runQuery, 'records.customerOf')).toContainEqual({ entityId: 'team-7', provider: 'polar' })
    const created = polar.filter(call => call.method === 'POST' && call.path === 'checkouts')
    expect(created).toEqual([expect.objectContaining({ body: expect.objectContaining({ customer_id: 'cus_team', products: ['p1'], metadata: expect.objectContaining({ entity_id: 'team-7' }) }) })])
    // A checking call hands the resolver the access it asks for.
    expect(resolveEntity).toHaveBeenCalledWith(ctx, expect.objectContaining({ access: 'manage', impersonation: 'refused' }))
  })

  it('refuses a workspace your own resolver picks that the caller does not belong to, with billTo: \'organization\'', async () => {
    const instance = setup({ resolveEntity: vi.fn(async () => ({ kind: 'workspace' as const, id: 'team-9', email: '' })) })
    // A member of org-1 only: the resolver's team-9 is someone else's.
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' })
    await expect(instance.spendCredits(ctx as never, { meter: 'credits' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_member' } })
    expect(await handlerOf(instance.api.getCredits)(ctx, {})).toBeNull()
    expect(debited(ctx)).toEqual([])
  })

  it('hands your own resolver the rule with billTo: \'user\', so it can refuse a caller who may only read', async () => {
    // Teams of the app's own: a viewer reads, only an owner manages.
    const resolveEntity = vi.fn(async (_ctx: BillingEntityCtx, rule?: { access: string }) => {
      if (rule?.access === 'manage') throw backendError('forbidden', { reason: 'not_billing_manager' })
      return { kind: 'workspace' as const, id: 'team-1', email: '' }
    })
    const instance = setup({ billTo: 'user', resolveEntity })
    const ctx = identityCtx({ subject: 'u1' }, {})
    await handlerOf(instance.api.getCredits)(ctx, {})
    expect(called(ctx.runQuery, 'billing.getByUser')).toEqual([{ userId: 'team-1' }])
    await expect(handlerOf(instance.api.createCheckout)(ctx, checkoutArgs))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_billing_manager' } })
    expect(resolveEntity).toHaveBeenCalledWith(ctx, expect.objectContaining({ access: 'member' }))
    expect(polar).toEqual([])
  })

  it('reads the account fresh: a banned or deleted one is refused whatever its token says', async () => {
    const instance = setup()
    for (const [account, refusal] of [[{ role: 'user', banned: true }, { code: 'forbidden', reason: 'banned' }], [null, { code: 'unauthenticated' }]] as const) {
      const ctx = { ...identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' }), runQuery: vi.fn(componentReads({}, authTables({ 'org-1': 'owner' }, account))) }
      await expect(instance.spendCredits(ctx as never, { meter: 'credits' })).rejects.toMatchObject({ data: refusal })
      expect(await handlerOf(instance.api.getCredits)(ctx, {})).toBeNull()
    }
  })

  it('reads the member table once per call, and again with reread', async () => {
    const instance = setup()
    const memberships: Record<string, string> = { 'org-1': 'owner' }
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' }, memberships)
    await instance.requireEntity(ctx as never, { access: 'manage' })
    // The same call demotes the caller, then checks again.
    memberships['org-1'] = 'member'
    expect(await instance.requireEntity(ctx as never, { access: 'manage' })).toMatchObject({ id: 'org-1' })
    await expect(instance.requireEntity(ctx as never, { access: 'manage', reread: true })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_billing_manager' } })
  })

  it('lets a role the workspace made manage billing exactly when it holds billing:manage', async () => {
    const instance = setup()
    const caller = (...permissions: string[]) => identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' }, { 'org-1': 'role-made' }, { 'role-made': permissions })
    const accountant = caller('billing:manage')
    expect(await instance.requireEntity(accountant as never, { access: 'manage' })).toMatchObject({ id: 'org-1' })
    expect(await handlerOf(instance.api.getBilling)(accountant, {})).toMatchObject({ canManage: true })
    const manager = caller('members:manage', 'workspace:manage')
    await expect(instance.requireEntity(manager as never, { access: 'manage' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_billing_manager' } })
    expect(await handlerOf(instance.api.getBilling)(manager, {})).toMatchObject({ canManage: false })
    // Both read what the workspace has, as every member does.
    for (const ctx of [accountant, manager]) expect(await instance.requireEntity(ctx as never, { access: 'member' })).toMatchObject({ id: 'org-1' })
  })

  it('keeps your own resolver\'s refusal: a read answers null for it, getBilling says no, a crash stays one', async () => {
    const refuse = vi.fn(async (_ctx: BillingEntityCtx, rule?: { access: string }): Promise<null | { kind: 'workspace', id: string, email: string }> => {
      if (rule?.access !== 'member') throw backendError('forbidden', { reason: 'not_billing_manager' })
      return { kind: 'workspace' as const, id: 'team-1', email: '' }
    })
    const instance = setup({ billTo: 'user', resolveEntity: refuse })
    const ctx = identityCtx({ subject: 'u1' }, {})
    expect(await handlerOf(instance.api.getBilling)(ctx, {})).toMatchObject({ provider: 'polar', canManage: false, saveOffers: false, softOptIn: false, capabilities: BILLING_CAPABILITIES.polar })
    await expect(instance.requireEntity(ctx as never, { access: 'manage' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_billing_manager' } })

    const crash = setup({
      billTo: 'user',
      resolveEntity: vi.fn(async () => {
        throw new Error('the team table is gone')
      }),
    })
    await expect(handlerOf(crash.api.getCredits)(ctx, {})).rejects.toThrow('the team table is gone')

    // A service that failed is no refusal of the caller: it stays a failure, never "no billing".
    for (const failure of [backendError('unavailable', { service: 'billing', reason: 'provider_refused' }), backendError('rate_limited', { limit: 'billingSync' })]) {
      const failing = setup({ billTo: 'user', resolveEntity: vi.fn(async () => Promise.reject(failure)) })
      await expect(handlerOf(failing.api.getCredits)(ctx, {})).rejects.toBe(failure)
    }
  })

  it('fails closed on an access it does not know', async () => {
    const instance = setup()
    const ctx = identityCtx({ subject: 'u1', activeOrganizationId: 'org-1' }, { 'org-1': 'member' })
    for (const access of ['admin', 'MEMBER', undefined]) {
      await expect(instance.requireEntity(ctx as never, { access } as never)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'permission' } })
    }
    expect(await instance.requireEntity(ctx as never, { access: 'member' })).toMatchObject({ id: 'org-1' })
  })

  // One unit for every window: `RECENT_SIGN_IN_TTL` is milliseconds, and so is the rule's `recentSignIn`.
  it('counts a rule\'s recentSignIn in milliseconds: RECENT_SIGN_IN_TTL refuses a sign-in eleven minutes old', async () => {
    const instance = setup()
    const signedIn = (minutesAgo: number) => identityCtx({ subject: 'u1', activeOrganizationId: 'org-1', sessionId: 's1', authTime: Date.now() - minutesAgo * 60_000 })
    await expect(instance.requireEntity(signedIn(11) as never, { access: 'manage', recentSignIn: RECENT_SIGN_IN_TTL }))
      .rejects.toMatchObject({ data: { code: 'reauthentication_required' } })
    expect(await instance.requireEntity(signedIn(9) as never, { access: 'manage', recentSignIn: RECENT_SIGN_IN_TTL })).toMatchObject({ id: 'org-1' })
  })

  it('hands resolveEntity every context, signed in or not; its null answers reads with null and refuses provider calls', async () => {
    const resolveEntity = vi.fn(async (ctx: BillingEntityCtx) =>
      (await ctx.auth.getUserIdentity()) ? { kind: 'workspace' as const, id: 'team-7', email: '' } : null)
    const instance = setup({ resolveEntity })
    // An internal call with no caller: `auth` is there, its identity is null.
    const signedOut = identityCtx(null)

    expect(await instance.resolveEntity(signedOut as never)).toBeNull()
    expect(resolveEntity).toHaveBeenCalledWith(signedOut, undefined)
    expect(await handlerOf(instance.api.getCredits)(signedOut, {})).toBeNull()
    await expect(handlerOf(instance.api.createCheckout)(signedOut, checkoutArgs))
      .rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    expect(polar).toEqual([])
  })

  it('refuses a signed-in caller resolveEntity finds no entity for as no_workspace, naming the resolver', async () => {
    const instance = setup({ resolveEntity: vi.fn(async () => null) })
    const refusal = handlerOf(instance.api.createCheckout)(identityCtx({ subject: 'u1' }), checkoutArgs)
    await expect(refusal).rejects.toMatchObject({ data: { code: 'no_workspace' } })
    await expect(refusal).rejects.toThrow('[nuxt-backend] Billing found no billing entity for this caller: `billing.resolveEntity` returned null.')
    expect(polar).toEqual([])
  })
})

describe('provider refusals stop at the package boundary', () => {
  const signedIn = (claims: Record<string, unknown> = {}, options: MakeCtxOptions = { customer: 'cus_1' }) => ({ ...makeCtx(options), auth: { getUserIdentity: async () => ({ subject: 'u1', email: 'a@example.com', emailVerified: true, activeOrganizationId: 'org-1', sessionId: 's1', ...claims }) } })
  const portalSessions = () => polar.filter(call => call.method === 'POST' && call.path === 'customer-sessions')

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('generateCustomerPortalUrl refuses a failed portal session as unavailable, without the provider\'s body', async () => {
    // What Polar answers with: its body echoes the request, which must never reach a caller.
    answers['POST customer-sessions'] = () => json({ error: 'NotPermitted', detail: 'a@example.com may not' }, 403)
    const refusal = await handlerOf(billing.api.createPortal)(signedIn(), { returnUrl: 'https://app/settings' }).catch((error: unknown) => error)
    expect(portalSessions()).toEqual([expect.objectContaining({ body: { customer_id: 'cus_1', member_id: 'mem_owner', return_url: 'https://app/settings' } })])
    expect(getBackendError(refusal)).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
    expect(String(refusal)).not.toContain('a@example.com')
    expect(String(refusal)).not.toContain('NotPermitted')
  })

  it('generateCustomerPortalUrl answers the portal URL, and refuses an entity without a customer by code', async () => {
    answers['POST customer-sessions'] = () => json({ customer_portal_url: 'https://sandbox.polar.sh/portal/1' })
    expect(await handlerOf(billing.api.createPortal)(signedIn(), {})).toEqual({ url: 'https://sandbox.polar.sh/portal/1' })

    await expect(handlerOf(billing.api.createPortal)(signedIn({}, { customer: null }), {}))
      .rejects.toMatchObject({ data: { code: 'not_ready', reason: 'no_customer' } })
    expect(portalSessions()).toHaveLength(1)
  })

  it('refuses a member who manages no billing, and a removed one, before the provider is asked', async () => {
    for (const [memberRole, reason] of [['member', 'not_billing_manager'], [null, 'not_member']] as const) {
      const caller = { ...signedIn({}, { customer: 'cus_1', memberRole }) }
      for (const call of [
        () => handlerOf(billing.api.createPortal)(caller, {}),
        () => handlerOf(billing.api.createCheckout)(caller, { plan: 'pro', origin: 'https://app', successUrl: 'https://app/done' }),
        () => billing.cancelSubscription(caller as never),
        () => billing.getOrders(caller as never),
      ]) {
        expect(getBackendError(await call().catch((error: unknown) => error))).toMatchObject({ code: 'forbidden', data: { reason } })
      }
      expect(called(caller.runQuery, 'records.customerOf')).toEqual([])
    }
    expect(polar).toEqual([])
  })

  it('lets a workspace admin manage billing, as its owner does', async () => {
    answers['POST customer-sessions'] = () => json({ customer_portal_url: 'https://sandbox.polar.sh/portal/1' })
    const admin = signedIn({}, { customer: 'cus_1', memberRole: 'admin' })
    expect(await handlerOf(billing.api.createPortal)(admin, {})).toEqual({ url: 'https://sandbox.polar.sh/portal/1' })
  })

  it('generateCustomerPortalUrl opens a user entity\'s own customer with billTo: \'user\', no member read', async () => {
    const personal = setupBilling(components, { ...(config as object), billTo: 'user' } as never)
    answers['POST customer-sessions'] = () => json({ customer_portal_url: 'https://sandbox.polar.sh/portal/1' })
    const ctx = signedIn()
    await handlerOf(personal.api.createPortal)(ctx, {})
    expect(called(ctx.runQuery, 'adapter.findOne').filter(args => (args as { model: string }).model === 'member')).toEqual([])
    expect(called(ctx.runQuery, 'records.customerOf')).toEqual([{ entityId: 'u1', provider: 'polar' }])
    expect(portalSessions()).toEqual([expect.objectContaining({ body: { customer_id: 'cus_1', member_id: 'mem_owner' } })])
  })

  it('refuses a signed-out caller as unauthenticated before it says billing is not configured', async () => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', '')
    const unconfigured = setupBilling(components, { email, catalog: CATALOG } as never)
    const signedOut = { ...makeCtx(), auth: { getUserIdentity: async () => null } }
    await expect(handlerOf(unconfigured.api.createPortal)(signedOut, {})).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    await expect(handlerOf(unconfigured.api.createCheckout)(signedOut, { productIds: ['p'], origin: 'https://app', successUrl: 'https://app/done' }))
      .rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    await expect(handlerOf(unconfigured.api.createGiftCheckout)(signedOut, { productId: 'p', recipientEmail: 'a@example.com', origin: 'https://app', successUrl: 'https://app/done' }))
      .rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    await expect(unconfigured.cancelSubscription(signedOut as never)).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    // Signed in, the missing token is what refuses.
    await expect(handlerOf(unconfigured.api.createPortal)(signedIn(), {}))
      .rejects.toMatchObject({ data: { code: 'unavailable', service: 'billing', reason: 'not_configured' } })
    expect(polar).toEqual([])
  })

  it('refuses a signed-out caller by code, before any provider call', async () => {
    const signedOut = { ...makeCtx(), auth: { getUserIdentity: async () => null } }
    await expect(handlerOf(billing.api.createPortal)(signedOut, {})).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    await expect(handlerOf(billing.api.syncEntitlements)(signedOut, {})).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    expect(signedOut.runMutation).not.toHaveBeenCalled()
    expect(polar).toEqual([])
  })

  it('refuses an insufficient balance with the balance and the need', async () => {
    const meters = setupBilling(components, { ...(config as object), credits: { credits: { meterId: 'm1' } } } as never)
    const refusal = await meters.reserveCredits(makeCtx({ debit: { ok: false, reason: 'insufficient', balance: 0 } }) as never, { userId: 'org-1', meter: 'credits' })
      .catch((error: unknown) => error)
    expect(getBackendError(refusal)).toEqual({
      code: 'insufficient_credits',
      data: { meter: 'credits', balance: 0, need: 1 },
      message: 'Not enough credits: 0 left, 1 needed. Top up to continue.',
    })
  })
})

describe('syncEntitlements', () => {
  it('writes the plan the records hold to the cache, asking the provider nothing', async () => {
    const ctx = { ...makeCtx({ customer: 'cus_1', subscriptions: [proSubscription({ entityId: 'org-1' })] }), auth: { getUserIdentity: async () => ({ subject: 'u1', email: 'a@example.com', activeOrganizationId: 'org-1', sessionId: 's1' }) } }
    await expect(handlerOf(billing.api.syncEntitlements)(ctx, {})).resolves.toBeNull()
    expect(called(ctx.runMutation, 'ledger.setPlanState')).toEqual([expect.objectContaining({ userId: 'org-1', customerId: 'cus_1', activeProductIds: ['p1'] })])
    expect(polar).toEqual([])
  })
})
