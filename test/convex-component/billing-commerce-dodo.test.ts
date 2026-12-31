import { Webhook } from 'standardwebhooks'
import { vi } from 'vitest'
import type { BillingEvent } from '../../src/convex/billing/types/setup'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { signingSecret } from '../helpers/secrets'
import { commerceSuite, PACK_PRICES, json, soldTo, stubApi, type FakeEvent } from './commerce-suite'

// Billing on Dodo Payments end to end: the shared adapter flows
// (commerce-suite.ts) against a fake of Dodo's API, its webhooks signed to
// Standard Webhooks as Dodo signs them. The objects are shaped as the test
// host answers them (test/fixtures/billing/dodo): the pipeline reads each
// one an event names back from the API before it applies it.

const fixture = vi.hoisted(() => ({
  billing: undefined as Billing | undefined,
  heard: [] as BillingEvent[],
  ids: { 'pro': 'pdt_pro_month', 'pro:year': 'pdt_pro_year', 'basic:year': 'pdt_basic_year', 'credits100': 'pdt_pack_100', 'export4k': 'pdt_export_4k', 'lifetime': 'pdt_lifetime' },
  // A month of Pro as a gift: its one-time purchase product, as `billing sync` writes it.
  passes: { pro: { months: { 1: 'pdt_pro_gift_1' } } },
}))

// A paid order's steps, each made to throw once on the suite's word (commerce-suite.ts `tripwires`).
vi.mock('../../src/convex/billing/lifecycle', async (original) => {
  const source = await original<typeof import('../../src/convex/billing/lifecycle')>()
  const { step, tripwires } = await import('./commerce-suite')
  return { ...source, createLifecycle: (...args: Parameters<typeof source.createLifecycle>) => {
    const made = source.createLifecycle(...args)
    const softOptIn: typeof made.softOptIn = async (ctx, order) => {
      tripwires.optIns.push(order)
      await made.softOptIn(ctx, order)
    }
    return { ...made, confirmConsent: step('consent', made.confirmConsent), softOptIn }
  } }
})
vi.mock('../../src/convex/billing/referral-orders', async (original) => {
  const source = await original<typeof import('../../src/convex/billing/referral-orders')>()
  const { step } = await import('./commerce-suite')
  return { ...source, createReferralOrders: (...args: Parameters<typeof source.createReferralOrders>) => {
    const made = source.createReferralOrders(...args)
    return async (...call: Parameters<typeof made>) => call[1] === 'order.paid' ? step('referral', made)(...call) : made(...call)
  } }
})
vi.mock('../../src/convex/billing/gifts', async (original) => {
  const source = await original<typeof import('../../src/convex/billing/gifts')>()
  const { step } = await import('./commerce-suite')
  return { ...source, createGifts: (...args: Parameters<typeof source.createGifts>) => {
    const made = source.createGifts(...args)
    return { ...made, ledgerOrderPaid: step('gift', made.ledgerOrderPaid) }
  } }
})

vi.mock('#hub/built-billing', async () => {
  const source = await import('#hub/billing')
  // The sources schedule the package's functions by name, and defineBackend names the build's: every one is `backend:<name>`.
  const { nameFunctionsUnderBackend } = await import('../../src/convex/core/function-names')
  nameFunctionsUnderBackend()
  const { CATALOG, promotions, recordEmails, trip } = await import('./commerce-suite')
  const setupBilling: typeof source.setupBilling = (components, config) => {
    // The app's `billing:event` hook, as `defineBackend({ hooks })` hands it to billing.
    const hooks = { 'billing:event': (_ctx: unknown, event: BillingEvent) => {
      fixture.heard.push(event)
      trip('hook')
    } }
    fixture.billing = source.setupBilling(components, { ...config, email: recordEmails(config.email), lifecycle: { ...config.lifecycle, withdrawal: { notify: 'billing@acme.com' }, cancelPage: { notify: 'billing@acme.com' }, abandonedCheckout: true }, catalog: CATALOG, products: { sandbox: { dodo: { products: fixture.ids, discounts: promotions(fixture.ids.pro), meters: {}, passes: fixture.passes } } }, hooks })
    return fixture.billing
  }
  return { ...source, setupBilling }
})

const SECRET = signingSecret()
vi.stubEnv('BILLING_PROVIDER', 'dodo')
vi.stubEnv('BILLING_ACCESS_TOKEN', 'dodo_test_commerce_suite')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'commerce-suite-secret-0123456789abcdefghijkl')

const DAY = 24 * 3600 * 1000
const iso = (at: number) => new Date(at).toISOString()

/** When each payment was made: a payment's time never moves, however often it is delivered. */
const PAID = new Map<string, string>()
const paidAt = (paymentId: string) => PAID.get(paymentId) ?? PAID.set(paymentId, iso(Date.now())).get(paymentId)!

/** A succeeded payment, as `GET /payments/{id}` and `payment.succeeded` carry it. */
const payment = (paymentId: string, productId: string, amount: number, fields: Record<string, unknown>) => ({
  payment_id: paymentId,
  invoice_id: `inv_${paymentId}`,
  status: 'succeeded',
  customer: { customer_id: 'cus_dodo_1', email: 'delivered+dodo@resend.dev' },
  product_cart: [{ product_id: productId, quantity: 1 }],
  total_amount: amount,
  tax: 0,
  currency: 'USD',
  created_at: paidAt(paymentId),
  // A payment made at a checkout names its session, as Dodo's payloads do; others none.
  checkout_session_id: null,
  subscription_id: null,
  charge_type: null,
  service_periods: [],
  metadata: {},
  ...fields,
})

/** What a payment's line items say it charged for: Dodo's payloads of a subscription's charge carry no cart. */
const LINES = new Map<string, string>()

commerceSuite({
  name: 'dodo',
  ids: fixture.ids,
  fake: () => {
    PAID.clear()
    LINES.clear()
    return stubApi('test.dodopayments.com', '/', (call, state) => {
      if (call.path === 'checkouts') {
        const id = `cks_${state.calls.filter(each => each.path === 'checkouts').length}`
        return json({ session_id: id, checkout_url: `https://test.checkout.dodopayments.com/session/${id}` })
      }
      // The session as a return reads it: paid once a test holds `objects.checkout`.
      if (/^checkouts\/cks_\d+$/.test(call.path)) return json(state.objects.checkout ?? { session_id: 'cks_1', payment_status: null, payment_id: null })
      if (/^customers\/[^/]+$/.test(call.path)) return state.objects.otherAccount ? undefined : json({ customer_id: call.path.split('/')[1], email: state.address })
      if (/^customers\/[^/]+\/customer-portal\/session$/.test(call.path)) return json({ link: 'https://test.customer.dodopayments.com/portal/1' })
      // A test holds `objects.refundAnswer`: `{ code }` for a refusal Dodo answers with, `{ status: 'failed' }` for a refund that fails at once, `{ lost: 'made' | 'never' }` for a 503, the refund made or not.
      if (call.path === 'refunds') {
        const answer = state.objects.refundAnswer as { code?: string, status?: string, lost?: 'made' | 'never' } | undefined
        if (answer?.code) return new Response(JSON.stringify({ code: answer.code, message: 'refused' }), { status: 400, headers: { 'content-type': 'application/json' } })
        if (answer?.lost === 'never') return new Response('{}', { status: 503 })
        const payment = state.objects[String(call.body.payment_id)]
        const refund = { refund_id: `rfd_${state.calls.filter(each => each.path === 'refunds').length}`, payment_id: call.body.payment_id, amount: Number(payment?.total_amount ?? 1200), currency: 'USD', status: answer?.status ?? 'pending', created_at: iso(Date.now()) }
        if (!answer?.lost) return json(refund)
        payment!.refunds = [refund]
        return new Response('{}', { status: 503 })
      }
      if (call.path === 'discounts/disc_launch') return json({ discount_id: 'disc_launch', code: 'LAUNCH' })
      const [, kind, objectId, lines] = /^(payments|refunds|disputes)\/([^/]+)(\/line-items)?$/.exec(call.path) ?? []
      if (kind && call.method === 'GET') {
        const held = state.objects[objectId!]
        const idKey = { payments: 'payment_id', refunds: 'refund_id', disputes: 'dispute_id' }[kind]!
        if (!held || !(idKey in held)) return undefined
        return lines ? json({ currency: 'USD', items: [{ items_id: LINES.get(objectId!) ?? (held.product_cart as Array<{ product_id: string }> | null | undefined)?.[0]?.product_id ?? null, amount: held.total_amount }] }) : json(held)
      }
      // `billing resync`'s reads: the customer found by its address and the entity in its metadata (none with `objects.linkedOnly`), then its subscriptions.
      const holding = Object.values(state.subscriptions)
      if (call.path === 'customers' && call.method === 'GET') {
        return json({ items: holding.map(subscription => ({ ...subscription.customer as object, email: call.query.get('email'), metadata: state.objects.linkedOnly ? {} : subscription.metadata })) })
      }
      // Its paid orders, where a test reads them back (`objects.linkedOnly`); none in the others, which deliver them.
      // With `objects.declined`, the declined charge of the plan change just asked for.
      if (call.path === 'payments' && call.method === 'GET' && call.query.get('subscription_id')) {
        return json({ items: state.objects.declined ? [{ payment_id: 'order_declined', subscription_id: call.query.get('subscription_id'), charge_type: 'plan_change', status: 'failed', error_code: 'CARD_DECLINED', created_at: iso(Date.now()) }] : [] })
      }
      if (call.path === 'payments' && call.method === 'GET') return json({ items: state.objects.linkedOnly ? Object.values(state.objects).filter(object => 'payment_id' in object && 'product_cart' in object) : [] })
      if (call.path === 'subscriptions' && call.method === 'GET') {
        return json({ items: holding.filter(subscription => (subscription.customer as { customer_id: string }).customer_id === call.query.get('customer_id')) })
      }
      // The invoice's PDF; a test holds another body under `objects.invoice` to see it refused.
      if (call.path.startsWith('invoices/payments/')) {
        const invoice = state.objects.invoice as { body?: string, type?: string } | undefined
        return new Response(invoice?.body ?? '%PDF-1.7 a test invoice', { status: 200, headers: { 'content-type': invoice?.type ?? 'application/pdf' } })
      }
      const [, id, action] = /^subscriptions\/([^/]+)(?:\/(.+))?$/.exec(call.path) ?? []
      const held = id ? state.subscriptions[id] : undefined
      if (!held) return undefined
      if (call.method === 'PATCH') Object.assign(held, call.body)
      // A pause at the next billing date, taken as if the date were here: paused, until `resumes_at`.
      if (call.body.pause_at_next_billing_date === true) Object.assign(held, { status: 'paused', pause_at_next_billing_date: false })
      // A change for the next billing date waits for it, as `scheduled_change`; one made now replaces it.
      if (action === 'change-plan' && call.body.effective_at === 'next_billing_date') held.scheduled_change = { product_id: call.body.product_id, effective_at: held.next_billing_date }
      // One made now is charged first: Dodo answers that it was taken, whether the charge goes through or not.
      else if (action === 'change-plan' && !state.objects.declined) Object.assign(held, { product_id: call.body.product_id, scheduled_change: null })
      if (action === 'change-plan') return json({ payment_id: null, payment_link: null, client_secret: null, expires_on: null })
      if (action === 'change-plan/scheduled' && call.method === 'DELETE') held.scheduled_change = null
      return json(held)
    })
  },
  hold: ({ type, object }, api) => {
    if (type.startsWith('subscription.')) api.subscriptions[String(object.subscription_id)] = object
    if (type.startsWith('payment.')) api.objects[String(object.payment_id)] = object
    if (type.startsWith('refund.')) {
      api.objects[String(object.refund_id)] = object
      // The payment it is of, there whether its own event came or not.
      api.objects[String(object.payment_id)] ??= payment(String(object.payment_id), fixture.ids.credits100, 500, {})
    }
    if (type.startsWith('dispute.')) api.objects[String(object.dispute_id)] = object
  },
  delivery: async ({ type, object }: FakeEvent, id: string) => {
    const at = new Date()
    const body = JSON.stringify({ business_id: 'bus_1', type, timestamp: at.toISOString(), data: object })
    return { body, headers: { 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': new Webhook(SECRET).sign(id, at, body) } }
  },
  events: {
    subscription: (entityId, fields = {}) => ({
      subscription_id: 'sub_dodo_1',
      customer: { customer_id: 'cus_dodo_1', email: 'delivered+dodo@resend.dev' },
      product_id: fixture.ids.pro,
      status: 'active',
      created_at: iso(Date.now() - 60_000),
      previous_billing_date: iso(Date.now() - 60_000),
      next_billing_date: iso(Date.now() + 30 * DAY),
      recurring_pre_tax_amount: 1200,
      currency: 'USD',
      trial_period_days: 0,
      cancel_at_next_billing_date: false,
      scheduled_change: null,
      metadata: soldTo(entityId),
      ...fields,
    }),
    yearly(entityId, plan = 'pro') {
      return this.subscription(entityId, { product_id: fixture.ids[`${plan}:year`], recurring_pre_tax_amount: plan === 'pro' ? 12000 : 6000, next_billing_date: iso(Date.now() + 365 * DAY) })
    },
    // A period ending later than the one held is the next: it starts where the last one ended.
    renewed: (subscription, periodEnd) => ({ ...subscription, ...(periodEnd > Date.parse(String(subscription.next_billing_date)) ? { previous_billing_date: subscription.next_billing_date } : {}), next_billing_date: iso(periodEnd) }),
    created: subscription => ({ type: 'subscription.active', object: subscription }),
    updated: subscription => ({ type: 'subscription.updated', object: subscription }),
    ended: subscription => ({ type: 'subscription.cancelled', object: { ...subscription, status: 'cancelled', cancelled_at: iso(Date.now()) } }),
    // A subscription's charge names the subscription, not the entity: the linked customer finds it.
    // Nor its product: Dodo's subscription charges carry no cart.
    charge: (subscription, orderId) => {
      LINES.set(orderId, String(subscription.product_id))
      const period = { subscription_id: subscription.subscription_id, starts_at: subscription.previous_billing_date, ends_at: subscription.next_billing_date }
      return { type: 'payment.succeeded', object: payment(orderId, String(subscription.product_id), 1200, { subscription_id: subscription.subscription_id, product_cart: null, charge_type: 'renewal', service_periods: [period], metadata: subscription.metadata }) }
    },
    pack: (entityId, orderId, metadata = {}, pack = 'credits100') => ({ type: 'payment.succeeded', object: payment(orderId, fixture.ids[pack], PACK_PRICES[pack], { metadata: metadata.entity_id ? metadata : { ...metadata, ...soldTo(entityId) } }) }),
    refund: (orderId, refundId) => ({ type: 'refund.succeeded', object: { refund_id: refundId, payment_id: orderId, amount: 500, currency: 'USD', status: 'succeeded', is_partial: false, created_at: iso(Date.now()) } }),
    dispute: orderId => ({ type: 'dispute.opened', object: { dispute_id: `dsp_${orderId}`, payment_id: orderId, amount: '500', currency: 'USD', dispute_status: 'dispute_opened', created_at: iso(Date.now()) } }),
    disputeClosed(orderId, outcome) {
      return { type: `dispute.${outcome}`, object: { ...this.dispute(orderId).object, dispute_status: `dispute_${outcome}` } }
    },
  },
  // The charge names its checkout session: that completes the checkout.
  checkoutPaid(subscription, orderId) {
    const charge = this.events.charge(subscription, orderId)
    return [{ ...charge, object: { ...charge.object, checkout_session_id: 'cks_1', charge_type: 'new' } }]
  },
  paidCheckout: (api, orderId) => {
    api.objects.checkout = { session_id: 'cks_1', payment_status: 'succeeded', payment_id: orderId }
  },
  checkoutOf: call => ({ productId: (call.body.product_cart as Array<{ product_id: string }>)[0]?.product_id, entityId: (call.body.metadata as Record<string, string>).entity_id }),
  portalUrl: 'https://test.customer.dodopayments.com/portal/1',
  lifecycle: {
    cancel: call => call.method === 'PATCH' && call.body.cancel_at_next_billing_date === true,
    uncancel: call => call.method === 'PATCH' && call.body.cancel_at_next_billing_date === false,
    pause: call => call.method === 'PATCH' && call.body.pause_at_next_billing_date === true,
    cancelNow: call => call.method === 'PATCH' && call.body.status === 'cancelled',
  },
  invoices: true,
  refunds: { payment_id: 'order_plan_1' },
  passGift: {
    productId: fixture.passes.pro.months[1],
    paid: (entityId, orderId, giftId) => ({ type: 'payment.succeeded', object: payment(orderId, fixture.passes.pro.months[1], 1200, { metadata: { giftId, ...soldTo(entityId) } }) }),
  },
}, fixture)
