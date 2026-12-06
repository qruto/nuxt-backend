/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { ComponentApi } from '../../src/convex/components/backend/_generated/component'
import type { TestConvex } from 'convex-test'
import type { BillingCatalog } from '../../src/convex/catalog'
import { hmacSha256Hex } from '../../src/convex/integrations/billing/providers/http'
import type { Billing } from '../../src/convex/integrations/billing/types/surface'
import { asUser, defineBackendTestApp } from '../../src/convex/test'
import { getBackendError } from '../../src/convex/errors'

// Billing on Stripe Managed Payments, end to end from the package's
// sources: `BILLING_PROVIDER=stripe` and the catalog definition in
// `setupBilling({ commerce })`, a fake Stripe API behind `fetch`, and its
// webhooks signed as Stripe signs them. The free plan's monthly credits, a
// checkout, the subscription and its invoice filling the plan, the plan's
// credits and features, a pack bought and refunded, a cancellation, a
// pack given as a gift, and a Polar-only feature refusing, all through the
// scaffold's functions.

const SECRET = 'whsec_commerce_suite'
const SITE = 'http://localhost:3000'

const CATALOG: BillingCatalog = {
  currency: 'usd',
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 30 } },
    pro: { name: 'Pro', prices: { month: 1200, year: 12000 }, credits: { meter: 'credits', units: 400 }, features: ['priority_queue'], quotas: { projects: 10 } },
  },
  packs: {
    credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } },
  },
  features: { priority_queue: { description: 'Your strips start drawing first' } },
  quotas: { projects: { description: 'Projects' } },
}

const PRICES = { 'pro': 'price_pro_month', 'pro:year': 'price_pro_year', 'credits100': 'price_pack_100' }

const built = vi.hoisted(() => ({ billing: undefined as Billing | undefined }))

vi.mock('nuxt-backend/billing', async () => {
  const source = await import('../../src/convex/integrations/billing')
  const setupBilling: typeof source.setupBilling = (components, config) => {
    built.billing = source.setupBilling(components, { ...config, catalog: undefined, commerce: { definition: CATALOG, products: { sandbox: PRICES } } })
    return built.billing
  }
  return { ...source, setupBilling }
})

vi.stubEnv('BILLING_PROVIDER', 'stripe')
vi.stubEnv('BILLING_ACCESS_TOKEN', 'sk_test_commerce')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'commerce-suite-secret-0123456789abcdefghijkl')

const SCAFFOLD = '../fixtures/registration/backend/'
const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = defineBackendTestApp(defineSchema({}), { ...scaffold, [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}) })

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'>, polar: { lib: Record<'getSubscription', FunctionReference<'query', 'internal'>> } }
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

/** What the fake Stripe API was asked, and the subscriptions it holds. */
interface FakeStripe {
  calls: Array<{ method: string, path: string, body: URLSearchParams, key: string | null }>
  subscriptions: Record<string, Record<string, unknown>>
  /** Subscription schedules by id, as `expand[0]=schedule` reads them. */
  schedules: Record<string, Record<string, unknown>>
  /** How the next refunds go: a code Stripe declines them with, or the status it answers; and the refunds it lists. */
  refunds: { declined?: string, status?: string, listed?: Array<Record<string, unknown>> }
  /** A plan change whose invoice payment fails: Stripe keeps it as a pending update, the subscription as it was. */
  declinePlanChange?: boolean
  /** Runs before Stripe answers a call, as a delivery can land while a lifecycle call is under way. */
  during?: (method: string, path: string) => Promise<void>
}

let t: TestConvex<ReturnType<typeof defineSchema>>
let stripe: FakeStripe

/** The fake Stripe API: checkout and portal sessions, subscriptions read and changed, their schedules, refunds. */
function fakeStripe(): FakeStripe {
  const state: FakeStripe = { calls: [], subscriptions: {}, schedules: {}, refunds: {} }
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host !== 'api.stripe.com') throw new Error(`unexpected fetch to ${url.host}`)
    const path = url.pathname.replace('/v1/', '')
    const method = init.method ?? 'GET'
    const body = new URLSearchParams(typeof init.body === 'string' ? init.body : '')
    state.calls.push({ method, path, body, key: new Headers(init.headers).get('idempotency-key') })
    await state.during?.(method, path)
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path === 'refunds' && method === 'GET') return json({ data: state.refunds.listed ?? [] })
    if (path === 'refunds' && state.refunds.declined) {
      // Stripe names most refusals in `code`; a refund after a failed one in its message alone.
      const named = state.refunds.declined === 'previous_refund_failed' ? { message: 'A previous attempt to refund charge ch_test_1 to card ending in 5126 failed' } : { code: state.refunds.declined }
      return new Response(JSON.stringify({ error: { type: 'invalid_request_error', ...named } }), { status: 400 })
    }
    if (path === 'refunds' && state.refunds.status) return json({ id: 're_test_1', payment_intent: body.get('payment_intent'), amount: 500, currency: 'usd', status: state.refunds.status })
    if (path === 'checkout/sessions') return json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' })
    if (path === 'billing_portal/sessions') return json({ url: 'https://billing.stripe.com/p/session/test_1' })
    if (path === 'invoice_payments') return json({ data: [] })
    if (path === 'refunds') return json({ id: 're_test_1', payment_intent: body.get('payment_intent'), amount: Number(body.get('amount') ?? 500), currency: 'usd', status: 'succeeded' })
    if (path.startsWith('invoices/')) return json({ id: path.slice('invoices/'.length), hosted_invoice_url: 'https://invoice.stripe.com/i/test_1' })
    if (path.startsWith('payment_intents/')) return json({ id: path.slice('payment_intents/'.length), latest_charge: { receipt_url: 'https://pay.stripe.com/receipts/test_1' } })
    if (path.startsWith('prices/')) return json({ id: path.slice('prices/'.length), unit_amount: 1200, recurring: { interval: path.endsWith('year') ? 'year' : 'month' } })
    if (path === 'subscription_schedules' && method === 'POST') {
      const held = state.subscriptions[body.get('from_subscription')!]!
      const item = (held.items as { data: Array<{ price: { id: string }, current_period_end: number }> }).data[0]!
      const start = Math.floor(Date.now() / 1000) - 3600
      state.schedules.sub_sched_1 = { id: 'sub_sched_1', status: 'active', subscription: held.id, current_phase: { start_date: start, end_date: item.current_period_end }, phases: [{ start_date: start, end_date: item.current_period_end, items: [{ price: item.price.id }], currency: 'usd' }] }
      held.schedule = 'sub_sched_1'
      return json(state.schedules.sub_sched_1)
    }
    const schedule = /^subscription_schedules\/([^/]+)(\/release)?$/.exec(path)
    if (schedule && state.schedules[schedule[1]!]) {
      const held = state.schedules[schedule[1]!]!
      if (schedule[2]) {
        state.subscriptions[String(held.subscription)]!.schedule = null
        state.schedules = Object.fromEntries(Object.entries(state.schedules).filter(([id]) => id !== schedule[1]))
      }
      else if (method === 'POST') {
        // The phase after the current one starts where it ends, on the new price.
        const end = Number(body.get('phases[0][end_date]'))
        held.phases = [(held.phases as unknown[])[0], { start_date: end, items: [{ price: body.get('phases[1][items][0][price]') }], currency: body.get('phases[1][currency]') }]
      }
      return json(held)
    }
    const subscription = /^subscriptions\/(.+)$/.exec(path)?.[1]
    if (subscription && state.subscriptions[subscription]) {
      const held = state.subscriptions[subscription]!
      if (method === 'POST' && body.has('cancel_at_period_end')) held.cancel_at_period_end = body.get('cancel_at_period_end') === 'true'
      if (method === 'POST' && body.has('items[0][price]') && state.declinePlanChange) {
        return json({ ...held, pending_update: { expires_at: Math.floor(Date.now() / 1000) + 23 * 3600, subscription_items: [{ id: 'si_1', price: body.get('items[0][price]') }] } })
      }
      if (method === 'POST' && body.has('items[0][price]')) held.items = { data: [{ id: 'si_1', price: { id: body.get('items[0][price]') }, current_period_start: Math.floor(Date.now() / 1000), current_period_end: Math.floor(Date.now() / 1000) + 365 * 24 * 3600 }] }
      if (method === 'DELETE') held.status = 'canceled'
      // Read with its schedule expanded, as the adapter asks.
      const expanded = typeof held.schedule === 'string' && url.searchParams.get('expand[0]') === 'schedule' ? { ...held, schedule: state.schedules[held.schedule] } : held
      return json(expanded)
    }
    return new Response(JSON.stringify({ error: { code: 'resource_missing' } }), { status: 404 })
  })
  return state
}

/** Deliver one event to `/billing/events`, signed as Stripe signs it. */
async function deliver(type: string, object: Record<string, unknown>, id = `evt_${crypto.randomUUID()}`): Promise<Response> {
  const body = JSON.stringify({ id, type, data: { object } })
  const at = Math.floor(Date.now() / 1000)
  return t.fetch('/billing/events', { method: 'POST', body, headers: { 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(SECRET, `${at}.${body}`)}` } })
}

/** A Stripe subscription for the workspace, as its webhooks and its reads carry it. */
function subscriptionOf(workspaceId: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  const periodEnd = Math.floor(Date.now() / 1000) + 30 * 24 * 3600
  return {
    id: 'sub_test_1',
    object: 'subscription',
    customer: 'cus_test_1',
    status: 'active',
    cancel_at_period_end: false,
    metadata: { entity_id: workspaceId },
    items: { data: [{ price: { id: 'price_pro_month' }, current_period_end: periodEnd }] },
    ...fields,
  }
}

/** The subscription's paid invoice. */
function invoiceOf(workspaceId: string, id = 'in_test_1'): Record<string, unknown> {
  return {
    id,
    customer: 'cus_test_1',
    amount_paid: 1200,
    currency: 'usd',
    lines: { data: [{ pricing: { price_details: { price: 'price_pro_month' } } }] },
    parent: { subscription_details: { subscription: 'sub_test_1', metadata: { entity_id: workspaceId } } },
  }
}

type Caller = Awaited<ReturnType<typeof asUser>>
const credits = async (caller: Caller) => ((await caller.query(fn<'query'>('billing:getCredits'), {})) as { meters: Array<{ name?: string, balance: number }> } | null)?.meters.find(meter => meter.name === 'credits')?.balance
const features = (caller: Caller) => caller.query(fn<'query'>('billing:getFeatures'), {}) as Promise<{ plans: string[], benefits: Array<{ metadata?: Record<string, unknown> }>, quotas: Record<string, { limit: number | 'unlimited' }> } | null>
const current = (caller: Caller) => caller.query(fn<'query'>('billing:getCurrentSubscription'), {}) as Promise<{ id: string, productId: string, status: string, cancelAtPeriodEnd: boolean } | null>

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  await import('../fixtures/registration/backend/billing')
  expect(built.billing).toBeDefined()
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  t = testApp()
  stripe = fakeStripe()
  await t.action(internalFn('billing:syncProducts'), {})
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('billing on Stripe Managed Payments (BILLING_PROVIDER=stripe)', { timeout: 30_000 }, () => {
  test('prices the catalog from its definition, with the provider ids the app named', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const pricing = await ada.query(fn<'query'>('billing:getPricing'), {}) as { plans: Array<{ key: string, prices: Record<string, { productId?: string }>, features: string[] }>, packs: Array<{ key: string, productId: string }> }
    const pro = pricing.plans.find(plan => plan.key === 'pro')
    expect(pro?.prices.month?.productId).toBe('price_pro_month')
    expect(pro?.prices.year?.productId).toBe('price_pro_year')
    expect(pro?.features).toContain('Your strips start drawing first')
    expect(pricing.packs.map(pack => pack.productId)).toEqual(['price_pack_100'])
  })

  test('starts the free plan as the app\'s own: no subscription, its month of credits granted once', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })).toBe('started')
    expect(await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })).toBe('subscribed')
    expect(await current(ada)).toBeNull()
    expect(await credits(ada)).toBe(30)
    expect((await features(ada))?.plans).toEqual(['local:plan:free'])
    // Nothing was asked of Stripe.
    expect(stripe.calls).toEqual([])
  })

  test('opens a Stripe checkout for one catalog product, the entity in its metadata, and never the free plan', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const { url } = await ada.action(fn<'action'>('billing:generateCheckoutLink'), { productIds: ['price_pro_month'], origin: SITE, successUrl: `${SITE}/billing` }) as { url: string }
    expect(url).toBe('https://checkout.stripe.com/c/pay/cs_test_1')
    const session = stripe.calls.find(call => call.path === 'checkout/sessions')!.body
    expect(session.get('mode')).toBe('subscription')
    expect(session.get('line_items[0][price]')).toBe('price_pro_month')
    expect(session.get('metadata[entity_id]')).toBe(ada.workspaceId)
    expect(session.get('success_url')).toMatch(/^http:\/\/localhost:3000\/billing\?checkout_return=[\da-f-]{36}$/)
    await expect(ada.action(fn<'action'>('billing:generateCheckoutLink'), { productIds: ['local:plan:free'], origin: SITE, successUrl: `${SITE}/billing` })).rejects.toThrow(/names the free plan/)
  })

  test('fills the plan from the subscription and its invoice: features, quotas and the plan\'s credits, the free month lapsing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    const subscription = subscriptionOf(ada.workspaceId!)
    stripe.subscriptions.sub_test_1 = subscription
    expect((await deliver('customer.subscription.created', subscription)).status).toBe(200)
    expect((await deliver('invoice.paid', invoiceOf(ada.workspaceId!))).status).toBe(200)

    expect(await current(ada)).toMatchObject({ id: 'sub_test_1', productId: 'price_pro_month', status: 'active' })
    const granted = await features(ada)
    expect(granted?.plans).toEqual(['price_pro_month'])
    expect(granted?.benefits.map(benefit => benefit.metadata?.key)).toContain('priority_queue')
    expect(granted?.quotas.projects?.limit).toBe(10)
    // The free month's 30 lapsed as the plan's 400 landed.
    expect(await credits(ada)).toBe(400)

    // A redelivered invoice (a new event id, the same invoice) grants nothing more.
    await deliver('invoice.paid', invoiceOf(ada.workspaceId!))
    expect(await credits(ada)).toBe(400)

    const orders = await ada.action(fn<'action'>('billing:getOrders'), {}) as { items: Array<{ id: string, totalAmount: number }> }
    expect(orders.items).toMatchObject([{ id: 'in_test_1', totalAmount: 1200 }])
    const portal = await ada.action(fn<'action'>('billing:generateCustomerPortalUrl'), {}) as { url: string }
    expect(portal.url).toBe('https://billing.stripe.com/p/session/test_1')
    expect(stripe.calls.find(call => call.path === 'billing_portal/sessions')!.body.get('customer')).toBe('cus_test_1')
  })

  test('ends the paid period\'s plan credits when its renewal fails, keeps a pack\'s, and grants the next period\'s once a retry pays', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    const subscription = subscriptionOf(ada.workspaceId!)
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    await deliver('invoice.paid', invoiceOf(ada.workspaceId!))
    await deliver('checkout.session.completed', { id: 'cs_kept', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_kept', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100' } })
    expect(await credits(ada)).toBe(500)
    // The renewal's charge failed: past due for as long as Stripe retries, the paid period's 400 end there.
    await deliver('customer.subscription.updated', { ...subscription, status: 'past_due' })
    expect(await credits(ada)).toBe(100)
    await deliver('customer.subscription.updated', { ...subscription, status: 'past_due' })
    expect(await credits(ada)).toBe(100)
    // A retry pays the renewal: its period's credits land.
    await deliver('invoice.paid', invoiceOf(ada.workspaceId!, 'in_test_2'))
    await deliver('customer.subscription.updated', subscription)
    expect(await credits(ada)).toBe(500)
  })

  test('grants nothing for an invoice of an ended subscription paid late, and records it', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    const subscription = subscriptionOf(ada.workspaceId!)
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    await deliver('invoice.paid', invoiceOf(ada.workspaceId!))
    expect(await credits(ada)).toBe(400)
    // Its retries ran out and Stripe canceled it; then its open invoice was paid.
    await deliver('customer.subscription.deleted', { ...subscription, status: 'canceled', ended_at: Math.floor(Date.now() / 1000) })
    expect(await credits(ada)).toBe(0)
    expect((await deliver('invoice.paid', invoiceOf(ada.workspaceId!, 'in_late'))).status).toBe(200)
    expect(await credits(ada)).toBe(0)
    const orders = await ada.action(fn<'action'>('billing:getOrders'), {}) as { items: Array<{ id: string }> }
    expect(orders.items.map(order => order.id)).toContain('in_late')
  })

  test('grants a pack\'s credits on its paid session, and takes them back on its whole refund', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    const session = { id: 'cs_pack', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_pack', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100' } }
    await deliver('checkout.session.completed', session)
    expect(await credits(ada)).toBe(130)
    await deliver('refund.created', { id: 're_pack', payment_intent: 'pi_pack', amount: 500, currency: 'usd', status: 'succeeded' })
    expect(await credits(ada)).toBe(30)
    // Its redelivery takes nothing more.
    await deliver('refund.created', { id: 're_pack', payment_intent: 'pi_pack', amount: 500, currency: 'usd', status: 'succeeded' })
    expect(await credits(ada)).toBe(30)
  })

  test('records a payment the app\'s checkout did not open, which names no product, and grants nothing for it', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    // A Payment Link's session names the entity by its client reference alone, and no product.
    await deliver('checkout.session.completed', { id: 'cs_link', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_link', customer: 'cus_test_1', client_reference_id: ada.workspaceId, amount_total: 900, currency: 'usd' })
    expect(await credits(ada)).toBe(30)
    const orders = await ada.action(fn<'action'>('billing:getOrders'), {}) as { items: Array<{ id: string, productId: string | null }> }
    expect(orders.items.find(order => order.id === 'pi_link')).toMatchObject({ productId: null })
  })

  test('reads the customer state from the plan and the ledger, and forgets both on the entity\'s erasure', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const entityId = ada.workspaceId!
    await t.action(internalFn('billing:startFreePlan'), { entityId })
    stripe.subscriptions.sub_test_1 = subscriptionOf(entityId)
    await deliver('customer.subscription.created', stripe.subscriptions.sub_test_1)
    await deliver('invoice.paid', invoiceOf(entityId))
    const billing = built.billing!
    const state = await t.run(ctx => billing.getCustomerState(ctx as never, { userId: entityId }))
    expect(state).toMatchObject({ customerId: 'cus_test_1', activeProductIds: ['price_pro_month'], meters: [{ meterId: 'credits', balance: 400 }] })
    expect(state.benefits).toContainEqual(expect.objectContaining({ kind: 'feature', metadata: expect.objectContaining({ key: 'priority_queue' }) }))
    expect(state.benefits.some(benefit => benefit.kind === 'credits')).toBe(true)
    await t.run(ctx => billing.forgetEntity!(ctx as never, entityId))
    expect(await t.query(components.backend.commerce.customerOf, { entityId, provider: 'stripe' })).toBeNull()
    expect(await t.query(components.backend.billing.getByUser, { userId: entityId })).toBeNull()
  })

  test('cancels at the period\'s end through Stripe, and returns to the free plan when the subscription ends', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const subscription = subscriptionOf(ada.workspaceId!)
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    const canceled = await ada.action(fn<'action'>('billing:cancelSubscription'), { offer: false }) as { canceled: true, endsAt: number | null }
    expect(canceled.canceled).toBe(true)
    expect(canceled.endsAt).toBeGreaterThan(Date.now())
    expect(stripe.calls.find(call => call.method === 'POST' && call.path === 'subscriptions/sub_test_1')!.body.get('cancel_at_period_end')).toBe('true')

    await deliver('customer.subscription.deleted', { ...subscription, status: 'canceled' })
    expect(await current(ada)).toBeNull()
    expect((await features(ada))?.plans).toEqual(['local:plan:free'])
    // An ended subscription stays ended, whatever arrives after it.
    await deliver('customer.subscription.updated', subscription)
    expect(await current(ada)).toBeNull()
  })

  test('refuses a delivery Stripe did not sign', async () => {
    const forged = await t.fetch('/billing/events', { method: 'POST', body: '{"id":"evt_forged","type":"invoice.paid"}', headers: { 'stripe-signature': 't=1,v1=00' } })
    expect(forged.status).toBe(403)
  })
})

describe('the orders, the lifecycle and the refusals on Stripe', { timeout: 30_000 }, () => {
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
  /** Ada with a paid pack order on file, its credits granted. */
  const withPack = async (orderId = 'pi_pack') => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    await deliver('checkout.session.completed', { id: `cs_${orderId}`, mode: 'payment', payment_status: 'paid', payment_intent: orderId, customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100' } })
    return ada
  }

  test('lists the orders a page at a time, newest first, and links each one\'s receipt for its owner alone', async () => {
    const ada = await withPack('pi_one')
    await deliver('checkout.session.completed', { id: 'cs_two', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_two', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100' } })
    const first = await ada.action(fn<'action'>('billing:getOrders'), { limit: 1 }) as { items: Array<{ id: string }>, nextCursor?: string }
    expect(first.items).toHaveLength(1)
    expect(first.nextCursor).toBeTypeOf('string')
    const second = await ada.action(fn<'action'>('billing:getOrders'), { limit: 1, cursor: first.nextCursor }) as { items: Array<{ id: string }> }
    expect([...first.items, ...second.items].map(order => order.id).sort()).toEqual(['pi_one', 'pi_two'])
    expect(await ada.action(fn<'action'>('billing:getInvoiceUrl'), { orderId: 'pi_one' })).toEqual({ url: 'https://pay.stripe.com/receipts/test_1' })
    const bob = await asUser(t, { email: 'bob@example.com' })
    expect(await refusal(bob.action(fn<'action'>('billing:getInvoiceUrl'), { orderId: 'pi_one' }))).toMatchObject({ code: 'forbidden', data: { reason: 'not_owner' } })
  })

  test('refunds an order from the admin tier through Stripe, once its delivery counts it nothing is left to refund', async () => {
    await withPack()
    const admin = await asUser(t, { email: 'admin@example.com', role: 'admin' })
    const refund = await admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' }) as { id: string, amount: number, orderId: string }
    expect(refund).toMatchObject({ id: 're_test_1', orderId: 'pi_pack', amount: 500 })
    const asked = stripe.calls.find(call => call.path === 'refunds')!
    expect(asked.body.get('payment_intent')).toBe('pi_pack')
    await deliver('refund.created', { id: 're_test_1', payment_intent: 'pi_pack', amount: 500, currency: 'usd', status: 'succeeded' })
    expect(await refusal(admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' }))).toMatchObject({ code: 'invalid_input', data: { field: 'amount' } })
    expect(await refusal(admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_none', reason: 'customer_request' }))).toMatchObject({ code: 'invalid_input', data: { field: 'orderId' } })
  })

  test('gives a pack\'s credits back and counts its order paid again when its refund fails after it went through', async () => {
    const ada = await withPack()
    const orders = async () => (await ada.action(fn<'action'>('billing:getOrders'), {}) as { items: Array<{ id: string, status: string, refundedAmount: number }> }).items
    const refundFailed = () => vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes('billing.refund_failed')).length
    const logged = refundFailed()
    const refund = { id: 're_bank', payment_intent: 'pi_pack', amount: 500, currency: 'usd', created: Math.floor(Date.now() / 1000) }
    await deliver('refund.created', { ...refund, status: 'succeeded' })
    expect(await credits(ada)).toBe(30)
    expect(await orders()).toMatchObject([{ id: 'pi_pack', status: 'refunded', refundedAmount: 500 }])
    // The customer's bank returned it: Stripe's `refund.failed`, and its `refund.updated` beside it.
    await deliver('refund.failed', { ...refund, status: 'failed' })
    expect(await credits(ada)).toBe(130)
    expect(await orders()).toMatchObject([{ id: 'pi_pack', status: 'paid', refundedAmount: 0 }])
    expect(refundFailed()).toBe(logged + 1)
    await deliver('refund.updated', { ...refund, status: 'failed' })
    // A succeeded delivery that comes late counts the refund no more.
    await deliver('refund.updated', { ...refund, status: 'succeeded' })
    expect(await credits(ada)).toBe(130)
    expect(refundFailed()).toBe(logged + 1)
    // Stripe takes no new refund of a charge whose refund failed: the refusal says to refund outside it.
    const admin = await asUser(t, { email: 'admin@example.com', role: 'admin' })
    stripe.refunds.declined = 'previous_refund_failed'
    // Stripe says why in its message alone: until its refunds show the failed one, the refusal is any other.
    expect(await refusal(admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' }))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
    stripe.refunds.listed = [{ ...refund, status: 'failed' }]
    const declined = await refusal(admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' }))
    expect(declined).toMatchObject({ code: 'unavailable', data: { reason: 'refund_refused' } })
    expect(stripe.calls.filter(call => call.method === 'GET' && call.path === 'refunds').length).toBe(2)
  })

  test('keeps a pack\'s credits when a partial refund of it fails, and leaves a failure for no known order alone', async () => {
    const ada = await withPack()
    const orders = async () => (await ada.action(fn<'action'>('billing:getOrders'), {}) as { items: Array<{ id: string, status: string, refundedAmount: number }> }).items
    const messages = () => vi.mocked(console.error).mock.calls.map(call => String(call[0])).filter(text => text.includes('billing.refund_failed'))
    const refund = { id: 're_part', payment_intent: 'pi_pack', amount: 200, currency: 'usd', created: Math.floor(Date.now() / 1000) }
    await deliver('refund.created', { ...refund, status: 'succeeded' })
    expect(await orders()).toMatchObject([{ id: 'pi_pack', status: 'partially_refunded', refundedAmount: 200 }])
    await deliver('refund.failed', { ...refund, status: 'failed' })
    expect(await orders()).toMatchObject([{ id: 'pi_pack', status: 'paid', refundedAmount: 0 }])
    expect(await credits(ada)).toBe(130)
    expect(messages().at(-1)).toContain('it kept its credits')
    const count = messages().length
    expect((await deliver('refund.failed', { ...refund, id: 're_none', payment_intent: 'pi_none', status: 'failed' })).status).toBe(200)
    expect(messages().length).toBe(count)
  })

  test('takes a pack\'s credits back when its charge is disputed, and leaves a delivery for no known entity alone', async () => {
    const ada = await withPack()
    expect(await credits(ada)).toBe(130)
    expect((await deliver('charge.dispute.created', { id: 'dp_1', payment_intent: 'pi_pack', amount: 500 })).status).toBe(200)
    expect(await credits(ada)).toBe(30)
    const stranger = { id: 'cs_stranger', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_stranger', customer: 'cus_unknown', amount_total: 500, currency: 'usd', metadata: { product_id: 'price_pack_100' } }
    expect((await deliver('checkout.session.completed', stranger)).status).toBe(200)
    expect(await refusal(ada.action(fn<'action'>('billing:getInvoiceUrl'), { orderId: 'pi_stranger' }))).toMatchObject({ code: 'forbidden' })
  })

  test('moves the plan to its yearly price, takes a cancellation back, and ends it now', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const subscription = subscriptionOf(ada.workspaceId!, { items: { data: [{ id: 'si_1', price: { id: 'price_pro_month' }, current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 3600 }] } })
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    // A change whose invoice is declined waits on its payment, and the plan stays as it was.
    stripe.declinePlanChange = true
    const declined = await ada.action(fn<'action'>('billing:updateSubscription'), { productId: 'price_pro_year', proration: 'invoice' }).then(() => null, (error: unknown) => getBackendError(error))
    expect(declined).toMatchObject({ code: 'not_ready', data: { reason: 'not_paid' } })
    expect(await current(ada)).toMatchObject({ productId: 'price_pro_month' })
    stripe.declinePlanChange = false
    stripe.calls = []
    await ada.action(fn<'action'>('billing:updateSubscription'), { productId: 'price_pro_year', proration: 'invoice' })
    const change = stripe.calls.find(call => call.method === 'POST' && call.body.has('items[0][price]'))!
    expect(change.body.get('items[0][price]')).toBe('price_pro_year')
    expect([change.body.get('proration_behavior'), change.body.get('payment_behavior')]).toEqual(['always_invoice', 'pending_if_incomplete'])
    await deliver('customer.subscription.updated', stripe.subscriptions.sub_test_1!)
    expect(await current(ada)).toMatchObject({ productId: 'price_pro_year' })
    await ada.action(fn<'action'>('billing:cancelSubscription'), { offer: false })
    await deliver('customer.subscription.updated', stripe.subscriptions.sub_test_1!)
    await ada.action(fn<'action'>('billing:uncancelSubscription'), {})
    expect(stripe.calls.filter(call => call.body.get('cancel_at_period_end') === 'false').length).toBeGreaterThan(0)
    await ada.action(fn<'action'>('billing:cancelSubscription'), { offer: false, atPeriodEnd: false })
    expect(stripe.calls.some(call => call.method === 'DELETE')).toBe(true)
  })

  test('keeps the charge a subscription recorded when a later delivery\'s price can\'t be read', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const item = { id: 'si_1', quantity: 1, current_period_end: Math.floor(Date.now() / 1000) + 300 * 24 * 3600 }
    const subscription = subscriptionOf(ada.workspaceId!, { schedule: null, currency: 'eur', items: { data: [{ ...item, price: { id: 'price_pro_year', currency: 'usd', unit_amount: 12000, currency_options: { eur: { unit_amount: 11000 } } } }] } })
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    expect(await current(ada)).toMatchObject({ amount: 11000, currency: 'eur' })
    // A delivery whose price read fails says no amount: the euros recorded stay, not the catalog's dollars.
    stripe.during = async (_method, path) => {
      if (path.startsWith('prices/')) throw new Error('Stripe is down')
    }
    await deliver('customer.subscription.updated', { ...subscription, items: { data: [{ ...item, price: { id: 'price_pro_year', currency: 'usd', unit_amount: 12000 } }] } })
    expect(await current(ada)).toMatchObject({ amount: 11000, currency: 'eur' })
    // Moved to a product the catalog has no price for, with its price unread: the old product's charge isn't carried over.
    await deliver('customer.subscription.updated', { ...subscription, items: { data: [{ ...item, price: { id: 'price_legacy', currency: 'usd', unit_amount: 9900 } }] } })
    expect(await t.query(components.polar.lib.getSubscription, { id: 'sub_test_1' })).toMatchObject({ productId: 'price_legacy', amount: null, currency: null })
  })

  test('schedules the move to the monthly price for the paid year\'s end on a Stripe schedule, keeps it through deliveries, and takes it back', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const yearEnd = Math.floor(Date.now() / 1000) + 300 * 24 * 3600
    const subscription = subscriptionOf(ada.workspaceId!, { schedule: null, currency: 'usd', items: { data: [{ id: 'si_1', quantity: 1, price: { id: 'price_pro_year', unit_amount: 12000 }, current_period_end: yearEnd }] } })
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    await ada.action(fn<'action'>('billing:updateSubscription'), { productId: 'price_pro_month' })
    // The subscription itself is left as it is: its schedule moves it at the year's end, and bills the monthly price there.
    expect(stripe.calls.some(call => call.method === 'POST' && call.path === 'subscriptions/sub_test_1')).toBe(false)
    const phases = stripe.calls.filter(call => call.path === 'subscription_schedules/sub_sched_1' && call.method === 'POST').at(-1)!.body
    expect([phases.get('phases[1][items][0][price]'), phases.get('end_behavior')]).toEqual(['price_pro_month', 'release'])
    expect(await current(ada)).toMatchObject({ productId: 'price_pro_year', pendingChange: { productId: 'price_pro_month', appliesAt: new Date(yearEnd * 1000).toISOString() } })
    // A delivery names the schedule by id alone: the change recorded stays.
    await deliver('customer.subscription.updated', { ...subscription, schedule: 'sub_sched_1' })
    expect(await current(ada)).toMatchObject({ pendingChange: { productId: 'price_pro_month' } })
    await ada.action(fn<'action'>('billing:cancelPendingChange'), {})
    expect(stripe.calls.some(call => call.path === 'subscription_schedules/sub_sched_1/release')).toBe(true)
    expect(await current(ada)).toMatchObject({ productId: 'price_pro_year', pendingChange: null })
    await deliver('customer.subscription.updated', stripe.subscriptions.sub_test_1!)
    expect(await current(ada)).toMatchObject({ pendingChange: null })
  })

  test('shows a Stripe change scheduled again while the delivery its schedule set off lands mid-call', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const yearEnd = Math.floor(Date.now() / 1000) + 300 * 24 * 3600
    const subscription = subscriptionOf(ada.workspaceId!, { schedule: null, currency: 'usd', items: { data: [{ id: 'si_1', quantity: 1, price: { id: 'price_pro_year', unit_amount: 12000 }, current_period_end: yearEnd }] } })
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    await ada.action(fn<'action'>('billing:updateSubscription'), { productId: 'price_pro_month' })
    await ada.action(fn<'action'>('billing:cancelPendingChange'), {})
    await deliver('customer.subscription.updated', stripe.subscriptions.sub_test_1!)
    expect(await current(ada)).toMatchObject({ pendingChange: null })
    // Scheduled again; the delivery naming the new schedule runs during the read back, after the answer's
    // time, and reads the schedule while it can't say (sandbox, 2026-12-05: the change went missing).
    let landed = false
    stripe.during = async (method, path) => {
      if (landed || method !== 'GET' || path !== 'subscriptions/sub_test_1' || !stripe.schedules.sub_sched_1) return
      landed = true
      const schedules = stripe.schedules
      stripe.schedules = {}
      await new Promise(resolve => setTimeout(resolve, 5))
      await deliver('customer.subscription.updated', { ...subscription, schedule: 'sub_sched_1' })
      stripe.schedules = schedules
    }
    await ada.action(fn<'action'>('billing:updateSubscription'), { productId: 'price_pro_month' })
    expect(landed).toBe(true)
    expect(await current(ada)).toMatchObject({ productId: 'price_pro_year', pendingChange: { productId: 'price_pro_month', appliesAt: new Date(yearEnd * 1000).toISOString() } })
  })

  test('reads a schedule a delivery names by id, as one set in the customer portal', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const yearEnd = Math.floor(Date.now() / 1000) + 300 * 24 * 3600
    const subscription = subscriptionOf(ada.workspaceId!, { schedule: 'sub_sched_portal', currency: 'usd', items: { data: [{ id: 'si_1', quantity: 1, price: { id: 'price_pro_year', unit_amount: 12000 }, current_period_end: yearEnd }] } })
    stripe.subscriptions.sub_test_1 = subscription
    stripe.schedules.sub_sched_portal = { id: 'sub_sched_portal', status: 'active', subscription: 'sub_test_1', phases: [{ start_date: yearEnd - 3600, end_date: yearEnd, items: [{ price: 'price_pro_year' }] }, { start_date: yearEnd, items: [{ price: 'price_pro_month' }] }] }
    await deliver('customer.subscription.updated', subscription)
    expect(await current(ada)).toMatchObject({ productId: 'price_pro_year', pendingChange: { productId: 'price_pro_month', appliesAt: new Date(yearEnd * 1000).toISOString() } })
    // Released in the Dashboard: the delivery says so.
    await deliver('customer.subscription.updated', { ...subscription, schedule: null })
    expect(await current(ada)).toMatchObject({ pendingChange: null })
    // A schedule's phases set in the Dashboard send only its own event, which reads the subscription it runs.
    await deliver('subscription_schedule.updated', stripe.schedules.sub_sched_portal)
    expect(await current(ada)).toMatchObject({ pendingChange: { productId: 'price_pro_month' } })
    // Its release names the subscription it let go, no longer the one it runs.
    subscription.schedule = null
    await deliver('subscription_schedule.released', { ...stripe.schedules.sub_sched_portal, status: 'released', subscription: null, released_subscription: 'sub_test_1' })
    expect(await current(ada)).toMatchObject({ pendingChange: null })
  })

  test('says a refund Stripe declines for good was declined, with nothing refunded', async () => {
    await withPack()
    const admin = await asUser(t, { email: 'admin@example.com', role: 'admin' })
    stripe.refunds.declined = 'balance_insufficient'
    const declined = await refusal(admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' }))
    expect(declined).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: 'refund_refused' } })
    // The caller reads the label; the deployment's log keeps the provider's code and what to do.
    expect(declined?.message).toBe('The payment provider declined this refund, so this request refunded nothing.')
    // Once topped up, the retry is a new request: under the refused key Stripe would answer the refusal again.
    stripe.refunds = {}
    await admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' })
    // A second click before its delivery counts it is that request again, however late: never a second refund.
    await admin.action(fn<'action'>('billing:refundOrder'), { orderId: 'pi_pack', reason: 'customer_request' })
    const keys = stripe.calls.filter(call => call.method === 'POST' && call.path === 'refunds').map(call => call.key)
    expect(keys).toEqual(['refund:pi_pack:500:0:0', 'refund:pi_pack:500:0:1', 'refund:pi_pack:500:0:1'])
    // A refusal of the first key answered late (a double click's, the same key answered twice) leaves the key on the request that went through.
    expect(await t.mutation(components.backend.commerce.refundAttempt, { orderId: 'pi_pack', refused: 0 })).toBe(1)
    expect(await t.mutation(components.backend.commerce.refundAttempt, { orderId: 'pi_pack' })).toBe(1)
  })

  test('starts the yearly price\'s period at the change and grants its credits, though its invoice lists the old price\'s unused time first', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const entityId = ada.workspaceId!
    await t.action(internalFn('billing:startFreePlan'), { entityId })
    stripe.subscriptions.sub_test_1 = subscriptionOf(entityId)
    await deliver('customer.subscription.created', stripe.subscriptions.sub_test_1)
    await deliver('invoice.paid', invoiceOf(entityId))
    expect(await credits(ada)).toBe(400)
    await ada.action(fn<'action'>('billing:updateSubscription'), { productId: 'price_pro_year' })
    await deliver('customer.subscription.updated', stripe.subscriptions.sub_test_1!)
    // As Stripe lists a change's invoice: the credit for the month's unused time, then the year.
    const change = {
      ...invoiceOf(entityId, 'in_change'),
      billing_reason: 'subscription_update',
      amount_paid: 11400,
      lines: { data: [
        { amount: -600, pricing: { price_details: { price: 'price_pro_month' } } },
        { amount: 12000, pricing: { price_details: { price: 'price_pro_year' } } },
      ] },
    }
    await deliver('invoice.paid', change)
    // The month's unspent 400 lapse as the year's 4,800 land.
    expect(await credits(ada)).toBe(4800)
    // The change started a new period at once: Stripe's start, never the old month's end.
    const period = await current(ada) as unknown as { currentPeriodStart: string }
    expect(Math.abs(Date.parse(period.currentPeriodStart) - Date.now())).toBeLessThan(60_000)
    const meter = ((await ada.query(fn<'query'>('billing:getCredits'), {})) as { meters: Array<{ name?: string, cycleStart?: number }> }).meters.find(entry => entry.name === 'credits')
    expect(meter?.cycleStart).toBe(Date.parse(period.currentPeriodStart))
    const orders = await ada.action(fn<'action'>('billing:getOrders'), {}) as { items: Array<{ id: string, productId?: string }> }
    expect(orders.items.find(order => order.id === 'in_change')).toMatchObject({ productId: 'price_pro_year' })
  })

  test('refuses what Stripe or adapter mode has no call for: a pause, usage history, a discount, two products or one outside the catalog', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const subscription = subscriptionOf(ada.workspaceId!)
    stripe.subscriptions.sub_test_1 = subscription
    await deliver('customer.subscription.created', subscription)
    expect(await refusal(ada.action(fn<'action'>('billing:pauseSubscription'), {}))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
    expect(await refusal(ada.action(fn<'action'>('billing:getUsageHistory'), {}))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
    const checkout = (args: Record<string, unknown>) => refusal(ada.action(fn<'action'>('billing:generateCheckoutLink'), { origin: SITE, successUrl: `${SITE}/billing`, ...args }))
    // The catalog's discounts are Polar's: none is known here, so none is redeemed.
    expect(await checkout({ productIds: ['price_pack_100'], discount: 'launch' })).toMatchObject({ code: 'invalid_input', data: { field: 'discount' } })
    expect(await checkout({ productIds: ['price_pack_100', 'price_pro_year'] })).toMatchObject({ code: 'invalid_input', data: { field: 'productIds' } })
    expect(await checkout({ productIds: ['price_unknown'] })).toMatchObject({ code: 'invalid_input' })
  })
})

describe('gifts of a credit pack on Stripe', { timeout: 30_000 }, () => {
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
  const RECIPIENT = 'delivered+gift@resend.dev'

  beforeEach(() => {
    // The gift's email to its recipient goes out with a key (a test address takes it in test mode).
    vi.stubEnv('EMAIL_API_KEY', 're_test_key')
  })
  afterEach(() => {
    vi.stubEnv('EMAIL_API_KEY', '')
  })

  /** Ada, with a pack bought before (gifts open after a first purchase), and the gift she bought for the recipient, paid. */
  const bought = async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    await t.action(internalFn('billing:startFreePlan'), { entityId: ada.workspaceId! })
    await deliver('checkout.session.completed', { id: 'cs_first', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_first', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100' } })
    const { url } = await ada.action(fn<'action'>('billing:giftCheckout'), { pack: 'credits100', recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts` }) as { url: string }
    expect(url).toBe('https://checkout.stripe.com/c/pay/cs_test_1')
    const session = stripe.calls.filter(call => call.path === 'checkout/sessions').at(-1)!.body
    const giftId = session.get('metadata[giftId]')!
    expect(session.get('line_items[0][price]')).toBe('price_pack_100')
    expect(session.get('metadata[entity_id]')).toBe(ada.workspaceId)
    expect(session.has('discounts[0][promotion_code]')).toBe(false)
    await deliver('checkout.session.completed', { id: 'cs_gift', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_gift', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100', giftId } })
    return { ada, giftId }
  }

  test('grants the purchaser nothing, and the recipient\'s claim grants the pack once into their own workspace', async () => {
    const { ada, giftId } = await bought()
    // The free month's 30 and the first pack's 100: the gift's 100 are not Ada's.
    expect(await credits(ada)).toBe(130)
    const recipient = await asUser(t, { email: RECIPIENT })
    expect(await recipient.query(fn<'query'>('billing:getReceivedGifts'), {})).toMatchObject([{ id: giftId, pack: 'credits100', status: 'paid' }])
    expect(await recipient.action(fn<'action'>('billing:claimGift'), { giftId })).toEqual({ url: null })
    expect(await credits(recipient)).toBe(100)
    expect(await recipient.query(fn<'query'>('billing:getReceivedGifts'), {})).toMatchObject([{ id: giftId, status: 'claimed' }])
    // A second claim, and a redelivered purchase, grant nothing more.
    expect(await recipient.action(fn<'action'>('billing:claimGift'), { giftId })).toEqual({ url: null })
    await deliver('checkout.session.completed', { id: 'cs_gift', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_gift', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100', giftId } })
    expect(await credits(recipient)).toBe(100)
    expect(await credits(ada)).toBe(130)
    // A refund after the claim leaves the credits with the recipient.
    await deliver('refund.created', { id: 're_gift', payment_intent: 'pi_gift', amount: 500, currency: 'usd', status: 'succeeded' })
    expect(await credits(recipient)).toBe(100)
  })

  test('voids the gift on a refund before the claim, and refunds it through Stripe when its sender cancels', async () => {
    const { giftId } = await bought()
    await deliver('refund.created', { id: 're_gift', payment_intent: 'pi_gift', amount: 500, currency: 'usd', status: 'succeeded' })
    const recipient = await asUser(t, { email: RECIPIENT })
    expect(await recipient.query(fn<'query'>('billing:getReceivedGifts'), {})).toEqual([])
    expect(await refusal(recipient.action(fn<'action'>('billing:claimGift'), { giftId }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
    expect(await credits(recipient)).toBeUndefined()

    t = testApp()
    stripe = fakeStripe()
    await t.action(internalFn('billing:syncProducts'), {})
    const second = await bought()
    await second.ada.action(fn<'action'>('billing:cancelGift'), { giftId: second.giftId })
    const refund = stripe.calls.find(call => call.path === 'refunds')!
    expect(refund.body.get('payment_intent')).toBe('pi_gift')
    expect(refund.body.has('amount')).toBe(false)
    expect(await second.ada.query(fn<'query'>('billing:getSentGifts'), {})).toMatchObject([{ id: second.giftId, status: 'refunded' }])
  })

  test('refuses a cancellation whose refund Stripe declines, and keeps a cancelled gift cancelled when its refund fails later', async () => {
    const { ada, giftId } = await bought()
    const sent = () => ada.query(fn<'query'>('billing:getSentGifts'), {}) as Promise<Array<{ id: string, status: string }>>
    const logged = () => vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes('billing.gift_refund_failed')).length
    stripe.refunds.declined = 'balance_insufficient'
    expect(await refusal(ada.action(fn<'action'>('billing:cancelGift'), { giftId }))).toMatchObject({ code: 'unavailable', data: { reason: 'refund_refused' } })
    expect(await sent()).toMatchObject([{ id: giftId, status: 'delivered' }])
    // One Stripe takes and fails at once refunds nothing either: the gift stays as it was.
    stripe.refunds = { status: 'failed' }
    expect(await refusal(ada.action(fn<'action'>('billing:cancelGift'), { giftId }))).toMatchObject({ code: 'unavailable', data: { reason: 'refund_refused' } })
    expect(await sent()).toMatchObject([{ id: giftId, status: 'delivered' }])
    // A new cancellation is a new refund: under the key Stripe refused it would answer that refusal again.
    stripe.refunds = {}
    await ada.action(fn<'action'>('billing:cancelGift'), { giftId })
    const keys = stripe.calls.filter(call => call.path === 'refunds').map(call => call.key)
    expect(new Set(keys).size).toBe(3)
    expect(await sent()).toMatchObject([{ id: giftId, status: 'refunded' }])
    // It went through, the ledger took it off the order, and the customer's bank returned it: the gift stays cancelled, as its sender asked.
    const before = logged()
    const refund = { id: 're_test_1', payment_intent: 'pi_gift', amount: 500, currency: 'usd' }
    await deliver('refund.created', { ...refund, status: 'succeeded' })
    await deliver('refund.failed', { ...refund, status: 'failed' })
    expect(await sent()).toMatchObject([{ id: giftId, status: 'refunded' }])
    expect(logged()).toBe(before + 1)
    const recipient = await asUser(t, { email: RECIPIENT })
    expect(await refusal(recipient.action(fn<'action'>('billing:claimGift'), { giftId }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
  })

  test('claims the pack as it was bought, though the catalog changed it since', async () => {
    const { giftId } = await bought()
    const pack = CATALOG.packs!.credits100!
    const units = pack.credits.units
    pack.credits.units = 150
    try {
      const recipient = await asUser(t, { email: RECIPIENT })
      expect(await recipient.action(fn<'action'>('billing:claimGift'), { giftId })).toEqual({ url: null })
      expect(await credits(recipient)).toBe(100)
    }
    finally {
      pack.credits.units = units
    }
  })

  test('refuses a plan as a gift, which is Polar\'s, and a gift before any purchase', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const gift = (args: Record<string, unknown>) => refusal(ada.action(fn<'action'>('billing:giftCheckout'), { recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts`, ...args }))
    expect(await gift({ plan: 'pro', months: 3 })).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
    expect(await gift({ pack: 'credits100' })).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refused' } })
    expect(stripe.calls.some(call => call.path === 'checkout/sessions')).toBe(false)
  })

  test('voids the gift whose charge is disputed, or refunded before its order lands, and grants nothing for it', async () => {
    const { ada, giftId } = await bought()
    await deliver('charge.dispute.created', { id: 'dp_gift', payment_intent: 'pi_gift', amount: 500 })
    expect(await ada.query(fn<'query'>('billing:getSentGifts'), {})).toMatchObject([{ id: giftId, status: 'refunded' }])
    expect(await credits(ada)).toBe(130)

    // A second gift whose refund arrives before its paid session.
    await ada.action(fn<'action'>('billing:giftCheckout'), { pack: 'credits100', recipientEmail: 'delivered+early@resend.dev', origin: SITE, successUrl: `${SITE}/gifts` })
    const early = stripe.calls.filter(call => call.path === 'checkout/sessions').at(-1)!.body.get('metadata[giftId]')!
    await deliver('refund.created', { id: 're_early', payment_intent: 'pi_early', amount: 500, currency: 'usd', status: 'succeeded' })
    const paid = { id: 'cs_early', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_early', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100', giftId: early } }
    await deliver('checkout.session.completed', paid)
    const sent = await ada.query(fn<'query'>('billing:getSentGifts'), {}) as Array<{ id: string, status: string }>
    expect(sent.find(entry => entry.id === early)?.status).toBe('refunded')
    // Its redelivery grants nothing either.
    await deliver('checkout.session.completed', paid)
    expect(await credits(ada)).toBe(130)
  })

  test('records the workspace the credits went to when a racing claim granted them first', async () => {
    const { giftId } = await bought()
    const recipient = await asUser(t, { email: RECIPIENT })
    // Held by its sender's cancellation in flight, the gift can't be claimed.
    await t.mutation(components.backend.gifts.beginCancel, { giftId, until: Date.now() + 60_000 })
    expect(await refusal(recipient.action(fn<'action'>('billing:claimGift'), { giftId }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
    await t.mutation(components.backend.gifts.endCancel, { giftId })
    await t.mutation(components.backend.commerce.grantCredits, { userId: 'ws-first', meterId: 'credits', amount: 100, externalId: `gift:${giftId}`, source: 'pack', rollover: true })
    expect(await recipient.action(fn<'action'>('billing:claimGift'), { giftId })).toEqual({ url: null })
    expect(await credits(recipient)).toBeUndefined()
    expect(await t.query(components.backend.gifts.get, { giftId })).toMatchObject({ status: 'claimed', claimedEntityId: 'ws-first' })
  })

  test('refunds through Stripe, and never delivers, a gift paid past its recipient address\'s daily limit', async () => {
    const { ada } = await bought()
    const logged = () => vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes('billing.gift_refund_failed')).length
    const before = logged()
    // Stripe declines the refund: the gift is void all the same, and the log asks for the refund by hand.
    stripe.refunds.declined = 'balance_insufficient'
    await ada.action(fn<'action'>('billing:giftCheckout'), { pack: 'credits100', recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts` })
    const late = stripe.calls.filter(call => call.path === 'checkout/sessions').at(-1)!.body.get('metadata[giftId]')!
    // While its checkout is open, others fill the address's day: four more gifts paid to it from elsewhere.
    for (let i = 0; i < 4; i++) {
      const other = await t.mutation(components.backend.gifts.create, { recipientEmail: RECIPIENT, purchaserUserId: `user-${i}`, purchaserEntityId: `org-${i}`, purchaserName: 'Other', pack: 'credits100', productIds: ['price_pack_100'], giftProductId: 'price_pack_100' })
      await t.mutation(components.backend.gifts.markPaid, { giftId: other })
    }
    await deliver('checkout.session.completed', { id: 'cs_late', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_late', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100', giftId: late } })
    const sent = await ada.query(fn<'query'>('billing:getSentGifts'), {}) as Array<{ id: string, status: string }>
    expect(sent.find(entry => entry.id === late)?.status).toBe('refunded')
    expect(logged()).toBe(before + 1)
    expect(stripe.calls.filter(call => call.path === 'refunds').map(call => call.body.get('payment_intent'))).toEqual(['pi_late'])
    expect(await credits(ada)).toBe(130)
  })

  test('grants the pack to whoever paid when the order names a gift it did not buy', async () => {
    const { ada, giftId } = await bought()
    // A second payment for the gift already paid: the pack is the payer's.
    await deliver('checkout.session.completed', { id: 'cs_again', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_again', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100', giftId } })
    expect(await credits(ada)).toBe(230)
    // A gift that does not exist names no gift at all.
    await deliver('checkout.session.completed', { id: 'cs_none', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_none', customer: 'cus_test_1', amount_total: 500, currency: 'usd', metadata: { entity_id: ada.workspaceId, product_id: 'price_pack_100', giftId: 'no-such-gift' } })
    expect(await credits(ada)).toBe(330)
  })
})

describe('the credit grant ledger of adapter mode', () => {
  const ledger = components.backend.commerce
  const balance = async (userId: string) => (await t.query(components.backend.billing.getByUser, { userId }))?.meters.find(meter => meter.meterId === 'credits')?.balance
  const spend = async (userId: string, amount: number, externalId: string) => {
    expect((await t.mutation(components.backend.billing.debit, { userId, meterId: 'credits', amount, externalId })).ok).toBe(true)
    await t.mutation(components.backend.billing.settle, { userId, externalId })
  }
  const grant = (userId: string, externalId: string, amount: number, source: 'plan' | 'pack', rollover = source === 'pack') =>
    t.mutation(ledger.grantCredits, { userId, meterId: 'credits', amount, externalId, source, rollover })

  test('lapses what is left of a plan\'s month as the next lands, what was spent taken from it first', async () => {
    await grant('w1', 'm1', 100, 'plan')
    await spend('w1', 30, 's1')
    await grant('w1', 'm2', 100, 'plan')
    expect(await balance('w1')).toBe(100)
    // A redelivered grant grants nothing.
    expect(await grant('w1', 'm2', 100, 'plan')).toEqual({ granted: false, balance: 100 })
  })

  test('keeps another plan\'s grant of the same month on a shared meter, and lapses both at the next', async () => {
    const month = ['basic:m1', 'pro:m1']
    const cycleGrant = (externalId: string, keep: string[]) =>
      t.mutation(ledger.grantCredits, { userId: 'w6', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, keep })
    await grant('w6', 'free:m1', 30, 'plan')
    // The second plan's month first, as a retry after a run that stopped would: the free month lapses, neither plan's does.
    await cycleGrant('pro:m1', month)
    await cycleGrant('basic:m1', month)
    expect(await balance('w6')).toBe(200)
    expect(await cycleGrant('pro:m1', month)).toEqual({ granted: false, balance: 200 })
    // A spend comes out of the two months once.
    await spend('w6', 50, 'w6-s1')
    // The next month lapses all that is left of both of this one's.
    const next = ['basic:m2', 'pro:m2']
    await cycleGrant('basic:m2', next)
    await cycleGrant('pro:m2', next)
    expect(await balance('w6')).toBe(200)
  })

  test('keeps a pack\'s credits through a plan\'s new month, and takes them back on a refund once', async () => {
    await grant('w2', 'm1', 100, 'plan')
    await grant('w2', 'p1', 50, 'pack')
    await spend('w2', 120, 's1')
    // The plan's hundred went first; the thirty left are the pack's, and stay.
    await grant('w2', 'm2', 100, 'plan')
    expect(await balance('w2')).toBe(130)
    // A refund takes back what the balance still holds of the pack, once.
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w2', externalId: 'p1' })).toBe(50)
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w2', externalId: 'p1' })).toBe(0)
    expect(await balance('w2')).toBe(80)
  })

  test('takes back what an open reservation holds of a revoked grant, so releasing it restores nothing', async () => {
    await grant('w5', 'p1', 50, 'pack')
    expect((await t.mutation(components.backend.billing.debit, { userId: 'w5', meterId: 'credits', amount: 50, externalId: 'held' })).ok).toBe(true)
    expect(await balance('w5')).toBe(0)
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w5', externalId: 'p1' })).toBe(50)
    await t.mutation(components.backend.billing.release, { userId: 'w5', externalId: 'held' })
    expect(await balance('w5')).toBe(0)
  })

  test('takes each spend once from the grants open when it settled, however they were staggered', async () => {
    const month = ['a:m1', 'b:m1', 'c:m1']
    const cycleGrant = (externalId: string, keep: string[]) =>
      t.mutation(ledger.grantCredits, { userId: 'w8', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, keep })
    await cycleGrant('a:m1', month)
    await cycleGrant('b:m1', month)
    await spend('w8', 150, 'w8-s1')
    await cycleGrant('c:m1', month)
    await spend('w8', 50, 'w8-s2')
    expect(await balance('w8')).toBe(100)
    const next = ['a:m2', 'b:m2', 'c:m2']
    for (const key of next) await cycleGrant(key, next)
    expect(await balance('w8')).toBe(300)
  })

  test('does not charge an open grant again for what a closed one took', async () => {
    const cycleGrant = (externalId: string, keep: string[]) =>
      t.mutation(ledger.grantCredits, { userId: 'w9', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, keep })
    await cycleGrant('a:m1', ['a:m1', 'b:m1'])
    await cycleGrant('b:m1', ['a:m1', 'b:m1'])
    await spend('w9', 50, 'w9-s1')
    // A ends; C's month lands beside B's, A's last 50 lapsing.
    await cycleGrant('c:m1', ['b:m1', 'c:m1'])
    expect(await balance('w9')).toBe(200)
    const next = ['b:m2', 'c:m2']
    for (const key of next) await cycleGrant(key, next)
    expect(await balance('w9')).toBe(200)
  })

  test('lapses a plan month however many packs landed after it', async () => {
    await grant('w10', 'w10-m1', 100, 'plan')
    for (let at = 0; at < 210; at++) await grant('w10', `w10-p${at}`, 1, 'pack')
    await grant('w10', 'w10-m2', 100, 'plan')
    expect(await balance('w10')).toBe(310)
  })

  test('leaves another grant\'s reservation alone when it revokes a grant already spent', async () => {
    await grant('w7', 'pA', 50, 'pack')
    await spend('w7', 50, 'w7-s1')
    await grant('w7', 'pB', 50, 'pack')
    expect((await t.mutation(components.backend.billing.debit, { userId: 'w7', meterId: 'credits', amount: 50, externalId: 'w7-held' })).ok).toBe(true)
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w7', externalId: 'pA' })).toBe(0)
    await t.mutation(components.backend.billing.release, { userId: 'w7', externalId: 'w7-held' })
    expect(await balance('w7')).toBe(50)
  })

  test('keeps a plan grant that rolls over, and forgets the entity\'s records on erasure', async () => {
    await grant('w3', 'm1', 100, 'plan', true)
    await grant('w3', 'm2', 100, 'plan', true)
    expect(await balance('w3')).toBe(200)
    await t.mutation(ledger.recordOrder, { orderId: 'o1', provider: 'dodo', entityId: 'w3', amount: 500, currency: 'usd' })
    await t.mutation(ledger.linkCustomer, { entityId: 'w3', provider: 'dodo', customerId: 'cus_1' })
    await t.mutation(ledger.forgetEntity, { entityId: 'w3' })
    expect(await t.query(ledger.getOrder, { orderId: 'o1' })).toBeNull()
    expect(await t.query(ledger.customerOf, { entityId: 'w3', provider: 'dodo' })).toBeNull()
    expect(await t.query(ledger.grantedTo, { externalId: 'm1' })).toBeNull()
  })

  test('counts each refund of an order once, a partial one keeping the order part paid', async () => {
    await t.mutation(ledger.recordOrder, { orderId: 'o2', provider: 'stripe', entityId: 'w4', amount: 1000, currency: 'usd' })
    expect(await t.mutation(ledger.recordOrder, { orderId: 'o2', provider: 'stripe', entityId: 'w4', amount: 1000, currency: 'usd' })).toBe(false)
    expect((await t.mutation(ledger.refundOrder, { orderId: 'o2', refundId: 'r1', amount: 400 }))?.order).toMatchObject({ status: 'partially_refunded', refundedAmount: 400 })
    expect((await t.mutation(ledger.refundOrder, { orderId: 'o2', refundId: 'r1', amount: 400 }))?.counted).toBe(false)
    expect((await t.mutation(ledger.refundOrder, { orderId: 'o2', refundId: 'r2' }))?.order).toMatchObject({ status: 'refunded', refundedAmount: 1000 })
    expect(await t.mutation(ledger.refundOrder, { orderId: 'none', refundId: 'r3' })).toBeNull()
    expect(await t.mutation(ledger.disputeOrder, { orderId: 'o2' })).toMatchObject({ status: 'disputed' })
    expect(await t.mutation(ledger.disputeOrder, { orderId: 'none' })).toBeNull()
  })

  test('applies the refunds and the dispute held for an order as it lands, each refund once and in the order they came', async () => {
    const order = { orderId: 'o3', provider: 'dodo', entityId: 'w7', amount: 1000, currency: 'usd' }
    expect(await t.mutation(ledger.holdReversal, { orderId: 'o3', kind: 'refund', refundId: 'r1', amount: 300 })).toBe(true)
    expect(await t.mutation(ledger.holdReversal, { orderId: 'o3', kind: 'refund', refundId: 'r1', amount: 300 })).toBe(true)
    expect(await t.mutation(ledger.holdReversal, { orderId: 'o3', kind: 'refund', refundId: 'r2', amount: 200 })).toBe(true)
    expect(await t.mutation(ledger.recordOrder, order)).toBe(true)
    expect(await t.query(ledger.getOrder, { orderId: 'o3' })).toMatchObject({ status: 'partially_refunded', refundedAmount: 500 })
    // Recorded now: a later reversal moves the order as any other, and nothing is held for it.
    expect(await t.mutation(ledger.holdReversal, { orderId: 'o3', kind: 'dispute' })).toBe(false)
    expect((await t.mutation(ledger.refundOrder, { orderId: 'o3', refundId: 'r1', amount: 300 }))?.counted).toBe(false)
    // A dispute, then a refund naming no amount: refunded whole.
    await t.mutation(ledger.holdReversal, { orderId: 'o4', kind: 'dispute' })
    await t.mutation(ledger.holdReversal, { orderId: 'o4', kind: 'refund' })
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'o4' })
    expect(await t.query(ledger.getOrder, { orderId: 'o4' })).toMatchObject({ status: 'disputed', refundedAmount: 1000 })
    // A refund alone, in part: the order lands part paid, its credits kept.
    await t.mutation(ledger.holdReversal, { orderId: 'o9', kind: 'refund', refundId: 'r9', amount: 100 })
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'o9' })
    expect(await t.query(ledger.getOrder, { orderId: 'o9' })).toMatchObject({ status: 'partially_refunded', refundedAmount: 100 })
  })

  test('undoes a failed refund only as far as the ledger can tell, and takes back nothing from an order paid again', async () => {
    const order = { orderId: 'of1', provider: 'stripe', entityId: 'w20', amount: 1000, currency: 'usd' }
    // A refund held for an order not recorded yet, then its failure: the order lands paid.
    await t.mutation(ledger.holdReversal, { orderId: 'of1', kind: 'refund', refundId: 'rf1', amount: 1000 })
    expect(await t.mutation(ledger.failRefund, { orderId: 'of1', refundId: 'rf1', amount: 1000 })).toBeNull()
    await t.mutation(ledger.recordOrder, order)
    expect(await t.query(ledger.getOrder, { orderId: 'of1' })).toMatchObject({ status: 'paid', refundedAmount: 0 })
    // Its failure first, then its success, then the order: the success is held no more, and the order keeps its credits.
    expect(await t.mutation(ledger.failRefund, { orderId: 'of0', refundId: 'rf0', amount: 1000 })).toBeNull()
    expect(await t.mutation(ledger.holdReversal, { orderId: 'of0', kind: 'refund', refundId: 'rf0', amount: 1000 })).toBe(true)
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'of0' })
    expect(await t.query(ledger.getOrder, { orderId: 'of0' })).toMatchObject({ status: 'paid', refundedAmount: 0 })
    await t.mutation(ledger.grantCredits, { userId: 'w20', meterId: 'credits', amount: 50, externalId: 'of0:pack', source: 'pack', rollover: true, orderId: 'of0' })
    expect(await t.mutation(ledger.refundOrder, { orderId: 'of0', refundId: 'rf0', amount: 1000 })).toMatchObject({ counted: false })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w20', orderId: 'of0' })).toBe(0)
    expect(await balance('w20')).toBe(50)
    // Two refunds counted, then one fails without saying its amount: nothing moves, as how much can't be told.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'of2' })
    await t.mutation(ledger.refundOrder, { orderId: 'of2', refundId: 'ra', amount: 400 })
    await t.mutation(ledger.refundOrder, { orderId: 'of2', refundId: 'rb', amount: 600 })
    expect(await t.mutation(ledger.failRefund, { orderId: 'of2', refundId: 'ra' })).toMatchObject({ undone: false })
    expect(await t.query(ledger.getOrder, { orderId: 'of2' })).toMatchObject({ status: 'refunded', refundedAmount: 1000 })
    // A take-back that comes after the refund failed finds the order paid again, and takes nothing.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'of3' })
    await t.mutation(ledger.grantCredits, { userId: 'w20', meterId: 'credits', amount: 100, externalId: 'of3:pack', source: 'pack', rollover: true, orderId: 'of3' })
    await t.mutation(ledger.refundOrder, { orderId: 'of3', refundId: 'rc', amount: 1000 })
    await t.mutation(ledger.failRefund, { orderId: 'of3', refundId: 'rc', amount: 1000 })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w20', orderId: 'of3' })).toBe(0)
    expect(await balance('w20')).toBe(150)
  })

  test('opens a plan grant no later one replaced, takes a whole refund that names no amount off whole, and keeps a disputed order disputed', async () => {
    const order = { provider: 'stripe', entityId: 'w22', amount: 1200, currency: 'usd' }
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'oq1' })
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 400, externalId: 'oq1:m1', source: 'plan', rollover: false, orderId: 'oq1' })
    await t.mutation(ledger.refundOrder, { orderId: 'oq1', refundId: 'rq1' })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w22', orderId: 'oq1' })).toBe(400)
    // Its period still running, with no grant after it: the plan's credits come back.
    expect(await t.mutation(ledger.failRefund, { orderId: 'oq1', refundId: 'rq1' })).toMatchObject({ undone: true, restored: 400, order: { status: 'paid', refundedAmount: 0 } })
    expect(await balance('w22')).toBe(400)
    // Disputed while refunded: the dispute settles it, so the credits stay gone.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'oq2', amount: 500 })
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 100, externalId: 'oq2:pack', source: 'pack', rollover: true, orderId: 'oq2' })
    await t.mutation(ledger.refundOrder, { orderId: 'oq2', refundId: 'rq2', amount: 500 })
    await t.mutation(ledger.disputeOrder, { orderId: 'oq2' })
    await t.mutation(ledger.revokeOrderGrants, { userId: 'w22', orderId: 'oq2' })
    expect(await t.mutation(ledger.failRefund, { orderId: 'oq2', refundId: 'rq2', amount: 500 })).toMatchObject({ undone: true, restored: 0, order: { status: 'disputed' } })
    expect(await balance('w22')).toBe(400)
    // Two live plans' grants of the same month keep each other open: the one refunded comes back when its refund fails.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'oq4' })
    const keep = ['cycle:w22:a:2026-12', 'cycle:w22:b:2026-12']
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 100, externalId: keep[0]!, source: 'plan', rollover: false, keep, orderId: 'oq4' })
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 100, externalId: keep[1]!, source: 'plan', rollover: false, keep })
    const before = await balance('w22')
    await t.mutation(ledger.refundOrder, { orderId: 'oq4', refundId: 'rq4' })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w22', orderId: 'oq4' })).toBe(100)
    expect(await t.mutation(ledger.failRefund, { orderId: 'oq4', refundId: 'rq4' })).toMatchObject({ restored: 100 })
    expect(await balance('w22')).toBe(before)
    // A sibling of the same month that lands after the refund keeps the refunded grant too: it comes back when the refund fails.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'oq5' })
    const later = ['cycle:w22:a:2027-01', 'cycle:w22:b:2027-01']
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 100, externalId: later[0]!, source: 'plan', rollover: false, keep: [later[0]!], orderId: 'oq5' })
    const alone = await balance('w22')
    await t.mutation(ledger.refundOrder, { orderId: 'oq5', refundId: 'rq5' })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w22', orderId: 'oq5' })).toBe(100)
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 100, externalId: later[1]!, source: 'plan', rollover: false, keep: later })
    expect(await t.mutation(ledger.failRefund, { orderId: 'oq5', refundId: 'rq5' })).toMatchObject({ restored: 100 })
    expect(await balance('w22')).toBe(alone! + 100)
    // Disputed before its refund is counted: the order stays disputed, so the refund's failure opens nothing.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'oq6', amount: 500 })
    await t.mutation(ledger.grantCredits, { userId: 'w22', meterId: 'credits', amount: 100, externalId: 'oq6:pack', source: 'pack', rollover: true, orderId: 'oq6' })
    await t.mutation(ledger.disputeOrder, { orderId: 'oq6' })
    await t.mutation(ledger.revokeOrderGrants, { userId: 'w22', orderId: 'oq6' })
    expect(await t.mutation(ledger.refundOrder, { orderId: 'oq6', refundId: 'rq6', amount: 500 })).toMatchObject({ counted: true, order: { status: 'disputed' } })
    const disputed = await balance('w22')
    expect(await t.mutation(ledger.failRefund, { orderId: 'oq6', refundId: 'rq6', amount: 500 })).toMatchObject({ restored: 0, order: { status: 'disputed' } })
    expect(await balance('w22')).toBe(disputed)
    // A dispute held beside a refund that failed before the order: the order lands disputed, the refund not counted.
    await t.mutation(ledger.holdReversal, { orderId: 'oq3', kind: 'dispute' })
    await t.mutation(ledger.failRefund, { orderId: 'oq3', refundId: 'rq3', amount: 500 })
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'oq3', amount: 500 })
    expect(await t.query(ledger.getOrder, { orderId: 'oq3' })).toMatchObject({ status: 'disputed', refundedAmount: 0 })
  })

  test('keeps closed a plan grant that lapsed while its refund was out, to a later plan grant or its subscription\'s end, and opens a pack\'s again', async () => {
    const order = { provider: 'stripe', entityId: 'w21', amount: 1200, currency: 'usd' }
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'op1' })
    await t.mutation(ledger.grantCredits, { userId: 'w21', meterId: 'credits', amount: 400, externalId: 'op1:m1', source: 'plan', rollover: false, orderId: 'op1' })
    await t.mutation(ledger.refundOrder, { orderId: 'op1', refundId: 'rp1', amount: 1200 })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w21', orderId: 'op1' })).toBe(400)
    // The next period's grant lands before the refund fails: the first period's 400 would have lapsed by now.
    await t.mutation(ledger.grantCredits, { userId: 'w21', meterId: 'credits', amount: 400, externalId: 'op2:m1', source: 'plan', rollover: false })
    expect((await t.mutation(ledger.failRefund, { orderId: 'op1', refundId: 'rp1', amount: 1200 }))?.restored).toBe(0)
    expect(await balance('w21')).toBe(400)
    // A later plan grant that rolls over lapses it just the same.
    await t.mutation(ledger.recordOrder, { ...order, entityId: 'w23', orderId: 'or1' })
    await t.mutation(ledger.grantCredits, { userId: 'w23', meterId: 'credits', amount: 400, externalId: 'or1:m1', source: 'plan', rollover: false, orderId: 'or1' })
    await t.mutation(ledger.refundOrder, { orderId: 'or1', refundId: 'rr1' })
    await t.mutation(ledger.revokeOrderGrants, { userId: 'w23', orderId: 'or1' })
    await t.mutation(ledger.grantCredits, { userId: 'w23', meterId: 'credits', amount: 4800, externalId: 'or2:year', source: 'plan', rollover: true })
    expect((await t.mutation(ledger.failRefund, { orderId: 'or1', refundId: 'rr1' }))?.restored).toBe(0)
    expect(await balance('w23')).toBe(4800)
    // So does its subscription's end, or its going past due, while the refund is out.
    await t.mutation(ledger.recordOrder, { ...order, entityId: 'w24', orderId: 'os1', subscriptionId: 'sub_s' })
    await t.mutation(ledger.grantCredits, { userId: 'w24', meterId: 'credits', amount: 400, externalId: 'os1:m1', source: 'plan', rollover: false, orderId: 'os1' })
    await t.mutation(ledger.refundOrder, { orderId: 'os1', refundId: 'rs1' })
    await t.mutation(ledger.revokeOrderGrants, { userId: 'w24', orderId: 'os1' })
    expect(await t.mutation(ledger.lapseSubscriptionGrants, { userId: 'w24', subscriptionId: 'sub_s' })).toBe(0)
    expect((await t.mutation(ledger.failRefund, { orderId: 'os1', refundId: 'rs1' }))?.restored).toBe(0)
    expect(await balance('w24')).toBe(0)
    // A pack keeps until spent: its credits come back.
    await t.mutation(ledger.recordOrder, { ...order, orderId: 'op3', amount: 500 })
    await t.mutation(ledger.grantCredits, { userId: 'w21', meterId: 'credits', amount: 100, externalId: 'op3:pack', source: 'pack', rollover: true, orderId: 'op3' })
    await t.mutation(ledger.refundOrder, { orderId: 'op3', refundId: 'rp3', amount: 500 })
    await t.mutation(ledger.revokeOrderGrants, { userId: 'w21', orderId: 'op3' })
    expect((await t.mutation(ledger.failRefund, { orderId: 'op3', refundId: 'rp3', amount: 500 }))?.restored).toBe(100)
    expect(await balance('w21')).toBe(500)
  })

  test('grants a yearly plan\'s month to the order paying for its period, read as it lands, and none once that order is taken back', async () => {
    const month = (externalId: string, since: number) =>
      t.mutation(ledger.grantCredits, { userId: 'w10', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: true, paidBy: { subscriptionId: 'sub_y', since } })
    // Before its order: granted, tied to none.
    expect((await month('y:m1', 0)).granted).toBe(true)
    await t.mutation(ledger.recordOrder, { orderId: 'oy', provider: 'dodo', entityId: 'w10', subscriptionId: 'sub_y', amount: 12000, currency: 'usd' })
    expect((await month('y:m2', 0)).granted).toBe(true)
    // An order recorded before the period began pays for none of it.
    await month('y:m3', Date.now() + 60_000)
    await t.mutation(ledger.disputeOrder, { orderId: 'oy' })
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w10', orderId: 'oy' })).toBe(100)
    expect(await month('y:m4', 0)).toMatchObject({ granted: false })
  })

  test('ends a yearly plan\'s month granted for its subscription before any order of it landed, and no other subscription\'s', async () => {
    const month = (externalId: string, subscriptionId: string, amount: number) =>
      t.mutation(ledger.grantCredits, { userId: 'w13', meterId: 'credits', amount, externalId, source: 'plan', rollover: false, paidBy: { subscriptionId, since: 0 }, keep: ['t:m1', 'z:m1'] })
    await month('t:m1', 'sub_t', 400)
    await month('z:m1', 'sub_z', 100)
    await spend('w13', 100, 'w13-s1')
    expect(await t.mutation(ledger.lapseSubscriptionGrants, { userId: 'w13', subscriptionId: 'sub_t' })).toBe(300)
    expect(await balance('w13')).toBe(100)
  })

  test('takes back every grant an order paid for, and ties to it only the grants no order paid for yet', async () => {
    await t.mutation(ledger.grantCredits, { userId: 'w8', meterId: 'credits', amount: 100, externalId: 'year:m1', source: 'plan', rollover: true, orderId: 'o5' })
    await grant('w8', 'year:m2', 100, 'plan', true)
    await grant('w9', 'year:m2-other', 100, 'plan', true)
    await t.mutation(ledger.linkGrants, { userId: 'w8', orderId: 'o6', externalIds: ['year:m1', 'year:m2', 'year:m2-other', 'missing'] })
    // m1 stays the first order's; m2 is the second's; another entity's grant is left alone.
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w8', orderId: 'o5' })).toBe(100)
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w8', orderId: 'o6' })).toBe(100)
    expect(await t.mutation(ledger.revokeOrderGrants, { userId: 'w8', orderId: 'o6' })).toBe(0)
    // A grant is taken back only for the entity it was made to.
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w8', externalId: 'year:m2-other' })).toBe(0)
    expect(await balance('w8')).toBe(0)
    expect(await balance('w9')).toBe(100)
  })

  test('ends only the plan grants its subscription\'s orders paid for, of the entity they were paid by', async () => {
    const order = (orderId: string, entityId: string) => t.mutation(ledger.recordOrder, { orderId, provider: 'dodo', entityId, subscriptionId: 'sub_e', amount: 1200, currency: 'usd' })
    const paid = (externalId: string, orderId: string, rollover = false) => t.mutation(ledger.grantCredits, { userId: 'w11', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover, orderId, keep: ['sub_e:m1', 'other:m1', 'none:m1'] })
    // No order of the subscription: nothing to end.
    expect(await t.mutation(ledger.lapseSubscriptionGrants, { userId: 'w11', subscriptionId: 'sub_e' })).toBe(0)
    await order('o11', 'w11')
    // An order of the same subscription id that another entity paid.
    await order('o12', 'w12')
    await paid('sub_e:m1', 'o11')
    await paid('sub_e:roll', 'o11', true)
    await paid('other:m1', 'o12')
    // A month no order paid for, as the free plan's.
    await t.mutation(ledger.grantCredits, { userId: 'w11', meterId: 'credits', amount: 30, externalId: 'none:m1', source: 'plan', rollover: false, keep: ['sub_e:m1', 'other:m1'] })
    // A meter with nothing of the subscription's on it.
    await t.mutation(ledger.grantCredits, { userId: 'w11', meterId: 'tokens', amount: 50, externalId: 'tokens:pack', source: 'pack', rollover: true })
    await spend('w11', 20, 'w11-s1')
    expect(await balance('w11')).toBe(310)
    // What is left of its own month ends; the rollover month, the other entity's order's and the unpaid month stay.
    expect(await t.mutation(ledger.lapseSubscriptionGrants, { userId: 'w11', subscriptionId: 'sub_e' })).toBe(80)
    expect(await balance('w11')).toBe(230)
    expect((await t.query(components.backend.billing.getByUser, { userId: 'w11' }))?.meters.find(meter => meter.meterId === 'tokens')?.balance).toBe(50)
    // Ended once: a redelivery ends nothing more.
    expect(await t.mutation(ledger.lapseSubscriptionGrants, { userId: 'w11', subscriptionId: 'sub_e' })).toBe(0)
    // The other entity's order, for an entity with no credits at all.
    expect(await t.mutation(ledger.lapseSubscriptionGrants, { userId: 'w12', subscriptionId: 'sub_e' })).toBe(0)
  })
})
