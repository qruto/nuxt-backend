import { vi } from 'vitest'
import { hmacSha256Hex } from '../../src/convex/billing/providers/http'
import type { BillingEvent } from '../../src/convex/billing/types/setup'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { fakeCredential } from '../helpers/secrets'
import { commerceSuite, PACK_PRICES, json, soldTo, stubApi, type FakeEvent } from './commerce-suite'

// Billing on Creem end to end: the shared adapter flows (commerce-suite.ts)
// against a fake of Creem's API, its webhooks signed with the
// `creem-signature` HMAC of the body. Creem refunds a whole transaction
// through its API, and has no invoice API. The objects are shaped as the
// agent test store answers them (test/fixtures/billing/creem): a
// subscription's state is versioned by its own `updated_at`, which each
// change moves on.

const fixture = vi.hoisted(() => ({
  billing: undefined as Billing | undefined,
  ids: { 'pro': 'prod_pro_month', 'pro:year': 'prod_pro_year', 'basic:year': 'prod_basic_year', 'credits100': 'prod_pack_100', 'export4k': 'prod_export_4k', 'lifetime': 'prod_lifetime' },
}))

vi.mock('#hub/built-billing', async () => {
  const source = await import('#hub/billing')
  // The sources schedule the package's functions by name, and defineBackend names the build's: every one is `backend:<name>`.
  const { nameFunctionsUnderBackend } = await import('../../src/convex/core/function-names')
  nameFunctionsUnderBackend()
  const { CATALOG, heardChanges, promotions, recordEmails } = await import('./commerce-suite')
  const setupBilling: typeof source.setupBilling = (components, config) => {
    fixture.billing = source.setupBilling(components, { ...config, email: recordEmails(config.email), lifecycle: { ...config.lifecycle, withdrawal: { notify: 'billing@acme.com' }, cancelPage: { notify: 'billing@acme.com' }, abandonedCheckout: true }, catalog: CATALOG, products: { sandbox: { creem: { products: fixture.ids, discounts: promotions(fixture.ids.pro), meters: {} } } }, hooks: { 'billing:event': (_ctx: unknown, event: BillingEvent) => void (event.change && heardChanges.push(event.change)) } })
    return fixture.billing
  }
  return { ...source, setupBilling }
})

const SECRET = fakeCredential('whsec_')
vi.stubEnv('BILLING_PROVIDER', 'creem')
vi.stubEnv('BILLING_ACCESS_TOKEN', 'creem_test_commerce_suite')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'commerce-suite-secret-0123456789abcdefghijkl')

const DAY = 24 * 3600 * 1000
const iso = (at: number) => new Date(at).toISOString()

/** A subscription's `updated_at` for its next change: later than the last, however the clock stands. */
let lastChange = 0
const changedAt = () => iso(lastChange = Math.max(Date.now(), lastChange + 1))

/** When each transaction was made: its time never moves, however often it is delivered. */
const PAID = new Map<string, number>()
const paidAt = (orderId: string) => PAID.get(orderId) ?? PAID.set(orderId, Date.now()).get(orderId)!

/** The subscription as Creem holds it after a change. */
const changed = (subscription: Record<string, unknown>, fields: Record<string, unknown> = {}) => ({ ...subscription, ...fields, updated_at: changedAt() })

/** The status each lifecycle call leaves a Creem subscription in. */
const AFTER: Record<string, (body: Record<string, unknown>) => string> = {
  cancel: body => (body.mode === 'immediate' ? 'canceled' : 'scheduled_cancel'),
  resume: () => 'active',
  pause: () => 'paused',
}

commerceSuite({
  name: 'creem',
  ids: fixture.ids,
  fake: () => {
    PAID.clear()
    return stubApi('test-api.creem.io', '/v1/', (call, state) => {
      // A return reads the checkout: completed once a test holds `objects.checkout`.
      if (call.path === 'checkouts' && call.method === 'GET') return json(state.objects.checkout ?? { id: 'ch_1', status: 'pending' })
      if (call.path === 'checkouts') {
        const id = `ch_${state.calls.filter(each => each.path === 'checkouts' && each.method === 'POST').length}`
        return json({ id, checkout_url: `https://creem.io/test/checkout/${id}` })
      }
      // A plan's product as `billing sync` leaves it: no trial of its own, which the checkout carries.
      if (call.path === 'products') return json({ id: call.query.get('product_id'), object: 'product', name: 'Pro', price: 1200, currency: 'USD', billing_type: 'recurring', billing_period: 'every-month', status: 'active', trial_period_days: null })
      if (call.path === 'discounts') return json({ id: call.query.get('discount_id'), object: 'discount', status: 'active', code: 'LAUNCH' })
      if (call.path === 'customers/billing') return json({ customer_portal_link: 'https://creem.io/test/portal/cust_1' })
      // A test holds `objects.refundAnswer`: `{ code }` for a refusal, `{ status: 'failed' }` for a refund that fails at once, `{ lost }` for a 503.
      if (call.path === 'refunds') {
        const answer = state.objects.refundAnswer as { code?: string, status?: string, lost?: string } | undefined
        if (answer?.code) return new Response(JSON.stringify({ status: 400, error: 'Bad Request', message: ['Insufficient balance. Please wait for incoming payments before requesting this refund.'] }), { status: 400, headers: { 'content-type': 'application/json' } })
        if (answer?.lost) return new Response('{}', { status: 503 })
        return json({ id: 'ref_1', object: 'refund', status: answer?.status ?? 'pending', refund_amount: 1440, refund_currency: 'USD', transaction: { id: call.body.transaction_id }, created_at: Date.now() })
      }
      if (call.path === 'subscriptions') return state.subscriptions[call.query.get('subscription_id') ?? ''] ? json(state.subscriptions[call.query.get('subscription_id')!]) : undefined
      // `billing resync`'s reads: the customer found by its address, then its subscriptions. One paid from another address than the account's is not found (`objects.linkedOnly`).
      const customer = Object.values(state.subscriptions).map(subscription => subscription.customer as { id: string }).find(Boolean)
      if (call.path === 'customers' && call.query.has('customer_id')) return state.objects.otherAccount ? undefined : json({ id: call.query.get('customer_id'), object: 'customer', email: state.address })
      if (call.path === 'customers') return customer && !state.objects.linkedOnly ? json({ ...customer, email: call.query.get('email') }) : undefined
      if (call.path === 'subscriptions/search') {
        return json({ items: Object.values(state.subscriptions).filter(subscription => (subscription.customer as { id: string }).id === call.query.get('customer_id')), pagination: { next_page: null } })
      }
      // Its paid orders, where a test reads them back (`objects.linkedOnly`, `objects.listed`); none in the others, which deliver them.
      if (call.path === 'transactions/search') return json({ items: state.objects.linkedOnly || state.objects.listed ? Object.values(state.objects).filter(object => object.object === 'transaction') : [], pagination: { next_page: null } })
      if (call.path === 'transactions') return state.objects[call.query.get('transaction_id') ?? ''] ? json(state.objects[call.query.get('transaction_id')!]) : undefined
      const [, id, action] = /^subscriptions\/([^/]+)\/(.+)$/.exec(call.path) ?? []
      const held = id ? state.subscriptions[id] : undefined
      if (!held || !action) return undefined
      // A test holds `objects.upgradeAnswer`: the status an upgrade is refused with, `made` when it went through all the same.
      const refused = action === 'upgrade' ? state.objects.upgradeAnswer as { status: number, code?: string, made?: boolean } | undefined : undefined
      if (refused && !refused.made) return new Response(JSON.stringify({ status: refused.status, error: 'Bad Request', code: refused.code ?? 'subscription_change_payment_declined' }), { status: refused.status, headers: { 'content-type': 'application/json' } })
      if (action === 'upgrade') held.product = { ...held.product as object, id: call.body.product_id }
      else if (AFTER[action]) held.status = AFTER[action](call.body)
      held.updated_at = changedAt()
      return refused ? new Response('{}', { status: refused.status }) : json(held)
    })
  },
  hold: ({ type, object }, api) => {
    if (type.startsWith('subscription.')) api.subscriptions[String(object.id)] = object
    const transaction = (type === 'subscription.paid' ? object.last_transaction : null) as Record<string, unknown> | null
    if (transaction) api.objects[String(transaction.id)] = transaction
    // A one-time checkout's transaction, as `GET /transactions` answers it: no product, no metadata.
    const order = (type === 'checkout.completed' && !object.subscription ? object.order : null) as Record<string, unknown> | null
    if (order) api.objects[String(order.transaction)] = { id: order.transaction, object: 'transaction', amount: order.amount_paid, amount_paid: order.amount_paid, tax_amount: 0, currency: order.currency, type: 'payment', status: 'paid', order: order.id, customer: (object.customer as { id: string }).id, created_at: Date.parse(String(order.updated_at)) }
  },
  delivery: async ({ type, object }: FakeEvent, id: string) => {
    const body = JSON.stringify({ id, eventType: type, created_at: Date.now(), object })
    return { body, headers: { 'creem-signature': await hmacSha256Hex(SECRET, body) } }
  },
  events: {
    subscription: (entityId, fields = {}) => ({
      id: 'sub_creem_1',
      object: 'subscription',
      customer: { id: 'cust_1', email: 'delivered+creem@resend.dev' },
      product: { id: fixture.ids.pro, price: 1200, currency: 'USD', billing_type: 'recurring', billing_period: 'every-month' },
      items: [{ units: 1 }],
      status: 'active',
      current_period_start_date: iso(Date.now() - 60_000),
      current_period_end_date: iso(Date.now() + 30 * DAY),
      created_at: iso(Date.now() - 60_000),
      updated_at: changedAt(),
      metadata: soldTo(entityId),
      ...fields,
    }),
    yearly(entityId, plan = 'pro') {
      return this.subscription(entityId, { product: { id: fixture.ids[`${plan}:year`], price: plan === 'pro' ? 12000 : 6000, currency: 'USD', billing_type: 'recurring', billing_period: 'every-year' }, current_period_end_date: iso(Date.now() + 365 * DAY) })
    },
    // A period ending later than the one held is the next: it starts where the last one ended.
    renewed: (subscription, periodEnd) => changed(subscription, { ...(periodEnd > Date.parse(String(subscription.current_period_end_date)) ? { current_period_start_date: subscription.current_period_end_date } : {}), current_period_end_date: iso(periodEnd) }),
    created: subscription => ({ type: 'subscription.active', object: subscription }),
    updated: subscription => ({ type: 'subscription.update', object: changed(subscription) }),
    ended: subscription => ({ type: 'subscription.canceled', object: changed(subscription, { status: 'canceled', canceled_at: iso(Date.now()) }) }),
    charge: (subscription, orderId) => {
      const transaction = { id: orderId, object: 'transaction', amount: 1200, amount_paid: 1200, tax_amount: 0, currency: 'USD', type: 'invoice', status: 'paid', subscription: subscription.id, customer: (subscription.customer as { id: string }).id, period_start: Date.parse(String(subscription.current_period_start_date)), period_end: Date.parse(String(subscription.current_period_end_date)), created_at: paidAt(orderId) }
      return { type: 'subscription.paid', object: changed(subscription, { last_transaction_id: orderId, last_transaction: transaction }) }
    },
    pack: (entityId, orderId, metadata = {}, pack = 'credits100') => ({
      type: 'checkout.completed',
      object: { id: `ch_${orderId}`, customer: { id: 'cust_1' }, product: { id: fixture.ids[pack] }, order: { id: `ord_${orderId}`, transaction: orderId, status: 'paid', amount_paid: PACK_PRICES[pack], currency: 'USD', updated_at: iso(paidAt(orderId)) }, metadata: metadata.entity_id ? metadata : { ...metadata, ...soldTo(entityId) } },
    }),
    refund: (orderId, refundId) => ({ type: 'refund.created', object: { id: refundId, transaction: { id: orderId }, refund_amount: 500, refund_currency: 'USD', status: 'succeeded', created_at: Date.now() } }),
    dispute: orderId => ({ type: 'dispute.created', object: { id: `disp_${orderId}`, transaction: { id: orderId }, amount: 500, currency: 'USD', created_at: Date.now() } }),
  },
  // The charge, and the checkout's own event: the only word that the checkout was paid.
  checkoutPaid(subscription, orderId) {
    return [
      this.events.charge(subscription, orderId),
      { type: 'checkout.completed', object: { id: 'ch_1', object: 'checkout', customer: subscription.customer, product: subscription.product, subscription: { id: subscription.id }, order: { id: `ord_${orderId}`, transaction: orderId, status: 'paid', amount_paid: 1200, currency: 'USD', updated_at: iso(paidAt(orderId)) }, metadata: subscription.metadata } },
    ]
  },
  // A subscription's checkout names its subscription, a pack's none: as the transaction the order is says.
  paidCheckout: (api, orderId) => {
    const subscription = (api.objects[orderId] as { subscription?: string } | undefined)?.subscription
    api.objects.checkout = { id: 'ch_1', status: 'completed', order: { id: `ord_${orderId}`, transaction: orderId }, subscription: subscription ? { id: subscription } : null }
  },
  checkoutOf: call => ({ productId: call.body.product_id, entityId: (call.body.metadata as Record<string, string>).entity_id }),
  portalUrl: 'https://creem.io/test/portal/cust_1',
  lifecycle: {
    cancel: call => call.path.endsWith('/cancel') && call.body.mode === 'scheduled',
    uncancel: call => call.path.endsWith('/resume'),
    pause: call => call.path.endsWith('/pause'),
    cancelNow: call => call.path.endsWith('/cancel') && call.body.mode === 'immediate',
  },
  invoices: false,
  refunds: { transaction_id: 'order_plan_1' },
}, fixture)
