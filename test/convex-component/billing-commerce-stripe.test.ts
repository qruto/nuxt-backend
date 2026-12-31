import { vi } from 'vitest'
import { hmacSha256Hex } from '../../src/convex/billing/providers/http'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { fakeCredential } from '../helpers/secrets'
import { commerceSuite, PACK_PRICES, json, stubApi, type FakeApi, type FakeEvent } from './commerce-suite'

// Billing on Stripe Managed Payments end to end: the shared adapter flows
// (commerce-suite.ts) against a fake of Stripe's API, forms in and JSON
// out, its webhooks signed with `Stripe-Signature`. No Stripe event is
// applied as it reads: each names the object, which the pipeline reads
// back, so the fake answers every read an event leads to. The objects are
// shaped as the API answers them at `2026-04-22.dahlia`
// (test/fixtures/billing/stripe): times in seconds, a subscription's
// period on its item, an invoice's subscription under `parent`.

const fixture = vi.hoisted(() => ({
  billing: undefined as Billing | undefined,
  ids: { 'pro': 'price_pro_month', 'pro:year': 'price_pro_year', 'basic:year': 'price_basic_year', 'credits100': 'price_pack_100', 'export4k': 'price_export_4k', 'lifetime': 'price_lifetime' },
}))

vi.mock('#hub/built-billing', async () => {
  const source = await import('#hub/billing')
  // The sources schedule the package's functions by name, and defineBackend names the build's: every one is `backend:<name>`.
  const { nameFunctionsUnderBackend } = await import('../../src/convex/core/function-names')
  nameFunctionsUnderBackend()
  const { CATALOG, promotions, recordEmails } = await import('./commerce-suite')
  const setupBilling: typeof source.setupBilling = (components, config) => {
    fixture.billing = source.setupBilling(components, { ...config, email: recordEmails(config.email), lifecycle: { ...config.lifecycle, withdrawal: { notify: 'billing@acme.com' }, cancelPage: { notify: 'billing@acme.com' }, abandonedCheckout: true }, catalog: CATALOG, products: { sandbox: { stripe: { products: fixture.ids, discounts: promotions(fixture.ids.pro), meters: {} } } } })
    return fixture.billing
  }
  return { ...source, setupBilling }
})

const SECRET = fakeCredential('whsec_')
vi.stubEnv('BILLING_PROVIDER', 'stripe')
vi.stubEnv('BILLING_ACCESS_TOKEN', fakeCredential('sk_test_'))
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'commerce-suite-secret-0123456789abcdefghijkl')

type Raw = Record<string, unknown>

const DAY = 24 * 3600 * 1000
const CUSTOMER = 'cus_stripe_1'
/** Unix seconds, as every Stripe time is. */
const seconds = (at: number) => Math.floor(at / 1000)

/** What each price bills, and how often. */
const PRICES: Record<string, { amount: number, interval: 'month' | 'year' | null }> = {
  [fixture.ids.pro]: { amount: 1200, interval: 'month' },
  [fixture.ids['pro:year']]: { amount: 12000, interval: 'year' },
  [fixture.ids['basic:year']]: { amount: 6000, interval: 'year' },
  [fixture.ids.credits100]: { amount: 500, interval: null },
  [fixture.ids.export4k]: { amount: 900, interval: null },
  [fixture.ids.lifetime]: { amount: 24900, interval: null },
}
const priceOf = (id: string) => ({ id, object: 'price', currency: 'usd', unit_amount: PRICES[id]?.amount ?? 0, recurring: PRICES[id]?.interval ? { interval: PRICES[id]!.interval, interval_count: 1 } : null })

/** When each order was paid: its time never moves, however often it is delivered. */
const PAID = new Map<string, number>()
const paidAt = (orderId: string) => PAID.get(orderId) ?? PAID.set(orderId, Date.now()).get(orderId)!
/** Each subscription's first invoice: it creates the subscription, each other one renews it. */
const FIRST = new Map<string, string>()

/** A subscription's only item, and what it says of the period. */
const itemOf = (subscription: Raw): Raw => ((subscription.items as { data: Raw[] }).data[0])!
const withItem = (subscription: Raw, fields: Raw): Raw => ({ ...subscription, items: { object: 'list', data: [{ ...itemOf(subscription), ...fields }] } })

/** The PaymentIntent that paid a subscription's invoice: a refund and a dispute name it. */
const intentOf = (orderId: string) => orderId.startsWith('pi_') ? orderId : `pi_of_${orderId}`

/** A schedule's phases as a form leaves them (strings), read back as Stripe holds them: numbers, each phase starting where the last ended. */
function phasesOf(phases: Raw[]): Raw[] {
  let start: number | undefined
  return phases.map((phase) => {
    const from = phase.start_date === undefined ? start : Number(phase.start_date)
    const end = phase.end_date === undefined ? undefined : Number(phase.end_date)
    start = end
    return { ...phase, start_date: from, end_date: end, items: (phase.items as Raw[]).map(item => ({ ...item, price: item.price, quantity: Number(item.quantity ?? 1) })) }
  })
}

/** The fake's answer to a subscription call: the held object, changed as the call asks. */
function subscriptionCall(call: { method: string, path: string, body: Raw }, state: FakeApi, id: string): Response | undefined {
  const held = state.subscriptions[id]
  if (!held) return undefined
  if (call.method === 'DELETE') Object.assign(held, { status: 'canceled', ended_at: seconds(Date.now()), canceled_at: seconds(Date.now()) })
  if (call.method === 'POST') {
    if (call.body.cancel_at_period_end !== undefined) held.cancel_at_period_end = call.body.cancel_at_period_end === 'true'
    const item = (call.body.items as Raw[] | undefined)?.[0]
    // A test holds `objects.declined`: the change waits for its invoice, the plan as it was.
    if (item?.price && state.objects.declined) return json({ ...held, pending_update: { expires_at: seconds(Date.now() + DAY), subscription_items: [{ id: item.id, price: item.price }] } })
    if (item?.price) Object.assign(held, withItem(held, { price: priceOf(String(item.price)) }))
  }
  return json(held)
}

/** The fake's answer to a schedule call: made from its subscription, given phases, or released. */
function scheduleCall(call: { method: string, path: string, body: Raw }, state: FakeApi): Response | undefined {
  const [, id, action] = /^subscription_schedules(?:\/([^/]+))?(?:\/(.+))?$/.exec(call.path) ?? []
  if (!id) {
    const subscription = state.subscriptions[String(call.body.from_subscription)]
    if (!subscription) return undefined
    const item = itemOf(subscription)
    const schedule = { id: 'sub_sched_1', object: 'subscription_schedule', status: 'active', subscription: subscription.id, current_phase: { start_date: item.current_period_start, end_date: item.current_period_end }, phases: [{ start_date: item.current_period_start, end_date: item.current_period_end, items: [{ price: (item.price as Raw).id, quantity: 1 }] }] }
    subscription.schedule = schedule
    return json(schedule)
  }
  const subscription = Object.values(state.subscriptions).find(held => (held.schedule as Raw | null)?.id === id)
  const schedule = subscription?.schedule as Raw | undefined
  if (!subscription || !schedule) return undefined
  if (action === 'release') {
    subscription.schedule = null
    return json({ ...schedule, status: 'released', released_subscription: subscription.id })
  }
  if (call.body.phases) schedule.phases = phasesOf(call.body.phases as Raw[])
  return json(schedule)
}

/** Stripe's own code for a refusal the suite names in Dodo's words. */
const STRIPE_CODES: Record<string, string> = { INSUFFICIENT_WALLET_FUNDS: 'balance_insufficient' }

/** A list, as every Stripe list answers. */
const list = (data: unknown[]) => json({ object: 'list', data, has_more: false })

/** The invoices the fake holds. */
const invoices = (state: FakeApi) => Object.values(state.objects).filter(object => object.object === 'invoice')

commerceSuite({
  name: 'stripe',
  checkoutPath: 'checkout/sessions',
  ids: fixture.ids,
  fake: () => {
    PAID.clear()
    FIRST.clear()
    return stubApi('api.stripe.com', '/v1/', (call, state) => {
      const query = (key: string) => call.query.get(key)
      if (call.path === 'checkout/sessions' && call.method === 'POST') {
        return json({ id: 'cs_1', object: 'checkout.session', url: 'https://checkout.stripe.com/c/pay/cs_1', expires_at: seconds(Date.now() + DAY) })
      }
      // A one-time order's session, by the PaymentIntent it made; a subscription's, by the subscription.
      if (call.path === 'checkout/sessions') {
        const paid = query('payment_intent') ? state.objects[`session:${query('payment_intent')}`] : state.objects[`session:${query('subscription')}`]
        return list(paid ? [paid] : [])
      }
      // A return reads the session: paid once a test holds `objects.checkout`.
      if (call.path.startsWith('checkout/sessions/')) return json(state.objects.checkout ?? { id: call.path.split('/').at(-1), object: 'checkout.session', status: 'open', payment_status: 'unpaid', amount_total: null })
      if (call.path === 'billing_portal/sessions') return json({ id: 'bps_1', url: 'https://billing.stripe.com/p/session/test_1' })
      // The customer of a subscription that carries no entity is never found by the search (`objects.linkedOnly`).
      if (call.path === 'subscriptions/search') return list(state.objects.linkedOnly ? [] : Object.values(state.subscriptions).filter(subscription => query('query') === `metadata['entity_id']:'${(subscription.metadata as Raw | undefined)?.entity_id as string}'`))
      if (call.path === 'payment_intents/search') return list([])
      if (call.path === 'customers' && call.method === 'POST') {
        state.objects.customer = { id: CUSTOMER }
        return json({ id: CUSTOMER, object: 'customer' })
      }
      if (call.path === `customers/${CUSTOMER}` && call.method === 'DELETE') return json({ id: CUSTOMER, object: 'customer', deleted: true })
      if (call.path === `customers/${CUSTOMER}`) return state.objects.otherAccount ? undefined : json({ id: CUSTOMER, object: 'customer' })
      // Stripe refuses to list for a customer it does not know.
      if (call.path === 'subscriptions' && state.objects.otherAccount) return new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: 'resource_missing', param: 'customer' } }), { status: 400, headers: { 'content-type': 'application/json' } })
      if (call.path === 'subscriptions') return list(Object.values(state.subscriptions).filter(subscription => subscription.customer === query('customer')))
      const subscription = /^subscriptions\/([^/]+)$/.exec(call.path)?.[1]
      if (subscription) return subscriptionCall(call, state, subscription)
      if (call.path.startsWith('subscription_schedules')) return scheduleCall(call, state)
      if (call.path.startsWith('prices/')) return json(priceOf(call.path.slice('prices/'.length)))
      if (call.path === 'coupons/disc_launch') return json({ id: 'disc_launch', object: 'coupon', metadata: {} })
      if (call.path === 'promotion_codes') return list([{ id: 'promo_1', object: 'promotion_code', code: query('code') }])
      if (call.path === 'invoices') return list(invoices(state).filter(invoice => invoice.customer === query('customer')))
      if (call.path.startsWith('invoices/')) {
        const held = state.objects[call.path.slice('invoices/'.length)]
        return held ? json(held) : undefined
      }
      // What paid an invoice, or the invoice a PaymentIntent paid: a subscription's only, as the fake holds no one-time invoice.
      if (call.path === 'invoice_payments') {
        const invoice = query('invoice') ? state.objects[query('invoice')!] : invoices(state).find(held => intentOf(String(held.id)) === query('payment[payment_intent]'))
        return list(invoice ? [{ object: 'invoice_payment', status: 'paid', invoice, payment: { type: 'payment_intent', payment_intent: intentOf(String(invoice.id)) } }] : [])
      }
      if (call.path === 'refunds' && call.method === 'POST') {
        // A test holds `objects.refundAnswer`: `{ code }` for a refusal Stripe answers with, `{ status: 'failed' }` for a refund that fails at once, `{ lost: 'made' | 'never' }` for a 503, the refund made or not.
        const answer = state.objects.refundAnswer as { code?: string, status?: string, lost?: 'made' | 'never' } | undefined
        if (answer?.code) return new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: STRIPE_CODES[answer.code] ?? answer.code, message: 'refused' } }), { status: 400, headers: { 'content-type': 'application/json' } })
        if (answer?.lost === 'never') return new Response('{}', { status: 503 })
        const refund = { id: `re_${state.calls.filter(each => each.path === 'refunds' && each.method === 'POST').length}`, object: 'refund', payment_intent: call.body.payment_intent, amount: Number(call.body.amount ?? (String(call.body.payment_intent).startsWith('pi_of_') ? 1200 : 500)), currency: 'usd', status: answer?.status ?? 'pending', reason: 'requested_by_customer', created: seconds(Date.now()) }
        state.objects[refund.id] = refund
        if (answer?.lost) return new Response('{}', { status: 503 })
        return json(refund)
      }
      if (call.path === 'refunds') return list(Object.values(state.objects).filter(object => object.object === 'refund' && object.payment_intent === query('payment_intent')))
      const reversal = /^(?:refunds|disputes)\/([^/]+)$/.exec(call.path)?.[1]
      if (reversal) return state.objects[reversal] ? json(state.objects[reversal]) : undefined
      if (call.path.startsWith('payment_intents/')) {
        const id = call.path.slice('payment_intents/'.length)
        return json({ id, object: 'payment_intent', latest_charge: { id: `ch_${id}`, receipt_url: `https://pay.stripe.com/receipts/${id}` } })
      }
      return undefined
    })
  },
  hold: ({ type, object }, api) => {
    if (type.startsWith('customer.subscription.')) api.subscriptions[String(object.id)] = object
    if (type === 'invoice.paid' || type.startsWith('refund.') || type.startsWith('charge.dispute.')) api.objects[String(object.id)] = object
    // A session: a one-time one by its PaymentIntent, a subscription's by its subscription.
    if (type === 'checkout.session.completed') api.objects[`session:${String(object.payment_intent ?? object.subscription)}`] = object
  },
  delivery: async ({ type, object }: FakeEvent, id: string) => {
    const body = JSON.stringify({ id, object: 'event', type, api_version: '2026-04-22.dahlia', created: seconds(Date.now()), data: { object } })
    const at = seconds(Date.now())
    return { body, headers: { 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(SECRET, `${at}.${body}`)}` } }
  },
  events: {
    subscription: (entityId, fields = {}) => ({
      id: 'sub_stripe_1',
      object: 'subscription',
      customer: CUSTOMER,
      status: 'active',
      currency: 'usd',
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      ended_at: null,
      trial_end: null,
      schedule: null,
      items: { object: 'list', data: [{ id: 'si_1', object: 'subscription_item', quantity: 1, price: priceOf(fixture.ids.pro), current_period_start: seconds(Date.now() - 60_000), current_period_end: seconds(Date.now() + 30 * DAY) }] },
      metadata: { entity_id: entityId },
      ...fields,
    }),
    yearly(entityId, plan = 'pro') {
      const subscription = this.subscription(entityId)
      return withItem(subscription, { price: priceOf(fixture.ids[`${plan}:year`]), current_period_end: seconds(Date.now() + 365 * DAY) })
    },
    // A period ending later than the one held is the next: it starts where the last one ended.
    renewed: (subscription, periodEnd) => {
      const item = itemOf(subscription)
      return withItem(subscription, { ...(seconds(periodEnd) > Number(item.current_period_end) ? { current_period_start: item.current_period_end } : {}), current_period_end: seconds(periodEnd) })
    },
    created: subscription => ({ type: 'customer.subscription.created', object: subscription }),
    updated: subscription => ({ type: 'customer.subscription.updated', object: subscription }),
    ended: subscription => ({ type: 'customer.subscription.deleted', object: { ...subscription, status: 'canceled', ended_at: seconds(Date.now()), canceled_at: seconds(Date.now()) } }),
    // The subscription's invoice: its first one creates it, each after renews it.
    charge: (subscription, orderId) => {
      const item = itemOf(subscription)
      const price = item.price as Raw
      const first = (FIRST.get(String(subscription.id)) ?? FIRST.set(String(subscription.id), orderId).get(String(subscription.id))) === orderId
      const invoice = {
        id: orderId,
        object: 'invoice',
        status: 'paid',
        customer: subscription.customer,
        currency: 'usd',
        amount_paid: price.unit_amount,
        total_taxes: [],
        billing_reason: first ? 'subscription_create' : 'subscription_cycle',
        parent: { type: 'subscription_details', subscription_details: { subscription: subscription.id, metadata: subscription.metadata } },
        lines: { object: 'list', data: [{ amount: price.unit_amount, period: { start: item.current_period_start, end: item.current_period_end }, pricing: { price_details: { price: price.id } } }] },
        status_transitions: { paid_at: seconds(paidAt(orderId)) },
        hosted_invoice_url: `https://invoice.stripe.com/i/${orderId}`,
        payments: { object: 'list', data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: intentOf(orderId) } }] },
      }
      return { type: 'invoice.paid', object: invoice }
    },
    // A paid one-time session: its PaymentIntent is the order.
    pack: (entityId, orderId, metadata = {}, pack = 'credits100') => ({
      type: 'checkout.session.completed',
      object: { id: `cs_${orderId}`, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', payment_intent: orderId, customer: CUSTOMER, amount_total: PACK_PRICES[pack], currency: 'usd', created: seconds(paidAt(orderId)), total_details: { amount_tax: 0 }, metadata: { ...metadata, entity_id: entityId, product_id: fixture.ids[pack] }, line_items: { object: 'list', data: [{ price: priceOf(fixture.ids[pack]) }] } },
    }),
    refund: (orderId, refundId) => ({ type: 'refund.created', object: { id: refundId, object: 'refund', payment_intent: intentOf(orderId), amount: 500, currency: 'usd', status: 'succeeded', reason: null, created: seconds(Date.now()) } }),
    dispute: orderId => ({ type: 'charge.dispute.created', object: { id: `dp_${orderId}`, object: 'dispute', payment_intent: intentOf(orderId), amount: 500, currency: 'usd', status: 'needs_response', reason: 'fraudulent', created: seconds(Date.now()) } }),
    disputeClosed(orderId, outcome) {
      return { type: 'charge.dispute.closed', object: { ...this.dispute(orderId).object, status: outcome } }
    },
  },
  // The subscription's session completes (it names the subscription, and no order of its own), then its first invoice is paid.
  checkoutPaid(subscription, orderId) {
    return [
      { type: 'checkout.session.completed', object: { id: 'cs_1', object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid', subscription: subscription.id, invoice: orderId, customer: CUSTOMER, amount_total: 1200, currency: 'usd', created: seconds(Date.now()), metadata: subscription.metadata } },
      this.events.charge(subscription, orderId),
    ]
  },
  // A subscription's session names its subscription and first invoice, a pack's its PaymentIntent: as the order held says.
  paidCheckout: (api, orderId) => {
    const invoice = api.objects[orderId]
    const subscription = (invoice?.parent as { subscription_details?: { subscription?: string } } | undefined)?.subscription_details?.subscription
    api.objects.checkout = subscription
      ? { id: 'cs_1', object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid', subscription, invoice: orderId, amount_total: 1200 }
      : { id: 'cs_1', object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', payment_intent: orderId, amount_total: 500 }
  },
  checkoutOf: call => ({ productId: (call.body.line_items as Array<{ price: string }>)[0]?.price, entityId: (call.body.metadata as Record<string, string>).entity_id }),
  portalUrl: 'https://billing.stripe.com/p/session/test_1',
  lifecycle: {
    cancel: call => call.method === 'POST' && /^subscriptions\/[^/]+$/.test(call.path) && call.body.cancel_at_period_end === 'true',
    uncancel: call => call.method === 'POST' && /^subscriptions\/[^/]+$/.test(call.path) && call.body.cancel_at_period_end === 'false',
    pause: () => false,
    cancelNow: call => call.method === 'DELETE' && /^subscriptions\/[^/]+$/.test(call.path),
  },
  invoices: true,
  refunds: { payment_intent: 'pi_of_order_plan_1' },
}, fixture)
