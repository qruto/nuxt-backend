import { Webhook } from 'standardwebhooks'
import { vi } from 'vitest'
import { POLAR_API_VERSION } from '../../src/convex/billing/providers/polar/version'
import type { BillingEvent } from '../../src/convex/billing/types/setup'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { signingSecret } from '../helpers/secrets'
import { commerceSuite, PACK_PRICES, json, stubApi, type FakeEvent } from './commerce-suite'

// Billing on Polar end to end: the shared adapter flows (commerce-suite.ts)
// against a fake of Polar's API, its webhooks signed to Standard Webhooks
// as Polar signs them. A delivery is `{ type, timestamp, data }`, `data`
// the object as the API answers it; every change moves the object's own
// `modified_at`, which versions it. The entity is the customer's
// `external_id`, which every subscription and order carries.

const fixture = vi.hoisted(() => ({
  billing: undefined as Billing | undefined,
  heard: [] as BillingEvent[],
  ids: { 'pro': '0f3c7e1a-1d2b-4c5d-8e9f-a0b1c2d3e4f5', 'pro:year': '1a4d8f2b-2e3c-4d6e-9f0a-b1c2d3e4f5a6', 'basic:year': '2b5e9a3c-3f4d-4e7f-8a1b-c2d3e4f5a6b7', 'credits100': '3c6fab4d-4a5e-4f8a-9b2c-d3e4f5a6b7c8', 'export4k': '4d7abc5e-5b6f-4a9b-8c3d-e4f5a6b7c8d9', 'lifetime': '5e8bcd6f-6c7a-4bac-9d4e-f5a6b7c8d9ea' },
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
  const { CATALOG, POLAR_METER, promotions, recordEmails, trip } = await import('./commerce-suite')
  const setupBilling: typeof source.setupBilling = (components, config) => {
    // The app's `billing:event` hook, as `defineBackend({ hooks })` hands it to billing.
    const hooks = { 'billing:event': (_ctx: unknown, event: BillingEvent) => {
      fixture.heard.push(event)
      trip('hook')
    } }
    fixture.billing = source.setupBilling(components, { ...config, email: recordEmails(config.email), lifecycle: { ...config.lifecycle, withdrawal: { notify: 'billing@acme.com' }, cancelPage: { notify: 'billing@acme.com' }, abandonedCheckout: true }, catalog: CATALOG, products: { sandbox: { polar: { products: fixture.ids, discounts: promotions(fixture.ids.pro), meters: { credits: { meterId: POLAR_METER, eventName: 'credits', property: 'amount' } } } } }, hooks })
    return fixture.billing
  }
  return { ...source, setupBilling }
})

const SECRET = signingSecret(32)
vi.stubEnv('BILLING_PROVIDER', 'polar')
vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_commerce_suite')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'commerce-suite-secret-0123456789abcdefghijkl')

const DAY = 24 * 3600 * 1000
const iso = (at: number) => new Date(at).toISOString()

/** An object's `modified_at` for its next change: later than the last, however the clock stands. */
let lastChange = 0
const changedAt = () => iso(lastChange = Math.max(Date.now(), lastChange + 1))

/** The object as Polar holds it after a change. */
const changed = (object: Record<string, unknown>, fields: Record<string, unknown> = {}) => ({ ...object, ...fields, modified_at: changedAt() })

/** When each order was made: an order's time never moves, however often it is delivered. */
const PAID = new Map<string, string>()
const paidAt = (orderId: string) => PAID.get(orderId) ?? PAID.set(orderId, iso(Date.now())).get(orderId)!

const CUSTOMER = 'b8c7d6e5-0000-4000-8000-000000000001'

/** The customer an object names, the entity as its external id. */
const customer = (entityId: unknown) => ({ id: CUSTOMER, email: 'delivered+polar@resend.dev', external_id: entityId })

/** A paid order, as `GET /orders/{id}` and `order.paid` carry it. */
const order = (orderId: string, productId: string, amount: number, fields: Record<string, unknown>) => ({
  id: orderId,
  customer_id: CUSTOMER,
  product_id: productId,
  subscription_id: null,
  checkout_id: null,
  billing_reason: 'purchase',
  status: 'paid',
  paid: true,
  total_amount: amount,
  net_amount: amount,
  tax_amount: 0,
  refundable_amount: amount,
  currency: 'usd',
  is_invoice_generated: true,
  items: [],
  metadata: {},
  created_at: paidAt(orderId),
  modified_at: null,
  ...fields,
})

/** What a PATCH of a subscription leaves it as. */
function patched(held: Record<string, unknown>, body: Record<string, unknown>): Record<string, unknown> {
  if (body.revoke === true) return changed(held, { status: 'canceled', ended_at: iso(Date.now()), cancel_at_period_end: false })
  if (body.cancel_at_period_end !== undefined) return changed(held, { cancel_at_period_end: body.cancel_at_period_end, ends_at: body.cancel_at_period_end ? held.current_period_end : null })
  if (body.pause_at_period_end === true) return changed(held, { status: 'paused', resumes_at: body.resumes_at })
  if (body.resume === true) return changed(held, { status: 'active', resumes_at: null })
  if ('pending_update' in body) return changed(held, { pending_update: null })
  // A change for the next period waits for it, as `pending_update`; one invoiced now replaces it.
  if (body.product_id && body.proration_behavior === 'next_period') return changed(held, { pending_update: { product_id: body.product_id, applies_at: held.current_period_end } })
  if (body.product_id) return changed(held, { product_id: body.product_id, pending_update: null })
  if ('discount_id' in body) return changed(held, { discount_id: body.discount_id })
  return held
}

/** A list page, as Polar answers one. */
const page = (items: unknown[]) => json({ items, pagination: { total_count: items.length, max_page: 1 } })

commerceSuite({
  name: 'polar',
  ids: fixture.ids,
  fake: () => {
    PAID.clear()
    // A test on a set clock moves it past now: the next test starts from its own.
    lastChange = 0
    return stubApi('sandbox-api.polar.sh', '/v1/', (call, state) => {
      if (call.path === 'checkouts' && call.method === 'POST') return json({ id: 'chk_1', url: 'https://sandbox.polar.sh/checkout/chk_1', client_secret: 'polar_c_1', expires_at: iso(Date.now() + DAY) })
      if (call.path.startsWith('checkouts/client/')) return json({ id: 'chk_1' })
      // The checkout as a return reads it: succeeded once a test holds `objects.checkout`.
      if (call.path === 'checkouts/chk_1') return json(state.objects.checkout ?? { id: 'chk_1', status: 'open' })
      if (call.path === 'customer-sessions') return json({ customer_portal_url: 'https://sandbox.polar.sh/portal/1' })
      if (call.path === 'customers' && call.method === 'POST') return json({ id: CUSTOMER })
      if (call.path === `customers/${CUSTOMER}/members`) return page([{ id: 'mem_owner', role: 'owner' }])
      if (call.path === `customers/${CUSTOMER}` && call.method === 'DELETE') return new Response(null, { status: 204 })
      if (call.path === `customers/${CUSTOMER}`) return state.objects.otherAccount ? undefined : json({ id: CUSTOMER })
      // `billing resync`'s reads: the customer by the entity's id, then its subscriptions.
      const holding = Object.values(state.subscriptions)
      const [, external] = /^customers\/external\/(.+)$/.exec(call.path) ?? []
      // A customer no record links: a test holds `objects['external:<entityId>']`. One Polar does not know is a 404.
      if (external && call.method === 'DELETE') return state.objects[`external:${decodeURIComponent(external)}`] ? new Response(null, { status: 204 }) : new Response(JSON.stringify({ error: 'ResourceNotFound' }), { status: 404, headers: { 'content-type': 'application/json', 'polar-version': POLAR_API_VERSION } })
      if (external) return holding.some(subscription => (subscription.customer as { external_id: string }).external_id === decodeURIComponent(external)) ? json({ id: CUSTOMER }) : undefined
      if (call.path === 'subscriptions') return page(holding.filter(subscription => subscription.customer_id === call.query.get('customer_id')))
      const orders = Object.values(state.objects).filter(object => 'billing_reason' in object)
      if (call.path === 'orders' && call.query.has('checkout_id')) {
        const held = state.objects.checkout as { orderId?: string } | undefined
        return page(held?.orderId ? [state.objects[held.orderId] ?? { id: held.orderId }] : [])
      }
      if (call.path === 'orders') return page(orders.filter(each => each.customer_id === call.query.get('customer_id')))
      // A test holds `objects.refundAnswer`: `{ code }` for a refusal, which Polar answers as its own (403, the order refunded already), `{ status: 'failed' }` for a refund that fails at once, `{ lost: 'made' | 'never' }` for a 503, the refund made or not.
      if (call.path === 'refunds' && call.method === 'POST') {
        const answer = state.objects.refundAnswer as { code?: string, status?: string, lost?: 'made' | 'never' } | undefined
        if (answer?.code) return new Response(JSON.stringify({ error: 'RefundedAlready', detail: 'Order is already fully refunded.' }), { status: 403, headers: { 'content-type': 'application/json' } })
        if (answer?.lost === 'never') return new Response('{}', { status: 503 })
        const refund = { id: `rfd_${state.calls.filter(each => each.path === 'refunds' && each.method === 'POST').length}`, order_id: call.body.order_id, amount: call.body.amount, tax_amount: 0, currency: 'usd', status: answer?.status ?? 'pending', reason: call.body.reason, created_at: iso(Date.now()), modified_at: null }
        if (answer?.lost) {
          state.objects[refund.id] = refund
          return new Response('{}', { status: 503 })
        }
        return json(refund)
      }
      // An order's refunds, or one by its id. A dispute is no refund: the list by its id holds none, and it is read on its own route.
      if (call.path === 'refunds') return page(Object.values(state.objects).filter(object => (call.query.has('order_id') ? object.order_id === call.query.get('order_id') : object.id === call.query.get('id')) && 'order_id' in object && !('payment_id' in object)))
      const [, disputeId] = /^disputes\/([^/]+)$/.exec(call.path) ?? []
      if (disputeId) return state.objects[disputeId] && 'payment_id' in state.objects[disputeId] ? json(state.objects[disputeId]) : undefined
      const [, orderId, invoice] = /^orders\/([^/]+)(\/invoice)?$/.exec(call.path) ?? []
      if (orderId) {
        const held = state.objects[orderId]
        if (!held || !('billing_reason' in held)) return undefined
        return invoice ? json({ url: `https://sandbox.polar.sh/invoice/${orderId}.pdf` }) : json(held)
      }
      if (call.path === 'events/ingest') return json({ inserted: (call.body.events as unknown[] | undefined)?.length ?? 0 })
      const [, id] = /^subscriptions\/([^/]+)$/.exec(call.path) ?? []
      const held = id ? state.subscriptions[id] : undefined
      if (!held) return undefined
      if (call.method === 'PATCH') state.subscriptions[id!] = patched(held, call.body)
      return json(state.subscriptions[id!])
    })
  },
  hold: ({ type, object }, api) => {
    // An old state sent again does not take the provider back: it holds its latest.
    const held = api.subscriptions[String(object.id)]
    if (type.startsWith('subscription.') && !(held && Date.parse(String(held.modified_at)) > Date.parse(String(object.modified_at)))) api.subscriptions[String(object.id)] = object
    if (type.startsWith('order.')) api.objects[String(object.id)] = object
    if (type.startsWith('refund.') || type.startsWith('dispute.')) api.objects[String(object.id)] = object
  },
  delivery: async ({ type, object }: FakeEvent, id: string) => {
    const at = new Date()
    const body = JSON.stringify({ type, timestamp: at.toISOString(), data: object })
    return { body, headers: { 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': new Webhook(SECRET).sign(id, at, body) } }
  },
  events: {
    subscription: (entityId, fields = {}) => ({
      id: 'sub_polar_1',
      customer_id: CUSTOMER,
      customer: customer(entityId),
      product_id: fixture.ids.pro,
      status: 'active',
      amount: 1200,
      currency: 'usd',
      recurring_interval: 'month',
      cancel_at_period_end: false,
      current_period_start: iso(Date.now() - 60_000),
      current_period_end: iso(Date.now() + 30 * DAY),
      trial_end: null,
      ends_at: null,
      ended_at: null,
      pending_update: null,
      resumes_at: null,
      discount_id: null,
      metadata: {},
      created_at: iso(Date.now() - 60_000),
      modified_at: changedAt(),
      ...fields,
    }),
    yearly(entityId, plan = 'pro') {
      return this.subscription(entityId, { product_id: fixture.ids[`${plan}:year`], amount: plan === 'pro' ? 12000 : 6000, recurring_interval: 'year', current_period_end: iso(Date.now() + 365 * DAY) })
    },
    // A period ending later than the one held is the next: it starts where the last one ended.
    renewed: (subscription, periodEnd) => changed(subscription, { ...(periodEnd > Date.parse(String(subscription.current_period_end)) ? { current_period_start: subscription.current_period_end } : {}), current_period_end: iso(periodEnd) }),
    created: subscription => ({ type: 'subscription.created', object: subscription }),
    // The object as the provider holds it, its version its last change's: an old state sent again reads as that.
    updated: subscription => ({ type: 'subscription.updated', object: subscription }),
    ended: subscription => ({ type: 'subscription.revoked', object: changed(subscription, { status: 'canceled', ended_at: iso(Date.now()) }) }),
    charge: (subscription, orderId) => ({
      type: 'order.paid',
      object: order(orderId, String(subscription.product_id), 1200, {
        customer: subscription.customer,
        subscription_id: subscription.id,
        billing_reason: 'subscription_cycle',
        items: [{ start_timestamp: subscription.current_period_start, end_timestamp: subscription.current_period_end }],
      }),
    }),
    pack: (entityId, orderId, metadata = {}, pack = 'credits100') => ({ type: 'order.paid', object: order(orderId, fixture.ids[pack], PACK_PRICES[pack], { customer: customer(entityId), metadata: { ...metadata, entity_id: entityId } }) }),
    refund: (orderId, refundId) => ({ type: 'refund.created', object: { id: refundId, order_id: orderId, amount: 500, tax_amount: 0, currency: 'usd', status: 'succeeded', reason: 'customer_request', created_at: iso(Date.now()), modified_at: null } }),
    // A chargeback opened: Polar's own dispute object, versioned by its `modified_at`.
    dispute: orderId => ({ type: 'dispute.created', object: { id: `dsp_${orderId}`, order_id: orderId, payment_id: `pay_${orderId}`, amount: 500, tax_amount: 0, currency: 'usd', status: 'needs_response', resolved: false, closed: false, reason: 'fraudulent', evidence_due_by: iso(Date.now() + 7 * DAY), past_due: false, customer: { id: CUSTOMER }, case_id: null, created_at: iso(Date.now()), modified_at: null } }),
    disputeClosed(orderId, outcome) {
      return { type: 'dispute.updated', object: { ...this.dispute(orderId).object, status: outcome, resolved: true, closed: true, modified_at: iso(Date.now() + 1000) } }
    },
  },
  // The order names its checkout: that completes the checkout.
  checkoutPaid(subscription, orderId) {
    const charge = this.events.charge(subscription, orderId)
    return [{ ...charge, object: { ...charge.object, checkout_id: 'chk_1', billing_reason: 'subscription_create' } }]
  },
  paidCheckout: (api, orderId) => {
    api.objects.checkout = { id: 'chk_1', status: 'succeeded', orderId }
  },
  checkoutOf: call => ({ productId: (call.body.products as string[])[0], entityId: (call.body.metadata as Record<string, string>).entity_id }),
  portalUrl: 'https://sandbox.polar.sh/portal/1',
  lifecycle: {
    cancel: call => call.method === 'PATCH' && call.body.cancel_at_period_end === true,
    uncancel: call => call.method === 'PATCH' && call.body.cancel_at_period_end === false,
    pause: call => call.method === 'PATCH' && call.body.pause_at_period_end === true,
    cancelNow: call => call.method === 'PATCH' && call.body.revoke === true,
  },
  invoices: true,
  refunds: { order_id: 'order_plan_1' },
}, fixture)
