import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { keepsPlan } from '../../src/convex/billing/pipeline/apply'
import { createStripeProvider, STRIPE_WEBHOOK_EVENTS } from '../../src/convex/billing/providers/stripe/index'
import { billedEvery } from '../../src/convex/billing/providers/http'
import { everyPage } from '../../src/convex/billing/providers/listing'
import { heldPriceChange, stripeCancellationDetails, stripeChangePhases, stripeCheckoutForm } from '../../src/convex/billing/providers/stripe/forms'
import { stripeDisputeOf, stripeOrderOfInvoice, stripeOrderOfSession, stripeProductOf, stripeRefundOf, stripeSubscriptionOf } from '../../src/convex/billing/providers/stripe/read'
import { ProviderAnswerError, BillingHttpError, BillingUnsupportedError } from '../../src/convex/billing/providers/types'
import type { ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { signingSecret } from '../helpers/secrets'
import { describeProvider, memoryPipeline, orderState, refundState, subscriptionState } from './billing-provider-suite'
import type { DeliveryStamp, EventCase, ProviderFixtures, SentRequest, World } from './billing-provider-suite'

// Stripe Managed Payments under the conformance suite, then as the sandbox
// recorded it, then on the wire.
//
// The payloads are the sandbox's own: test/fixtures/billing/stripe/*.json
// holds Event objects read back from `GET /v1/events` on 2026-12-10 and
// scrubbed, and objects.json what the API's reads answered that day at the
// adapter's pinned version. The builders below vary a recorded object
// (another status, another id), so a built body has every field Stripe
// sends. What the sandbox never sent (a dispute, a deleted customer, a
// delayed payment that settled, a paused subscription) is built on a
// recorded object or, for a dispute, from the API's schema: `recorded: false`.

type Json = Record<string, unknown>
interface Recorded extends Json { id: string, type: string, created: number, data: { object: Json, previous_attributes?: Json } }

const fixture = (file: string): Json => JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/billing/stripe/${file}.json`, import.meta.url)), 'utf8')) as Json
const recorded = (file: string): Recorded[] => fixture(file).events as Recorded[]
const pick = (events: Recorded[], type: string, where: (object: Json) => boolean = () => true): Recorded => {
  const found = events.find(event => event.type === type && where(event.data.object))
  if (!found) throw new Error(`No recorded ${type}.`)
  return found
}

const changed = recorded('plan-change')
const renewals = recorded('failed-renewal')
const scheduled = recorded('scheduled-change')
const cancelled = recorded('cancel-uncancel')
const purchase = recorded('purchase')
const others = recorded('other-events')
const objects = fixture('objects')

const base = {
  subscription: pick(changed, 'customer.subscription.updated'),
  invoice: pick(renewals, 'invoice.paid', object => object.billing_reason === 'subscription_cycle'),
  session: pick(purchase, 'checkout.session.completed'),
  refund: pick(purchase, 'refund.updated'),
  schedule: pick(scheduled, 'subscription_schedule.updated', object => object.status === 'active' && (object.phases as Json[]).length === 2),
}

const DAY = 86_400_000
const seconds = (at: number | null): number | null => at === null ? null : Math.floor(at / 1000)
const list = (...data: Json[]): Json => ({ object: 'list', data, has_more: false })
/** A recorded Event under another name, with another object, sent as `delivery`. */
const event = (type: string, object: Json, { id, at }: DeliveryStamp, from: Recorded = base.subscription): string => JSON.stringify({ ...from, id, created: seconds(at), type, data: { object } })

/** The package's statuses in Stripe's words. */
const STRIPE_WORD: Record<ProviderSubscription['status'], string> = { incomplete: 'incomplete', trialing: 'trialing', active: 'active', past_due: 'past_due', paused: 'paused', ended: 'canceled' }

/** The recorded schedule holding `state`'s pending change: the running price until the period ends, then the next one. */
function scheduleObject(state: ProviderSubscription, periodEnd: number): Json {
  const data = base.schedule.data.object
  const [running, next] = data.phases as [Json, Json]
  const phase = (from: Json, price: string, start: number, end: number): Json => ({ ...from, start_date: seconds(start), end_date: seconds(end), items: [{ ...(from.items as Json[])[0], price, plan: price }] })
  const appliesAt = state.pendingChange!.appliesAt
  return {
    ...data,
    id: 'sub_sched_1',
    subscription: state.id,
    customer: state.customerId,
    current_phase: { start_date: seconds(state.currentPeriodStart), end_date: seconds(periodEnd) },
    phases: [phase(running, state.productId, state.currentPeriodStart, periodEnd), phase(next, state.pendingChange!.productId, appliesAt, appliesAt + 30 * DAY)],
  }
}

/**
 * A recorded subscription in another state. `expanded`: as the API answers
 * a read that asks for the schedule; a webhook names it by id.
 */
function subscriptionObject(state: ProviderSubscription, { status = STRIPE_WORD[state.status], expanded = false }: { status?: string, expanded?: boolean } = {}): Json {
  const data = base.subscription.data.object
  const item = ((data.items as Json).data as Json[])[0]!
  // Stripe keeps the last period on a subscription that is over.
  const periodEnd = state.currentPeriodEnd ?? state.currentPeriodStart + 30 * DAY
  return {
    ...data,
    id: state.id,
    customer: state.customerId,
    status,
    metadata: state.entityId === null ? {} : { entity_id: state.entityId, entity_kind: 'user', product_id: state.productId },
    cancel_at_period_end: state.cancelAtPeriodEnd,
    cancel_at: state.cancelAtPeriodEnd ? seconds(periodEnd) : null,
    canceled_at: seconds(state.endedAt),
    ended_at: seconds(state.endedAt),
    trial_end: seconds(state.trialEnd),
    currency: state.currency,
    schedule: state.pendingChange ? (expanded ? scheduleObject(state, periodEnd) : 'sub_sched_1') : null,
    items: {
      ...(data.items as Json),
      data: [{ ...item, quantity: 1, current_period_start: seconds(state.currentPeriodStart), current_period_end: seconds(periodEnd), price: { ...(item.price as Json), id: state.productId, currency: state.currency, unit_amount: state.amount } }],
    },
  }
}

/** A recorded subscription invoice with other facts. */
function invoiceObject(order: ProviderOrder): Json {
  const data = base.invoice.data.object
  const line = ((data.lines as Json).data as Json[])[0]!
  const net = order.amount - (order.taxAmount ?? 0)
  return {
    ...data,
    id: order.id,
    customer: order.customerId,
    status: 'paid',
    billing_reason: order.reason,
    number: order.invoiceNumber,
    amount_due: order.amount,
    amount_paid: order.amount,
    subtotal: net,
    total: order.amount,
    total_taxes: order.taxAmount === null ? null : [{ amount: order.taxAmount, tax_behavior: 'exclusive', taxability_reason: 'standard_rated', taxable_amount: net, type: 'tax_rate_details' }],
    currency: order.currency,
    metadata: {},
    status_transitions: { ...(data.status_transitions as Json), paid_at: seconds(order.paidAt) },
    parent: { ...(data.parent as Json), subscription_details: { subscription: order.subscriptionId, metadata: { ...order.metadata, ...(order.entityId === null ? {} : { entity_id: order.entityId }) } } },
    lines: {
      ...(data.lines as Json),
      data: [{ ...line, amount: net, currency: order.currency, period: { start: seconds(order.periodStart), end: seconds(order.periodEnd) }, pricing: { ...(line.pricing as Json), price_details: { ...((line.pricing as Json).price_details as Json), price: order.productId } } }],
    },
  }
}

/** A recorded one-time Checkout Session with other facts: the order is its PaymentIntent. */
function sessionObject(order: ProviderOrder): Json {
  const data = base.session.data.object
  return {
    ...data,
    id: order.checkoutId ?? 'cs_test_1',
    payment_intent: order.id,
    customer: order.customerId,
    amount_total: order.amount,
    total_details: { ...(data.total_details as Json), amount_tax: order.taxAmount },
    currency: order.currency,
    created: seconds(order.paidAt),
    metadata: { ...order.metadata, ...(order.entityId === null ? {} : { entity_id: order.entityId }), ...(order.productId === null ? {} : { product_id: order.productId }) },
  }
}

/** A recorded refund in another state. Stripe has no time of its last change. */
const refundObject = (refund: Refund): Json => ({ ...base.refund.data.object, id: refund.id, amount: refund.amount, currency: refund.currency, status: refund.status, payment_intent: refund.orderId, charge: 'ch_1', reason: refund.reason, created: seconds(refund.createdAt), metadata: {} })

const DISPUTE_WORD: Record<Refund['status'], string> = { pending: 'needs_response', succeeded: 'lost', failed: 'won' }

/** A dispute as the API's schema has it (the sandbox holds none). */
const disputeObject = (refund: Refund): Json => ({
  id: refund.id,
  object: 'dispute',
  amount: refund.amount,
  balance_transactions: [],
  charge: 'ch_1',
  created: seconds(refund.createdAt),
  currency: refund.currency,
  enhanced_eligibility_types: [],
  evidence: {},
  evidence_details: { due_by: seconds(refund.createdAt + 9 * DAY), has_evidence: false, past_due: false, submission_count: 0 },
  is_charge_refundable: false,
  livemode: false,
  metadata: {},
  payment_intent: refund.orderId,
  payment_method_details: { type: 'card' },
  reason: refund.reason ?? 'general',
  status: DISPUTE_WORD[refund.status],
})

/** A body as recorded. */
const asRecorded = (recordedEvent: Recorded) => (): string => JSON.stringify(recordedEvent)
/** A recorded subscription under another event name and status: what the sandbox never sent. */
const built = (type: string, status: string) => (delivery: DeliveryStamp): string => event(type, subscriptionObject(subscriptionState(), { status }), delivery)

const born = pick(changed, 'customer.subscription.created')
const deleted = pick(changed, 'customer.subscription.deleted')
const firstInvoice = pick(changed, 'invoice.paid')
const oneTime = pick(purchase, 'checkout.session.completed')
const refunded = pick(purchase, 'refund.created')
const refundFailed = pick(purchase, 'refund.failed')
const expired = pick(others, 'checkout.session.expired')
const phased = base.schedule
const released = pick(scheduled, 'subscription_schedule.released')

/** No event has a version: each names what to read. */
const reads = (kind: 'subscription' | 'order' | 'refund', id: unknown) => ({ version: null, refetch: { kind, id } })

const events: EventCase[] = [
  { name: 'customer.subscription.created', recorded: true, body: asRecorded(born), expect: [{ type: 'subscription.updated', subscription: { id: born.data.object.id, status: 'active', entityId: (born.data.object.metadata as Json).entity_id, updatedAt: null }, ...reads('subscription', born.data.object.id) }] },
  { name: 'customer.subscription.updated', recorded: true, body: asRecorded(base.subscription), expect: [{ type: 'subscription.updated', subscription: { status: 'active', amount: 12_000, currency: 'usd', pendingChange: null }, ...reads('subscription', base.subscription.data.object.id) }] },
  { name: 'customer.subscription.deleted', recorded: true, body: asRecorded(deleted), expect: [{ type: 'subscription.updated', subscription: { status: 'ended', currentPeriodEnd: null, endedAt: (deleted.data.object.ended_at as number) * 1000 }, ...reads('subscription', deleted.data.object.id) }] },
  { name: 'customer.subscription.paused', recorded: false, body: built('customer.subscription.paused', 'paused'), expect: [{ type: 'subscription.updated', subscription: { status: 'paused', resumesAt: null }, ...reads('subscription', 'sub_1') }] },
  { name: 'customer.subscription.resumed', recorded: false, body: built('customer.subscription.resumed', 'active'), expect: [{ type: 'subscription.updated', subscription: { status: 'active' }, ...reads('subscription', 'sub_1') }] },
  { name: 'invoice.paid', recorded: true, body: asRecorded(firstInvoice), expect: [{ type: 'order.paid', order: { id: firstInvoice.data.object.id, reason: 'subscription_create', subscriptionId: born.data.object.id, amount: firstInvoice.data.object.amount_paid, checkoutId: null, updatedAt: null }, ...reads('order', firstInvoice.data.object.id) }] },
  { name: 'checkout.session.completed', recorded: true, body: asRecorded(oneTime), expect: [{ type: 'order.paid', order: { id: oneTime.data.object.payment_intent, checkoutId: oneTime.data.object.id, reason: 'purchase', subscriptionId: null, amount: 600, taxAmount: 100 }, ...reads('order', oneTime.data.object.payment_intent) }] },
  { name: 'checkout.session.async_payment_succeeded', recorded: false, body: delivery => event('checkout.session.async_payment_succeeded', sessionObject(orderState({ id: 'pi_1', subscriptionId: null, reason: 'purchase' })), delivery, base.session), expect: [{ type: 'order.paid', order: { id: 'pi_1', reason: 'purchase' }, ...reads('order', 'pi_1') }] },
  { name: 'checkout.session.expired', recorded: true, body: asRecorded(expired), expect: [{ type: 'checkout.expired', checkoutId: expired.data.object.id }] },
  { name: 'refund.created', recorded: true, body: asRecorded(refunded), expect: [{ type: 'order.refunded', refund: { id: refunded.data.object.id, kind: 'refund', status: 'succeeded', orderId: refunded.data.object.payment_intent }, ...reads('refund', refunded.data.object.id) }] },
  { name: 'refund.updated', recorded: true, body: asRecorded(base.refund), expect: [{ type: 'order.refunded', refund: { status: 'succeeded', amount: 600, currency: 'usd', updatedAt: null }, ...reads('refund', base.refund.data.object.id) }] },
  { name: 'refund.failed', recorded: true, body: asRecorded(refundFailed), expect: [{ type: 'order.refunded', refund: { id: refundFailed.data.object.id, status: 'failed' }, ...reads('refund', refundFailed.data.object.id) }] },
  { name: 'charge.dispute.created', recorded: false, body: delivery => event('charge.dispute.created', disputeObject(refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent' })), delivery), expect: [{ type: 'order.disputed', refund: { id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent' }, ...reads('refund', 'dp_1') }] },
  { name: 'charge.dispute.closed', recorded: false, body: delivery => event('charge.dispute.closed', disputeObject(refundState({ id: 'dp_1', kind: 'dispute', status: 'succeeded' })), delivery), expect: [{ type: 'order.disputed', refund: { id: 'dp_1', kind: 'dispute', status: 'succeeded' }, ...reads('refund', 'dp_1') }] },
  { name: 'subscription_schedule.updated', recorded: true, body: asRecorded(phased), expect: [{ type: 'ignored', refetch: { kind: 'subscription', id: phased.data.object.subscription } }] },
  { name: 'subscription_schedule.released', recorded: true, body: asRecorded(released), expect: [{ type: 'ignored', refetch: { kind: 'subscription', id: released.data.object.released_subscription } }] },
  { name: 'customer.deleted', recorded: false, body: delivery => event('customer.deleted', { id: 'cus_1', object: 'customer', deleted: true }, delivery), expect: [{ type: 'customer.deleted', customerId: 'cus_1' }] },
]

/** How many pages of each list a world has answered: every page of the suite's lists ends on the same id. */
const paged = new WeakMap<World, Map<string, number>>()
function pageOf(world: World, request: SentRequest, item: Json): Json {
  const seen = paged.get(world) ?? new Map<string, number>()
  paged.set(world, seen)
  const page = request.url.searchParams.has('starting_after') ? (seen.get(request.url.pathname) ?? 1) + 1 : 1
  seen.set(request.url.pathname, page)
  return { ...list(item), has_more: page < world.pages }
}

const endpointObject = (endpoint: World['endpoints'][number]): Json => ({ id: endpoint.id, object: 'webhook_endpoint', api_version: '2026-04-22.dahlia', enabled_events: endpoint.events, status: 'enabled', url: endpoint.url })
const priceObject = (product: World['products'][number]): Json => ({ id: product.id, object: 'price', active: !product.archived, currency: product.prices[0]?.currency, unit_amount: product.prices[0]?.amount, lookup_key: product.key, recurring: product.interval && { interval: product.interval, interval_count: 1, trial_period_days: product.trialDays }, product: { id: `prod_of_${product.id}`, object: 'product', active: true, name: product.name } })
const formList = (form: URLSearchParams, name: string): string[] => [...form].flatMap(([key, value]) => key.startsWith(`${name}[`) ? [value] : [])
const missing = (): Response => new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: 'resource_missing' } }), { status: 404 })

/** The names of the products the fake made, by id, until a price sells one. */
const productNames = new Map<string, string>()
/** The catalog key of each product the fake made, as its `metadata[key]`. */
const productKeys = new Map<string, string>()

/** The fake's catalog writes: a product, its price (which takes the lookup key over), an update of either; `undefined` for any other write. */
function writtenCatalog(route: string, form: URLSearchParams, world: World): unknown {
  if (route === 'POST products') {
    const id = `prod_made_${productNames.size + 1}`
    productNames.set(id, form.get('name') ?? '')
    productKeys.set(id, form.get('metadata[key]') ?? '')
    return { id, object: 'product' }
  }
  if (route.startsWith('POST products/')) {
    const id = route.slice('POST products/'.length)
    for (const product of world.products) if (`prod_of_${product.id}` === id && form.get('name')) product.name = form.get('name')!
    return { id, object: 'product' }
  }
  if (route === 'POST prices') {
    const key = form.get('lookup_key')
    for (const held of world.products) if (held.key === key) held.key = null
    const interval = form.get('recurring[interval]') as 'month' | 'year' | null
    const product = { id: `price_made_${world.products.length + 1}`, key, name: productNames.get(form.get('product') ?? '') ?? '', archived: false, interval, prices: [{ currency: form.get('currency') ?? '', amount: Number(form.get('unit_amount')) }], trialDays: null }
    world.products.push(product)
    return priceObject(product)
  }
  const price = world.products.find(held => route === `POST prices/${held.id}`)
  if (price) {
    if (form.has('active')) price.archived = form.get('active') === 'false'
    // A lookup key given with transfer_lookup_key moves from the price that held it.
    const key = form.get('lookup_key')
    if (key) {
      for (const held of world.products) if (held.key === key) held.key = null
      price.key = key
    }
    return priceObject(price)
  }
  return undefined
}

/** The metadata a form writes: an empty value takes a key off. */
function taggedBy(form: URLSearchParams, held: unknown = {}): Json {
  const given = [...form].flatMap(([key, value]) => key.startsWith('metadata[') ? [[key.slice('metadata['.length, -1), value] as const] : [])
  return Object.fromEntries(Object.entries({ ...held as Json, ...Object.fromEntries(given) }).filter(([, value]) => value !== ''))
}

const wholeNumber = (value: string | null): number | null => value === null ? null : Number(value)

/** The fake's coupons and promotion codes, kept as Stripe answers them; `undefined` for any other route. A coupon's update changes its name and its metadata alone. */
function discountWrite(route: string, form: URLSearchParams, world: World): unknown {
  const coupons = world.objects.coupons ??= []
  const codes = world.objects.promotion_codes ??= []
  if (route === 'POST coupons') {
    const options = [...form].flatMap(([key, value]) => {
      const code = /^currency_options\[(\w+)\]\[amount_off\]$/.exec(key)?.[1]
      return code ? [[code, { amount_off: Number(value) }] as const] : []
    })
    const amount = wholeNumber(form.get('amount_off'))
    const currency = form.get('currency')
    const coupon = {
      id: `coupon_${coupons.length + 1}`,
      object: 'coupon',
      name: form.get('name'),
      percent_off: wholeNumber(form.get('percent_off')),
      amount_off: amount,
      currency,
      currency_options: currency ? { [currency]: { amount_off: amount }, ...Object.fromEntries(options) } : undefined,
      duration: form.get('duration'),
      duration_in_months: wholeNumber(form.get('duration_in_months')),
      redeem_by: wholeNumber(form.get('redeem_by')),
      max_redemptions: wholeNumber(form.get('max_redemptions')),
      times_redeemed: 0,
      created: seconds(Date.UTC(2026, 11, 1)) ?? 0,
      applies_to: { products: formList(form, 'applies_to[products]') },
      metadata: taggedBy(form),
    }
    coupons.push(coupon)
    return coupon
  }
  if (route === 'POST promotion_codes') {
    const code = { id: `promo_${codes.length + 1}`, object: 'promotion_code', active: true, code: form.get('code'), promotion: { type: 'coupon', coupon: form.get('promotion[coupon]') }, metadata: taggedBy(form) }
    codes.push(code)
    return code
  }
  const coupon = coupons.find(held => route === `POST coupons/${held.id}`)
  if (coupon) return Object.assign(coupon, { name: form.get('name') ?? coupon.name, metadata: taggedBy(form, coupon.metadata) })
  const code = codes.find(held => route === `POST promotion_codes/${held.id}`)
  return code && Object.assign(code, { active: form.get('active') !== 'false' })
}

/** The fake's answers to a read of a coupon or of the promotion codes; `undefined` for any other path. */
function discountRead(path: string, query: URLSearchParams, world: World): unknown {
  const codes = (world.objects.promotion_codes ?? []).filter(code => code.active && (!query.has('coupon') || (code.promotion as Json).coupon === query.get('coupon')))
  if (path === 'promotion_codes') return query.has('code') ? list({ id: 'promo_1', object: 'promotion_code', active: true, code: query.get('code') }) : list(...codes)
  if (path === 'coupons') return list(...world.objects.coupons ?? [])
  if (!path.startsWith('coupons/')) return undefined
  const id = path.slice('coupons/'.length)
  return world.objects.coupons?.find(coupon => coupon.id === id) ?? { id, object: 'coupon', metadata: {} }
}

/** The fake's answers to a write. */
function written(route: string, form: URLSearchParams, world: World): unknown {
  if (route === 'POST checkout/sessions') return { ...base.session.data.object, id: 'cs_test_1', status: 'open', payment_status: 'unpaid', payment_intent: null, invoice: null, expires_at: seconds(Date.UTC(2026, 11, 2, 12)), url: world.url ?? 'https://checkout.stripe.com/c/pay/cs_test_1' }
  if (route === 'POST billing_portal/sessions') return { id: 'bps_1', object: 'billing_portal.session', customer: form.get('customer'), return_url: form.get('return_url'), url: world.url ?? 'https://billing.stripe.com/p/session/test_1' }
  if (route === 'POST customers') return { id: 'cus_1', object: 'customer', email: form.get('email') }
  if (route === 'POST refunds') return refundObject({ ...world.refund, orderId: form.get('payment_intent') })
  if (route === 'POST subscription_schedules') return { ...scheduleObject({ ...world.subscription, pendingChange: { productId: world.subscription.productId, appliesAt: world.subscription.currentPeriodEnd ?? 0 } }, world.subscription.currentPeriodEnd ?? 0), phases: [(base.schedule.data.object.phases as Json[])[0]] }
  if (route.startsWith('POST subscription_schedules/')) return { id: 'sub_sched_1', object: 'subscription_schedule', status: route.endsWith('/release') ? 'released' : 'active' }
  if (route === 'POST webhook_endpoints') {
    const endpoint = { id: 'we_1', url: form.get('url') ?? '', events: formList(form, 'enabled_events') }
    world.endpoints.push(endpoint)
    return { ...endpointObject(endpoint), secret: 'made-up' }
  }
  const catalogWrite = writtenCatalog(route, form, world) ?? discountWrite(route, form, world)
  if (catalogWrite !== undefined) return catalogWrite
  const endpoint = world.endpoints.find(held => route === `POST webhook_endpoints/${held.id}`)
  if (!endpoint) return missing()
  const events = formList(form, 'enabled_events')
  if (events.length > 0) endpoint.events = events
  return endpointObject(endpoint)
}

/** The fake Stripe: what its API answers from the suite's world. */
function api(request: SentRequest, world: World): unknown {
  const path = request.url.pathname.replace('/v1/', '')
  const query = request.url.searchParams
  const route = `${request.method} ${path}`
  const subscription = (): Json => subscriptionObject(world.subscription, { status: world.providerStatus, expanded: true })
  if (route.startsWith('DELETE coupons/')) {
    world.objects.coupons = (world.objects.coupons ?? []).filter(coupon => path !== `coupons/${coupon.id}`)
    return { deleted: true }
  }
  // A read, an update and a cancellation each answer the subscription.
  if (/^(?:subscriptions|payment_intents)\/search$/.test(path)) return { ...list(...(world.customerExists && path.startsWith('payment') ? [{ id: 'pi_1', object: 'payment_intent', customer: 'cus_1' }] : [])), object: 'search_result', next_page: null }
  if (path.startsWith('subscriptions/')) return subscription()
  if (request.method !== 'GET') return route.startsWith('DELETE customers/') ? { id: 'cus_1', object: 'customer', deleted: true } : written(route, new URLSearchParams(request.body ?? ''), world)
  if (path === 'subscriptions') return pageOf(world, request, subscription())
  if (path === 'invoices') return pageOf(world, request, invoiceObject(world.order))
  if (path.startsWith('invoices/')) return { ...invoiceObject(world.order), status: world.invoiceReady ? 'paid' : 'draft', hosted_invoice_url: world.invoiceReady ? world.url ?? 'https://invoice.stripe.com/i/test_1' : null, invoice_pdf: world.invoiceReady ? world.url ?? 'https://pay.stripe.com/invoice/test_1/pdf' : null }
  // The suite's orders are subscription invoices, each paid by a PaymentIntent of its own; none of its refunds names one of those.
  if (path === 'invoice_payments') return query.has('invoice') ? list({ id: 'inpay_1', object: 'invoice_payment', invoice: query.get('invoice'), status: 'paid', payment: { type: 'payment_intent', payment_intent: `pi_of_${query.get('invoice')}` } }) : list()
  if (path.startsWith('refunds/')) return refundObject(world.refund)
  if (path.startsWith('disputes/')) return disputeObject(world.refund)
  if (path === 'checkout/sessions') return list()
  const discount = discountRead(path, query, world)
  if (discount !== undefined) return discount
  if (path === 'products/search') {
    const key = /metadata\['key'\]:'([^']*)'/.exec(query.get('query') ?? '')?.[1]
    return { ...list(...[...productKeys].filter(([, held]) => held === key).map(([id]) => ({ id, object: 'product', active: true }))), object: 'search_result', next_page: null }
  }
  const held = world.products.find(product => path === `prices/${product.id}`)
  if (held) return priceObject(held)
  if (path.startsWith('prices/')) return { id: path.split('/')[1], object: 'price', recurring: { interval: 'month', interval_count: 1 } }
  if (path === 'prices') return list(...world.products.map(priceObject))
  if (path === 'tax/settings') return { object: 'tax.settings', defaults: { tax_behavior: 'exclusive', tax_code: 'txcd_10103000' }, status: 'active' }
  if (path === 'webhook_endpoints') return list(...world.endpoints.map(endpointObject))
  return missing()
}

const signature = (secret: string, at: number, body: string): string => createHmac('sha256', secret).update(`${Math.floor(at / 1000)}.${body}`).digest('hex')
const sign: ProviderFixtures['sign'] = (body, { secret, at }) => ({ body, headers: new Headers({ 'stripe-signature': `t=${Math.floor(at / 1000)},v1=${signature(secret, at, body)}` }) })

// Signed with Node's own HMAC over `<seconds>.<body>`, keyed with the whole
// secret as text, outside the adapter: the scheme of
// https://docs.stripe.com/webhooks#verify-manually (read 2026-12-10). The
// header shapes are the ones Stripe sends: test mode adds a `v0`, a rolled
// secret a second `v1`.
const VECTOR_AT = Date.UTC(2026, 11, 10, 12)
const VECTOR_BODY = '{"id":"evt_vector","object":"event","type":"customer.created","data":{"object":{"id":"cus_vector","object":"customer"}}}'
const vectorSecret = signingSecret()
const VECTOR_V1 = signature(vectorSecret, VECTOR_AT, VECTOR_BODY)
const vector = (name: string, header: string): ProviderFixtures['vectors'][number] => ({ name, secret: () => vectorSecret, body: VECTOR_BODY, at: VECTOR_AT, headers: { 'stripe-signature': header } })
const vectors: ProviderFixtures['vectors'] = [
  vector('t and one v1', `t=${VECTOR_AT / 1000},v1=${VECTOR_V1}`),
  vector('test mode: a v0 beside the v1', `t=${VECTOR_AT / 1000},v1=${VECTOR_V1},v0=${'0'.repeat(64)}`),
  vector('a rolled secret: one v1 per secret', `t=${VECTOR_AT / 1000},v1=${signature(signingSecret(), VECTOR_AT, VECTOR_BODY)},v1=${VECTOR_V1}`),
  // Entries for debugging that the signature does not cover, which the page says to accept and ignore.
  vector('the debugging entries: secret, destination, payload', `t=${VECTOR_AT / 1000},v1=${VECTOR_V1},v0=${'0'.repeat(64)},secret=whsec_****PzVt,destination=we_vector,payload=a25aefc6`),
]

const fixtures: ProviderFixtures = {
  secret: () => signingSecret(),
  // Eight bytes of key: 12 characters after the prefix.
  shortSecret: () => signingSecret(8),
  sign,
  vectors,
  unsignedIdHeaders: { 'webhook-id': 'evt_forged', 'stripe-event-id': 'evt_forged', 'idempotency-key': 'evt_forged' },
  ordering: 'refetch',
  timeless: ['subscription', 'order', 'refund'],
  subscriptionEvent: (state, delivery) => event(state.status === 'ended' ? 'customer.subscription.deleted' : 'customer.subscription.updated', subscriptionObject(state), delivery),
  statusEvent: (status, delivery, state) => event('customer.subscription.updated', subscriptionObject(subscriptionState(state), { status }), delivery),
  // The entity under every key but the subscription's own `entity_id`: other metadata keys, the expanded customer's metadata, a reference id.
  entityDecoy: delivery => event('customer.subscription.updated', { ...subscriptionObject(subscriptionState({ entityId: null })), metadata: { entityId: 'entity_1', user_id: 'entity_1', client_reference_id: 'entity_1' }, client_reference_id: 'entity_1', customer: { id: 'cus_1', object: 'customer', metadata: { entity_id: 'entity_1' } } }, delivery),
  orderEvent: (order, delivery) => order.subscriptionId === null
    ? event('checkout.session.completed', sessionObject(order), delivery, base.session)
    : event('invoice.paid', invoiceObject(order), delivery, base.invoice),
  // Stripe sends no "order updated": an invoice or a session is paid once.
  orderUpdatedEvent: null,
  refundEvent: (refund, delivery) => refund.kind === 'dispute'
    ? event(refund.status === 'pending' ? 'charge.dispute.created' : 'charge.dispute.closed', disputeObject(refund), delivery)
    : event(refund.status === 'failed' ? 'refund.failed' : 'refund.updated', refundObject(refund), delivery, base.refund),
  customerDeletedEvent: (customerId, delivery) => event('customer.deleted', { id: customerId, object: 'customer', deleted: true }, delivery),
  unknownEvent: ({ id, at }) => ({ providerType: 'invoiceitem.created', body: JSON.stringify({ ...pick(others, 'invoiceitem.created'), id, created: seconds(at) }) }),
  idempotencyHeader: 'idempotency-key',
  // A coupon has no start date.
  lacks: { discountTerms: ['startsAt'] },
  subscribed: STRIPE_WEBHOOK_EVENTS,
  events,
  statuses: { incomplete: 'incomplete', incomplete_expired: 'ended', trialing: 'trialing', active: 'active', past_due: 'past_due', canceled: 'ended', unpaid: 'paused', paused: 'paused' },
  api,
}

describeProvider('stripe', createStripeProvider, fixtures)

// What the suite cannot ask of every provider: Stripe's own cases
// and the decisions of this adapter, each against the same fake API.

const NOW = Date.UTC(2026, 11, 1, 12)
const P2 = subscriptionState().currentPeriodEnd!

/** The adapter over the fake, with what it sent. `answer` takes a request first; `undefined` leaves it to the fake. */
function harness(answer: (request: SentRequest) => unknown = () => undefined) {
  const sent: SentRequest[] = []
  const world: World = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [], objects: {}, endpoints: [], rotatedSecret: '' }
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const request: SentRequest = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
    sent.push(request)
    const given = answer(request) ?? api(request, world)
    return given instanceof Response ? given : new Response(JSON.stringify(given), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const adapter = createStripeProvider({ apiKey: 'key-of-the-test', environment: 'sandbox', fetch: fetchImpl })
  const secret = signingSecret()
  let count = 0
  return {
    sent,
    world,
    adapter,
    /** Each request as `METHOD path`. */
    routes: () => sent.map(request => `${request.method} ${request.url.pathname.replace('/v1/', '')}`),
    form: (index: number) => new URLSearchParams(sent.at(index)?.body ?? ''),
    /** A body signed and verified as a delivery. */
    deliver: async (body: (delivery: DeliveryStamp) => string) => {
      const stamp = { id: `evt_${++count}`, at: NOW }
      const signed = await sign(body(stamp), { secret, ...stamp })
      return adapter.verifyWebhook(signed.body, signed.headers, [secret], NOW)
    },
  }
}

/** The one event a delivery of `type` with `object` reads as. */
async function readEvent(type: string, object: Json, from?: Recorded) {
  const delivery = await harness().deliver(delivery => event(type, object, delivery, from))
  return delivery?.events[0]
}

const refused = (status: number, code: string) => new Response(JSON.stringify({ error: { type: 'invalid_request_error', code, message: 'a message never kept' } }), { status })
const scheduledState = subscriptionState({ pendingChange: { productId: 'prod_b', appliesAt: P2 } })

describe('stripe, beyond the suite', () => {
  it('counts a recorded refund of the whole as exactly what its session was paid, the tax included', () => {
    const order = stripeOrderOfSession(base.session.data.object)!
    const refund = stripeRefundOf(pick(purchase, 'refund.created', object => object.payment_intent === base.session.data.object.payment_intent).data.object)!
    expect(order).toMatchObject({ amount: 600, taxAmount: 100 })
    expect(refund).toMatchObject({ orderId: order.id, amount: order.amount, currency: order.currency })
  })

  describe('reading', () => {
    it('Stripe: customer.subscription.deleted reads as ended whatever the object\'s status says', async () => {
      const endedAt = NOW - DAY
      for (const status of ['active', 'past_due', 'unpaid', 'a_status_of_next_year']) {
        const object = { ...subscriptionObject(subscriptionState(), { status }), ended_at: seconds(endedAt) }
        expect(await readEvent('customer.subscription.deleted', object), status).toMatchObject({ type: 'subscription.updated', subscription: { status: 'ended', currentPeriodEnd: null, endedAt, cancelAtPeriodEnd: false }, version: null, refetch: { kind: 'subscription', id: 'sub_1' } })
        // The same object under any other event is read by its status.
        expect((await readEvent('customer.subscription.updated', object))?.type, status).toBe(status === 'a_status_of_next_year' ? 'unreadable' : 'subscription.updated')
      }
      // No `ended_at`: the cancellation's time.
      expect(stripeSubscriptionOf({ ...subscriptionObject(subscriptionState()), canceled_at: seconds(endedAt), ended_at: null }, true)).toMatchObject({ status: 'ended', endedAt })
    })

    it('Stripe: a delivery that names a subscription schedule asks for the subscription\'s refetch (#282)', async () => {
      const schedule = { ...phased.data.object, subscription: 'sub_1' }
      expect(await readEvent('subscription_schedule.updated', schedule)).toEqual({ type: 'ignored', providerType: 'subscription_schedule.updated', refetch: { kind: 'subscription', id: 'sub_1' } })
      expect(await readEvent('subscription_schedule.released', { ...schedule, subscription: null, released_subscription: 'sub_1' })).toMatchObject({ type: 'ignored', refetch: { kind: 'subscription', id: 'sub_1' } })
      // A schedule of no subscription names nothing to read.
      expect(await readEvent('subscription_schedule.updated', { ...schedule, subscription: null })).toEqual({ type: 'ignored', providerType: 'subscription_schedule.updated' })

      // Through the pipeline: the schedule's delivery reads the subscription, schedule and all, and the change it holds is recorded.
      const { adapter, world, deliver } = harness()
      let clock = NOW
      const rows = memoryPipeline({ provider: 'stripe', read: adapter, now: () => ++clock })
      await rows.deliver(await deliver(stamp => fixtures.subscriptionEvent(world.subscription, stamp)))
      world.subscription = scheduledState
      expect((await rows.deliver(await deliver(stamp => event('subscription_schedule.updated', schedule, stamp)))).outcomes).toEqual(['applied'])
      expect(rows.subscriptions.get('sub_1')?.pendingChange).toEqual({ productId: 'prod_b', appliesAt: P2 })
      expect(rows.effects()).toEqual(['subscription.created', 'subscription.change_scheduled'])
    })

    it('reads why the customer cancelled, when they said', () => {
      const cancelled = (feedback: string | null) => stripeSubscriptionOf({ ...subscriptionObject(subscriptionState()), cancellation_details: { feedback } })
      expect(cancelled('unused')).toMatchObject({ cancellationReason: 'unused' })
      expect(cancelled(null)).not.toHaveProperty('cancellationReason')
    })

    it('reads unpaid as paused with no period end: no plan, and never ended, as it becomes active again once paid', async () => {
      const event = await readEvent('customer.subscription.updated', subscriptionObject(subscriptionState(), { status: 'unpaid' }))
      if (event?.type !== 'subscription.updated') throw new Error('Not a subscription.')
      expect(event.subscription).toMatchObject({ status: 'paused', currentPeriodEnd: null, endedAt: null })
      expect(keepsPlan({ ...event.subscription, free: false }, NOW)).toBe(false)
      // `paused` proper, a trial that ended with no payment method, keeps its period end.
      expect(stripeSubscriptionOf(subscriptionObject(subscriptionState(), { status: 'paused' }))).toMatchObject({ status: 'paused', currentPeriodEnd: P2 })
    })

    it('reads the sandbox\'s cancellation and its take-back: active throughout, set to end and then not', async () => {
      const updates = cancelled.filter(recordedEvent => recordedEvent.type === 'customer.subscription.updated')
      const reads = await Promise.all(updates.map(async (recordedEvent) => {
        const read = (await harness().deliver(asRecorded(recordedEvent)))?.events[0]
        return read?.type === 'subscription.updated' ? [read.subscription.status, read.subscription.cancelAtPeriodEnd] : read?.type
      }))
      expect(reads).toEqual([['active', true], ['active', false]])
    })

    it('reads a one-time session only once it is paid, and leaves a subscription\'s session and a one-time payment\'s invoice to their own events', async () => {
      const session = sessionObject(orderState({ id: 'pi_1', subscriptionId: null, reason: 'purchase', checkoutId: 'cs_1' }))
      expect(await readEvent('checkout.session.completed', { ...session, mode: 'subscription' }, base.session)).toEqual({ type: 'ignored', providerType: 'checkout.session.completed' })
      expect(await readEvent('checkout.session.completed', { ...session, payment_status: 'unpaid' }, base.session)).toEqual({ type: 'ignored', providerType: 'checkout.session.completed' })
      expect(await readEvent('checkout.session.async_payment_succeeded', session, base.session)).toMatchObject({ type: 'order.paid', order: { id: 'pi_1', checkoutId: 'cs_1', productId: 'prod_a' } })
      // Managed Payments invoices a one-time payment too: no parent, `manual`. Its order is the session's.
      const invoice = { ...invoiceObject(orderState({ id: 'in_2' })), billing_reason: 'manual', parent: null }
      expect(await readEvent('invoice.paid', invoice, base.invoice)).toEqual({ type: 'ignored', providerType: 'invoice.paid' })
    })

    it('reads a renewal again when an endpoint on an older API version names its subscription at the top', async () => {
      const { parent: _parent, ...invoice } = invoiceObject(orderState({ id: 'in_3' })) as Json
      expect(await readEvent('invoice.paid', { ...invoice, subscription: 'sub_1' }, base.invoice)).toMatchObject({ type: 'unreadable', providerType: 'invoice.paid', refetch: { kind: 'order', id: 'in_3' } })
    })

    it('answers a finished session whose payment has not settled as completed, with the order to read', async () => {
      const session = { id: 'cs_1', object: 'checkout.session', status: 'complete', payment_status: 'unpaid', mode: 'payment', payment_intent: 'pi_1', invoice: null, amount_total: 900 }
      const { adapter } = harness(request => request.url.pathname.endsWith('/checkout/sessions/cs_1') ? session : undefined)
      expect(await adapter.getCheckout('cs_1')).toEqual({ status: 'completed', orderId: 'pi_1', subscriptionId: null, amount: 900 })
    })

    it('opens the checkout in a language Stripe has: the tag, its language, or the browser\'s', async () => {
      const locale = (tag?: string) => stripeCheckoutForm({ productId: 'price_1', kind: 'subscription', entity: { id: 'e1', kind: 'user', email: 'a@example.com' }, successUrl: 'https://app.example', idempotencyKey: 'k', ...(tag ? { locale: tag } : {}) } as never, undefined).locale
      expect(['pt-BR', 'pt-br', 'en-US', 'de-DE', 'uk', undefined].map(locale)).toEqual(['pt-BR', 'pt-BR', 'en', 'de', 'auto', undefined])
    })

    it('takes back a cancellation set for a date by clearing the date', async () => {
      const dated = { ...subscriptionObject(subscriptionState({ cancelAtPeriodEnd: false }), { expanded: true }), schedule: null, cancel_at_period_end: false, cancel_at: 1_900_000_000 }
      const { adapter, form } = harness(request => request.method === 'GET' && request.url.pathname.endsWith('/subscriptions/sub_1') ? dated : undefined)
      await adapter.uncancelSubscription('sub_1')
      expect([...form(1).keys()].filter(key => key.startsWith('cancel'))).toEqual(['cancel_at'])
      expect(form(1).get('cancel_at')).toBe('')
    })

    it('reads an invoice\'s product from the line it charges, and sums its taxes', () => {
      const change = invoiceObject(orderState({ id: 'in_3', reason: 'subscription_update', productId: 'prod_b' }))
      const lines = change.lines as Json
      const [line] = lines.data as Json[]
      const credit = { ...line, amount: -600, pricing: { price_details: { price: 'prod_a' } } }
      expect(stripeOrderOfInvoice({ ...change, lines: { ...lines, data: [credit, line] }, total_taxes: [{ amount: 50 }, { amount: 25 }] })).toMatchObject({ id: 'in_3', productId: 'prod_b', taxAmount: 75, reason: 'subscription_update' })
      // A trial's 0.00 charges nothing: its one line names the price.
      expect(stripeOrderOfInvoice({ ...change, amount_paid: 0, lines: { ...lines, data: [{ ...credit, amount: 0 }] } })).toMatchObject({ productId: 'prod_a', amount: 0 })
      // Not paid is no order, and an unknown billing reason is no order it can read.
      expect(stripeOrderOfInvoice({ ...change, status: 'open' })).toBeNull()
      expect(stripeOrderOfInvoice({ ...change, billing_reason: 'a_reason_of_next_year' })).toBeNull()
    })

    it('takes a subscription\'s amount in the currency it bills, from its price\'s currency_options when another, and none rather than another currency\'s', () => {
      const billed = (currency: string, price: Json) => {
        const object = subscriptionObject(subscriptionState())
        const items = object.items as Json
        const [item] = items.data as Json[]
        return stripeSubscriptionOf({ ...object, currency, items: { ...items, data: [{ ...item, quantity: 2, price: { ...(item!.price as Json), ...price } }] } })
      }
      expect(billed('usd', { currency: 'usd', unit_amount: 1200 })).toMatchObject({ amount: 2400, currency: 'usd' })
      expect(billed('eur', { currency: 'usd', unit_amount: 1200, currency_options: { eur: { unit_amount: 1100 } } })).toMatchObject({ amount: 2200, currency: 'eur' })
      expect(billed('eur', { currency: 'usd', unit_amount: 1200, currency_options: undefined })).toMatchObject({ amount: null, currency: 'eur' })
    })

    it('reads the change a schedule holds by the schedule\'s own times, never a clock\'s (a test clock runs ahead)', () => {
      const at = Date.UTC(2028, 0, 1) / 1000
      const schedule = (current: Json, phases: Json[]) => ({ id: 'sub_sched_1', object: 'subscription_schedule', status: 'active', current_phase: current, phases })
      const yearly = { start_date: at - 365 * 86_400, end_date: at, items: [{ price: 'prod_a' }] }
      const monthly = { start_date: at, end_date: at + 30 * 86_400, items: [{ price: 'prod_b' }] }
      const read = (held: unknown) => stripeSubscriptionOf({ ...subscriptionObject(subscriptionState()), schedule: held })?.pendingChange
      expect(read(schedule(yearly, [yearly, monthly]))).toEqual({ productId: 'prod_b', appliesAt: at * 1000 })
      // The clock is past the change: the running phase is the second, and nothing is pending.
      expect(read(schedule(monthly, [yearly, monthly]))).toBeNull()
      // Just made from the subscription (one phase), released, or named by id only (a webhook's): none holds a change.
      expect(read(schedule(yearly, [yearly]))).toBeNull()
      expect(read({ ...schedule(yearly, [yearly, monthly]), status: 'released' })).toBeNull()
      expect(read('sub_sched_1')).toBeNull()
    })

    it('reads a dispute that names no PaymentIntent, and finds its order through the charge', async () => {
      const dispute = { ...disputeObject(refundState({ id: 'dp_1', kind: 'dispute', status: 'pending' })), payment_intent: null }
      expect(await readEvent('charge.dispute.created', dispute)).toMatchObject({ type: 'order.disputed', refund: { id: 'dp_1', orderId: null }, refetch: { kind: 'refund', id: 'dp_1' } })
      const { adapter, routes } = harness((request) => {
        if (request.url.pathname.endsWith('/disputes/dp_1')) return dispute
        if (request.url.pathname.endsWith('/charges/ch_1')) return { id: 'ch_1', object: 'charge', payment_intent: 'pi_9' }
      })
      expect(await adapter.getRefund('dp_1')).toMatchObject({ kind: 'dispute', orderId: 'pi_9', status: 'pending' })
      expect(routes()).toEqual(['GET disputes/dp_1', 'GET charges/ch_1', 'GET invoice_payments'])
    })

    it('reads what the sandbox\'s API answered (objects.json) whole', () => {
      const answer = (key: string): unknown => objects[key]
      const listed = (key: string): Json[] => (answer(key) as { data: Json[] }).data
      expect(stripeSubscriptionOf(answer('GET subscriptions/:id?expand[]=schedule&expand[]=items.data.price.currency_options'))).toMatchObject({ status: 'active', currency: 'usd', entityId: expect.any(String), pendingChange: null, updatedAt: null })
      for (const subscription of answer('GET subscriptions?status=all') as Json[]) expect(stripeSubscriptionOf(subscription), String(subscription.id)).not.toBeNull()
      expect(stripeOrderOfInvoice(answer('GET invoices/:id'))).toMatchObject({ reason: 'subscription_update', subscriptionId: expect.stringMatching(/^sub_/), entityId: expect.any(String) })
      // The paid invoices of one-time payments are the orders of the PaymentIntents that paid them.
      for (const invoice of listed('GET invoices?status=paid&expand[]=data.payments')) expect(stripeOrderOfInvoice(invoice)).toMatchObject({ id: expect.stringMatching(/^pi_/), reason: 'purchase' })
      expect(stripeOrderOfSession(listed('GET checkout/sessions?payment_intent=&expand[]=data.line_items')[0])).toMatchObject({ id: expect.stringMatching(/^pi_/), productId: expect.stringMatching(/^price_/), checkoutId: expect.stringMatching(/^cs_/) })
      for (const refund of answer('GET refunds') as Json[]) expect(stripeRefundOf(refund), String(refund.id)).not.toBeNull()
      for (const price of listed('GET prices?expand[]=data.product&expand[]=data.currency_options')) expect(stripeProductOf(price), String(price.id)).not.toBeNull()
      expect(stripeDisputeOf(disputeObject(refundState({ id: 'dp_1', kind: 'dispute', status: 'failed' })))).toMatchObject({ status: 'failed' })
    })
  })

  describe('calling', () => {
    it('opens a one-time Managed Payments checkout on the pinned API version, the entity in the metadata of the session and of its PaymentIntent', async () => {
      const { adapter, sent, form } = harness()
      await adapter.createCheckout({ productId: 'price_issue1', kind: 'one_time', entity: { id: 'ws_1', kind: 'workspace', email: 'reader@resend.dev' }, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-1', metadata: { dc_consent_v: 'v1', entity_id: 'not_mine' } })
      expect(sent[0]!.headers['stripe-version']).toBe('2026-04-22.dahlia')
      const body = form(0)
      expect(Object.fromEntries(['managed_payments[enabled]', 'mode', 'line_items[0][price]', 'customer_email', 'customer_creation', 'metadata[entity_id]', 'metadata[entity_kind]', 'payment_intent_data[metadata][entity_id]', 'payment_intent_data[metadata][dc_consent_v]'].map(key => [key, body.get(key)]))).toEqual({
        'managed_payments[enabled]': 'true',
        'mode': 'payment',
        'line_items[0][price]': 'price_issue1',
        'customer_email': 'reader@resend.dev',
        'customer_creation': 'always',
        'metadata[entity_id]': 'ws_1',
        'metadata[entity_kind]': 'workspace',
        'payment_intent_data[metadata][entity_id]': 'ws_1',
        'payment_intent_data[metadata][dc_consent_v]': 'v1',
      })
      // What Managed Payments refuses is never sent.
      for (const key of ['automatic_tax[enabled]', 'tax_id_collection[enabled]', 'payment_method_types[0]', 'invoice_creation[enabled]', 'adaptive_pricing[enabled]']) expect(body.has(key), key).toBe(false)
    })

    it('carries the entity onto a subscription with its trial, and looks a promotion code up; a code Stripe does not hold refuses the checkout', async () => {
      const { adapter, routes, form } = harness()
      await adapter.createCheckout({ productId: 'price_monthly', kind: 'subscription', entity: { id: 'ws_1', kind: 'workspace', email: 'reader@resend.dev' }, customerId: 'cus_1', successUrl: 'https://app.example/thanks', discountCode: 'LAUNCH', trialDays: 7, idempotencyKey: 'checkout-2' })
      expect(routes()).toEqual(['GET promotion_codes', 'POST checkout/sessions'])
      const body = form(1)
      expect([body.get('mode'), body.get('customer'), body.has('customer_email'), body.get('subscription_data[metadata][entity_id]'), body.get('subscription_data[trial_period_days]'), body.get('discounts[0][promotion_code]')]).toEqual(['subscription', 'cus_1', false, 'ws_1', '7', 'promo_1'])
      const missing = harness(request => request.url.pathname.endsWith('/promotion_codes') ? list() : undefined)
      const error = await missing.adapter.createCheckout({ productId: 'price_monthly', kind: 'subscription', entity: { id: 'ws_1', kind: 'workspace', email: 'reader@resend.dev' }, successUrl: 'https://app.example/thanks', discountCode: 'NOPE', idempotencyKey: 'checkout-3' }).catch((thrown: unknown) => thrown)
      expect(error).toMatchObject({ statusCode: 404, code: 'promotion_code_not_found', retryable: false })
      expect(missing.routes()).toEqual(['GET promotion_codes'])
    })

    it('shows the buyer a code field unless the checkout carries a discount or keeps codes off, as on a gift', async () => {
      const { adapter, form } = harness()
      const open = { productId: 'price_issue1', kind: 'one_time' as const, entity: { id: 'ws_1', kind: 'workspace' as const, email: 'reader@resend.dev' }, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-1' }
      await adapter.createCheckout(open)
      expect(form(0).get('allow_promotion_codes')).toBe('true')
      await adapter.createCheckout({ ...open, allowDiscountCodes: false })
      expect(form(1).has('allow_promotion_codes')).toBe(false)
      // Stripe takes discounts or the field, never both.
      await adapter.createCheckout({ ...open, discountCode: 'LAUNCH' })
      expect([form(3).has('allow_promotion_codes'), form(3).get('discounts[0][promotion_code]')]).toEqual([false, 'promo_1'])
    })

    it('ends the page of a checkout with a trial in an hour, while the trial is held for it, and leaves Stripe\'s day to any other', async () => {
      const { adapter, form } = harness()
      const open = { productId: 'price_monthly', kind: 'subscription' as const, entity: { id: 'ws_1', kind: 'workspace' as const, email: 'reader@resend.dev' }, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-1' }
      const before = Math.floor(Date.now() / 1000)
      await adapter.createCheckout({ ...open, trialDays: 7 })
      expect(Number(form(0).get('expires_at')) - before).toBeGreaterThanOrEqual(3600)
      expect(Number(form(0).get('expires_at')) - before).toBeLessThan(3660)
      await adapter.createCheckout(open)
      expect(form(1).has('expires_at')).toBe(false)
    })

    it('sends an idempotency key with a create only: never with an update, a cancellation or a portal session', async () => {
      const { adapter, sent } = harness()
      await adapter.createPortal('cus_1', { returnUrl: 'https://app.example/settings' })
      await adapter.cancelSubscription('sub_1')
      await adapter.uncancelSubscription('sub_1')
      await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'immediately' })
      expect(sent.length).toBeGreaterThan(4)
      expect(sent.filter(request => 'idempotency-key' in request.headers)).toEqual([])
    })

    it('refunds an invoice through the PaymentIntent that paid it, with Stripe\'s reason and the package\'s in the metadata', async () => {
      const { adapter, routes, sent, form } = harness()
      expect(await adapter.refundOrder({ orderId: 'in_1', amount: 500, reason: 'EU withdrawal', idempotencyKey: 'refund-1' })).toMatchObject({ orderId: 'in_1' })
      expect(routes()).toEqual(['GET invoice_payments', 'POST refunds'])
      expect(sent[0]!.url.searchParams.get('invoice')).toBe('in_1')
      expect([form(1).get('payment_intent'), form(1).get('amount'), form(1).get('reason'), form(1).get('metadata[reason]'), sent[1]!.headers['idempotency-key']]).toEqual(['pi_of_in_1', '500', 'requested_by_customer', 'EU withdrawal', 'refund-1'])
    })

    it('says why Stripe refuses a refund after a failed one, and refuses one of an order that charged nothing', async () => {
      const failedBefore = harness((request) => {
        if (request.method === 'POST') return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'A previous attempt to refund charge ch_1 failed' } }), { status: 400 })
        if (request.url.pathname.endsWith('/refunds')) return list({ ...refundObject(refundState()), status: 'failed' })
      })
      expect(await failedBefore.adapter.refundOrder({ orderId: 'pi_1', idempotencyKey: 'refund-1' }).catch((thrown: unknown) => thrown)).toMatchObject({ statusCode: 400, code: 'refund_failed_before', retryable: false })
      expect(failedBefore.routes()).toEqual(['POST refunds', 'GET refunds'])
      // Any other refusal stays as Stripe answered it.
      const other = harness(request => request.method === 'POST' ? refused(400, 'charge_already_refunded') : list())
      expect(await other.adapter.refundOrder({ orderId: 'pi_1', idempotencyKey: 'refund-1' }).catch((thrown: unknown) => thrown)).toMatchObject({ code: 'charge_already_refunded' })
      expect(other.routes()).toEqual(['POST refunds'])
      const free = harness()
      expect(await free.adapter.refundOrder({ orderId: 'cs_1', idempotencyKey: 'refund-1' }).catch((thrown: unknown) => thrown)).toMatchObject({ statusCode: 400, code: 'order_not_charged' })
      expect(free.sent).toEqual([])
    })

    it('getRefund names a subscription\'s refund by its invoice, and a one-time one by its PaymentIntent, invoiced by Managed Payments or not', async () => {
      const paidBy = (invoice: Json | null) => harness(request => request.url.pathname.endsWith('/invoice_payments') ? list(...(invoice ? [{ id: 'inpay_1', object: 'invoice_payment', invoice }] : [])) : undefined)
      const subscription = paidBy({ id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } })
      subscription.world.refund = refundState({ orderId: 'pi_9' })
      expect(await subscription.adapter.getRefund('re_1')).toMatchObject({ orderId: 'in_1' })
      expect(subscription.sent[1]!.url.searchParams.get('payment[payment_intent]')).toBe('pi_9')
      const invoiced = paidBy({ id: 'in_2', parent: null })
      invoiced.world.refund = refundState({ orderId: 'pi_2' })
      expect(await invoiced.adapter.getRefund('re_1')).toMatchObject({ orderId: 'pi_2' })
      const plain = paidBy(null)
      plain.world.refund = refundState({ orderId: 'pi_3' })
      expect(await plain.adapter.getRefund('re_1')).toMatchObject({ orderId: 'pi_3' })
    })

    it('getOrder reads a one-time order from its session, with its product, and a first invoice with the checkout that made it', async () => {
      const session = { ...sessionObject(orderState({ id: 'pi_1', subscriptionId: null, reason: 'purchase', checkoutId: 'cs_1', productId: null, metadata: {} })), line_items: list({ id: 'li_1', object: 'item', price: { id: 'price_pack', object: 'price' } }) }
      const oneTime = harness(request => request.url.pathname.endsWith('/checkout/sessions') ? list(session) : undefined)
      expect(await oneTime.adapter.getOrder('pi_1')).toMatchObject({ id: 'pi_1', productId: 'price_pack', checkoutId: 'cs_1', reason: 'purchase', updatedAt: null })
      expect(oneTime.sent[0]!.url.searchParams.get('payment_intent')).toBe('pi_1')
      const missing = harness(request => request.url.pathname.endsWith('/checkout/sessions') ? list() : undefined)
      expect(await missing.adapter.getOrder('pi_1').catch((thrown: unknown) => thrown)).toMatchObject({ statusCode: 404 })
      const first = harness(request => request.url.pathname.endsWith('/checkout/sessions') ? list({ id: 'cs_sub', object: 'checkout.session' }) : undefined)
      first.world.order = orderState({ reason: 'subscription_create' })
      expect(await first.adapter.getOrder('ord_1')).toMatchObject({ id: 'ord_1', reason: 'subscription_create', checkoutId: 'cs_sub' })
      expect(first.routes()).toEqual(['GET invoices/ord_1', 'GET checkout/sessions'])
    })

    it('dates a one-time order by its charge, not by the hour its checkout was opened', async () => {
      const opened = Date.UTC(2026, 11, 2, 9)
      const paid = opened + 23 * 3600_000
      const order = async (paymentIntent: Json | string | null) => {
        const session = { ...sessionObject(orderState({ id: 'pi_1', subscriptionId: null, reason: 'purchase', checkoutId: 'cs_1', metadata: {} })), created: seconds(opened), payment_intent: paymentIntent }
        const run = harness(request => /\/checkout\/sessions$/.test(request.url.pathname) ? list(session) : request.url.pathname.endsWith('/checkout/sessions/cs_1') ? session : undefined)
        const { id, paidAt } = await run.adapter.getOrder(paymentIntent ? 'pi_1' : 'cs_1')
        return { id, paidAt, expanded: [...run.sent[0]!.url.searchParams].flatMap(([key, value]) => key.startsWith('expand') ? [value] : []) }
      }
      expect(await order({ id: 'pi_1', object: 'payment_intent', latest_charge: { id: 'ch_1', object: 'charge', created: seconds(paid) } })).toEqual({ id: 'pi_1', paidAt: paid, expanded: ['data.line_items', 'data.payment_intent.latest_charge'] })
      // Nothing was charged: the checkout has no other time that never moves.
      expect(await order(null)).toMatchObject({ id: 'cs_1', paidAt: opened })
    })

    it('getSubscription reads the schedule and the price\'s currency_options with the subscription', async () => {
      const { adapter, sent } = harness()
      await adapter.getSubscription('sub_1')
      expect([sent[0]!.url.searchParams.get('expand[0]'), sent[0]!.url.searchParams.get('expand[1]')]).toEqual(['schedule', 'items.data.price.currency_options'])
    })

    it('Stripe: a schedule is released only after the update succeeded (#282)', async () => {
      const update = (answer: (request: SentRequest) => unknown) => {
        const run = harness(request => request.method === 'POST' && request.url.pathname.endsWith('/subscriptions/sub_1') ? answer(request) : undefined)
        run.world.subscription = scheduledState
        return run
      }
      // Refused: the schedule, and the change it holds, stay.
      const declined = update(() => refused(402, 'card_declined'))
      expect(await declined.adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_c', proration: 'immediately' }).catch((thrown: unknown) => thrown)).toBeInstanceOf(BillingHttpError)
      expect(declined.routes()).toEqual(['GET subscriptions/sub_1', 'POST subscriptions/sub_1'])
      // Held until its invoice is paid (`pending_if_incomplete`): refused as not paid, the plan and its schedule kept.
      const pending = update(() => ({ ...subscriptionObject(scheduledState, { expanded: true }), pending_update: { expires_at: seconds(NOW + DAY), subscription_items: [{ id: 'si_1', price: 'prod_c' }] } }))
      await expect(pending.adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_c', proration: 'immediately' })).rejects.toMatchObject({ data: { code: 'not_ready', reason: 'not_paid' } })
      expect(pending.routes()).toEqual(['GET subscriptions/sub_1', 'POST subscriptions/sub_1'])
      // Made: then the schedule goes, and the subscription is read again without it.
      const made = update(() => undefined)
      await made.adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_c', proration: 'immediately' })
      expect(made.routes()).toEqual(['GET subscriptions/sub_1', 'POST subscriptions/sub_1', 'POST subscription_schedules/sub_sched_1/release', 'GET subscriptions/sub_1'])
      const body = made.form(1)
      expect([body.get('items[0][price]'), body.get('proration_behavior'), body.get('payment_behavior')]).toEqual(['prod_c', 'always_invoice', 'pending_if_incomplete'])
      expect(body.get('items[0][id]')).toMatch(/^si_/)
    })

    it('schedules a change for the period\'s end on a schedule made from the subscription: the running price to the period\'s end, then the new one for a period of its own', async () => {
      const { adapter, routes, form } = harness(request => request.url.pathname.endsWith('/prices/prod_y') ? { id: 'prod_y', object: 'price', recurring: { interval: 'year', interval_count: 1 } } : undefined)
      await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_y', proration: 'next_period' })
      expect(routes()).toEqual(['GET subscriptions/sub_1', 'GET prices/prod_y', 'POST subscription_schedules', 'POST subscription_schedules/sub_sched_1', 'GET subscriptions/sub_1'])
      expect(form(2).get('from_subscription')).toBe('sub_1')
      const phases = form(3)
      expect([phases.get('end_behavior'), phases.get('proration_behavior')]).toEqual(['release', 'none'])
      expect([phases.get('phases[0][items][0][price]'), phases.get('phases[0][end_date]'), phases.get('phases[1][items][0][price]'), phases.get('phases[1][duration][interval]')]).toEqual(['prod_a', String(seconds(P2)), 'prod_y', 'year'])
      // The currency is the running phase's, as the schedule made from the subscription holds it.
      expect([phases.get('phases[0][metadata][entity_id]'), phases.get('phases[1][metadata][entity_id]'), phases.get('phases[0][currency]'), phases.get('phases[1][currency]')]).toEqual(['entity_1', 'entity_1', 'usd', 'usd'])
    })

    it('carries the subscription\'s discounts onto both phases of a scheduled change, and a running trial to its end', () => {
      const trialEnd = seconds(P2)!
      const subscription = { ...subscriptionObject(subscriptionState({ status: 'trialing', trialEnd: P2 })), discounts: ['di_1', { id: 'di_2' }] }
      const schedule = { id: 'sub_sched_1', current_phase: { start_date: seconds(subscriptionState().currentPeriodStart), end_date: trialEnd }, phases: [{ start_date: seconds(subscriptionState().currentPeriodStart), end_date: trialEnd, currency: 'eur' }] }
      const phases = stripeChangePhases(subscription, schedule, { id: 'prod_y', recurring: { interval: 'year', interval_count: 1 } })
      expect(phases?.map(phase => [phase.discounts, phase.trial_end])).toEqual([[[{ discount: 'di_1' }, { discount: 'di_2' }], trialEnd], [[{ discount: 'di_1' }, { discount: 'di_2' }], undefined]])
      expect(stripeChangePhases(subscription, schedule, {})).toBeNull()
    })

    it('a cancellation, and its take-back, release a schedule first, as Stripe refuses either on a subscription a schedule manages; at once is a DELETE', async () => {
      const { adapter, world, routes, form } = harness()
      world.subscription = scheduledState
      await adapter.cancelSubscription('sub_1', { reason: 'too_expensive', comment: 'later' })
      await adapter.uncancelSubscription('sub_1')
      await adapter.cancelSubscription('sub_1', { immediately: true })
      expect(routes()).toEqual(['GET subscriptions/sub_1', 'POST subscription_schedules/sub_sched_1/release', 'POST subscriptions/sub_1', 'GET subscriptions/sub_1', 'POST subscription_schedules/sub_sched_1/release', 'POST subscriptions/sub_1', 'DELETE subscriptions/sub_1'])
      expect([form(2).get('cancel_at_period_end'), form(2).get('cancellation_details[feedback]'), form(2).get('cancellation_details[comment]'), form(5).get('cancel_at_period_end')]).toEqual(['true', 'too_expensive', 'later', 'false'])
      expect(stripeCancellationDetails({ reason: 'moving abroad' })).toEqual({ feedback: 'other', comment: 'moving abroad' })
      expect(stripeCancellationDetails(undefined)).toBeUndefined()
    })

    it('links an invoice, a Managed Payments invoice of a one-time payment, or a charge\'s receipt; pending while a draft or with no receipt yet', async () => {
      const invoiced = harness(request => request.url.pathname.endsWith('/invoice_payments') && request.url.searchParams.get('payment[payment_intent]') === 'pi_invoiced' ? list({ id: 'inpay_1', object: 'invoice_payment', invoice: { id: 'in_mp', object: 'invoice', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/mp' } }) : undefined)
      expect(await invoiced.adapter.getInvoice('in_1')).toEqual({ state: 'ready', url: 'https://invoice.stripe.com/i/test_1', kind: 'link' })
      expect(await invoiced.adapter.getInvoice('pi_invoiced')).toEqual({ state: 'ready', url: 'https://invoice.stripe.com/i/mp', kind: 'link' })
      invoiced.world.invoiceReady = false
      expect(await invoiced.adapter.getInvoice('in_1')).toEqual({ state: 'pending' })
      const receipt = harness(request => request.url.pathname.endsWith('/payment_intents/pi_1') ? { id: 'pi_1', latest_charge: { receipt_url: 'https://pay.stripe.com/receipts/1' } } : undefined)
      expect(await receipt.adapter.getInvoice('pi_1')).toEqual({ state: 'ready', url: 'https://pay.stripe.com/receipts/1', kind: 'link' })
      const none = harness(request => request.url.pathname.endsWith('/payment_intents/pi_1') ? { id: 'pi_1', latest_charge: {} } : undefined)
      expect(await none.adapter.getInvoice('pi_1')).toEqual({ state: 'pending' })
      const free = harness()
      expect(await free.adapter.getInvoice('cs_1')).toEqual({ state: 'pending' })
      expect(free.sent).toEqual([])
    })

    it('has no pause, no resume and no signed redirect under Managed Payments', async () => {
      const { adapter, sent } = harness()
      await expect(adapter.resumeSubscription('sub_1')).rejects.toBeInstanceOf(BillingUnsupportedError)
      expect(adapter.rotateSecret).toBeUndefined()
      expect(sent).toEqual([])
    })

    it('customers.delete counts a customer already gone as deleted, and keeps any other refusal', async () => {
      const gone = harness(() => refused(404, 'resource_missing'))
      await expect(gone.adapter.customers.delete('cus_1')).resolves.toBeUndefined()
      const down = harness(() => refused(500, 'api_error'))
      await expect(down.adapter.customers.delete('cus_1')).rejects.toMatchObject({ statusCode: 500, retryable: true })
    })

    it('customers.handOver changes the address while it is the last owner\'s, and leaves one somebody chose', async () => {
      const answering = (email: string) => harness(request => request.url.pathname.endsWith('/customers/cus_1') ? { id: 'cus_1', object: 'customer', email } : undefined)
      const theirs = answering('Ada@example.com')
      await theirs.adapter.customers.handOver!('cus_1', { email: 'grace@example.com', name: 'Grace', from: 'ada@example.com' })
      expect(theirs.routes()).toEqual(['GET customers/cus_1', 'POST customers/cus_1'])
      expect(Object.fromEntries(theirs.form(-1))).toEqual({ email: 'grace@example.com' })
      const chosen = answering('billing@acme.example')
      await chosen.adapter.customers.handOver!('cus_1', { email: 'grace@example.com', name: 'Grace', from: 'ada@example.com' })
      expect(chosen.routes()).toEqual(['GET customers/cus_1'])
    })

    it('customers.known tells a customer of this account from another\'s and from one deleted here', async () => {
      expect(await harness(() => ({ id: 'cus_1', object: 'customer' })).adapter.customers.known('cus_1')).toBe(true)
      expect(await harness(() => ({ id: 'cus_1', object: 'customer', deleted: true })).adapter.customers.known('cus_1')).toBe(false)
      expect(await harness(() => refused(404, 'resource_missing')).adapter.customers.known('cus_1')).toBe(false)
      await expect(harness(() => refused(401, 'api_error')).adapter.customers.known('cus_1')).rejects.toMatchObject({ statusCode: 401 })
    })

    it('webhooks.ensure pins a new endpoint to the adapter\'s API version, and answers its secret only when it made it', async () => {
      const { adapter, world, form } = harness()
      const webhooks = adapter.webhooks
      if (!webhooks) throw new Error('Stripe makes endpoints.')
      expect(await webhooks.ensure('https://app.example/billing/events', STRIPE_WEBHOOK_EVENTS)).toEqual({ id: 'we_1', secret: 'made-up' })
      expect(form(1).get('api_version')).toBe('2026-04-22.dahlia')
      expect(await webhooks.ensure('https://app.example/billing/events', STRIPE_WEBHOOK_EVENTS)).toEqual({ id: 'we_1', secret: null })
      expect(world.endpoints).toHaveLength(1)
    })

    it('a list it cannot read fails, and an answer that is no list is no answer', async () => {
      const { adapter } = harness(request => request.url.pathname.endsWith('/invoices') ? { object: 'list' } : undefined)
      await expect(adapter.listOrders('cus_1')).rejects.toBeInstanceOf(ProviderAnswerError)
    })
  })
})

describe('stripe, the catalog\'s discounts', () => {
  const price = (id: string, key: string): World['products'][number] => ({ id, key, name: key, archived: false, interval: 'month', prices: [{ currency: 'eur', amount: 699 }], trialDays: null })
  /** The adapter over a Stripe that sells `pro` and `max`, each price on a product of its own. */
  function selling() {
    const made = harness()
    made.world.products = [price('price_pro', 'pro'), price('price_max', 'max')]
    return { ...made, discounts: made.adapter.discounts!, coupons: () => made.world.objects.coupons ?? [], codes: () => (made.world.objects.promotion_codes ?? []).map(code => [code.code, code.active, (code.promotion as Json).coupon]) }
  }
  const beta = { key: 'beta30', name: 'Beta', code: 'BETA30', percentOff: 30, duration: 'forever' as const, maxRedemptions: 500, endsAt: Date.UTC(2027, 2, 31), productIds: ['price_pro'] }

  it('makes a coupon for the prices\' products and a promotion code of it, both tagged as the sync\'s', async () => {
    const { discounts, coupons, codes } = selling()
    const made = await discounts.upsert(beta)
    expect(made).toMatchObject({ ...beta, id: 'coupon_1', managed: true, months: null, startsAt: null, redemptions: 0 })
    expect(coupons()[0]).toMatchObject({ percent_off: 30, duration: 'forever', max_redemptions: 500, redeem_by: Date.UTC(2027, 2, 31) / 1000, applies_to: { products: ['prod_of_price_pro'] }, metadata: { key: 'beta30', managedBy: 'nuxt-backend' } })
    expect(codes()).toEqual([['BETA30', true, 'coupon_1']])
  })

  it('takes a fixed amount off in every currency it names', async () => {
    const { discounts, coupons } = selling()
    const made = await discounts.upsert({ key: 'five', name: 'Five off', amountOff: { eur: 500, usd: 600 }, productIds: ['price_pro'] })
    expect(coupons()[0]).toMatchObject({ currency: 'eur', amount_off: 500, currency_options: { usd: { amount_off: 600 } }, duration: 'once' })
    expect(made).toMatchObject({ amountOff: { eur: 500, usd: 600 }, percentOff: null, code: null })
  })

  it('makes a new coupon for a term a coupon keeps, the redemptions counted on, the old one\'s code off', async () => {
    const { discounts, coupons, codes } = selling()
    const made = await discounts.upsert({ ...beta, perCustomer: 1 })
    coupons()[0]!.times_redeemed = 120
    const longer = await discounts.upsert({ id: made.id, key: 'beta30', endsAt: Date.UTC(2027, 3, 30), metadata: { product: 'pro' } })
    expect(longer).toMatchObject({ id: 'coupon_2', code: 'BETA30', maxRedemptions: 500, redemptions: 120, endsAt: Date.UTC(2027, 3, 30) })
    expect(coupons()[1]).toMatchObject({ max_redemptions: 380 })
    expect(codes()).toEqual([['BETA30', false, 'coupon_1'], ['BETA30', true, 'coupon_2']])
    // The old coupon is out of the list, and still there for whoever holds it.
    expect((await discounts.list()).map(({ id }) => id)).toEqual(['coupon_2'])
    expect(coupons()).toHaveLength(2)
    // The limit per customer goes on with it, and changes without a new coupon.
    expect(longer.perCustomer).toBe(1)
    expect(await discounts.upsert({ id: 'coupon_2', key: 'beta30', perCustomer: null })).toEqual({ ...longer, perCustomer: null, metadata: expect.not.objectContaining({ per_customer: '1' }) })
  })

  it('keeps the coupon for the same months, whatever duration the write names with them', async () => {
    const { discounts, coupons } = selling()
    const made = await discounts.upsert({ ...beta, duration: 'once', months: 3 })
    expect(made.duration).toBe('repeating')
    expect((await discounts.upsert({ ...beta, id: made.id, duration: 'once', months: 3 })).id).toBe(made.id)
    expect(coupons()).toHaveLength(1)
  })

  it('keeps the coupon for a new name or code, and turns the old code off', async () => {
    const { discounts, codes } = selling()
    const made = await discounts.upsert(beta)
    expect(await discounts.upsert({ id: made.id, key: 'beta30', name: 'Beta testers', code: 'TESTERS' })).toEqual({ ...made, name: 'Beta testers', code: 'TESTERS' })
    expect(codes()).toEqual([['BETA30', false, 'coupon_1'], ['TESTERS', true, 'coupon_1']])
  })

  it('retires a discount by its tag and its code: a coupon cannot be ended without being deleted', async () => {
    const { discounts, coupons, codes } = selling()
    await discounts.retire!(await discounts.upsert(beta))
    expect(await discounts.list()).toMatchObject([{ id: 'coupon_1', key: 'beta30', managed: true, code: null, metadata: { retired: 'true' } }])
    expect([coupons().length, codes()]).toEqual([1, [['BETA30', false, 'coupon_1']]])
  })

  it('refuses what a coupon cannot say: a price Stripe does not list, one of two prices on a product, a spent cap', async () => {
    const { discounts, coupons, sent, world } = selling()
    await expect(discounts.upsert({ ...beta, productIds: ['price_gone'] })).rejects.toThrow('price_gone')
    expect(sent.filter(request => request.method !== 'GET')).toEqual([])
    const made = await discounts.upsert(beta)
    coupons()[0]!.times_redeemed = 500
    await expect(discounts.upsert({ id: made.id, key: 'beta30', endsAt: Date.UTC(2027, 3, 30) })).rejects.toThrow('redeemed 500 times')
    // A dry run asks the same first. A new name or code keeps the coupon, whatever is left of its cap.
    const [used] = await discounts.list()
    await expect(discounts.check!(used, { id: made.id, key: 'beta30', endsAt: Date.UTC(2027, 3, 30) })).rejects.toThrow('redeemed 500 times')
    await discounts.check!(used, { id: made.id, key: 'beta30', name: 'Beta testers', code: 'TESTERS' })
    await discounts.check!(used, { id: made.id, key: 'beta30', maxRedemptions: 501 })
    await discounts.check!(undefined, beta)
    expect(world.objects.coupons).toHaveLength(1)
    const shared = harness((request) => {
      if (request.method !== 'GET' || !request.url.pathname.endsWith('/prices')) return undefined
      return list({ id: 'price_pro', lookup_key: 'pro', product: 'prod_1' }, { id: 'price_pro_year', lookup_key: 'pro:year', product: 'prod_1' })
    })
    await expect(shared.adapter.discounts!.upsert(beta)).rejects.toThrow('price_pro_year')
  })

  it('refuses a checkout to a customer who redeemed it as often as the catalog lets one, an earlier coupon of its key included', async () => {
    const redeemed = (id: string, coupon: Json): Json => ({ ...base.invoice.data.object, id: `in_${id}`, discounts: [{ id, source: { type: 'coupon', coupon } }] })
    const invoices: Json[] = []
    const { adapter, world, routes } = harness(request => request.url.pathname.endsWith('/invoices') ? list(...invoices) : undefined)
    world.objects.coupons = [{ id: 'coupon_2', metadata: { key: 'beta30', per_customer: '1' } }, { id: 'coupon_free', metadata: {} }]
    const open = { productId: 'price_pro', kind: 'subscription' as const, entity: { id: 'ws_1', kind: 'workspace' as const, email: 'reader@resend.dev' }, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-1', customerId: 'cus_1' }
    invoices.push(redeemed('di_other', { id: 'coupon_9', metadata: { key: 'other' } }))
    await adapter.createCheckout({ ...open, discountId: 'coupon_2' })
    invoices.push(redeemed('di_1', { id: 'coupon_1', metadata: { key: 'beta30' } }))
    await expect(adapter.createCheckout({ ...open, discountId: 'coupon_2' })).rejects.toMatchObject({ statusCode: 400, code: 'discount_used_up', retryable: false })
    // A promotion code's id reads the coupon behind it.
    const byCode = harness(request => request.url.pathname.endsWith('/invoices') ? list(...invoices) : request.url.pathname.endsWith('/promotion_codes/promo_7') ? { id: 'promo_7', promotion: { coupon: { id: 'coupon_2', metadata: { key: 'beta30', per_customer: '1' } } } } : undefined)
    await expect(byCode.adapter.createCheckout({ ...open, discountId: 'promo_7' })).rejects.toMatchObject({ code: 'discount_used_up' })
    // No customer yet, or no limit: nothing to count.
    const before = routes().length
    await adapter.createCheckout({ ...open, customerId: undefined, discountId: 'coupon_2' })
    await adapter.createCheckout({ ...open, discountId: 'coupon_free' })
    expect(routes().slice(before)).not.toContain('GET invoices')
  })

  it('puts a discount on a subscription, takes it off, and writes a scheduled change again with it', async () => {
    const { adapter, world, routes, form } = harness()
    await adapter.applyDiscount!('sub_1', 'coupon_1')
    expect(form(-1).get('discounts[0][coupon]')).toBe('coupon_1')
    await adapter.applyDiscount!('sub_1', null)
    expect(form(-1).get('discounts')).toBe('')
    world.subscription = scheduledState
    await adapter.applyDiscount!('sub_1', 'coupon_1')
    expect(routes().slice(2)).toEqual(['POST subscriptions/sub_1', 'GET prices/prod_b', 'POST subscription_schedules/sub_sched_1', 'GET subscriptions/sub_1'])
  })
})

describe('stripe, a price in several currencies', () => {
  const held = (prices: Array<{ currency: string, amount: number, taxBehavior?: 'inclusive' | 'exclusive' }>) => ({ id: 'price_1', key: 'pro', name: 'Pro', archived: false, interval: 'month' as const, prices, trialDays: null })
  const wanted = { interval: 'month' as const, prices: [{ currency: 'eur', amount: 699, taxBehavior: 'inclusive' as const }, { currency: 'usd', amount: 799, taxBehavior: 'inclusive' as const }] }

  it('makes one price: the first currency its own, the others its options, the tax included in each', async () => {
    const { adapter, sent } = harness()
    await adapter.catalog.upsert({ key: 'pro', name: 'Pro', ...wanted })
    const form = new URLSearchParams(sent.at(-1)?.body)
    expect(Object.fromEntries(form)).toMatchObject({ 'currency': 'eur', 'unit_amount': '699', 'tax_behavior': 'inclusive', 'currency_options[usd][unit_amount]': '799', 'currency_options[usd][tax_behavior]': 'inclusive' })
  })

  it('opens the checkout in the currency asked for', async () => {
    const { adapter, form } = harness()
    await adapter.createCheckout({ productId: 'price_1', kind: 'subscription', currency: 'usd', entity: { id: 'ws_1', kind: 'workspace', email: 'reader@resend.dev' }, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-1' })
    expect(form(0).get('currency')).toBe('usd')
  })

  it('adds a currency and a tax treatment in place, and needs a new price for one that moved or went', () => {
    expect(heldPriceChange(held([{ currency: 'eur', amount: 699 }]), wanted)).toEqual({ tax_behavior: 'inclusive', currency_options: { usd: { unit_amount: 799, tax_behavior: 'inclusive' } } })
    expect(heldPriceChange(held([{ currency: 'eur', amount: 699, taxBehavior: 'inclusive' }, { currency: 'usd', amount: 799, taxBehavior: 'inclusive' }]), wanted)).toEqual({})
    // The account's own setting: a price that has none is as the catalog asks.
    expect(heldPriceChange(held([{ currency: 'eur', amount: 699 }]), { interval: 'month', prices: [{ currency: 'eur', amount: 699, taxBehavior: 'location' }] })).toEqual({})
    for (const prices of [
      [{ currency: 'eur', amount: 799 }],
      [{ currency: 'usd', amount: 799 }],
      [{ currency: 'eur', amount: 699, taxBehavior: 'exclusive' as const }],
      [{ currency: 'eur', amount: 699 }, { currency: 'gbp', amount: 599 }],
    ]) expect(heldPriceChange(held(prices), wanted)).toBeNull()
  })

  it('reads a price\'s tax treatment in each currency, and none for one that leaves it to the account', () => {
    const read = (tax: string) => stripeProductOf({ id: 'price_1', active: true, currency: 'eur', unit_amount: 699, tax_behavior: tax, currency_options: { usd: { unit_amount: 799, tax_behavior: tax } }, product: { name: 'Pro' } })?.prices
    expect(read('inclusive')).toEqual([{ currency: 'eur', amount: 699, taxBehavior: 'inclusive' }, { currency: 'usd', amount: 799, taxBehavior: 'inclusive' }])
    expect(read('unspecified')).toEqual([{ currency: 'eur', amount: 699 }, { currency: 'usd', amount: 799 }])
  })
})

describe('every page of a list', () => {
  it('follows the cursor to the last page, and fails a list whose cursor comes back: Stripe\'s `has_more` with the same last id', async () => {
    const pages: Record<string, { items: string[], next: string | null }> = { first: { items: ['a', 'b'], next: 'b' }, b: { items: ['c'], next: null } }
    expect(await everyPage('stripe', 'price list', async cursor => pages[cursor ?? 'first']!)).toEqual(['a', 'b', 'c'])
    let calls = 0
    const looping = everyPage('stripe', 'price list', async () => {
      calls += 1
      return { items: ['a'], next: 'a' }
    })
    await expect(looping).rejects.toBeInstanceOf(ProviderAnswerError)
    expect(calls).toBe(2)
  })
})

describe('stripe, the tax code Managed Payments asks of each product', () => {
  const pack = { key: 'credits900', name: '500 credits', interval: null, prices: [{ currency: 'usd', amount: 900 }], trialDays: null }
  const taxCodes = (made: ReturnType<typeof harness>, route: string) => made.sent.filter(request => `${request.method} ${request.url.pathname.slice(4)}` === route).map(request => new URLSearchParams(request.body).get('tax_code'))
  const heldWith = (taxCode: string | null) => harness(request => request.method === 'GET' && request.url.pathname === '/v1/prices/price_held'
    ? new Response(JSON.stringify({ id: 'price_held', object: 'price', active: true, currency: 'usd', unit_amount: 900, lookup_key: 'credits900', recurring: null, product: { id: 'prod_held', object: 'product', active: true, name: '500 credits', tax_code: taxCode } }))
    : undefined)

  it('gives a new product the account\'s own', async () => {
    const made = harness()
    await made.adapter.catalog.upsert(pack)
    expect(taxCodes(made, 'POST products')).toEqual(['txcd_10103000'])
  })

  it('gives it to a product that has none, and leaves the one a product has', async () => {
    const without = heldWith(null)
    await without.adapter.catalog.upsert({ ...pack, id: 'price_held' })
    expect(taxCodes(without, 'POST products/prod_held')).toEqual(['txcd_10103000'])

    const own = heldWith('txcd_10105001')
    await own.adapter.catalog.upsert({ ...pack, id: 'price_held' })
    expect(taxCodes(own, 'POST products/prod_held')).toEqual([null])
    expect(own.routes()).not.toContain('GET tax/settings')
  })

  it('makes no product where the account has none, and says where to choose it', async () => {
    const { adapter, routes } = harness(request => request.url.pathname === '/v1/tax/settings' ? new Response(JSON.stringify({ object: 'tax.settings', defaults: { tax_code: null } })) : undefined)
    await expect(adapter.catalog.upsert(pack)).rejects.toThrow(/no default tax code.*dashboard\.stripe\.com\/settings\/tax/)
    expect(routes()).not.toContain('POST products')
  })
})

it('says of a price billed in another period how often it is, as Stripe and Dodo count it', () => {
  const read = (recurring: Json | null) => stripeProductOf({ id: 'price_1', currency: 'usd', unit_amount: 900, active: true, recurring, product: { name: 'Support' } })
  expect(read({ interval: 'month', interval_count: 3 })).toMatchObject({ interval: null, otherPeriod: 'every 3 months' })
  expect(read({ interval: 'week', interval_count: 1 })).toMatchObject({ interval: null, otherPeriod: 'every week' })
  for (const [recurring, interval] of [[{ interval: 'year', interval_count: 1 }, 'year'], [null, null]] as const) expect([read(recurring)?.interval, read(recurring)?.otherPeriod]).toEqual([interval, undefined])
  expect(billedEvery('Day', 1)).toEqual({ interval: null, otherPeriod: 'every day' })
})

describe('stripe, adopting a price sold before (review of A3b1)', () => {
  it('gives the price the catalog key as its lookup key, and makes no new price when nothing else differs', async () => {
    const { adapter, world, routes } = harness()
    world.products.push({ id: 'price_studio', key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    const adopted = await adapter.catalog.upsert({ id: 'price_studio', key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    expect(adopted).toMatchObject({ id: 'price_studio', key: 'studio' })
    expect(routes()).not.toContain('POST prices')
    expect((await adapter.catalog.list()).find(product => product.id === 'price_studio')?.key).toBe('studio')
  })

  it('finds a product a run made whose price then failed by its key, and prices it instead of making a second', async () => {
    let failPrice = true
    const { adapter, routes } = harness(request => request.method === 'POST' && request.url.pathname === '/v1/prices' && failPrice ? new Response(JSON.stringify({ error: { type: 'api_error' } }), { status: 500 }) : undefined)
    const wanted = { key: 'credits500', name: '500 credits', interval: null, prices: [{ currency: 'usd', amount: 900 }], trialDays: null }
    await expect(adapter.catalog.upsert(wanted)).rejects.toThrow()
    failPrice = false
    await adapter.catalog.upsert(wanted)
    expect(routes().filter(route => route === 'POST products')).toHaveLength(1)
    expect(routes()).toContain('GET products/search')
  })
})
