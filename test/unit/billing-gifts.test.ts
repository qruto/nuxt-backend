import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBillingContext } from '../../src/convex/billing/context'
import { createCustomers } from '../../src/convex/billing/customers'
import { createGifts, giftSenderName } from '../../src/convex/billing/gifts'
import type { GiftOrder } from '../../src/convex/billing/ledger-gifts'
import { createPurchaseRules } from '../../src/convex/billing/purchase'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'
import { setupEmail } from '#hub/email'
import { backendError } from '#hub/errors'

// Credit-pack gifts on Polar, where the backend keeps the records: the
// purchaser buys the pack on their own billing entity with the gift's id in
// the checkout's metadata and codes kept off the page, the paid order (as
// the pipeline recorded it) marks the gift paid and tells the recipient, and
// the recipient's claim grants the pack's credits from the ledger into their
// own entity. The component is an in-memory gift row the mutations below
// move through its states; Polar's API is a stubbed `fetch`. The flows end
// to end, over the real component, are the commerce suite's
// (test/convex-component/commerce-suite.ts, `a gift of a pack`).

/** The component's functions, each a reference that names its path (`gifts.get`), as `ctx` reads it back. */
const PATH = Symbol('path')
function refs(path: string[] = []): unknown {
  return new Proxy({}, {
    get: (_target, prop) => prop === PATH ? path.join('.') : typeof prop === 'symbol' || prop === 'then' ? undefined : refs([...path, prop]),
    has: () => true,
  })
}
const nameOf = (ref: unknown): string => (ref as Record<symbol, string>)[PATH] ?? ''

const components = { backend: refs() } as never
const email = setupEmail(components)

const CATALOG = {
  currency: 'usd',
  meters: { credits: {} },
  plans: { pro: { name: 'Pro', prices: { month: 1200 } } },
  packs: { credits500: { name: '500 credits', price: { usd: 2000, eur: 1800 }, credits: { meter: 'credits', units: 500 } } },
}
// A plan and a credit pack `billing sync` wrote ids for. The deployment delivers mail live, so it bills in production too.
const config = {
  email,
  accessToken: 'oat_test',
  catalog: CATALOG,
  products: { production: { polar: { products: { pro: 'p1', credits500: 'p_pack' } } } },
  trustedOrigins: ['https://app'],
} as unknown as SetupBillingConfig

/** The gift functions of one `setupBilling` call with `extra` config. */
function build(extra: Record<string, unknown> = {}) {
  const context = createBillingContext(components, { ...config, ...extra } as SetupBillingConfig)
  const rules = createPurchaseRules(context)
  // A free plan that starts and queues nothing: a pack gift never reaches it.
  const freePlan = { start: async () => 'subscribed' as const, queue: async () => {}, isFreeProduct: async () => false }
  return createGifts(context, createCustomers(context, rules), rules, freePlan)
}

const purchaser = { subject: 'u-buyer', sessionId: 's-buyer', email: 'buyer@acme.dev', emailVerified: true, name: 'Buyer', activeOrganizationId: 'org-team' }
const recipient = { subject: 'u-r', sessionId: 's-r', email: 'R@Acme.dev', emailVerified: true, name: 'Rita', activeOrganizationId: 'org-team' }

type Read = (name: string, args?: unknown) => unknown

/** The member table as a test's caller finds it: their role in each workspace, no row for any other. */
const memberOf = (memberships: Record<string, string>): Read => (name, args) => {
  const { model, where = [] } = (args ?? {}) as { model?: string, where?: Array<{ field: string, value: unknown }> }
  if (name !== 'adapter.findOne' || model !== 'member') return undefined
  const role = memberships[where.find(clause => clause.field === 'organizationId')?.value as string]
  return role ? { role } : null
}

/** The session row the fresh check finds for a test's caller, who is the session's; `undefined` for any other read. */
const liveSession: Read = (name, args) => {
  const { model, where = [] } = (args ?? {}) as { model?: string, where?: Array<{ value: unknown }> }
  return name === 'adapter.findOne' && model === 'session' ? { userId: String(where[0]?.value).replace('s-', 'u-') } : undefined
}

/** The account and session rows the fresh check finds for a test's caller; `undefined` for any other read. */
const liveAccount: Read = (name, args) =>
  name === 'adapter.findOne' && (args as { model?: string } | undefined)?.model === 'user' ? { role: 'user', banned: false } : liveSession(name, args)

const giftArgs = { pack: 'credits500', recipientEmail: 'r@acme.dev', origin: 'https://app', successUrl: 'https://app/done' }

/** The purchaser's earlier, paid order, as the records hold it. */
const PAID_ORDER = { orderId: 'order_earlier', status: 'paid', amount: 2900 }

interface GiftRow {
  id: string
  recipientEmail: string
  purchaserUserId: string
  purchaserEntityId?: string
  purchaserName?: string
  pack?: string
  productIds: string[]
  giftProductId?: string
  message?: string
  status: string
  billingOrderId?: string
  amount?: number
  currency?: string
  claimingEntityId?: string
  claimingUserId?: string
  claimedEntityId?: string
  notifiedAt?: number
  deliverAt?: number
  deliveredAt?: number
  noticeCount?: number
  recipientChanges?: number
  remindedAt?: number
  createdAt: number
}

/**
 * One gift row the component mutations move through its states, the
 * signed-in caller, what was emailed, and the orders the records hold of
 * each entity. `personal` is the caller's personal workspace; `bought` how
 * many gifts they bought in the window.
 */
function world(row: Partial<GiftRow> = {}, { claims = purchaser as Record<string, unknown> | null, personal = 'org-personal' as string | null, bought = 0, toAddress = 0, account = { role: 'user', banned: false } as { role: string, banned: boolean } | null, orders = { 'org-personal': [PAID_ORDER] } as Record<string, unknown[]> } = {}) {
  const gift: GiftRow = {
    id: 'gift-1',
    recipientEmail: 'r@acme.dev',
    purchaserUserId: 'u-buyer',
    purchaserEntityId: 'org-buyer',
    purchaserName: 'Buyer',
    pack: 'credits500',
    productIds: ['p_pack'],
    giftProductId: 'p_pack',
    status: 'pending',
    createdAt: 1,
    ...row,
  }
  const sends: Array<Record<string, unknown>> = []
  const reads: Read = (name, args) => {
    const input = (args ?? {}) as Record<string, unknown>
    // The account as the user table holds it now, read fresh.
    if (name === 'adapter.findOne' && input.model === 'user') return account
    if (name === 'adapter.findOne' && input.model === 'session') return liveSession(name, args)
    if (name === 'gifts.get') return { ...gift }
    if (name === 'gifts.getByOrder') return gift.billingOrderId !== undefined && input.billingOrderId === gift.billingOrderId ? { ...gift } : null
    if (name === 'gifts.listByEmail') return [{ ...gift }]
    if (name === 'gifts.personalEntity') return personal
    if (name === 'gifts.countBought') return { count: bought, oldest: bought > 0 ? Date.now() - 1000 : null }
    if (name === 'gifts.countToAddress') return toAddress
    if (name === 'records.ordersOf') return { page: orders[input.entityId as string] ?? [], isDone: true, continueCursor: '' }
    return null
  }
  const writes = async (name: string, args?: unknown): Promise<unknown> => {
    const input = (args ?? {}) as Record<string, unknown>
    switch (name) {
      case 'gifts.create':
        return 'gift-1'
      case 'gifts.markPaid':
        if (gift.status === 'pending') Object.assign(gift, { status: 'paid', billingOrderId: input.billingOrderId, amount: input.amount, currency: input.currency, deliverAt: gift.deliverAt ?? Date.now() })
        return null
      case 'gifts.markNotified':
        gift.notifiedAt ??= Date.now()
        return true
      case 'gifts.markDelivered':
        if (gift.status !== 'paid' || gift.deliveredAt !== undefined) return false
        gift.deliveredAt = Date.now()
        return true
      case 'gifts.noteNotice':
        gift.noticeCount = (gift.noticeCount ?? 0) + 1
        if (input.reminder) gift.remindedAt = Date.now()
        return null
      case 'gifts.startClaim':
        Object.assign(gift, { claimingUserId: input.userId, claimingEntityId: input.entityId })
        return true
      case 'gifts.markClaimed':
        if (gift.status === 'paid') Object.assign(gift, { status: 'claimed', claimedEntityId: input.entityId })
        return null
      case 'gifts.markRefunded':
        if (gift.status === 'claimed' || gift.status === 'refunded') return false
        gift.status = 'refunded'
        return true
      case 'ledger.grantCredits':
        return { granted: true }
      case 'email.send':
        sends.push(input)
        return 'email_1'
    }
    return null
  }
  const ctx = {
    runQuery: vi.fn(async (ref: unknown, args?: unknown): Promise<unknown> => reads(nameOf(ref), args)),
    runMutation: vi.fn(async (ref: unknown, args?: unknown): Promise<unknown> => writes(nameOf(ref), args)),
    auth: { getUserIdentity: vi.fn(async () => claims) },
  }
  /** Answer the reads by name: `read` first, then the world's own. */
  const answer = (read: Read) => ctx.runQuery.mockImplementation(async (ref: unknown, args?: unknown) => read(nameOf(ref), args) ?? reads(nameOf(ref), args))
  /** Whether the ctx called the component function `name`, with `args` when given. */
  const called = (kind: 'runQuery' | 'runMutation', name: string) => ctx[kind].mock.calls.filter(([ref]) => nameOf(ref) === name).map(([, args]) => args)
  return { gift, ctx, sends, answer, called }
}

/** A registered function's implementation, the seam convex-test drives too. */
const handlerOf = (fn: unknown) => (fn as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler

/** One request Polar's API was sent: its method, its path under `/v1/` and its JSON body. */
interface PolarCall { method: string, path: string, body: Record<string, unknown> }
let polar: PolarCall[]

/** Polar's API as a gift reaches it: a checkout opened, an order read and refunded. */
function stubPolar() {
  polar = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host !== 'api.polar.sh') throw new Error(`unexpected fetch to ${url.host}`)
    const call: PolarCall = { method: init.method ?? 'GET', path: url.pathname.replace(/^\/v1\//, '').replace(/\/$/, ''), body: typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {} }
    polar.push(call)
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
    if (call.method === 'POST' && call.path === 'customers') return json({ id: 'cus_team' })
    if (call.method === 'POST' && call.path === 'checkouts') return json({ id: 'chk_1', url: 'https://polar.sh/checkout/chk_1', client_secret: 'polar_c_1', expires_at: new Date(Date.now() + 3600_000).toISOString() })
    if (call.method === 'GET' && call.path === 'orders/order_gift') return json({ id: 'order_gift', refundable_amount: 2000, total_amount: 2000, net_amount: 2000, currency: 'usd' })
    if (call.method === 'POST' && call.path === 'refunds') return json({ id: 'refund_1', order_id: call.body.order_id, amount: call.body.amount, tax_amount: 0, currency: 'usd', status: 'pending', reason: call.body.reason, created_at: new Date().toISOString(), modified_at: null })
    return new Response(JSON.stringify({ error: 'ResourceNotFound' }), { status: 404 })
  }))
}

const checkouts = () => polar.filter(call => call.method === 'POST' && call.path === 'checkouts')

let gifts: ReturnType<typeof build>

beforeEach(() => {
  // A deployment that delivers to real addresses; the tests about one that
  // can't say so.
  vi.stubEnv('EMAIL_API_KEY', 're_test')
  vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
  vi.stubEnv('EMAIL_FROM', 'Acme <hello@acme.dev>')
  vi.stubEnv('BILLING_PROVIDER', 'polar')
  stubPolar()
  gifts = build()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('buying a gift', () => {
  const giftCheckout = (instance = gifts) => handlerOf(instance.createGiftCheckout)

  it('buys the pack on the purchaser\'s own entity, the gift in its metadata, codes off, with no trace of the recipient', async () => {
    const { ctx, called } = world()

    const result = await giftCheckout()(ctx, { ...giftArgs, recipientEmail: 'R@Acme.dev', message: 'Happy birthday!' })

    expect(result).toStrictEqual({ url: 'https://polar.sh/checkout/chk_1' })
    expect(called('runMutation', 'gifts.create')).toStrictEqual([{
      recipientEmail: 'r@acme.dev',
      purchaserUserId: 'u-buyer',
      purchaserEntityId: 'org-personal',
      purchaserName: 'Buyer',
      pack: 'credits500',
      productIds: ['p_pack'],
      giftProductId: 'p_pack',
      // The pack as bought: what the claim grants, whatever the catalog says later.
      packCredits: { meter: 'credits', units: 500, rollover: true },
      message: 'Happy birthday!',
    }])
    // The purchaser's own workspace, by its customer: their receipt, and no
    // customer, name, address or email of the recipient in the checkout.
    expect(polar.map(call => `${call.method} ${call.path}`)).toEqual(['POST customers', 'POST checkouts'])
    expect(polar[0]!.body).toMatchObject({ type: 'team', external_id: 'org-personal', owner: { email: 'buyer@acme.dev' } })
    expect(checkouts()[0]!.body).toStrictEqual({
      products: ['p_pack'],
      customer_id: 'cus_team',
      // It comes back with the gift's id, which settles the gift where no webhook arrives.
      success_url: 'https://app/done?checkout_return=gift:gift-1',
      allow_discount_codes: false,
      allow_trial: false,
      metadata: { giftId: 'gift-1', entity_id: 'org-personal', checkout_key: 'gift:gift-1' },
    })
    expect(JSON.stringify(polar)).not.toMatch(/(?<![a-z])r@acme\.dev/i)
  })

  it('keeps of a very long name what the gift shows of it, so reading the gift stays cheap', async () => {
    const { ctx, called } = world({}, { claims: { ...purchaser, name: `Ada ${'a'.repeat(200_000)}` } })

    await giftCheckout()(ctx, giftArgs)

    expect(called('runMutation', 'gifts.create')).toMatchObject([{ purchaserName: `Ada ${'a'.repeat(36)}` }])
  })

  it('pays in a currency the pack is priced in, and refuses one it is not', async () => {
    await giftCheckout()(world().ctx, { ...giftArgs, currency: 'EUR' })
    expect(checkouts().at(-1)!.body).toMatchObject({ products: ['p_pack'], currency: 'eur' })
    const calls = checkouts().length
    await expect(giftCheckout()(world().ctx, { ...giftArgs, currency: 'gbp' })).rejects.toMatchObject({ data: { code: 'invalid_input', field: 'currency' } })
    expect(checkouts()).toHaveLength(calls)
  })

  it('needs an earlier paid order on an entity the purchaser owns, before anything is created', async () => {
    const { ctx, called } = world({}, { orders: { 'org-personal': [{ orderId: 'o_free', status: 'paid', amount: 0 }, { orderId: 'o_back', status: 'refunded', amount: 2000 }] } })

    await expect(giftCheckout()(ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'gift_refused', message: expect.stringContaining('after your first purchase') } })
    expect(called('runQuery', 'records.ordersOf')).toEqual([expect.objectContaining({ entityId: 'org-personal' })])
    expect(called('runMutation', 'gifts.create')).toEqual([])
    expect(polar).toEqual([])
  })

  it('counts orders across every workspace the purchaser owns', async () => {
    const { ctx, answer, called } = world({}, { orders: { 'org-team': [PAID_ORDER] } })
    answer(name => name === 'billing.entityProfile' ? { name: 'Mine', personal: true, owner: { userId: 'u-buyer', email: 'buyer@acme.dev', name: 'Buyer', emailVerified: true }, ownedEntityIds: ['org-personal', 'org-team'] } : undefined)

    await expect(giftCheckout()(ctx, giftArgs)).resolves.toEqual({ url: 'https://polar.sh/checkout/chk_1' })

    expect(called('runQuery', 'records.ordersOf').map(args => (args as { entityId: string }).entityId)).toEqual(['org-personal', 'org-team'])
    // The workspace it is bought on is named to the provider.
    expect(polar[0]!.body).toMatchObject({ external_id: 'org-personal', name: 'Mine' })
  })

  it('caps how many gifts one purchaser buys, whatever limiter the app passes', async () => {
    const { ctx } = world({}, { bought: 10 })
    await expect(giftCheckout()(ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'rate_limited', limit: 'gifts', retryAfter: expect.any(Number) } })
    expect(polar).toEqual([])

    const lenient = build({ giftLimit: { rate: 20 } })
    await expect(giftCheckout(lenient)(world({}, { bought: 10 }).ctx, giftArgs)).resolves.toEqual({ url: 'https://polar.sh/checkout/chk_1' })

    // A field left undefined keeps its default.
    const partial = build({ giftLimit: { rate: undefined, period: 7 * 24 * 60 * 60 * 1000 } })
    await expect(giftCheckout(partial)(world({}, { bought: 10 }).ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'rate_limited', limit: 'gifts' } })
  })

  it('counts the purchaser\'s open checkouts against the cap, and abandoned ones not', async () => {
    const { ctx, called } = world()
    await giftCheckout()(ctx, giftArgs)
    const [args] = called('runQuery', 'gifts.countBought') as Array<{ since: number, pendingSince: number }>
    expect(args!.since).toBeLessThan(args!.pendingSince)
    // Thirty days, in milliseconds.
    expect(Date.now() - args!.since).toBeCloseTo(30 * 86_400_000, -4)
    expect(Date.now() - args!.pendingSince).toBeGreaterThanOrEqual(60 * 60 * 1000 - 1000)
    expect(Date.now() - args!.pendingSince).toBeLessThanOrEqual(60 * 60 * 1000 + 1000)
  })

  it('never bills a workspace an app\'s own resolver names but the purchaser does not own', async () => {
    const resolveEntity = vi.fn(async () => ({ kind: 'workspace', id: 'org-shared', email: 'buyer@acme.dev' }))
    const resolved = build({ resolveEntity })
    const { ctx, answer } = world()
    // An admin of the shared workspace: a manager there, still not its owner.
    answer((name, args) => name === 'billing.entityProfile'
      ? { name: 'Shared', personal: false, owner: { userId: 'u-owner', email: 'o@acme.dev', name: 'O', emailVerified: true }, ownedEntityIds: ['org-shared'] }
      : memberOf({ 'org-shared': 'admin' })(name, args))

    await expect(giftCheckout(resolved)(ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'no_workspace' } })
    expect(polar).toEqual([])
  })

  it('checks the workspace an older resolver names, whatever rule it ignores: a plain member buys nothing on it', async () => {
    // Written before resolvers got a rule: it names the active workspace to everyone.
    const resolveEntity = vi.fn(async () => ({ kind: 'workspace', id: 'org-team', email: 'buyer@acme.dev' }))
    const resolved = build({ resolveEntity })
    // No profile of the workspace yet, and the purchaser only a member of it.
    for (const [memberships, refusal] of [[{ 'org-team': 'member' }, 'not_billing_manager'], [{}, 'not_member']] as const) {
      const buying = world()
      buying.answer(memberOf(memberships))
      await expect(giftCheckout(resolved)(buying.ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'forbidden', reason: refusal } })
      const claim = world({ status: 'paid', billingOrderId: 'order_gift' }, { claims: recipient })
      claim.answer(memberOf(memberships))
      await expect(handlerOf(resolved.claimGift)(claim.ctx, { giftId: 'gift-1' }))
        .rejects.toMatchObject({ data: { code: 'forbidden', reason: refusal } })
      expect(claim.called('runMutation', 'ledger.grantCredits')).toEqual([])
    }
    expect(polar).toEqual([])
  })

  it('asks an app\'s own resolver for an entity the purchaser manages, and keeps its refusal', async () => {
    // Teams of the app's own, billed per user: Buyer is a plain member of team-1.
    const resolveEntity = vi.fn(async (_ctx: unknown, rule?: { access: string }) => {
      if (rule?.access !== 'member') throw backendError('forbidden', { reason: 'not_billing_manager' })
      return { kind: 'workspace', id: 'team-1', email: 'billing@team.test' }
    })
    const teams = build({ billTo: 'user', resolveEntity })
    await expect(giftCheckout(teams)(world().ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_billing_manager' } })
    expect(resolveEntity).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ access: 'manage', impersonation: 'refused' }))
    await expect(handlerOf(teams.claimGift)(world({ status: 'paid', billingOrderId: 'order_gift' }, { claims: recipient }).ctx, { giftId: 'gift-1' }))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_billing_manager' } })
    expect(polar).toEqual([])
  })

  it('refuses an impersonating administrator and an account banned since its token was minted', async () => {
    await expect(giftCheckout()(world({}, { claims: { ...purchaser, impersonatedBy: 'admin-1' } }).ctx, giftArgs))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'impersonating' } })
    await expect(giftCheckout()(world({}, { account: { role: 'user', banned: true } }).ctx, giftArgs))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'banned' } })
    await expect(giftCheckout()(world({}, { account: null }).ctx, giftArgs))
      .rejects.toMatchObject({ data: { code: 'unauthenticated' } })
    expect(polar).toEqual([])
  })

  it('refuses a recipient the gift email would not reach, before the provider or the purchaser\'s money', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    const sandboxed = world()
    await expect(giftCheckout()(sandboxed.ctx, giftArgs))
      .rejects.toMatchObject({ data: { code: 'unavailable', service: 'email', reason: 'test_mode' } })
    vi.stubEnv('EMAIL_API_KEY', '')
    const keyless = world()
    await expect(giftCheckout()(keyless.ctx, giftArgs))
      .rejects.toMatchObject({ data: { code: 'unavailable', service: 'email', reason: 'unconfigured' } })
    expect([...sandboxed.called('runQuery', 'records.ordersOf'), ...keyless.called('runQuery', 'records.ordersOf')]).toEqual([])
    expect(polar).toEqual([])
    const logged = warn.mock.calls.flat().join('\n')
    expect(logged).toContain('email.undeliverable')
    expect(logged).not.toContain('r@acme.dev')
    // A test address still gets its copy in the sandbox inbox.
    vi.stubEnv('EMAIL_API_KEY', 're_test')
    await expect(giftCheckout()(world().ctx, { ...giftArgs, recipientEmail: 'delivered@resend.dev' })).resolves.toEqual({ url: 'https://polar.sh/checkout/chk_1' })
  })

  it('refuses a gift to the purchaser\'s own address', async () => {
    const { ctx, called } = world()
    await expect(giftCheckout()(ctx, { ...giftArgs, recipientEmail: 'Buyer@Acme.dev' }))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'gift_refused' } })
    expect(called('runQuery', 'records.ordersOf')).toEqual([])
  })

  it.each([
    ['a plan', { pack: 'pro' }, 'pack'],
    ['a key outside the catalog', { pack: 'credits_free' }, 'pack'],
    ['a product id in place of the key', { pack: 'p_pack' }, 'pack'],
    ['a recipient who is not an address', { recipientEmail: 'r@acme' }, 'recipientEmail'],
    ['a recipient the provider refuses', { recipientEmail: 'r@example.com' }, 'recipientEmail'],
    ['a foreign return URL', { successUrl: 'https://attacker.example/thanks' }, 'successUrl'],
    ['a foreign embed origin', { origin: 'https://attacker.example' }, 'origin'],
    ['the gift keys in its metadata', { metadata: { giftId: 'gift_of_someone_else' } }, 'metadata'],
    ['the claim phase in its metadata', { metadata: { Phase: 'claim' } }, 'metadata'],
    ['a message with a link', { message: 'Get yours at evil.com/now' }, 'message'],
    ['a message over 500 characters', { message: 'a'.repeat(501) }, 'message'],
  ])('refuses %s as invalid_input, before the provider', async (_name, extra, field) => {
    const { ctx, called } = world()
    await expect(giftCheckout()(ctx, { ...giftArgs, ...extra }))
      .rejects.toMatchObject({ data: { code: 'invalid_input', field } })
    expect(called('runQuery', 'records.ordersOf')).toEqual([])
    expect(polar).toEqual([])
  })

  it('never charges a shared workspace the purchaser only belongs to', async () => {
    const { ctx, answer } = world({}, { personal: null })
    // An admin there: past the manager check, and still no owner.
    answer((name, args) => name === 'billing.entityProfile' ? { name: 'Team', personal: false, owner: { userId: 'u-owner', email: 'o@acme.dev', name: 'O', emailVerified: true }, ownedEntityIds: ['org-team'] } : memberOf({ 'org-team': 'admin' })(name, args))

    await expect(giftCheckout()(ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'no_workspace' } })
    expect(polar).toEqual([])
  })

  it('never charges a workspace a stale token names, once the purchaser left it', async () => {
    // The token was minted while they owned org-team; the member table no longer has them.
    const { ctx, answer } = world({}, { personal: null })
    answer((name, args) => name === 'billing.entityProfile' ? { name: 'Team', personal: false, owner: { userId: 'u-buyer', email: 'buyer@acme.dev', name: 'B', emailVerified: true }, ownedEntityIds: ['org-team'] } : memberOf({})(name, args))

    await expect(giftCheckout()(ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_member' } })
    expect(polar).toEqual([])
  })

  it('asks canGift with the paying entity, and throws its sentence', async () => {
    const canGift = vi.fn(() => ({ allowed: false as const, message: 'Gifts go to example.com only.' }))
    const gated = build({ canGift })

    await expect(giftCheckout(gated)(world().ctx, giftArgs)).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'gift_refused', message: 'Gifts go to example.com only.' } })
    expect(canGift).toHaveBeenCalledWith(expect.anything(), { recipientEmail: 'r@acme.dev', purchaserUserId: 'u-buyer', purchaserEntityId: 'org-personal' })
    expect(polar).toEqual([])
  })

  it('moves a gift\'s date no more often than the billingSync limit allows: each date schedules a delivery', async () => {
    const rateLimiter = { limit: vi.fn(async () => ({ ok: false })) }
    const limited = build({ rateLimiter })
    const deliverAt = Date.now() + 5 * 24 * 60 * 60 * 1000
    const { ctx, gift, called } = world({ status: 'paid', deliverAt })

    await expect(handlerOf(limited.rescheduleGift)(ctx, { giftId: 'gift-1', deliverAt: deliverAt + 60 * 60 * 1000 })).rejects.toThrow(/Too many gift changes/)
    expect(rateLimiter.limit).toHaveBeenCalledWith(ctx, 'billingSync', { key: 'u-buyer', throws: true })
    expect(called('runMutation', 'gifts.setDeliverAt')).toEqual([])
    expect(gift.deliverAt).toBe(deliverAt)
  })

  it('is throttled per purchaser on the billingSync limit, before the pack is read', async () => {
    const rateLimiter = { limit: vi.fn(async () => ({ ok: false })) }
    const limited = build({ rateLimiter })
    const { ctx } = world()

    await expect(giftCheckout(limited)(ctx, giftArgs)).rejects.toThrow(/Too many gift checkouts/)
    expect(rateLimiter.limit).toHaveBeenCalledWith(ctx, 'billingSync', { key: 'u-buyer', throws: true })
    expect(polar).toEqual([])
  })
})

describe('a paid gift purchase', () => {
  /** The purchase order as the records hold it once paid: what the pipeline's `order.paid` effect hands the gift. */
  const purchase = (overrides: Partial<GiftOrder & { status: string }> = {}): GiftOrder & { status: string } => ({
    orderId: 'order_gift',
    entityId: 'org-buyer',
    productId: 'p_pack',
    amount: 2000,
    currency: 'usd',
    metadata: { giftId: 'gift-1' },
    status: 'paid',
    ...overrides,
  })
  /** The order fulfilled; `grant` stands in for the pipeline's grant of the pack to whoever paid. */
  const deliver = (ctx: unknown, order: GiftOrder & { status: string }, grant = vi.fn(async () => {})) => gifts.ledgerOrderPaid(ctx as never, order, grant)

  it('tells an address the purchaser changed to under keys of its own, so the old address\'s notices never stand in for its own', async () => {
    const { ctx, sends } = world({ recipientChanges: 1 })

    await deliver(ctx, purchase())

    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatchObject({ to: 'r@acme.dev', idempotencyKey: 'nuxt-backend:gift:gift-1:to1' })
  })

  it('is marked paid with what it charged, grants the purchaser nothing, and tells the recipient', async () => {
    const { gift, ctx, sends, called } = world()
    const grant = vi.fn(async () => {})

    await deliver(ctx, purchase(), grant)

    expect(gift).toMatchObject({ status: 'paid', billingOrderId: 'order_gift', amount: 2000, currency: 'usd' })
    expect(called('runMutation', 'gifts.markPaid')).toEqual([{ giftId: 'gift-1', billingOrderId: 'order_gift', provider: 'polar', amount: 2000, currency: 'usd' }])
    expect(grant).not.toHaveBeenCalled()
    expect(called('runMutation', 'ledger.grantCredits')).toEqual([])
    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatchObject({ to: 'r@acme.dev', idempotencyKey: 'nuxt-backend:gift:gift-1', subject: 'Buyer sent you a gift 🎁' })
    expect(String(sends[0]!.text)).toContain('Buyer sent you a gift: 500 credits.')
    expect(gift.notifiedAt).toBeTypeOf('number')
    expect(gift.deliveredAt).toBeTypeOf('number')
  })

  it.each([
    ['another product', { productId: 'p1' }],
    ['another entity', { entityId: 'org-elsewhere' }],
    ['a zero charge', { amount: 0 }],
  ])('is not delivered when the order has %s: its pack goes to whoever paid', async (_name, overrides) => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gift, ctx, sends, called } = world()
    const grant = vi.fn(async () => {})

    await deliver(ctx, purchase(overrides), grant)

    expect(gift.status).toBe('pending')
    expect(called('runMutation', 'gifts.markPaid')).toEqual([])
    expect(sends).toHaveLength(0)
    expect(grant).toHaveBeenCalledOnce()
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('billing.gift_unverified'))
  })

  it('is not delivered when the order is no longer paid: the gift is void', async () => {
    const { gift, ctx, sends, called } = world()

    await deliver(ctx, purchase({ status: 'refunded' }))

    expect(gift.status).toBe('refunded')
    expect(called('runMutation', 'gifts.markPaid')).toEqual([])
    expect(sends).toHaveLength(0)
  })

  it('refunds a gift paid past the purchaser\'s cap instead of delivering it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { gift, ctx, sends } = world({}, { bought: 10 })

    await deliver(ctx, purchase())

    expect(polar.filter(call => call.method === 'POST' && call.path === 'refunds')).toEqual([expect.objectContaining({ body: expect.objectContaining({ order_id: 'order_gift', amount: 2000 }) })])
    expect(gift.status).toBe('refunded')
    expect(sends).toHaveLength(0)
  })

  // The settings changed between the checkout and the payment: the gift
  // stands and the delivery succeeds.
  it('skips an email the deployment cannot deliver, without failing the delivery', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gift, ctx, sends } = world()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')

    await deliver(ctx, purchase())
    expect(gift).toMatchObject({ status: 'paid', billingOrderId: 'order_gift' })
    expect(sends).toEqual([])
    expect(warn.mock.calls.flat().join('\n')).toContain('email.undeliverable')
    // Unstamped: a redelivery once the setting is fixed sends it.
    expect(gift.notifiedAt).toBeUndefined()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    await deliver(ctx, purchase())
    expect(sends).toHaveLength(1)
    expect(gift.notifiedAt).toBeTypeOf('number')
  })

  // Sent first and stamped after, so a send that throws is retried by the
  // outbox's next run instead of being lost behind a stamp.
  it('a send that throws leaves no stamp; the next run sends exactly once and stamps', async () => {
    const { gift, ctx, sends } = world()
    const send = ctx.runMutation.getMockImplementation()!
    let failNext = true
    ctx.runMutation.mockImplementation(async (ref: unknown, args?: unknown) => {
      if (nameOf(ref) === 'email.send' && failNext) {
        failNext = false
        sends.push(args as Record<string, unknown>)
        throw new Error('template override threw')
      }
      return send(ref, args)
    })

    await expect(deliver(ctx, purchase())).rejects.toThrow('template override threw')
    expect(gift.notifiedAt).toBeUndefined()

    await deliver(ctx, purchase())
    expect(sends).toHaveLength(2)
    expect(sends.map(entry => entry.idempotencyKey)).toEqual(['nuxt-backend:gift:gift-1', 'nuxt-backend:gift:gift-1'])
    expect(gift.notifiedAt).toBeTypeOf('number')

    await deliver(ctx, purchase())
    expect(sends).toHaveLength(2)
  })
})

describe('claiming a gift', () => {
  const claimGift = (instance = gifts) => handlerOf(instance.claimGift)
  const paid = { status: 'paid', billingOrderId: 'order_gift' }

  it('is the recipient\'s own, in person: an impersonating administrator and a banned account are refused', async () => {
    await expect(claimGift()(world(paid, { claims: { ...recipient, impersonatedBy: 'admin-1' } }).ctx, { giftId: 'gift-1' }))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'impersonating' } })
    await expect(claimGift()(world(paid, { claims: recipient, account: { role: 'user', banned: true } }).ctx, { giftId: 'gift-1' }))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'banned' } })
    expect(await handlerOf(gifts.listGifts)(world(paid, { claims: recipient, account: { role: 'user', banned: true } }).ctx, { direction: 'received' })).toBeNull()
    expect(polar).toEqual([])
  })

  it('grants the pack\'s credits from the ledger into the recipient\'s own entity, once, under the gift\'s key, with no checkout', async () => {
    const { gift, ctx, called } = world(paid, { claims: recipient })

    const result = await claimGift()(ctx, { giftId: 'gift-1', successUrl: 'https://app/gifts' })

    expect(result).toStrictEqual({ url: null })
    expect(called('runMutation', 'gifts.startClaim')).toMatchObject([{ giftId: 'gift-1', userId: 'u-r', entityId: 'org-personal' }])
    expect(called('runMutation', 'ledger.grantCredits')).toEqual([{ userId: 'org-personal', meterId: 'credits', amount: 500, externalId: 'gift:gift-1', source: 'pack', rollover: true }])
    expect(gift).toMatchObject({ status: 'claimed', claimedEntityId: 'org-personal' })
    expect(polar).toEqual([])
  })

  // The recipient claimed into one workspace, then another at once: the
  // credits went where the first grant landed, and the gift records that.
  it('is received on whichever entity the grant landed, when a racing claim granted first', async () => {
    const { gift, ctx, answer } = world(paid, { claims: recipient })
    const writes = ctx.runMutation.getMockImplementation()!
    ctx.runMutation.mockImplementation(async (ref: unknown, args?: unknown) => nameOf(ref) === 'ledger.grantCredits' ? { granted: false } : writes(ref, args))
    answer((name, args) => name === 'ledger.grantedTo' && (args as { externalId: string }).externalId === 'gift:gift-1' ? 'org-first' : undefined)

    await claimGift()(ctx, { giftId: 'gift-1' })

    expect(gift).toMatchObject({ status: 'claimed', claimedEntityId: 'org-first' })
  })

  it('refuses a gift for another address, or none at all, alike', async () => {
    for (const row of [{ ...paid, recipientEmail: 'other@acme.dev' }, null]) {
      const { ctx } = world(paid, { claims: recipient })
      ctx.runQuery.mockImplementation(async (ref: unknown, args?: unknown) => liveAccount(nameOf(ref), args) ?? (row ? { ...row, id: 'gift-1', productIds: ['p_pack'] } : null))
      await expect(claimGift()(ctx, { giftId: 'gift-1' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_recipient' } })
    }
    expect(polar).toEqual([])
  })

  it('refuses an address its holder never proved', async () => {
    const { ctx, called } = world(paid, { claims: { ...recipient, emailVerified: false } })
    await expect(claimGift()(ctx, { giftId: 'gift-1' })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'no_email' } })
    expect(called('runMutation', 'ledger.grantCredits')).toEqual([])
  })

  it('refuses a refunded gift, and one whose purchase is not paid yet', async () => {
    const refunded = world({ status: 'refunded' }, { claims: recipient })
    await expect(claimGift()(refunded.ctx, { giftId: 'gift-1' }))
      .rejects.toMatchObject({ data: { code: 'forbidden', reason: 'gift_refunded' } })
    const pending = world({ status: 'pending' }, { claims: recipient })
    await expect(claimGift()(pending.ctx, { giftId: 'gift-1' }))
      .rejects.toMatchObject({ data: { code: 'not_ready', reason: 'not_paid' } })
    expect([...refunded.called('runMutation', 'ledger.grantCredits'), ...pending.called('runMutation', 'ledger.grantCredits')]).toEqual([])
  })
})

describe('a refunded gift purchase', () => {
  const paid = { status: 'paid', billingOrderId: 'order_gift' }
  // The pipeline hands the gift every refund that took money back, in full or in part, and every dispute.
  const reverse = (ctx: unknown, orderId = 'order_gift') => gifts.ledgerOrderReversed(ctx as never, orderId)

  it('voids an unclaimed gift, on a refund of part of its purchase too: a gift is one pack', async () => {
    const { gift, ctx, called } = world(paid)

    await reverse(ctx)

    expect(called('runMutation', 'gifts.markRefunded')).toEqual([{ giftId: 'gift-1' }])
    expect(gift.status).toBe('refunded')
  })

  // A claim is under way: its credits are the recipient's, so the gift is left to it.
  it('leaves a gift whose claim has started to the claim', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { gift, ctx, called } = world({ ...paid, claimingUserId: 'u-r', claimingEntityId: 'org-personal' })

    await reverse(ctx)

    expect(called('runMutation', 'gifts.markRefunded')).toEqual([])
    expect(gift.status).toBe('paid')
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('billing.gift_refunded_after_claim'))
  })

  it('keeps a claimed gift, and ignores another order', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const claimed = world({ ...paid, status: 'claimed' })
    await reverse(claimed.ctx)
    expect(claimed.gift.status).toBe('claimed')

    const other = world(paid)
    await reverse(other.ctx, 'order_unrelated')
    expect(other.gift.status).toBe('paid')
    expect(other.called('runMutation', 'gifts.markRefunded')).toEqual([])
  })
})

describe('received gifts', () => {
  it('lists paid and claimed gifts with the sender\'s name, never their email or a billing id', async () => {
    const { ctx, called } = world({ status: 'paid', purchaserName: 'Buyer at buyer.com', message: 'Enjoy!', billingOrderId: 'order_gift' }, { claims: recipient })
    const rows = [
      { id: 'gift-1', recipientEmail: 'r@acme.dev', purchaserUserId: 'u-buyer', purchaserEmail: 'buyer@acme.dev', purchaserName: 'Buyer at buyer.com', pack: 'credits500', productIds: ['p_pack'], message: 'Enjoy!', status: 'paid', billingOrderId: 'order_gift', purchaserEntityId: 'org-buyer', createdAt: 1 },
    ]
    ctx.runQuery.mockImplementation(async (ref: unknown, args?: unknown) => (nameOf(ref) === 'gifts.listByEmail' ? rows : liveAccount(nameOf(ref), args) ?? null))

    const received = await handlerOf(gifts.listGifts)(ctx, { direction: 'received' })

    expect(called('runQuery', 'gifts.listByEmail')).toEqual([{ email: 'r@acme.dev' }])
    expect(received).toStrictEqual([{ id: 'gift-1', purchaserName: 'Buyer at', pack: 'credits500', productIds: ['p_pack'], message: 'Enjoy!', status: 'paid', createdAt: 1, paidAt: undefined, claimedAt: undefined, plan: undefined, months: undefined, deliveredAt: undefined }])
  })

  it('is null for a caller nobody signed in as, and for an address never proved', async () => {
    expect(await handlerOf(gifts.listGifts)(world({}, { claims: null }).ctx, { direction: 'received' })).toBeNull()
    // The purchaser's side reads the same way.
    expect(await handlerOf(gifts.listGifts)(world({}, { claims: null }).ctx, { direction: 'sent' })).toBeNull()
    const unverified = world({}, { claims: { ...recipient, emailVerified: false } })
    expect(await handlerOf(gifts.listGifts)(unverified.ctx, { direction: 'received' })).toBeNull()
    expect(unverified.ctx.runQuery).not.toHaveBeenCalled()
  })
})

describe('giftSenderName', () => {
  it.each([
    ['Ada Lovelace', 'Ada Lovelace'],
    ['Visit https://evil.example/claim now', 'Visit now'],
    ['Ada www.evil.example', 'Ada'],
    ['Ada evil.com/path', 'Ada'],
    ['Ada ｅｖｉｌ．ｃｏｍ', 'Ada'],
    ['Ada evil。com', 'Ada'],
    ['Ada ev​il.com', 'Ada'],
    // Any zone, in any script, and one that only a cut would leave.
    ['Ada acme.support', 'Ada'],
    ['Ada evil.icu/claim', 'Ada'],
    ['Ada пример.рф', 'Ada'],
    ['Ada 例え.テスト', 'Ada'],
    ['Ada evil.xn--p1ai', 'Ada'],
    ['Ada me@evil.help', 'Ada'],
    ['Sign in at my acme-accounts.community now', 'Sign in at my now'],
    ['Ada Evil.Support', 'Ada Evil. Support'],
    // Real names keep their dots.
    ['St. Mary', 'St. Mary'],
    ['St.John', 'St. John'],
    ['J.R. Smith', 'J.R. Smith'],
    ['J.R.R.Tolkien', 'J.R.R. Tolkien'],
    ['Dr. No', 'Dr. No'],
    ['Acme Inc.', 'Acme Inc.'],
    ['Studio No.5 v2.0', 'Studio No.5 v2.0'],
    ['Св. Анна', 'Св. Анна'],
    ['Mr. Smith', 'Mr. Smith'],
    ['J. R. R. Tolkien', 'J. R. R. Tolkien'],
    ['   ', undefined],
    [undefined, undefined],
  ])('makes %j into %j', (name, expected) => {
    expect(giftSenderName(name)).toBe(expected)
  })

  it('keeps at most 40 characters', () => {
    expect(giftSenderName('a'.repeat(60))).toHaveLength(40)
  })

  it('reads a name of any length without holding up the send', () => {
    const started = performance.now()
    expect(giftSenderName('a'.repeat(100_000))).toHaveLength(40)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
