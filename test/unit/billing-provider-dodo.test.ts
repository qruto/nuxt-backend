import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Webhook } from 'standardwebhooks'
import { describe, expect, it } from 'vitest'
import { createDodoProvider, DODO_WEBHOOK_EVENTS } from '../../src/convex/billing/providers/dodo/index'
import { readDodoDiscount } from '../../src/convex/billing/providers/dodo/discounts'
import { readDodoOrder, readDodoRefund, readDodoSubscription } from '../../src/convex/billing/providers/dodo/read'
import type { ProviderEvent, ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { ProviderAnswerError, BillingHttpError, BillingUnsupportedError } from '../../src/convex/billing/providers/types'
import { fakeCredential, signingSecret } from '../helpers/secrets'
import { claimData, describeProvider, memoryPipeline, orderState, refundState, subscriptionState } from './billing-provider-suite'
import type { EventCase, ProviderFixtures, SentRequest, World } from './billing-provider-suite'

// Dodo Payments under the conformance suite, and then on the wire.
//
// The API's objects are the test host's own: test/fixtures/billing/dodo/*.json
// holds what `GET /subscriptions`, `/payments`, `/payments/{id}/line-items`,
// `/refunds`, `/customers` and `/products` answered on 2026-12-10, scrubbed.
// Dodo has no API that lists the deliveries it sent, so no webhook body
// could be recorded: every one here is the documented envelope
// (`{ business_id, type, timestamp, data }`, `data` the object as the API
// returns it) around a recorded object, and is marked `recorded: false`.
// The business holds no dispute: those are built from the API's schema.

type Json = Record<string, unknown>

const fixture = <T>(file: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/billing/dodo/${file}.json`, import.meta.url)), 'utf8')) as T
const subscriptions = fixture<{ read: Json[], list: Json[] }>('subscriptions')
const payments = fixture<{ read: Json[], list: Json[], lineItems: Record<string, Json> }>('payments')
const refunds = fixture<{ read: Json[] }>('refunds')
const catalog = fixture<{ customers: Json[], products: Json[] }>('catalog')

const one = (items: Json[], where: (item: Json) => boolean, what: string): Json => {
  const found = items.find(where)
  if (!found) throw new Error(`The fixtures hold no ${what}.`)
  return found
}
const text = (value: unknown): string => String(value)
const time = (value: unknown): number => Date.parse(String(value))
const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString()
const DAY = 86_400_000

/** The recorded subscriptions: one bought with a day's trial and charged since, a yearly one with a plan change scheduled, one cancelled, and a plain monthly one. */
const sub = {
  trial: one(subscriptions.read, item => item.trial_period_days === 1, 'subscription with a trial'),
  yearly: one(subscriptions.read, item => item.scheduled_change !== null, 'subscription with a scheduled change'),
  cancelled: one(subscriptions.read, item => item.status === 'cancelled', 'cancelled subscription'),
  monthly: one(subscriptions.read, item => item.status === 'active' && item.trial_period_days === 0 && item.scheduled_change === null, 'plain subscription'),
}
const ofTrial = (item: Json): boolean => item.subscription_id === sub.trial.subscription_id
/** The recorded payments, oldest first: the API answers newest first, and the trial's story ran twice (two failed renewals, each paid by a new card). */
const paidInOrder = [...payments.read].sort((a, b) => time(a.created_at) - time(b.created_at))
/** The recorded payments, by what each one was: the first of each kind. */
const pay = {
  trialStart: one(paidInOrder, item => ofTrial(item) && item.charge_type === 'new', 'payment of a trial\'s start'),
  renewal: one(paidInOrder, item => item.charge_type === 'renewal' && item.status === 'succeeded', 'paid renewal'),
  failedRenewal: one(paidInOrder, item => item.charge_type === 'renewal' && item.status === 'failed', 'failed renewal'),
  cardSaved: one(paidInOrder, item => item.is_update_payment_method === true && item.total_amount === 0, 'card update of 0'),
  recovery: one(paidInOrder, item => item.is_update_payment_method === true && item.total_amount !== 0, 'card update that paid a renewal'),
  planChange: one(paidInOrder, item => item.charge_type === 'plan_change', 'plan change'),
  oneTime: one(paidInOrder, item => item.subscription_id === null && item.refund_status === null, 'one-time payment'),
}
const STUDIO = text(sub.monthly.product_id)
const STUDIO_YEARLY = text(sub.yearly.product_id)

const envelope = (type: string, payloadType: string, data: Json, at: number): string => JSON.stringify({ business_id: sub.monthly.brand_id, type, timestamp: iso(at), data: { payload_type: payloadType, ...data } })

/** The package's statuses in Dodo's words. A trial has none: it is an `active` subscription in an uncharged first period. */
const DODO_WORD: Record<ProviderSubscription['status'], string> = { incomplete: 'pending', trialing: 'active', active: 'active', past_due: 'on_hold', paused: 'paused', ended: 'cancelled' }

/** The recorded monthly subscription in another state. */
function subscriptionData(state: ProviderSubscription): Json {
  // A trial is `trial_period_days` from the creation; without one the subscription was made when its period began.
  const trialDays = state.trialEnd === null ? 0 : Math.max(1, Math.round((state.trialEnd - state.currentPeriodStart) / DAY))
  const createdAt = state.trialEnd === null ? state.currentPeriodStart : state.trialEnd - trialDays * DAY
  return {
    ...sub.monthly,
    subscription_id: state.id,
    customer: { ...(sub.monthly.customer as Json), customer_id: state.customerId },
    product_id: state.productId,
    status: DODO_WORD[state.status],
    created_at: iso(createdAt),
    previous_billing_date: iso(state.currentPeriodStart),
    // A trial's first charge is its end; a cancelled subscription keeps the date it would have been charged next.
    next_billing_date: iso(state.status === 'trialing' ? state.trialEnd : state.currentPeriodEnd ?? state.currentPeriodStart + 30 * DAY),
    trial_period_days: trialDays,
    cancel_at_next_billing_date: state.cancelAtPeriodEnd,
    cancelled_at: iso(state.endedAt),
    recurring_pre_tax_amount: state.amount,
    currency: state.currency?.toUpperCase(),
    scheduled_change: state.pendingChange ? { ...(sub.yearly.scheduled_change as Json), product_id: state.pendingChange.productId, effective_at: iso(state.pendingChange.appliesAt) } : null,
    ...(state.resumesAt === null ? {} : { resumes_at: iso(state.resumesAt), pause_at_next_billing_date: state.status !== 'paused' }),
    metadata: claimData(state),
  }
}

const CHARGE_TYPE: Record<ProviderOrder['reason'], string | null> = { purchase: null, subscription_create: 'new', subscription_cycle: 'renewal', subscription_update: 'plan_change' }

/** The recorded renewal's payment as another order: a subscription's charge has service periods and no cart, a one-time purchase a cart and no period. */
function paymentData(order: ProviderOrder): Json {
  const period = (pay.renewal.service_periods as Json[])[0]!
  return {
    ...pay.renewal,
    payment_id: order.id,
    customer: { ...(pay.renewal.customer as Json), customer_id: order.customerId },
    total_amount: order.amount,
    tax: order.taxAmount,
    currency: order.currency.toUpperCase(),
    subscription_id: order.subscriptionId,
    charge_type: order.subscriptionId === null ? null : CHARGE_TYPE[order.reason],
    product_cart: order.subscriptionId === null ? [{ product_id: order.productId, quantity: 1, addons: [] }] : null,
    service_periods: order.periodStart === null ? [] : [{ ...period, subscription_id: order.subscriptionId, starts_at: iso(order.periodStart), ends_at: iso(order.periodEnd) }],
    checkout_session_id: order.checkoutId,
    created_at: iso(order.paidAt),
    updated_at: iso(order.updatedAt),
    metadata: { ...order.metadata, ...claimData(order) },
  }
}

/** The one line of a subscription's charge: the product it paid for, tax included. */
const lineItemsData = (order: ProviderOrder): Json => {
  const lines = payments.lineItems[text(pay.renewal.payment_id)]!
  return { ...lines, currency: order.currency.toUpperCase(), items: [{ ...(lines.items as Json[])[0], items_id: order.productId, amount: order.amount, tax: order.taxAmount ?? 0, refundable_amount: order.amount }] }
}

const refundData = (refund: Refund): Json => ({ ...refunds.read[0], refund_id: refund.id, payment_id: refund.orderId, amount: refund.amount, currency: refund.currency.toUpperCase(), status: refund.status, reason: refund.reason, created_at: iso(refund.createdAt) })

const DISPUTE_WORD: Record<Refund['status'], string> = { pending: 'dispute_opened', succeeded: 'dispute_lost', failed: 'dispute_won' }

/** A dispute by the API's schema (`GetDisputeResponse`): its amount is a string. */
const disputeData = (refund: Refund, status = DISPUTE_WORD[refund.status]): Json => ({
  dispute_id: refund.id,
  payment_id: refund.orderId,
  business_id: sub.monthly.brand_id,
  brand_id: sub.monthly.brand_id,
  amount: String(refund.amount),
  currency: refund.currency.toUpperCase(),
  dispute_status: status,
  dispute_stage: 'dispute',
  reason: refund.reason,
  remarks: null,
  payment_provider: 'dodo',
  customer: sub.monthly.customer,
  created_at: iso(refund.createdAt),
  respond_by: iso(refund.createdAt + 10 * DAY),
  accepted_policies: [],
})

const refundEvent: ProviderFixtures['refundEvent'] = (refund, { at }) => refund.kind === 'dispute'
  ? envelope({ pending: 'dispute.opened', succeeded: 'dispute.lost', failed: 'dispute.won' }[refund.status], 'Dispute', disputeData(refund), at)
  // Dodo sends a refund once it is final; one still pending is the same object earlier.
  : envelope(refund.status === 'failed' ? 'refund.failed' : 'refund.succeeded', 'Refund', refundData(refund), at)

const subscriptionCase = (name: string, data: Json, subscription: Partial<ProviderSubscription>): EventCase => ({
  name,
  recorded: false,
  body: ({ at }) => envelope(name, 'Subscription', data, at),
  expect: [{ type: 'subscription.updated', providerType: name, version: null, refetch: { kind: 'subscription', id: data.subscription_id }, subscription: { id: data.subscription_id, ...subscription } }],
})
const disputeCase = (name: string, status: string, read: Refund['status']): EventCase => ({
  name,
  recorded: false,
  body: ({ at }) => envelope(name, 'Dispute', disputeData(refundState({ id: 'dp_1', kind: 'dispute', reason: 'fraudulent' }), status), at),
  expect: [{ type: 'order.disputed', providerType: name, version: null, refetch: { kind: 'refund', id: 'dp_1' }, refund: { id: 'dp_1', kind: 'dispute', orderId: 'ord_1', status: read, amount: 1200, currency: 'eur', reason: 'fraudulent' } }],
})

// Every subscribed event, each around an object the API answered: none of the bodies was recorded.
const events: EventCase[] = [
  {
    name: 'payment.succeeded',
    recorded: false,
    body: ({ at }) => envelope('payment.succeeded', 'Payment', pay.renewal, at),
    // A subscription's charge has no cart: the payload names no product, and the read by id finds it in the line items.
    expect: [{ type: 'order.paid', providerType: 'payment.succeeded', version: null, refetch: { kind: 'order', id: pay.renewal.payment_id }, order: { id: pay.renewal.payment_id, subscriptionId: sub.trial.subscription_id, reason: 'subscription_cycle', amount: 1327, taxAmount: 221, currency: 'eur', productId: null } }],
  },
  subscriptionCase('subscription.active', sub.monthly, { status: 'active', productId: STUDIO, amount: 1099, currency: 'eur', trialEnd: null }),
  subscriptionCase('subscription.updated', sub.yearly, { status: 'active', pendingChange: { productId: STUDIO, appliesAt: time('2027-12-05T23:11:33.528Z') } }),
  subscriptionCase('subscription.renewed', sub.trial, { status: 'active', currentPeriodStart: time(sub.trial.previous_billing_date), currentPeriodEnd: time(sub.trial.next_billing_date) }),
  subscriptionCase('subscription.plan_changed', { ...sub.monthly, product_id: STUDIO_YEARLY }, { status: 'active', productId: STUDIO_YEARLY }),
  subscriptionCase('subscription.on_hold', { ...sub.trial, status: 'on_hold' }, { status: 'past_due', endedAt: null }),
  subscriptionCase('subscription.past_due', { ...sub.monthly, status: 'past_due' }, { status: 'past_due', endedAt: null }),
  subscriptionCase('subscription.paused', { ...sub.monthly, status: 'paused', paused_at: '2026-12-09T10:00:00Z' }, { status: 'paused', resumesAt: null, currentPeriodEnd: time('2026-12-09T10:00:00Z') }),
  // Set to pause at its next billing date: it runs until then, with the date it resumes.
  subscriptionCase('subscription.updated', { ...sub.monthly, pause_at_next_billing_date: true, resumes_at: '2027-03-01T00:00:00Z' }, { status: 'active', resumesAt: time('2027-03-01T00:00:00Z'), currentPeriodEnd: time(sub.monthly.next_billing_date) }),
  subscriptionCase('subscription.paused', { ...sub.monthly, status: 'paused', paused_at: sub.monthly.next_billing_date, resumes_at: '2027-03-01T00:00:00Z' }, { status: 'paused', resumesAt: time('2027-03-01T00:00:00Z'), currentPeriodEnd: time(sub.monthly.next_billing_date) }),
  // Resumed, or never to pause: a date left on it says nothing.
  subscriptionCase('subscription.unpaused', { ...sub.monthly, pause_at_next_billing_date: false, resumes_at: '2027-03-01T00:00:00Z', paused_at: null }, { status: 'active', resumesAt: null }),
  subscriptionCase('subscription.cancelled', sub.cancelled, { status: 'ended', endedAt: time(sub.cancelled.cancelled_at), currentPeriodEnd: null, cancelAtPeriodEnd: false }),
  subscriptionCase('subscription.failed', { ...sub.monthly, status: 'failed' }, { status: 'ended', endedAt: time(sub.monthly.created_at) }),
  subscriptionCase('subscription.expired', { ...sub.monthly, status: 'expired', expires_at: '2027-01-01T10:46:56Z' }, { status: 'ended', endedAt: time('2027-01-01T10:46:56Z') }),
  {
    name: 'refund.succeeded',
    recorded: false,
    body: ({ at }) => envelope('refund.succeeded', 'Refund', refunds.read[0]!, at),
    expect: [{ type: 'order.refunded', providerType: 'refund.succeeded', version: null, refetch: { kind: 'refund', id: refunds.read[0]!.refund_id }, refund: { kind: 'refund', orderId: refunds.read[0]!.payment_id, status: 'succeeded', amount: 2216, currency: 'eur' } }],
  },
  {
    name: 'refund.failed',
    recorded: false,
    body: ({ at }) => envelope('refund.failed', 'Refund', { ...refunds.read[1], status: 'failed' }, at),
    expect: [{ type: 'order.refunded', providerType: 'refund.failed', version: null, refetch: { kind: 'refund', id: refunds.read[1]!.refund_id }, refund: { kind: 'refund', status: 'failed', amount: 1330 } }],
  },
  disputeCase('dispute.opened', 'dispute_opened', 'pending'),
  disputeCase('dispute.challenged', 'dispute_challenged', 'pending'),
  disputeCase('dispute.accepted', 'dispute_accepted', 'succeeded'),
  disputeCase('dispute.cancelled', 'dispute_cancelled', 'failed'),
  disputeCase('dispute.expired', 'dispute_expired', 'succeeded'),
  disputeCase('dispute.won', 'dispute_won', 'failed'),
  disputeCase('dispute.lost', 'dispute_lost', 'succeeded'),
]

const RESOURCES = new Set(['checkouts', 'customers', 'customer-portal', 'session', 'subscriptions', 'change-plan', 'scheduled', 'payments', 'line-items', 'refunds', 'disputes', 'discounts', 'products', 'webhooks', 'secret', 'invoices'])
const segments = (request: SentRequest): string[] => request.url.pathname.slice(1).split('/')
/** A request as the fakes switch on it: the method, and the path with each id as `:id`. */
const routeOf = (request: SentRequest): string => `${request.method} ${segments(request).map(segment => RESOURCES.has(segment) ? segment : ':id').join('/')}`
const sentBody = (request: SentRequest): Json => JSON.parse(request.body ?? '{}') as Json
const refused = (status: number, code = 'NOT_FOUND'): Response => new Response(JSON.stringify({ code, message: 'made up' }), { status })

/** One page of a list as Dodo answers it: `{ items }`, `page_size` of them from `page_number`, and nothing that says whether more follow. */
function page(items: Json[], request: SentRequest): Json {
  const size = Number(request.url.searchParams.get('page_size') ?? 10)
  const from = Number(request.url.searchParams.get('page_number') ?? 0) * size
  return { items: items.slice(from, from + size) }
}
const pages = (item: Json, world: World, request: SentRequest): Json => page(Array.from({ length: world.pages }, () => item), request)

const subscriptionAnswer = (world: World): Json => ({ ...subscriptionData(world.subscription), ...(world.providerStatus ? { status: world.providerStatus } : {}) })
const endpointAnswer = (endpoint: World['endpoints'][number]): Json => ({ id: endpoint.id, url: endpoint.url, filter_types: endpoint.events, disabled: false, description: '' })

/** The webhook endpoints of the fake: Dodo's list is `{ data, done, iterator }`. */
function endpoints(route: string, request: SentRequest, world: World): unknown {
  if (route === 'GET webhooks') return { data: world.endpoints.map(endpointAnswer), done: true, iterator: null, prev_iterator: null }
  if (route === 'GET webhooks/:id/secret') return { secret: world.rotatedSecret }
  if (route === 'POST webhooks') {
    const made = { id: 'ep_new', url: text(sentBody(request).url), events: sentBody(request).filter_types as string[] }
    world.endpoints.push(made)
    return endpointAnswer(made)
  }
  if (route !== 'PATCH webhooks/:id') return undefined
  const endpoint = world.endpoints.find(held => held.id === segments(request)[1])
  if (!endpoint) return refused(404)
  endpoint.events = sentBody(request).filter_types as string[] | undefined ?? endpoint.events
  return endpointAnswer(endpoint)
}

/** A product of the fake's catalog as Dodo answers it: its price under `price` (a read), `price_detail` (the list). */
function productAnswer(product: World['products'][number], under: 'price' | 'price_detail'): Json {
  const [price] = product.prices
  const recurring = product.interval ? { type: 'recurring_price', payment_frequency_count: 1, payment_frequency_interval: product.interval === 'year' ? 'Year' : 'Month', trial_period_days: product.trialDays ?? 0 } : { type: 'one_time_price' }
  return { product_id: product.id, name: product.name, metadata: product.key ? { key: product.key } : {}, [under]: { ...recurring, price: price?.amount, currency: price?.currency.toUpperCase() } }
}

/** The fake's catalog: a product made, changed, read or archived (gone from the list). */
function products(route: string, request: SentRequest, world: World): unknown {
  const id = segments(request)[1]
  const fromBody = (productId: string) => {
    const body = sentBody(request)
    const price = body.price as Json
    return { id: productId, key: text((body.metadata as Json).key), name: text(body.name), archived: false, interval: price.payment_frequency_interval === 'Year' ? 'year' as const : price.payment_frequency_interval === 'Month' ? 'month' as const : null, prices: [{ currency: text(price.currency).toLowerCase(), amount: Number(price.price) }], trialDays: Number(price.trial_period_days) || null }
  }
  if (route === 'GET products') return { items: world.products.map(product => productAnswer(product, 'price_detail')) }
  if (route === 'POST products') {
    const made = fromBody(`pdt_made_${world.products.length + 1}`)
    world.products.push(made)
    return productAnswer(made, 'price')
  }
  const held = world.products.find(product => product.id === id)
  if (!route.startsWith('GET products/') && !route.startsWith('PATCH products/') && !route.startsWith('DELETE products/')) return undefined
  if (!held) return refused(404)
  if (route.startsWith('PATCH')) Object.assign(held, fromBody(held.id))
  if (route.startsWith('DELETE')) world.products = world.products.filter(product => product !== held)
  return route.startsWith('DELETE') ? new Response(null, { status: 200 }) : productAnswer(held, 'price')
}

/** The fake's discounts, kept as Dodo answers them: a code is made up where none is sent and kept in capitals, and an update changes the fields it names. */
function discounts(route: string, request: SentRequest, world: World): unknown {
  const held = world.objects.discounts ??= []
  const written = (): Json => {
    const { code, ...body } = sentBody(request)
    return { ...body, ...(code ? { code: text(code).toUpperCase() } : {}) }
  }
  if (route === 'GET discounts') return page(held, request)
  if (route === 'POST discounts') {
    // `DISCOUNT_CURRENCY_OPTION_INVALID`, its test mode's answer on 2026-12-31.
    const options = (sentBody(request).currency_options ?? []) as Json[]
    if (options.some(option => option.max_amount_possible === undefined)) return refused(422)
    const id = `dsc_${held.length + 1}`
    const made = { id, discount_id: id, business_id: 'bus_1', code: 'MADEUPBYDODO', times_used: 0, created_at: iso(Date.UTC(2026, 11, 1)), ...written() }
    held.push(made)
    return made
  }
  const discount = held.find(({ id }) => id === segments(request)[1])
  if (!discount) return undefined
  if (route === 'PATCH discounts/:id') return Object.assign(discount, written())
  if (route !== 'DELETE discounts/:id') return discount
  world.objects.discounts = held.filter(other => other !== discount)
  return new Response(null, { status: 204 })
}

/** The test host's API, as far as the adapter calls it. */
function api(request: SentRequest, world: World): unknown {
  const route = routeOf(request)
  const held = endpoints(route, request, world) ?? products(route, request, world) ?? discounts(route, request, world)
  if (held !== undefined) return held
  const customer = { ...catalog.customers[0], customer_id: 'cus_1', metadata: { entity_id: 'entity_1', entity_kind: 'user' } }
  switch (route) {
    case 'POST checkouts': return { session_id: 'cks_1', checkout_url: world.url ?? 'https://test.checkout.dodopayments.com/session/cks_1' }
    case 'GET discounts/:id': return { discount_id: segments(request)[1], code: 'SPRING', type: 'percentage', amount: 2000 }
    case 'POST customers/:id/customer-portal/session': return { link: world.url ?? 'https://test.customer.dodopayments.com/session/made-up' }
    case 'GET customers': return { items: world.customerExists ? [customer] : [] }
    case 'POST customers': return customer
    case 'GET subscriptions': return pages(subscriptionAnswer(world), world, request)
    case 'GET subscriptions/:id':
    case 'PATCH subscriptions/:id': return subscriptionAnswer(world)
    case 'POST subscriptions/:id/change-plan': return { status: 'succeeded', payment_id: 'ord_2' }
    case 'DELETE subscriptions/:id/change-plan/scheduled': return new Response(null, { status: 200 })
    case 'GET payments': return pages({ ...paymentData(world.order), tax: undefined, product_cart: undefined, updated_at: undefined, is_update_payment_method: undefined }, world, request)
    case 'GET payments/:id': return { ...paymentData(world.order), invoice_id: world.invoiceReady ? 'inv_1' : null }
    case 'GET payments/:id/line-items': return lineItemsData(world.order)
    case 'GET invoices/payments/:id': return pdf()
    case 'POST refunds': return refundData(world.refund)
    case 'GET refunds/:id': return world.refund.kind === 'refund' ? refundData(world.refund) : refused(404)
    case 'GET disputes/:id': return world.refund.kind === 'dispute' ? disputeData(world.refund) : refused(404)
    default: throw new Error(`The Dodo fake has no ${route}.`)
  }
}

const sign: ProviderFixtures['sign'] = (body, { secret, id, at }) => ({ body, headers: new Headers({ 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at / 1000)), 'webhook-signature': new Webhook(secret).sign(id, new Date(at), body) }) })

// Signed with Node's own HMAC-SHA256 over `<id>.<seconds>.<body>`, outside
// the adapter and the webhook library, under a key made up for this file
// (bytes 200 down to 177). The suite's own deliveries are signed by
// `standardwebhooks`, the library Dodo's SDK verifies with.
const VECTOR_AT = Date.UTC(2026, 11, 10, 12)
const VECTOR_BODY = '{"business_id":"bus_vector","type":"subscription.updated","timestamp":"2026-12-10T12:00:00Z","data":{}}'
const VECTOR_KEY = btoa(String.fromCharCode(...Array.from({ length: 24 }, (_, index) => 200 - index)))
const VECTOR_SIGNATURE = '1DplSw8HiSRE/l3VHj/QVA9xYDQclQnff5E/mPrhbGo='
const vectorHeaders = (signature: string): Record<string, string> => ({ 'webhook-id': 'msg_vector', 'webhook-timestamp': String(VECTOR_AT / 1000), 'webhook-signature': signature })
const vectors: ProviderFixtures['vectors'] = [
  { name: 'Standard Webhooks: the base64 after the prefix', secret: () => `${['wh', 'sec'].join('')}_${VECTOR_KEY}`, body: VECTOR_BODY, at: VECTOR_AT, headers: vectorHeaders(`v1,${VECTOR_SIGNATURE}`) },
  { name: 'a key with no prefix, and a header of several signatures', secret: () => VECTOR_KEY, body: VECTOR_BODY, at: VECTOR_AT, headers: vectorHeaders(`v1,${btoa('another key\'s signature, 32 b.')} v2,${VECTOR_SIGNATURE} v1,${VECTOR_SIGNATURE}`) },
]

const fixtures: ProviderFixtures = {
  secret: () => signingSecret(),
  // Eight bytes of key, half of the fewest the adapter takes.
  shortSecret: () => signingSecret(8),
  sign,
  vectors,
  unsignedIdHeaders: { 'svix-id': 'msg_forged', 'x-webhook-id': 'msg_forged', 'dodo-webhook-id': 'msg_forged' },
  ordering: 'refetch',
  timeless: ['subscription', 'refund'],
  lacks: { pageEnd: true },
  subscriptionEvent: (state, { at }) => envelope('subscription.updated', 'Subscription', subscriptionData(state), at),
  statusEvent: (status, { at }, state) => envelope('subscription.updated', 'Subscription', { ...subscriptionData(subscriptionState(state)), status }, at),
  // The entity under every key but the subscription's own `entity_id` metadata: other keys of it, a field of the object, and the customer's metadata.
  entityDecoy: ({ at }) => {
    const data = subscriptionData(subscriptionState({ entityId: null }))
    return envelope('subscription.updated', 'Subscription', { ...data, entity_id: 'entity_1', metadata: { entityId: 'entity_1', user_id: 'entity_1', reference_id: 'entity_1' }, customer: { ...(data.customer as Json), metadata: { entity_id: 'entity_1' } } }, at)
  },
  orderEvent: (order, { at }) => envelope('payment.succeeded', 'Payment', paymentData(order), at),
  // Dodo has no event for a payment touched after it succeeded.
  orderUpdatedEvent: null,
  refundEvent,
  customerDeletedEvent: null,
  unknownEvent: ({ at }) => ({ providerType: 'license_key.created', body: envelope('license_key.created', 'LicenseKey', { id: 'lic_1', key: 'made-up', payment_id: 'ord_1' }, at) }),
  idempotencyHeader: 'Idempotency-Key',
  subscribed: DODO_WEBHOOK_EVENTS,
  events,
  statuses: { pending: 'incomplete', active: 'active', on_hold: 'past_due', past_due: 'past_due', paused: 'paused', cancelled: 'ended', failed: 'ended', expired: 'ended' },
  api,
}

// One item a page, so the suite's lists are followed by their cursor.
describeProvider('dodo', options => createDodoProvider(options, { subscriptions: 1, orders: 1 }), fixtures)

/** An adapter over a fake that answers by route, and what it sent. */
function dodo(answer: (route: string, request: SentRequest) => unknown, options: { environment?: 'sandbox' | 'production', paging?: Parameters<typeof createDodoProvider>[1] } = {}) {
  const sent: SentRequest[] = []
  const apiKey = fakeCredential('dodo_test_')
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const request: SentRequest = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
    sent.push(request)
    const body = answer(routeOf(request), request)
    return body instanceof Response ? body : new Response(JSON.stringify(body ?? {}), { status: 200 })
  }) as typeof fetch
  const adapter = createDodoProvider({ apiKey, environment: options.environment ?? 'sandbox', fetch: fetchImpl }, options.paging)
  return { adapter, sent, apiKey, calls: (): string[] => sent.map(request => `${request.method} ${request.url.pathname}${request.url.search}`) }
}

const byId = (items: Json[], key: string, request: SentRequest): unknown => items.find(item => item[key] === segments(request)[1]) ?? refused(404)
const matching = (items: Json[], request: SentRequest): Json[] => {
  const { searchParams } = request.url
  return items.filter(item => (item.customer as Json).customer_id === searchParams.get('customer_id') && (!searchParams.has('status') || item.status === searchParams.get('status')))
}

/** The test host as it was read on 2026-12-10: every recorded object, under the path it was read from. */
/** An invoice as Dodo's API serves it: the PDF's bytes (here only its magic number). */
const pdf = () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200, headers: { 'content-type': 'application/pdf' } })

function recordedHost(route: string, request: SentRequest): unknown {
  switch (route) {
    case 'GET subscriptions/:id': return byId(subscriptions.read, 'subscription_id', request)
    case 'GET subscriptions': return page(matching(subscriptions.list, request), request)
    case 'GET payments/:id': return byId(payments.read, 'payment_id', request)
    case 'GET payments/:id/line-items': return payments.lineItems[segments(request)[1]!] ?? refused(404)
    case 'GET payments': return page(matching(payments.list, request), request)
    case 'GET refunds/:id': return byId(refunds.read, 'refund_id', request)
    case 'GET disputes/:id': return refused(404)
    case 'GET invoices/payments/:id': return pdf()
    case 'GET products': return page(catalog.products, request)
    default: throw new Error(`Nothing was recorded for ${route}.`)
  }
}
const host = (over: (route: string, request: SentRequest) => unknown = () => undefined, paging?: Parameters<typeof createDodoProvider>[1]) => dodo((route, request) => over(route, request) ?? recordedHost(route, request), { paging })

const secret = signingSecret()
/** A delivery of one event, signed and read by the adapter. */
async function delivered(adapter: ReturnType<typeof dodo>['adapter'], type: string, data: Json, options: { id?: string, at?: number } = {}) {
  const at = options.at ?? Date.UTC(2026, 11, 8, 16)
  const signed = await sign(envelope(type, 'Object', data, at), { secret, id: options.id ?? `msg_${type}_${at}`, at })
  const delivery = await adapter.verifyWebhook(signed.body, signed.headers, [secret], at)
  if (!delivery) throw new Error('The delivery did not verify.')
  return delivery
}
const eventOf = async (type: string, data: Json): Promise<ProviderEvent> => (await delivered(dodo(recordedHost).adapter, type, data)).events[0]!
const subscriptionOf = async (data: Json): Promise<ProviderSubscription> => {
  const event = await eventOf('subscription.updated', data)
  if (event.type !== 'subscription.updated') throw new Error(`Read as ${event.type}.`)
  return event.subscription
}
const rejection = (call: Promise<unknown>): Promise<unknown> => call.then(() => null, (error: unknown) => error)

describe('dodo, as the test host recorded it', () => {
  const entityOf = (item: Json): string => text((item.metadata as Json).entity_id)
  const customerOf = (item: Json): string => text((item.customer as Json).customer_id)

  it('reads each recorded subscription: its period, its trial, the change it holds and the entity of its checkout', async () => {
    const { adapter, calls } = host()
    expect(await adapter.getSubscription(text(sub.monthly.subscription_id))).toEqual({
      id: sub.monthly.subscription_id,
      customerId: customerOf(sub.monthly),
      entityId: entityOf(sub.monthly),
      productId: STUDIO,
      status: 'active',
      cancelAtPeriodEnd: false,
      startedAt: time(sub.monthly.created_at),
      currentPeriodStart: time('2026-12-01T10:46:32.197Z'),
      currentPeriodEnd: time('2027-01-01T10:46:56.402Z'),
      trialEnd: null,
      endedAt: null,
      // Before tax, in the currency this buyer is billed in: the product is priced at 12.00 USD.
      amount: 1099,
      currency: 'eur',
      pendingChange: null,
      resumesAt: null,
      updatedAt: null,
    })
    expect(calls()).toEqual([`GET /subscriptions/${text(sub.monthly.subscription_id)}`])
    // The change Dodo holds for the next billing date.
    expect(await adapter.getSubscription(text(sub.yearly.subscription_id))).toMatchObject({ status: 'active', productId: STUDIO_YEARLY, pendingChange: { productId: STUDIO, appliesAt: time('2027-12-05T23:11:33.528Z') } })
    // Cancelled at once: over, since the moment it was cancelled, with no period left and no change pending.
    expect(await adapter.getSubscription(text(sub.cancelled.subscription_id))).toMatchObject({ status: 'ended', endedAt: time(sub.cancelled.cancelled_at), currentPeriodEnd: null, cancelAtPeriodEnd: false, pendingChange: null })
    // Bought with a day's trial and charged since, before the day was over: active, and the trial over no later than that charge.
    expect(await adapter.getSubscription(text(sub.trial.subscription_id))).toMatchObject({ status: 'active', trialEnd: time(sub.trial.previous_billing_date), entityId: entityOf(sub.trial) })
  })

  it('reads why the customer cancelled, when they said', () => {
    expect(readDodoSubscription({ ...sub.monthly, cancellation_feedback: 'too_expensive' })).toMatchObject({ cancellationReason: 'too_expensive' })
    expect(readDodoSubscription(sub.monthly)).not.toHaveProperty('cancellationReason')
  })

  it('reads a subscription in the list as the one read by id', async () => {
    const { adapter, calls } = host()
    for (const customer of catalog.customers) {
      const listed = await adapter.listSubscriptions(text(customer.customer_id))
      expect(listed.next).toBeNull()
      expect(listed.items.length).toBeGreaterThan(0)
      for (const item of listed.items) expect(item).toEqual(await adapter.getSubscription(item.id))
    }
    expect(calls()[0]).toBe(`GET /subscriptions?customer_id=${text(catalog.customers[0]!.customer_id)}&page_size=100&page_number=0`)
  })

  it('reads a paid payment as an order: why it was charged, the product of its line, its period, tax and when it last changed', async () => {
    const { adapter, calls } = host()
    expect(await adapter.getOrder(text(pay.renewal.payment_id))).toEqual({
      id: pay.renewal.payment_id,
      customerId: customerOf(pay.renewal),
      // The checkout's metadata, which Dodo copies onto every payment of the subscription.
      entityId: entityOf(sub.trial),
      productId: STUDIO,
      subscriptionId: sub.trial.subscription_id,
      checkoutId: null,
      invoiceNumber: null,
      reason: 'subscription_cycle',
      amount: 1327,
      taxAmount: 221,
      currency: 'eur',
      periodStart: time((pay.renewal.service_periods as Json[])[0]!.starts_at),
      periodEnd: time((pay.renewal.service_periods as Json[])[0]!.ends_at),
      paidAt: time(pay.renewal.created_at),
      metadata: pay.renewal.metadata,
      updatedAt: time(pay.renewal.updated_at),
    })
    expect(calls()).toEqual([`GET /payments/${text(pay.renewal.payment_id)}`, `GET /payments/${text(pay.renewal.payment_id)}/line-items`])
    // Paid long before it last changed: the time a read is versioned by is the payment's own.
    expect(time(pay.renewal.updated_at) - time(pay.renewal.created_at)).toBeGreaterThan(3_600_000)
    // The first charge of a subscription names its checkout; a trial's is a charge of 0, with a line of 0.
    expect(await adapter.getOrder(text(pay.trialStart.payment_id))).toMatchObject({ reason: 'subscription_create', amount: 0, taxAmount: null, productId: STUDIO, checkoutId: pay.trialStart.checkout_session_id, periodEnd: time('2026-12-09T15:01:48.492Z') })
    // A plan change has two lines, the old plan's credit first: the product is the plan it bought.
    expect((payments.lineItems[text(pay.planChange.payment_id)]!.items as Json[]).map(line => [line.items_id, line.amount])).toEqual([[STUDIO, -1330], [STUDIO_YEARLY, 13_300]])
    expect(await adapter.getOrder(text(pay.planChange.payment_id))).toMatchObject({ reason: 'subscription_update', productId: STUDIO_YEARLY, amount: 11_969 })
    // A new payment method that also paid the failed renewal: that renewal's charge, with no period of its own.
    expect(await adapter.getOrder(text(pay.recovery.payment_id))).toMatchObject({ reason: 'subscription_cycle', productId: STUDIO, amount: 1327, periodStart: null, periodEnd: null })
  })

  it('reads a one-time payment from its cart, with no second request, and refuses a payment that is no order', async () => {
    const { adapter, calls } = host()
    expect(await adapter.getOrder(text(pay.oneTime.payment_id))).toMatchObject({ reason: 'purchase', subscriptionId: null, productId: (pay.oneTime.product_cart as Json[])[0]!.product_id, amount: 550, taxAmount: 92, periodStart: null, periodEnd: null })
    expect(calls()).toEqual([`GET /payments/${text(pay.oneTime.payment_id)}`])
    for (const none of [pay.failedRenewal, pay.cardSaved]) expect(await rejection(adapter.getOrder(text(none.payment_id))), text(none.status)).toBeInstanceOf(ProviderAnswerError)
    // Neither was asked for its lines.
    expect(calls().filter(call => call.endsWith('/line-items'))).toEqual([])
  })

  it('lists a customer\'s orders whole: each paid payment read by id, the card updates of 0 left out', async () => {
    const { adapter, calls } = host()
    const customerId = customerOf(sub.trial)
    const listed = await adapter.listOrders(customerId)
    const paid = payments.read.filter(item => customerOf(item) === customerId && item.status === 'succeeded')
    const orders = paid.filter(item => !(item.is_update_payment_method === true && item.total_amount === 0))
    expect([paid.length, orders.length]).toEqual([7, 5])
    expect(listed.items.map(order => order.id).sort()).toEqual(orders.map(item => text(item.payment_id)).sort())
    expect(listed.next).toBeNull()
    expect(calls()[0]).toBe(`GET /payments?customer_id=${customerId}&status=succeeded&page_size=25&page_number=0`)
    // What the list's own items leave out is what a stored order would lose to them.
    for (const key of ['tax', 'product_cart', 'updated_at', 'is_update_payment_method']) expect(payments.list[0], key).not.toHaveProperty(key)
    for (const order of listed.items) expect(order).toEqual(await host().adapter.getOrder(order.id))
    expect(listed.items.every(order => order.productId === STUDIO && order.updatedAt !== null)).toBe(true)
  })

  it('counts a recorded refund of the whole as exactly what its payment was, the tax included', () => {
    for (const refund of refunds.read) {
      const order = readDodoOrder(one(payments.read, item => item.payment_id === refund.payment_id, 'payment of the refund'))!
      expect(order.taxAmount).toBeGreaterThan(0)
      expect(readDodoRefund(refund)).toMatchObject({ orderId: order.id, amount: order.amount, currency: order.currency })
    }
  })

  it('counts a refund made in the settlement currency in the one the customer paid, parts of the whole coming to the whole', async () => {
    const id = text(pay.renewal.payment_id)
    const total = Number(pay.renewal.total_amount)
    // Paid in euros, settled in dollars: 1,500 of them for the whole payment.
    const refundOf = (amount: number, currency = 'USD') => refundData(refundState({ id: `ref_${amount}`, orderId: id, amount, currency }))
    const settled = { ...pay.renewal, settlement_currency: 'USD', settlement_amount: 1500, refunds: [refundOf(1500), refundOf(500), refundOf(333, 'EUR'), refundOf(700, 'GBP')] }
    const { adapter } = host((route, request) => route === 'GET payments/:id' ? settled : route === 'GET refunds/:id' ? refundOf(Number(segments(request)[1]!.slice(4))) : undefined)
    expect((await adapter.listRefunds!(id)).map(refund => [refund.currency, refund.amount])).toEqual([['eur', total], ['eur', Math.ceil(total / 3)], ['eur', 333], ['gbp', 700]])
    expect(await adapter.getRefund('ref_1500')).toMatchObject({ orderId: id, currency: 'eur', amount: total })
    const parts = await Promise.all([400, 400, 400, 300].map(amount => adapter.getRefund(`ref_${amount}`)))
    expect(parts.reduce((sum, part) => sum + part.amount, 0)).toBeGreaterThanOrEqual(total)
    expect(parts.slice(0, 3).reduce((sum, part) => sum + part.amount, 0)).toBeLessThan(total)
  })

  it('reads both recorded refunds, each with the payment its amount is a part of', async () => {
    const { adapter, calls } = host()
    const [gift, change] = refunds.read as [Json, Json]
    expect(await adapter.getRefund(text(gift.refund_id))).toEqual({ id: gift.refund_id, kind: 'refund', orderId: gift.payment_id, status: 'succeeded', amount: 2216, currency: 'eur', reason: 'gift cancelled by its sender', createdAt: time(gift.created_at), updatedAt: null })
    expect(await adapter.getRefund(text(change.refund_id))).toMatchObject({ orderId: change.payment_id, amount: 1330, status: 'succeeded' })
    expect(calls()).toEqual([gift, change].flatMap(refund => [`GET /refunds/${text(refund.refund_id)}`, `GET /payments/${text(refund.payment_id)}`]))
  })

  it('reads the recorded products as billing check compares them', async () => {
    const { adapter, calls } = host()
    const products = await adapter.catalog.list()
    expect(products).toHaveLength(4)
    expect(products).toContainEqual({ id: STUDIO, key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    expect(products).toContainEqual({ id: STUDIO_YEARLY, key: null, name: 'Studio (yearly)', archived: false, interval: 'year', prices: [{ currency: 'usd', amount: 12_000 }], trialDays: null })
    expect(products).toContainEqual(expect.objectContaining({ name: '100 credits', interval: null, prices: [{ currency: 'usd', amount: 500 }] }))
    expect(calls()).toEqual(['GET /products?page_size=100&page_number=0'])
  })

  it('writes a plan\'s price to renew for Dodo\'s longest subscription, 20 years, never a shorter one that would end it (review of A3b1)', async () => {
    const bodies: Json[] = []
    const { adapter } = host((route, request) => {
      if (route !== 'POST products') return undefined
      const body = JSON.parse(request.body!) as Json
      bodies.push(body)
      return { product_id: 'pdt_new', name: body.name, metadata: body.metadata, is_recurring: true, price: { ...(body.price as Json), price: (body.price as Json).price } }
    })
    await adapter.catalog.upsert({ key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    // Dodo's docs: the subscription expires once this period ends, and 20 years is both its recommended and its largest value.
    expect(bodies[0]!.price).toMatchObject({ type: 'recurring_price', payment_frequency_count: 1, payment_frequency_interval: 'Month', subscription_period_count: 20, subscription_period_interval: 'Year' })
  })

  // The suite lists this case as `later`: here it is.
  it('Dodo: a trial is told from its days and its own end, never from next_billing_date alone (Dec 8, #292)', async () => {
    const created = '2026-12-08T15:01:45.195395Z'
    const trial = (over: Json): Json => ({ ...sub.trial, created_at: created, trial_period_days: 1, ...over })
    // As the subscription was when it was made: the first period, not charged, ending with the trial.
    const first = { previous_billing_date: '2026-12-08T15:01:45.195870Z', next_billing_date: '2026-12-09T15:01:48.492988Z' }
    expect(await subscriptionOf(trial(first))).toMatchObject({ status: 'trialing', trialEnd: time('2026-12-09T15:01:48.492Z'), currentPeriodStart: time('2026-12-08T15:01:45.195Z'), currentPeriodEnd: time('2026-12-09T15:01:48.492Z') })
    expect(await subscriptionOf(trial({ ...first, previous_billing_date: null }))).toMatchObject({ status: 'trialing', currentPeriodStart: time(created) })
    // Charged during the trial's day, with the next charge moved inside it too: paid, as Dodo dates the trial's end at that charge.
    expect(await subscriptionOf(trial({ previous_billing_date: '2026-12-08T15:05:15Z', next_billing_date: '2026-12-08T15:07:00Z', trial_end: '2026-12-08T15:04:54.584666Z' }))).toMatchObject({ status: 'active', trialEnd: time('2026-12-08T15:04:54.584Z') })
    // Charged at the trial's end, and on its second period.
    expect(await subscriptionOf(trial({ previous_billing_date: '2026-12-09T15:01:48Z', next_billing_date: '2027-01-09T15:01:48Z' }))).toMatchObject({ status: 'active', trialEnd: time(created) + DAY })
    // The first period of a subscription with no trial is paid for.
    expect(await subscriptionOf(trial({ ...first, trial_period_days: 0 }))).toMatchObject({ status: 'active', trialEnd: null })
    // Not charged and due long after the trial's end: no trial.
    expect(await subscriptionOf(trial({ ...first, next_billing_date: '2027-01-08T15:01:45Z' }))).toMatchObject({ status: 'active' })
    // A trial whose first charge failed is on hold, and no trial.
    expect(await subscriptionOf(trial({ ...first, status: 'on_hold' }))).toMatchObject({ status: 'past_due', trialEnd: time(created) + DAY })
    // Fourteen days: the period is the trial, from the creation to the first charge, which Dodo dates seconds after the fourteenth day.
    const fortnight = trial({ created_at: '2026-12-01T10:00:00Z', trial_period_days: 14, previous_billing_date: '2026-12-01T10:00:00Z', next_billing_date: '2026-12-15T10:00:05Z' })
    expect(await subscriptionOf(fortnight)).toMatchObject({ status: 'trialing', currentPeriodStart: time('2026-12-01T10:00:00Z'), currentPeriodEnd: time('2026-12-15T10:00:05Z'), trialEnd: time('2026-12-15T10:00:05Z') })
    expect(await subscriptionOf({ ...fortnight, previous_billing_date: '2026-12-15T10:00:05Z', next_billing_date: '2027-01-15T10:00:05Z' })).toMatchObject({ status: 'active', trialEnd: time('2026-12-15T10:00:00Z') })
    // The recorded one, as the API answers it now: its service period of the trial ended where its first `next_billing_date` was.
    expect((pay.trialStart.service_periods as Json[])[0]!.ends_at).toBe(first.next_billing_date)
    expect(await subscriptionOf(sub.trial)).toMatchObject({ status: 'active' })
  })

  it('a plan change inside a trial leaves it running, one that was declined too, though Dodo moves `previous_billing_date` (Dec 29)', async () => {
    // As the test host answered them, with and without the trial's own dates.
    const kept = { ...sub.trial, created_at: '2026-12-29T23:38:29.767862Z', previous_billing_date: '2026-12-29T23:41:05.275837Z', next_billing_date: '2026-12-30T23:38:32.002163Z', trial_period_days: 1 }
    const running = { status: 'trialing', currentPeriodStart: time('2026-12-29T23:38:29.767Z'), currentPeriodEnd: time('2026-12-30T23:38:32.002Z'), trialEnd: time('2026-12-30T23:38:32.002Z') }
    expect(await subscriptionOf(kept)).toMatchObject(running)
    expect(await subscriptionOf({ ...kept, trial_start: '2026-12-29T23:38:32.002163Z', trial_end: '2026-12-30T23:38:32.002163Z' })).toMatchObject(running)
    // A change that ended the trial with a payment: no days are left, and the trial's end is that moment.
    const paid = { ...sub.trial, created_at: '2026-12-29T23:00:37.040667Z', previous_billing_date: '2026-12-29T23:02:12Z', next_billing_date: '2027-01-29T23:02:12Z', trial_period_days: 0 }
    expect(await subscriptionOf({ ...paid, trial_end: '2026-12-29T23:01:37.520733Z' })).toMatchObject({ status: 'active', currentPeriodStart: time('2026-12-29T23:02:12Z'), trialEnd: time('2026-12-29T23:01:37.520Z') })
    expect(await subscriptionOf(paid)).toMatchObject({ status: 'active', trialEnd: null })
    // One sold without a trial names none.
    expect(await subscriptionOf({ ...sub.trial, created_at: '2026-12-29T23:20:48.760766Z', previous_billing_date: '2026-12-29T23:20:48.760766Z', next_billing_date: '2027-01-29T23:20:48Z', trial_period_days: 0, trial_start: null, trial_end: null })).toMatchObject({ status: 'active', trialEnd: null })
    // One that ran out by itself keeps its days: charged since, its end is past.
    const over = { ...sub.trial, created_at: '2026-12-08T15:01:45.195395Z', previous_billing_date: '2026-12-08T17:00:41Z', next_billing_date: '2027-01-08T17:02:25.586374Z', trial_period_days: 1, trial_end: '2026-12-08T15:04:54.584666Z' }
    expect(await subscriptionOf(over)).toMatchObject({ status: 'active', currentPeriodStart: time('2026-12-08T17:00:41Z'), trialEnd: time('2026-12-08T15:04:54.584Z') })
  })

  // The suite lists this case as `later`: here it is.
  it('Dodo: a zero-amount payment for a new payment method is ignored (Dec 8)', async () => {
    const { adapter, sent } = host()
    expect(pay.cardSaved).toMatchObject({ status: 'succeeded', total_amount: 0, is_update_payment_method: true, charge_type: null, invoice_id: null })
    // Ignored whole: nothing to read in its place either.
    expect((await delivered(adapter, 'payment.succeeded', pay.cardSaved)).events).toEqual([{ type: 'ignored', providerType: 'payment.succeeded' }])
    const rows = memoryPipeline({ provider: 'dodo', read: adapter, now: () => Date.UTC(2026, 11, 8, 16) })
    expect((await rows.deliver(await delivered(adapter, 'payment.succeeded', pay.cardSaved))).outcomes).toEqual([])
    expect([rows.orders.size, rows.effects().length, sent.length]).toEqual([0, 0, 0])
    // A new payment method that pays what was due is an order like any other.
    expect((await delivered(adapter, 'payment.succeeded', pay.recovery)).events[0]).toMatchObject({ type: 'order.paid', order: { id: pay.recovery.payment_id, amount: 1327, reason: 'subscription_cycle' }, refetch: { kind: 'order', id: pay.recovery.payment_id } })
    // A charge of 0 that is no card update is a trial's start: an order.
    expect(pay.trialStart).toMatchObject({ total_amount: 0, is_update_payment_method: false, charge_type: 'new' })
    expect((await delivered(adapter, 'payment.succeeded', pay.trialStart)).events[0]).toMatchObject({ type: 'order.paid', order: { amount: 0, reason: 'subscription_create' } })
    // It has no invoice, and never will.
    expect(await adapter.getInvoice(text(pay.cardSaved.payment_id))).toEqual({ state: 'pending' })
  })

  // The suite's "page to the end" counts one request a page: Dodo's list says nothing of a next page, so a full last page costs one request more, and a listed payment is read whole.
  it('pages three full one-item pages in four requests, and reads each listed payment and its lines', async () => {
    const three = (item: Json, request: SentRequest): Json => page([item, item, item], request)
    const { adapter, calls } = host((route, request) => route === 'GET subscriptions' ? three(sub.monthly, request) : route === 'GET payments' ? three(payments.list.find(item => item.payment_id === pay.renewal.payment_id)!, request) : undefined, { subscriptions: 1, orders: 1 })
    for (const [list, id, requests] of [[adapter.listSubscriptions, sub.monthly.subscription_id, 4], [adapter.listOrders, pay.renewal.payment_id, 10]] as const) {
      const before = calls().length
      const ids: string[] = []
      let cursor: string | undefined
      do {
        const listed = await list('cus_1', cursor)
        ids.push(...listed.items.map(item => item.id))
        cursor = listed.next ?? undefined
      } while (cursor)
      expect(ids).toEqual([id, id, id])
      expect(calls().length - before).toBe(requests)
    }
    // Four pages of the list, and for each payment the payment and its lines.
    const paymentPath = `GET /payments/${text(pay.renewal.payment_id)}`
    const onePage = ['GET /payments', paymentPath, `${paymentPath}/line-items`]
    expect(calls().slice(4).map(call => call.split('?')[0])).toEqual([...onePage, ...onePage, ...onePage, 'GET /payments'])
  })

  // The suite's free-product case asks for no request at all: Dodo's payment of a subscription names no product (no cart), so its order is read once before it is known to be the free product's.
  it('answers free for the free product: the subscription with no read, a subscription\'s payment after one read of it, a one-time payment from its cart with none', async () => {
    const monthlyPayment = one(paidInOrder, item => item.subscription_id === sub.monthly.subscription_id, 'payment of the monthly subscription')
    const freeOf = (productId: unknown) => {
      const { adapter, calls } = host()
      const rows = memoryPipeline({ provider: 'dodo', read: adapter, free: new Set([text(productId)]), now: () => Date.UTC(2026, 11, 8, 16) })
      // Recorded before a checkout carried its key: the customers are linked already.
      for (const { customer, metadata } of [monthlyPayment, pay.oneTime] as Array<{ customer: Json, metadata: Json }>) rows.customers.set(text(customer.customer_id), [text(metadata.entity_id)])
      return { calls, rows, adapter }
    }
    const plan = freeOf(STUDIO)
    expect((await plan.rows.deliver(await delivered(plan.adapter, 'subscription.active', sub.monthly))).outcomes).toEqual(['free'])
    expect(plan.calls()).toEqual([])
    expect((await plan.rows.deliver(await delivered(plan.adapter, 'payment.succeeded', monthlyPayment))).outcomes).toEqual(['free'])
    expect(plan.calls()).toEqual([`GET /payments/${text(monthlyPayment.payment_id)}`, `GET /payments/${text(monthlyPayment.payment_id)}/line-items`])
    const purchase = freeOf((pay.oneTime.product_cart as Json[])[0]!.product_id)
    expect((await purchase.rows.deliver(await delivered(purchase.adapter, 'payment.succeeded', pay.oneTime))).outcomes).toEqual(['free'])
    expect(purchase.calls()).toEqual([])
    for (const { rows } of [plan, purchase]) expect([rows.subscriptions.size, rows.orders.size, rows.ledger.length, rows.effects().length]).toEqual([0, 0, 0, 0])
  })

  it('a trial that is paid, renewed, fails a renewal and recovers, over the recorded payments (Dec 8, #292)', async () => {
    // What Dodo holds: the recorded payments, and the subscription as it was at each step (rewound from the recorded one: built, not recorded).
    let held: Json = sub.trial
    let clock = time(sub.trial.created_at)
    const { adapter, sent } = host(route => route === 'GET subscriptions/:id' ? held : undefined)
    const rows = memoryPipeline({ provider: 'dodo', read: adapter, now: () => clock })
    // Recorded before a checkout carried its key: the customer is linked already.
    rows.customers.set(text((sub.trial.customer as Json).customer_id), [text((sub.trial.metadata as Json).entity_id)])
    const id = text(sub.trial.subscription_id)
    const moved = async (type: string, over: Json): Promise<string[]> => {
      held = { ...sub.trial, ...over }
      clock += 60_000
      return (await rows.deliver(await delivered(adapter, type, held, { at: clock }))).outcomes
    }
    const paid = async (payment: Json): Promise<string[]> => {
      clock += 1000
      return (await rows.deliver(await delivered(adapter, 'payment.succeeded', payment, { at: clock }))).outcomes
    }
    const periodOf = (payment: Json): Json => {
      const period = (payment.service_periods as Json[])[0]!
      return { previous_billing_date: period.starts_at, next_billing_date: period.ends_at }
    }
    const secondRenewal = one(paidInOrder, item => item.charge_type === 'renewal' && item.status === 'succeeded' && item !== pay.renewal, 'second renewal')

    // The checkout: a subscription in its trial, and the trial's charge of 0.
    expect(await moved('subscription.active', { previous_billing_date: sub.trial.created_at, next_billing_date: '2026-12-09T15:01:48.492988Z' })).toEqual(['applied'])
    expect(rows.subscriptions.get(id)).toMatchObject({ status: 'trialing', trialEnd: time('2026-12-09T15:01:48.492Z') })
    expect(await paid(pay.trialStart)).toEqual(['applied'])
    // The trial ends and the first period is charged.
    expect(await moved('subscription.renewed', periodOf(pay.renewal))).toEqual(['applied'])
    expect(rows.subscriptions.get(id)).toMatchObject({ status: 'active', currentPeriodStart: time(periodOf(pay.renewal).previous_billing_date), trialEnd: time(periodOf(pay.renewal).previous_billing_date) })
    expect(await paid(pay.renewal)).toEqual(['applied'])
    // A renewal.
    expect(await moved('subscription.renewed', periodOf(secondRenewal))).toEqual(['applied'])
    expect(await paid(secondRenewal)).toEqual(['applied'])
    // A new card: nothing.
    expect(await paid(pay.cardSaved)).toEqual([])
    // The next renewal fails: on hold, said twice, and no payment event (the adapter subscribes to none for a failure).
    const failed = { status: 'on_hold', previous_billing_date: pay.failedRenewal.created_at, next_billing_date: '2027-01-08T15:11:21Z' }
    expect(await moved('subscription.on_hold', failed)).toEqual(['applied'])
    expect(await moved('subscription.updated', failed)).toEqual(['unchanged'])
    expect(rows.subscriptions.get(id)?.status).toBe('past_due')
    // A new card pays it: the charge, then the subscription active again.
    expect(await paid(pay.recovery)).toEqual(['applied'])
    expect(await moved('subscription.active', { ...failed, status: 'active' })).toEqual(['applied'])

    expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.activated', 'order.paid', 'subscription.renewed', 'order.paid', 'subscription.past_due', 'order.paid', 'subscription.recovered'])
    expect([...rows.orders.keys()].sort()).toEqual([pay.trialStart, pay.renewal, secondRenewal, pay.recovery].map(payment => text(payment.payment_id)).sort())
    // Each paid period granted once, under the subscription's period, for the product of the payment's line.
    expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.grant', 'order.grant', 'order.grant'])
    expect(rows.ledger.every(move => move.kind === 'order.grant' && move.productId === STUDIO && move.subscriptionId === id)).toBe(true)
    expect(rows.planGrants().get(id)).toMatchObject({ orderId: pay.recovery.payment_id, periodStart: time(pay.failedRenewal.created_at) })
    expect(sent.every(request => request.method === 'GET')).toBe(true)
  })
})

describe('dodo, on the wire', () => {
  const entity = { id: 'entity_1', kind: 'user' as const, email: 'delivered+wire@resend.dev' }
  const state = subscriptionData(subscriptionState())
  const checkout = { productId: 'pdt_a', kind: 'subscription' as const, entity, successUrl: 'https://app.example/billing/return?checkout=row_1', idempotencyKey: 'row_1' }
  const session = { session_id: 'cks_1', checkout_url: 'https://test.checkout.dodopayments.com/session/cks_1' }

  it('calls the test host in the sandbox and the live one in production, with the key as a bearer token', async () => {
    for (const [environment, origin] of [['sandbox', 'https://test.dodopayments.com'], ['production', 'https://live.dodopayments.com']] as const) {
      const { adapter, sent, apiKey } = dodo(() => state, { environment })
      await adapter.getSubscription('sub_1')
      expect(sent[0]!.url.href).toBe(`${origin}/subscriptions/sub_1`)
      expect(sent[0]!.headers.authorization).toBe(`Bearer ${apiKey}`)
    }
  })

  it('opens a checkout for a guest with the entity last in its metadata, where no caller\'s key can replace it', async () => {
    const { adapter, sent } = dodo(() => session)
    expect(await adapter.createCheckout({ ...checkout, metadata: { giftId: 'gift_1', entity_id: 'entity_forged', entity_kind: 'workspace' } })).toEqual({ id: 'cks_1', url: session.checkout_url, expiresAt: null })
    expect(sent).toHaveLength(1)
    expect(`${sent[0]!.method} ${sent[0]!.url.pathname}`).toBe('POST /checkouts')
    expect(sent[0]!.headers['Idempotency-Key']).toBe('row_1')
    expect(sentBody(sent[0]!)).toEqual({
      product_cart: [{ product_id: 'pdt_a', quantity: 1 }],
      customer: { email: entity.email },
      return_url: checkout.successUrl,
      metadata: { giftId: 'gift_1', entity_id: 'entity_1', entity_kind: 'user', checkout_key: 'row_1' },
      // No trial granted: 0 days, over any the product's price carries.
      subscription_data: { trial_period_days: 0 },
    })
  })

  it('prefills the buyer\'s name beside the email, and sends none it was not given', async () => {
    const { adapter, sent } = dodo(() => session)
    await adapter.createCheckout({ ...checkout, name: 'Ada Lovelace' })
    expect(sentBody(sent[0]!)).toMatchObject({ customer: { email: entity.email, name: 'Ada Lovelace' } })
  })

  it('opens a checkout for a returning customer with a code, a discount of the catalog and a trial; a one-time purchase has no trial', async () => {
    const { adapter, sent, calls } = dodo(route => route === 'GET discounts/:id' ? { discount_id: 'dsc_1', code: 'SPRING' } : session)
    await adapter.createCheckout({ ...checkout, customerId: 'cus_9', discountId: 'dsc_1', discountCode: 'LAUNCH', trialDays: 7, locale: 'pt-BR' })
    expect(calls()).toEqual(['GET /discounts/dsc_1', 'POST /checkouts'])
    expect(sentBody(sent[1]!)).toMatchObject({ customer: { customer_id: 'cus_9' }, discount_codes: ['SPRING', 'LAUNCH'], subscription_data: { trial_period_days: 7 }, customization: { force_language: 'pt' } })
    await adapter.createCheckout({ ...checkout, kind: 'one_time', trialDays: 7 })
    expect(sentBody(sent[2]!)).not.toHaveProperty('subscription_data')
    // No trial granted: 0 days, over any trial the product's price carries.
    await adapter.createCheckout(checkout)
    expect(sentBody(sent[3]!)).toMatchObject({ subscription_data: { trial_period_days: 0 } })
    expect(sentBody(sent[2]!)).not.toHaveProperty('discount_codes')
    // The buyer's own code field is on unless the checkout keeps codes off, as a gift's does; codes passed apply either way.
    expect(sentBody(sent[3]!)).not.toHaveProperty('feature_flags')
    await adapter.createCheckout({ ...checkout, allowDiscountCodes: false })
    expect(sentBody(sent[4]!)).toMatchObject({ feature_flags: { allow_discount_code: false } })
    // A discount that answers no code cannot be sent: no checkout is opened without it.
    const codeless = dodo(route => route === 'GET discounts/:id' ? { discount_id: 'dsc_1', code: null } : session)
    expect(await rejection(codeless.adapter.createCheckout({ ...checkout, discountId: 'dsc_1' }))).toBeInstanceOf(ProviderAnswerError)
    expect(codeless.calls()).toEqual(['GET /discounts/dsc_1'])
  })

  it('reads a checkout back: open until it is paid, then with its payment and that payment\'s subscription', async () => {
    const open = dodo(() => ({ id: 'cks_1', payment_id: null, payment_status: null }))
    expect(await open.adapter.getCheckout('cks_1')).toEqual({ status: 'open', orderId: null, subscriptionId: null })
    expect(open.calls()).toEqual(['GET /checkouts/cks_1'])
    const failed = dodo(() => ({ id: 'cks_1', payment_id: 'pay_1', payment_status: 'failed' }))
    expect(await failed.adapter.getCheckout('cks_1')).toMatchObject({ status: 'open', orderId: null })
    const done = dodo(route => route === 'GET checkouts/:id' ? { id: 'cks_1', payment_id: 'pay_1', payment_status: 'succeeded' } : { payment_id: 'pay_1', subscription_id: 'sub_1' })
    expect(await done.adapter.getCheckout('cks_1')).toEqual({ status: 'completed', orderId: 'pay_1', subscriptionId: 'sub_1' })
    expect(done.calls()).toEqual(['GET /checkouts/cks_1', 'GET /payments/pay_1'])
  })

  it('opens a portal session with the return URL in the query, and no body', async () => {
    const { adapter, sent } = dodo(() => ({ link: 'https://test.customer.dodopayments.com/session/made-up' }))
    expect(await adapter.createPortal('cus_1', { returnUrl: 'https://app.example/settings?tab=billing' })).toEqual({ url: 'https://test.customer.dodopayments.com/session/made-up' })
    expect(`${sent[0]!.method} ${sent[0]!.url.pathname}`).toBe('POST /customers/cus_1/customer-portal/session')
    expect(sent[0]!.url.searchParams.get('return_url')).toBe('https://app.example/settings?tab=billing')
    expect(sent[0]!.body).toBeUndefined()
  })

  it('finds the entity\'s customer by the entity it was made for, never by the address alone, and makes one with it', async () => {
    const strangers = [{ customer_id: 'cus_other', email: entity.email, metadata: {} }, { customer_id: 'cus_theirs', email: entity.email, metadata: { entity_id: 'entity_2' } }]
    const none = dodo(() => ({ items: strangers }))
    expect(await none.adapter.customers.find(entity)).toBeNull()
    expect(none.sent[0]!.url.searchParams.get('email')).toBe(entity.email)
    const found = dodo(() => ({ items: [...strangers, { customer_id: 'cus_1', email: entity.email, metadata: { entity_id: 'entity_1' } }] }))
    expect(await found.adapter.customers.find(entity)).toEqual({ id: 'cus_1' })
    const made = dodo(() => ({ customer_id: 'cus_1' }))
    expect(await made.adapter.customers.create(entity, 'customer:entity_1')).toEqual({ id: 'cus_1' })
    expect(sentBody(made.sent[0]!)).toEqual({ email: entity.email, name: 'delivered+wire', metadata: { entity_id: 'entity_1', entity_kind: 'user' } })
  })

  it('ends the page of a checkout with a trial in an hour, while the trial is held for it, and leaves Dodo\'s day to any other', async () => {
    const { adapter, sent } = dodo(() => ({ session_id: 'cks_1', checkout_url: 'https://test.checkout.dodopayments.com/session/cks_1' }))
    const open = { productId: 'pdt_a', kind: 'subscription' as const, entity, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-1' }
    const before = Date.now()
    const { expiresAt } = await adapter.createCheckout({ ...open, trialDays: 7 })
    expect(sentBody(sent[0]!)).toMatchObject({ session_expires_in_minutes: 60 })
    expect(expiresAt! - before).toBeGreaterThanOrEqual(3600_000)
    expect(await adapter.createCheckout(open)).toMatchObject({ expiresAt: null })
    expect(sentBody(sent[1]!)).not.toHaveProperty('session_expires_in_minutes')
  })

  it('changes a plan at once with proration, or at the next billing date for the new plan\'s whole price, and reads the subscription after it', async () => {
    const { adapter, sent, calls } = dodo(route => route === 'GET subscriptions/:id' ? { ...state, product_id: 'pdt_b' } : { payment_id: null })
    await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_b', proration: 'immediately' })
    expect(calls()).toEqual(['POST /subscriptions/sub_1/change-plan', 'GET /subscriptions/sub_1'])
    expect(sentBody(sent[0]!)).toEqual({ product_id: 'pdt_b', quantity: 1, proration_billing_mode: 'prorated_immediately', effective_at: 'immediately', on_payment_failure: 'prevent_change', cancel_scheduled_change_plan: true })
    await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_b', proration: 'next_period' })
    expect(sentBody(sent[2]!)).toEqual({ product_id: 'pdt_b', quantity: 1, proration_billing_mode: 'full_immediately', effective_at: 'next_billing_date', on_payment_failure: 'prevent_change', cancel_scheduled_change_plan: true })
    // In a trial, which the caller read as running: free, or its end with a first payment.
    await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_b', proration: 'immediately', trial: 'keep' })
    await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_b', proration: 'immediately', trial: 'end' })
    expect([sent[4]!, sent[6]!].map(request => sentBody(request).proration_billing_mode)).toEqual(['do_not_bill', 'full_immediately'])
    // A change Dodo refuses is not followed by a read.
    const refusing = dodo(() => refused(422, 'INVALID_REQUEST'))
    expect(await rejection(refusing.adapter.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_b', proration: 'immediately' }))).toMatchObject({ statusCode: 422, code: 'INVALID_REQUEST' })
    expect(refusing.sent).toHaveLength(1)
  })

  it('waits for the payment of a plan change made at once: the new plan once it went through, a 402 once it is declined, the plan as it is while it is pending', async () => {
    const change = { subscriptionId: 'sub_1', productId: 'pdt_b', proration: 'immediately' as const }
    const quick = { paging: { planChangeMs: 0 } }
    const charge = (status: string, at = Date.now()): Json => ({ payment_id: `pay_${status}`, subscription_id: 'sub_1', charge_type: 'plan_change', status, error_code: status === 'failed' ? 'CARD_DECLINED' : null, created_at: iso(at) })
    /** The plan moves at the read numbered `after`; the payments listed are what the change left. */
    const world = (after: number, listed: Json[], taken: Json = { payment_id: null }) => {
      let reads = 0
      return dodo((route, request) => {
        if (route === 'POST subscriptions/:id/change-plan') return taken
        if (route === 'GET payments') return { items: listed }
        if (route === 'GET payments/:id') return byId(listed, 'payment_id', request)
        reads += 1
        return reads > after ? { ...state, product_id: 'pdt_b' } : state
      }, quick)
    }
    // Processing at first: the plan is read again until it is the new one.
    const paid = world(2, [charge('processing')])
    expect(await paid.adapter.changePlan(change)).toMatchObject({ productId: 'pdt_b' })
    const asked = paid.sent.find(request => routeOf(request) === 'GET payments')!.url.searchParams
    expect(asked.get('subscription_id')).toBe('sub_1')
    expect(Date.now() - Date.parse(asked.get('created_at_gte')!)).toBeLessThan(10_000)
    // Declined: the latest plan change's payment says so, whatever else the subscription was charged for.
    const declined = world(99, [charge('succeeded', Date.now() - 5000), { ...charge('succeeded'), charge_type: 'renewal' }, charge('failed')])
    expect(await rejection(declined.adapter.changePlan(change))).toMatchObject({ statusCode: 402, code: 'CARD_DECLINED', retryable: false })
    // By the payment's own id, where the change names one.
    const named = world(99, [charge('failed')], { payment_id: 'pay_failed' })
    expect(await rejection(named.adapter.changePlan(change))).toMatchObject({ statusCode: 402 })
    expect(named.calls()).toContain('GET /payments/pay_failed')
    // Still not settled after every look: the subscription as it is, the delivery brings the rest.
    const slow = world(99, [charge('requires_customer_action')])
    expect(await slow.adapter.changePlan(change)).toMatchObject({ productId: state.product_id })
    // A payment that can't be read says nothing against a change Dodo took.
    const unread = dodo(route => route === 'GET payments' ? refused(500, 'INTERNAL') : route === 'GET subscriptions/:id' ? state : { payment_id: null }, quick)
    expect(await unread.adapter.changePlan(change)).toMatchObject({ productId: state.product_id })
    // At the next billing date nothing is charged yet: read once.
    const later = world(99, [charge('failed')])
    await later.adapter.changePlan({ ...change, proration: 'next_period' })
    expect(later.calls()).toEqual(['POST /subscriptions/sub_1/change-plan', 'GET /subscriptions/sub_1'])
  })

  it('takes a scheduled plan change back, and one that is not there is already taken back', async () => {
    const { adapter, calls } = dodo(route => route === 'GET subscriptions/:id' ? state : {})
    expect(await adapter.cancelPlanChange('sub_1')).toMatchObject({ id: 'sub_1', pendingChange: null })
    expect(calls()).toEqual(['DELETE /subscriptions/sub_1/change-plan/scheduled', 'GET /subscriptions/sub_1'])
    const none = dodo(route => route === 'GET subscriptions/:id' ? state : refused(404))
    expect(await none.adapter.cancelPlanChange('sub_1')).toMatchObject({ id: 'sub_1' })
    expect(none.sent).toHaveLength(2)
    const down = dodo(route => route === 'GET subscriptions/:id' ? state : refused(500, 'INTERNAL'))
    expect(await rejection(down.adapter.cancelPlanChange('sub_1'))).toMatchObject({ statusCode: 500, retryable: true })
    expect(down.sent).toHaveLength(1)
  })

  it('cancels at the next billing date or at once, with the reason in Dodo\'s words, and takes a cancellation back', async () => {
    const { adapter, sent } = dodo(() => state)
    const bodyOf = async (call: Promise<unknown>): Promise<Json> => {
      await call
      expect(`${sent.at(-1)!.method} ${sent.at(-1)!.url.pathname}`).toBe('PATCH /subscriptions/sub_1')
      return sentBody(sent.at(-1)!)
    }
    expect(await bodyOf(adapter.cancelSubscription('sub_1'))).toEqual({ cancel_at_next_billing_date: true })
    expect(await bodyOf(adapter.cancelSubscription('sub_1', { immediately: true }))).toEqual({ status: 'cancelled', cancel_reason: 'cancelled_by_customer' })
    expect(await bodyOf(adapter.cancelSubscription('sub_1', { reason: 'too_expensive', comment: 'For now.' }))).toEqual({ cancel_at_next_billing_date: true, cancellation_feedback: 'too_expensive', cancellation_comment: 'For now.' })
    // A reason that is none of Dodo's eight is `other`, and kept as the comment.
    expect(await bodyOf(adapter.cancelSubscription('sub_1', { reason: 'moving abroad' }))).toEqual({ cancel_at_next_billing_date: true, cancellation_feedback: 'other', cancellation_comment: 'moving abroad' })
    expect(await bodyOf(adapter.uncancelSubscription('sub_1'))).toEqual({ cancel_at_next_billing_date: false })
    // A pause waits for the period paid for, and its fields are sent alone: Dodo answers 422 to anything beside them.
    expect(await bodyOf(adapter.pauseSubscription('sub_1', { until: Date.UTC(2027, 2, 1) }))).toEqual({ pause_at_next_billing_date: true, resumes_at: '2027-03-01T00:00:00.000Z' })
    expect(await bodyOf(adapter.resumeSubscription('sub_1'))).toEqual({ status: 'active' })
    expect(await bodyOf(adapter.resumeSubscription('sub_1', { scheduled: true }))).toEqual({ pause_at_next_billing_date: false })
    // Each answer is the subscription as the `PATCH` left it: no read follows.
    expect(sent.every(request => request.method === 'PATCH')).toBe(true)
  })

  it('refunds a whole payment under the caller\'s key, with a reason long enough for Dodo', async () => {
    const { adapter, sent } = dodo(() => refundData(refundState()))
    await adapter.refundOrder({ orderId: 'pay_1', idempotencyKey: 'refund:1' })
    await adapter.refundOrder({ orderId: 'pay_1', reason: 'dup', idempotencyKey: 'refund:2' })
    await adapter.refundOrder({ orderId: 'pay_1', reason: 'Charged twice by mistake', idempotencyKey: 'refund:3' })
    expect(sent.map(request => `${request.method} ${request.url.pathname}`)).toEqual(['POST /refunds', 'POST /refunds', 'POST /refunds'])
    expect(sent.map(request => request.headers['Idempotency-Key'])).toEqual(['refund:1', 'refund:2', 'refund:3'])
    expect(sent.map(sentBody)).toEqual([
      { payment_id: 'pay_1', reason: 'Refund requested by the customer' },
      { payment_id: 'pay_1', reason: 'Refund requested by the customer' },
      { payment_id: 'pay_1', reason: 'Charged twice by mistake' },
    ])
  })

  it('refunds part of a payment by the line it was charged for, in the currency it was paid in: a plan change\'s by the new plan\'s line', async () => {
    const { adapter, sent, calls } = host(route => route === 'POST refunds' ? refundData(refundState({ amount: 500, status: 'pending' })) : undefined)
    const id = text(pay.planChange.payment_id)
    expect(await adapter.refundOrder({ orderId: id, amount: 500, reason: 'Half back, as agreed', idempotencyKey: 'refund:part' })).toMatchObject({ amount: 500, status: 'pending' })
    // The payment and its lines: never the subscription, whose plan may have changed since.
    expect(calls()).toEqual([`GET /payments/${id}`, `GET /payments/${id}/line-items?currency=EUR`, 'POST /refunds'])
    expect(sentBody(sent[2]!)).toEqual({ payment_id: id, items: [{ item_id: STUDIO_YEARLY, amount: 500 }], currency: 'EUR', reason: 'Half back, as agreed' })
  })

  it('refuses a part of a payment that has no line, or whose method refunds in full only, before any refund is sent', async () => {
    const whole = host((route, request) => route === 'GET payments/:id/line-items' ? { ...payments.lineItems[segments(request)[1]!], partial_refund_allowed: false } : undefined)
    expect(await rejection(whole.adapter.refundOrder({ orderId: text(pay.renewal.payment_id), amount: 100, idempotencyKey: 'refund:a' }))).toBeInstanceOf(BillingUnsupportedError)
    const lineless = host()
    expect(await rejection(lineless.adapter.refundOrder({ orderId: text(pay.cardSaved.payment_id), amount: 100, idempotencyKey: 'refund:b' }))).toBeInstanceOf(BillingUnsupportedError)
    expect([...whole.sent, ...lineless.sent].every(request => request.method === 'GET')).toBe(true)
  })

  it('says where to go when an earlier refund left only the settlement currency, and passes any other refusal on as it is', async () => {
    const settled = host(route => route === 'POST refunds' ? refused(400, 'REFUND_CURRENCY_NOT_SUPPORTED') : undefined)
    const part = { orderId: text(pay.renewal.payment_id), amount: 100, idempotencyKey: 'refund:c' }
    const error = await rejection(settled.adapter.refundOrder(part))
    expect(error).toBeInstanceOf(BillingUnsupportedError)
    expect((error as Error).message).toContain('Dodo dashboard')
    // The same code on a whole refund is Dodo's own refusal.
    expect(await rejection(settled.adapter.refundOrder({ orderId: part.orderId, idempotencyKey: 'refund:d' }))).toMatchObject({ statusCode: 400, code: 'REFUND_CURRENCY_NOT_SUPPORTED' })
    const gone = dodo(() => refused(404, 'PAYMENT_NOT_FOUND'))
    const missing = await rejection(gone.adapter.refundOrder({ orderId: 'pay_gone', idempotencyKey: 'refund:e' }))
    expect(missing).toBeInstanceOf(BillingHttpError)
    expect(missing).not.toBeInstanceOf(BillingUnsupportedError)
    expect(missing).toMatchObject({ statusCode: 404, code: 'PAYMENT_NOT_FOUND', retryable: false })
  })

  it('reads a dispute under the id no refund has, and only then', async () => {
    const dispute = refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent' })
    const disputed = dodo(route => route === 'GET disputes/:id' ? disputeData(dispute) : refused(404))
    expect(await disputed.adapter.getRefund('dp_1')).toEqual({ ...dispute, updatedAt: null })
    expect(disputed.calls()).toEqual(['GET /refunds/dp_1', 'GET /disputes/dp_1'])
    // An outage is no "not found": the dispute is not asked for, and the failure may pass later.
    const down = dodo(() => refused(503, 'UNAVAILABLE'))
    expect(await rejection(down.adapter.getRefund('ref_1'))).toMatchObject({ statusCode: 503, retryable: true })
    expect(down.sent).toHaveLength(1)
    const neither = dodo(() => refused(404))
    expect(await rejection(neither.adapter.getRefund('ref_gone'))).toMatchObject({ statusCode: 404, retryable: false })
  })

  it('answers an invoice as the PDF the API serves under the key, once the payment has one', async () => {
    const { adapter, calls } = host()
    const id = text(pay.renewal.payment_id)
    const invoice = await adapter.getInvoice(id)
    expect(invoice).toMatchObject({ state: 'ready', kind: 'pdf' })
    expect(new Uint8Array((invoice as { bytes: ArrayBuffer }).bytes)).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
    expect(calls()).toEqual([`GET /payments/${id}`, `GET /invoices/payments/${id}`])
  })

  it('subscribes the endpoint it finds on a later page of the list, and reads its secret', async () => {
    const url = 'https://app.example/billing/events'
    const { adapter, sent, calls } = dodo((route, request) => {
      if (route === 'GET webhooks') return request.url.searchParams.has('iterator') ? { data: [{ id: 'ep_2', url }], done: true, iterator: 'it_2' } : { data: [{ id: 'ep_1', url: 'https://other.example/events' }], done: false, iterator: 'it_1' }
      return route === 'GET webhooks/:id/secret' ? { secret: 'made-up-signing-secret' } : { id: 'ep_2', url }
    })
    expect(await adapter.webhooks!.ensure(url, DODO_WEBHOOK_EVENTS)).toEqual({ id: 'ep_2', secret: 'made-up-signing-secret' })
    expect(calls()).toEqual(['GET /webhooks?limit=100', 'GET /webhooks?limit=100&iterator=it_1', 'PATCH /webhooks/ep_2', 'GET /webhooks/ep_2/secret'])
    expect(sentBody(sent[2]!)).toEqual({ filter_types: DODO_WEBHOOK_EVENTS, disabled: false })
    const fresh = dodo(route => route === 'GET webhooks' ? { data: [], done: true } : route === 'POST webhooks' ? { id: 'ep_3', url } : { secret: 'made-up-signing-secret' })
    expect((await fresh.adapter.webhooks!.ensure(url, DODO_WEBHOOK_EVENTS)).id).toBe('ep_3')
    expect(sentBody(fresh.sent[1]!)).toMatchObject({ url, filter_types: DODO_WEBHOOK_EVENTS })
    expect(adapter.rotateSecret).toBeUndefined()
  })

  it('pages a list until a page comes back short, and fails one on a payment it cannot read, by its id', async () => {
    const customerId = text((sub.monthly.customer as Json).customer_id)
    const { adapter, calls } = host(undefined, { subscriptions: 2 })
    const first = await adapter.listSubscriptions(customerId)
    const second = await adapter.listSubscriptions(customerId, first.next ?? undefined)
    const third = await adapter.listSubscriptions(customerId, second.next ?? undefined)
    expect([first.items.length, first.next, second.items.length, second.next, third.items.length, third.next]).toEqual([2, '1', 2, '2', 0, null])
    expect(calls().map(call => call.split('&').at(-1))).toEqual(['page_number=0', 'page_number=1', 'page_number=2'])
    const odd = host(route => route === 'GET payments/:id' ? { ...pay.renewal, charge_type: 'a_type_of_next_year' } : undefined)
    const error = await rejection(odd.adapter.listOrders(customerId))
    expect(error).toBeInstanceOf(ProviderAnswerError)
    expect(error).toMatchObject({ objectId: payments.list.find(item => (item.customer as Json).customer_id === customerId && item.status === 'succeeded')!.payment_id })
    expect((error as Error).message).not.toContain('a_type_of_next_year')
    // A listed payment with no id fails the listing too, with nothing asked of an empty path.
    const nameless = host(route => route === 'GET payments' ? { items: [{ ...payments.list[0], payment_id: null }] } : undefined)
    const unnamed = await rejection(nameless.adapter.listOrders(customerId))
    expect(unnamed).toBeInstanceOf(ProviderAnswerError)
    expect(unnamed).toMatchObject({ objectId: undefined })
    expect(nameless.calls()).toHaveLength(1)
  })
})

describe('dodo events', () => {
  it('reads a subscribed event it cannot read whole as unreadable, with what to read in its place', async () => {
    const paymentId = pay.renewal.payment_id
    expect(await eventOf('payment.succeeded', { ...pay.renewal, charge_type: 'a_type_of_next_year' })).toEqual({ type: 'unreadable', objectId: paymentId, providerType: 'payment.succeeded', refetch: { kind: 'order', id: paymentId } })
    // The payment's own event for a payment that is not paid: read by id, where it fails as no order.
    expect(await eventOf('payment.succeeded', pay.failedRenewal)).toMatchObject({ type: 'unreadable', objectId: pay.failedRenewal.payment_id })
    expect(await eventOf('refund.succeeded', { ...refunds.read[0], status: 'reversed' })).toEqual({ type: 'unreadable', objectId: refunds.read[0]!.refund_id, providerType: 'refund.succeeded', refetch: { kind: 'refund', id: refunds.read[0]!.refund_id } })
    // A subscription that runs with no date of its next charge has no period to read.
    expect(await eventOf('subscription.renewed', { ...sub.monthly, next_billing_date: null })).toMatchObject({ type: 'unreadable', objectId: sub.monthly.subscription_id, refetch: { kind: 'subscription', id: sub.monthly.subscription_id } })
    // No id: nothing to log it under, and nothing to read.
    expect(await eventOf('subscription.updated', { status: 'active' })).toEqual({ type: 'unreadable', objectId: null, providerType: 'subscription.updated' })
    expect(await eventOf('dispute.opened', { dispute_id: 'x'.repeat(300), dispute_status: 'dispute_opened' })).toEqual({ type: 'unreadable', objectId: null, providerType: 'dispute.opened' })
  })

  it('reads a dispute\'s amount from its string of minor units, and no other text as an amount', async () => {
    const dispute = refundState({ id: 'dp_1', kind: 'dispute', status: 'pending' })
    expect(await eventOf('dispute.opened', disputeData(dispute))).toMatchObject({ type: 'order.disputed', refund: { amount: 1200, status: 'pending' } })
    for (const amount of ['12.00', '1,200', '-1200', '', '12e2', null]) expect(await eventOf('dispute.opened', { ...disputeData(dispute), amount }), String(amount)).toMatchObject({ type: 'unreadable', objectId: 'dp_1' })
  })

  it('reads a refund under review as pending, and a status it has no word for as nothing it knows', async () => {
    expect(await eventOf('refund.succeeded', { ...refunds.read[0], status: 'review' })).toMatchObject({ type: 'order.refunded', refund: { status: 'pending' } })
    expect(await eventOf('subscription.updated', { ...sub.monthly, status: 'constructor' })).toMatchObject({ type: 'unreadable' })
  })

  it('ignores the events it does not subscribe to, a failed payment and a payment method\'s among them', async () => {
    for (const type of ['payment.failed', 'payment.processing', 'subscription.update_payment_method', 'subscription.payment_method_inactive', 'payout.success', 'toString']) {
      expect(DODO_WEBHOOK_EVENTS).not.toContain(type)
      expect(await eventOf(type, pay.failedRenewal), type).toEqual({ type: 'ignored', providerType: type })
    }
    expect(DODO_WEBHOOK_EVENTS).toHaveLength(21)
  })

  it('reads whose address a customer has, and starts a checkout for nobody where none is known', async () => {
    const found = dodo(() => ({ customer_id: 'cus_1', email: 'ada@example.com' }))
    expect(await found.adapter.customers.emailOf!('cus_1')).toBe('ada@example.com')
    expect(found.sent[0]!.url.pathname).toBe('/customers/cus_1')
    expect(await dodo(() => refused(404)).adapter.customers.emailOf!('cus_1')).toBeNull()
    expect([await found.adapter.customers.known('cus_1'), await dodo(() => refused(404)).adapter.customers.known('cus_1')]).toEqual([true, false])
    await expect(dodo(() => refused(500)).adapter.customers.emailOf!('cus_1')).rejects.toMatchObject({ statusCode: 500 })
    const open = dodo(() => ({ session_id: 'cks_1', checkout_url: 'https://checkout.example/cks_1' }))
    await open.adapter.createCheckout({ productId: 'pdt_a', kind: 'one_time', entity: { id: 'entity_1', kind: 'user', email: '' }, successUrl: 'https://app.example/thanks', idempotencyKey: 'row_1' })
    expect(sentBody(open.sent.at(-1)!)).not.toHaveProperty('customer')
  })

  it('dates an ended subscription by its cancellation, by its term for one that expired, and by its creation for one that never started', async () => {
    const over = (data: Json) => subscriptionOf({ ...sub.monthly, ...data })
    expect(await over({ status: 'cancelled', cancelled_at: '2026-12-20T09:00:00Z' })).toMatchObject({ status: 'ended', endedAt: time('2026-12-20T09:00:00Z'), currentPeriodEnd: null })
    expect(await over({ status: 'expired', expires_at: null })).toMatchObject({ endedAt: time(sub.monthly.next_billing_date) })
    expect(await over({ status: 'failed', next_billing_date: null })).toMatchObject({ status: 'ended', endedAt: time(sub.monthly.created_at) })
    // Set to end is not ended, and an ended one is no longer set to end.
    expect(await over({ cancel_at_next_billing_date: true })).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, endedAt: null })
    expect(await over({ status: 'cancelled', cancel_at_next_billing_date: true, scheduled_change: sub.yearly.scheduled_change })).toMatchObject({ cancelAtPeriodEnd: false, pendingChange: null })
  })

  it('refuses a delivery whose time is not plain seconds, or whose signature is another version\'s', async () => {
    const { adapter } = dodo(recordedHost)
    const at = Date.UTC(2026, 11, 8, 16)
    const signed = await sign(envelope('subscription.updated', 'Subscription', sub.monthly, at), { secret, id: 'msg_1', at })
    const verified = (change: (headers: Headers) => void) => {
      const headers = new Headers(signed.headers)
      change(headers)
      return adapter.verifyWebhook(signed.body, headers, [secret], at)
    }
    expect(await verified(() => {})).toMatchObject({ provider: 'dodo', deliveryId: 'msg_1', sentAt: at, ordering: 'refetch' })
    expect(await verified(headers => headers.set('webhook-timestamp', `${at / 1000}.0`))).toBeNull()
    expect(await verified(headers => headers.set('webhook-signature', signed.headers.get('webhook-signature')!.replace('v1,', 'v2,')))).toBeNull()
    expect(await verified(headers => headers.set('webhook-id', 'msg_2'))).toBeNull()
    // The same delivery, retried under its id an hour later: stale by then.
    expect(await adapter.verifyWebhook(signed.body, signed.headers, [secret], at + 3_600_000)).toBeNull()
  })
})

describe('dodo, the catalog\'s discounts', () => {
  const price = (id: string, interval: 'month' | 'year'): World['products'][number] => ({ id, key: id, name: id, archived: false, interval, prices: [{ currency: 'eur', amount: 699 }], trialDays: null })
  /** The adapter over a Dodo that sells a monthly and a yearly price, and the bodies it was sent. */
  function selling() {
    const world: World = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [price('pdt_month', 'month'), price('pdt_year', 'year')], objects: {}, endpoints: [], rotatedSecret: '' }
    const made = dodo((_route, request) => api(request, world))
    return { ...made, discounts: made.adapter.discounts, held: () => world.objects.discounts ?? [], writes: () => made.sent.filter(request => request.method !== 'GET').map(request => [routeOf(request), request.body ? sentBody(request) : undefined] as const) }
  }
  const beta = { key: 'beta30', name: 'Beta', code: 'beta30', percentOff: 12.5, duration: 'repeating' as const, months: 3, maxRedemptions: 500, perCustomer: 1, startsAt: Date.UTC(2027, 0, 1), endsAt: Date.UTC(2027, 2, 31), productIds: ['pdt_month'] }

  it('makes one object of a discount, its code, its limits and its dates, its percentage in basis points', async () => {
    const { discounts, writes } = selling()
    expect(await discounts.upsert(beta)).toMatchObject({ ...beta, code: 'BETA30', id: 'dsc_1', managed: true, amountOff: null, redemptions: 0 })
    expect(writes()).toEqual([['POST discounts', {
      name: 'Beta', type: 'percentage', amount: 1250, code: 'beta30', subscription_cycles: 3, starts_at: '2027-01-01T00:00:00.000Z', expires_at: '2027-03-31T00:00:00.000Z', usage_limit: 500, per_customer_usage_limit: 1, restricted_to: ['pdt_month'], preserve_on_plan_change: true, metadata: { key: 'beta30', managedBy: 'nuxt-backend', months: '3' },
    }]])
  })

  it('makes up a code nobody can guess for a discount without one, and says it has none', async () => {
    const { discounts, held } = selling()
    const made = await discounts.upsert({ key: 'stay', name: 'Stay', amountOff: { eur: 500 }, productIds: ['pdt_month'] })
    expect(made).toMatchObject({ code: null, percentOff: null, amountOff: { eur: 500 }, duration: 'once', months: null })
    expect(held()[0]).toMatchObject({ type: 'flat', amount: 500, currency_options: [{ currency: 'EUR', is_default: true, max_amount_possible: 500 }], subscription_cycles: 1, code: expect.stringMatching(/^[0-9A-F]{32}$/) })
    expect(await discounts.list()).toEqual([made])
    // Public from now on, and hidden again under another code.
    expect(await discounts.upsert({ id: made.id, key: 'stay', code: 'STAY' })).toMatchObject({ id: made.id, code: 'STAY' })
    expect(await discounts.upsert({ id: made.id, key: 'stay', code: null })).toMatchObject({ id: made.id, code: null })
    expect(held()[0]!.code).toMatch(/^[0-9A-F]{32}$/)
  })

  it('counts its months in payments: a year in one on a yearly price, and refuses to mix them', async () => {
    const { discounts, held, writes } = selling()
    expect(await discounts.upsert({ ...beta, months: 24, productIds: ['pdt_year'] })).toMatchObject({ duration: 'repeating', months: 24 })
    expect(held()[0]).toMatchObject({ subscription_cycles: 2 })
    // One payment, and still twelve months.
    expect(await discounts.upsert({ ...beta, key: 'year', months: 12, productIds: ['pdt_year'] })).toMatchObject({ duration: 'repeating', months: 12 })
    expect(await discounts.upsert({ ...beta, key: 'ever', duration: 'forever', months: null, productIds: ['pdt_month', 'pdt_year'] })).toMatchObject({ duration: 'forever', months: null })
    const before = writes().length
    await expect(discounts.upsert({ ...beta, months: 12, productIds: ['pdt_month', 'pdt_year'] })).rejects.toThrow('declare one for each')
    // A dry run refuses the same.
    await expect(discounts.check!(undefined, { ...beta, months: 12, productIds: ['pdt_month', 'pdt_year'] })).rejects.toThrow('declare one for each')
    await discounts.check!(undefined, { ...beta, months: 24, productIds: ['pdt_year'] })
    expect(writes()).toHaveLength(before)
  })

  it('changes only the fields a write moves, the months of a held discount included', async () => {
    const { discounts, writes } = selling()
    const { id } = await discounts.upsert(beta)
    expect(await discounts.upsert({ id, key: 'beta30', endsAt: null, perCustomer: null })).toMatchObject({ endsAt: null, perCustomer: null, months: 3, code: 'BETA30' })
    expect(await discounts.upsert({ id, key: 'beta30', months: 6 })).toMatchObject({ months: 6 })
    expect(writes().slice(1)).toEqual([
      ['PATCH discounts/:id', { expires_at: null, per_customer_usage_limit: null }],
      ['PATCH discounts/:id', { subscription_cycles: 6, metadata: { key: 'beta30', managedBy: 'nuxt-backend', months: '6' } }],
    ])
  })

  it('retires one nobody redeemed by deleting it, and keeps a redeemed one, ended and under another code', async () => {
    const { discounts, held, writes } = selling()
    await discounts.retire!(await discounts.upsert(beta))
    expect(writes().at(-1)![0]).toBe('DELETE discounts/:id')
    expect(held()).toEqual([])
    const made = await discounts.upsert(beta)
    held()[0]!.times_used = 1
    await discounts.retire!({ ...made, redemptions: 1 })
    const [retired] = await discounts.list()
    expect(retired).toMatchObject({ key: 'beta30', managed: true, code: null, percentOff: 12.5, redemptions: 1, metadata: { retired: 'true' } })
    expect(retired!.endsAt).toBeLessThanOrEqual(Date.now())
    // One that has ended keeps the end it had.
    await discounts.retire!({ ...made, redemptions: 1, endsAt: 1 })
    expect(writes().at(-1)![1]).not.toHaveProperty('expires_at')
  })

  it('reads a discount made in the dashboard as nobody\'s, and one it cannot read not at all', () => {
    const own = { discount_id: 'dsc_9', code: 'SUMMER', type: 'flat', amount: 300, currency_options: [{ currency: 'USD', max_amount_possible: 300 }], subscription_cycles: 3, usage_limit: null, restricted_to: [], times_used: 4, created_at: '2026-12-01T00:00:00Z' }
    expect(readDodoDiscount(own)).toMatchObject({ key: null, managed: false, name: 'SUMMER', code: 'SUMMER', amountOff: { usd: 300 }, duration: 'repeating', months: 3, productIds: [], redemptions: 4 })
    expect(readDodoDiscount({ ...own, subscription_cycles: null })).toMatchObject({ duration: 'forever', months: null })
    expect(readDodoDiscount({ ...own, amount: null })).toMatchObject({ amountOff: { usd: 300 } })
    expect(readDodoDiscount({ ...own, amount: 300, currency_options: null })).toMatchObject({ amountOff: { usd: 300 } })
    for (const type of ['flat', 'percentage']) expect(readDodoDiscount({ ...own, type, amount: 'much', currency_options: [] })).toBeNull()
  })
})
