/// <reference types="vite/client" />

import { convexTest, type TestConvex } from 'convex-test'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'
import type { Catalog } from '#hub/catalog'
import { setupBilling } from '#hub/billing'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'

// The checkout's discount-code limit end to end: the billing integration's
// checkout against the real component (run as the root app, see
// billing.test.ts), with only the provider's HTTP API stubbed. Parallel
// checkouts with a code must not get more codes to the provider than the
// limit, whatever the app's own rate limiter: the attempt is reserved in one
// component transaction before the provider is asked.

/** The package's limit: ten refused codes an hour per billing entity. */
const LIMIT = 10

let t: TestConvex<typeof schema>

type Answer = () => Promise<Response>
/** A provider answer one tick later, so parallel checkouts interleave at every call. */
const later = (status: number, body: unknown = {}): Promise<Response> => new Promise(resolve => setTimeout(() => resolve(Response.json(body, { status })), 1))
const refused: Answer = () => later(422, { error: 'PolarRequestValidationError', detail: [{ msg: 'Discount code is invalid' }] })
const down: Answer = () => later(503, { error: 'Unavailable' })
let opened = 0
const created: Answer = () => later(201, { id: `co_${++opened}`, url: `https://sandbox.polar.sh/checkout/co_${opened}`, client_secret: `cs_${opened}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
const accepted: Answer = () => later(200, {})

/** What the provider answers: a checkout created, and a code applied to it on the checkout's client session. */
const provider = { create: vi.fn<Answer>(), applyCode: vi.fn<Answer>() }

/** The checkouts' provider calls: make the buyer's customer, create one, apply a code, read one back (still open) when a held checkout is reused. */
async function polar(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  const path = new URL(request.url).pathname.replace(/\/+$/, '')
  if (request.method === 'POST' && path === '/v1/customers') return later(201, { id: 'cus_1' })
  if (request.method === 'POST' && path === '/v1/checkouts') return provider.create()
  if (request.method === 'PATCH' && path.startsWith('/v1/checkouts/client/')) return provider.applyCode()
  if (request.method === 'GET' && path.startsWith('/v1/checkouts/')) return later(200, { id: path.split('/').at(-1), status: 'open' })
  return later(404, { error: 'ResourceNotFound' })
}

/** One pack the provider sells as `prod_a`. */
const catalog: Catalog = {
  currency: 'usd',
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  packs: { a: { name: 'Pack A', price: 500, credits: { meter: 'credits', units: 10 } } },
}

/**
 * Billing for the signed-in user with the component's real functions; the
 * auth adapter's and the audit's references are strings no call here
 * reaches the component with.
 */
function makeBilling() {
  const components = {
    backend: { adapter: { findOne: 'ref:findOne' }, audit: { record: 'ref:audit.record' }, billing: api.billing, records: api.records, ledger: api.ledger, consents: api.consents, gifts: api.gifts, flags: api.flags, referrals: api.referrals, account: api.account, pipeline: api.pipeline, subscriptions: api.subscriptions },
  }
  return setupBilling(components as never, {
    email: { sendTemplate: async () => null },
    accessToken: 'polar_oat_test',
    billTo: 'user',
    catalog,
    products: { sandbox: { polar: { products: { a: 'prod_a' }, packs: ['a'] } } },
    trustedOrigins: ['https://app'],
  } as unknown as SetupBillingConfig)
}

/** The fresh reads every billing call makes: u1 exists and is not banned, and so does their session. */
const account = (ref: unknown, args: unknown): unknown =>
  ref === 'ref:findOne' ? { user: { role: 'user', banned: false, email: 'u1@example.com' }, session: { userId: 'u1' } }[(args as { model: string }).model] ?? null : null

/** An action ctx whose component calls run in the convex-test deployment. */
function makeCtx() {
  return {
    runQuery: async (ref: unknown, args: unknown): Promise<unknown> =>
      typeof ref === 'string' ? account(ref, args) : t.query(ref as FunctionReference<'query'>, args as never),
    runMutation: async (ref: unknown, args: unknown): Promise<unknown> =>
      typeof ref === 'string' ? null : t.mutation(ref as FunctionReference<'mutation'>, args as never),
    auth: { getUserIdentity: async () => ({ subject: 'u1', email: 'u1@example.com', sessionId: 's1' }) },
  }
}

const args = { pack: 'a', origin: 'https://app', successUrl: 'https://app/done' }

/** Run a checkout with this code and answer the refusal's code, or `ok`. */
async function checkout(discountCode: string, billing = makeBilling()): Promise<string> {
  const generate = billing.api.createCheckout as unknown as (ctx: unknown, args: unknown) => Promise<unknown>
  return generate(makeCtx(), { ...args, discountCode })
    .then(() => 'ok', (error: { data?: { code?: string } }) => error.data?.code ?? String(error))
}

const counted = async () => (await t.run(ctx => ctx.db.query('billingDiscountAttempts').collect())).map(row => row.refused)

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = convexTest(schema, component.modules)
  opened = 0
  provider.create.mockImplementation(created)
  vi.stubGlobal('fetch', polar)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('discount codes across parallel checkouts', () => {
  test('no more codes than the limit reach the provider, however many checkouts run at once', async () => {
    provider.applyCode.mockImplementation(refused)

    const outcomes = await Promise.all(Array.from({ length: 25 }, (_, i) => checkout(`GUESS${i}`)))

    expect(provider.applyCode).toHaveBeenCalledTimes(LIMIT)
    expect(provider.create).toHaveBeenCalledTimes(LIMIT)
    expect(outcomes.filter(code => code === 'invalid_input')).toHaveLength(LIMIT)
    expect(outcomes.filter(code => code === 'rate_limited')).toHaveLength(25 - LIMIT)
    expect(await counted()).toEqual([LIMIT])
  })

  test('an accepted code does not count', async () => {
    provider.applyCode.mockImplementation(accepted)
    for (let i = 0; i < LIMIT + 5; i++) expect(await checkout('LAUNCH20')).toBe('ok')
    expect(await counted()).toEqual([0])

    // The entity still has every refusal of the window left.
    provider.applyCode.mockImplementation(refused)
    const outcomes = await Promise.all(Array.from({ length: LIMIT }, (_, i) => checkout(`GUESS${i}`)))
    expect(outcomes).toEqual(Array.from({ length: LIMIT }, () => 'invalid_input'))
  })

  test('a checkout that fails before the code is tried gives the attempt back', async () => {
    provider.create.mockImplementation(down)
    // A code each: one checkout's terms opening already would refuse its twin as busy before the code is counted at all.
    const outcomes = await Promise.all(Array.from({ length: LIMIT + 5 }, (_, i) => checkout(`LAUNCH${i}`)))
    // A wave this size may meet the limit while attempts are in flight; none of them stays counted.
    expect(outcomes.filter(code => code === 'unavailable').length).toBeGreaterThanOrEqual(LIMIT)
    expect(outcomes.every(code => code === 'unavailable' || code === 'rate_limited')).toBe(true)
    expect(provider.applyCode).not.toHaveBeenCalled()
    expect(await counted()).toEqual([0])

    // So does one the provider could not check the code for.
    provider.create.mockImplementation(created)
    provider.applyCode.mockImplementation(down)
    expect(await checkout('LAUNCH20')).toBe('unavailable')
    expect(await counted()).toEqual([0])
  })
})
