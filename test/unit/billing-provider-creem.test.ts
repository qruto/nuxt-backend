import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createCreemProvider, CREEM_WEBHOOK_EVENTS } from '../../src/convex/billing/providers/creem/index'
import { readCreemDiscount } from '../../src/convex/billing/providers/creem/discounts'
import { creemOrder } from '../../src/convex/billing/providers/creem/read'
import { StaleDelivery } from '../../src/convex/billing/providers/http'
import { ProviderAnswerError, BillingUnsupportedError } from '../../src/convex/billing/providers/types'
import type { ProviderEvent, ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { fakeCredential } from '../helpers/secrets'
import { claimData, describeProvider, memoryPipeline, orderState, refundState, subscriptionState } from './billing-provider-suite'
import type { DeliveryStamp, EventCase, ProviderFixtures, SentRequest, World } from './billing-provider-suite'

// Creem under the conformance suite, and then on the wire.
//
// The objects are the test store's own: test/fixtures/billing/creem/*.json
// holds what its API answered on 2026-12-10 (subscriptions, transactions,
// orders, customers, products), scrubbed. No webhook body is recorded: the
// store's one endpoint is disabled and Creem's API lists no past delivery.
// Every delivery here is built, `recorded: false`, as Creem's docs lay one
// out (docs.creem.io/code/webhooks, read 2026-12-10): the envelope
// `{ id, eventType, created_at, object }` around an object the API
// returned, or a variation of one. A refund and a dispute, which the API
// does not read, are built from the documented samples alone.

type Json = Record<string, unknown>

const recorded = (file: string): Json[] => (JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/billing/creem/${file}.json`, import.meta.url)), 'utf8')) as { items: Json[] }).items
const byId = (items: Json[], id: string): Json => {
  const found = items.find(item => item.id === id)
  if (!found) throw new Error(`No recorded ${id}.`)
  return found
}

const subscriptions = recorded('subscriptions')
const transactions = recorded('transactions')
const products = recorded('products')

/** The store's three subscriptions and its one-time purchase, by what happened to each on 2026-12-08. */
const store = {
  /** Subscribed and refunded: its one transaction's period starts a second before the subscription's `created_at`. */
  plain: byId(subscriptions, 'sub_1ybqpxUh508PU05rBBEbLC'),
  /** A one-day trial ended early (`POST …/end-trial`): a 0.00 transaction for the trial, then the first charge 39 seconds later. */
  trial: byId(subscriptions, 'sub_4ccfcOvYXmfgoUnGD7Qfsp'),
  /** Moved from monthly to yearly, then set to cancel at the period's end. */
  yearly: byId(subscriptions, 'sub_1oYXCKN9UJuLQ0Nz3Uzs2L'),
  /** The 100-credit pack: paid, then refunded in full. */
  packOrder: byId(recorded('orders'), 'ord_6Hv5T01zjCDr5hw81VwoR2'),
  packTransaction: byId(transactions, 'tran_78CLljFch5I1U445wvbnbo'),
  pack: byId(products, 'prod_6Avq3cHUuz9QahelktvMp0'),
  buyer: byId(recorded('customers'), 'cust_3ABF8rkQRAnEJWvhzJPTdo'),
}

const DAY = 86_400_000
const at = (text: string): number => Date.parse(text)
const iso = (time: number | null): string | null => time === null ? null : new Date(time).toISOString()
const envelope = (eventType: string, object: Json, stamp: DeliveryStamp): string => JSON.stringify({ id: stamp.id, eventType, created_at: stamp.at, object })

/** The package's statuses in Creem's words; one set to end with its period is `scheduled_cancel`. */
const CREEM_WORD: Record<ProviderSubscription['status'], string> = { incomplete: 'incomplete', trialing: 'trialing', active: 'active', past_due: 'past_due', paused: 'paused', ended: 'canceled' }

/**
 * A recorded subscription in another state. The customer keeps the
 * metadata Creem copied to it from its first checkout, another entity's
 * `entity_id` included: the entity of a subscription is its own.
 */
function subscriptionData(state: ProviderSubscription, from: Json = store.plain): Json {
  const trialing = state.status === 'trialing'
  return {
    ...from,
    id: state.id,
    product: { ...(from.product as Json), id: state.productId, price: state.amount, currency: state.currency?.toUpperCase() },
    customer: { ...(from.customer as Json), id: state.customerId },
    items: [{ ...(from.items as Json[])[0], product_id: state.productId }],
    status: state.cancelAtPeriodEnd ? 'scheduled_cancel' : CREEM_WORD[state.status],
    current_period_start_date: iso(state.currentPeriodStart),
    // A trial is the period itself; Creem keeps the last period's end on a subscription that is over.
    current_period_end_date: iso(trialing ? state.trialEnd ?? state.currentPeriodEnd : state.currentPeriodEnd ?? state.endedAt),
    canceled_at: iso(state.endedAt),
    updated_at: iso(state.updatedAt),
    metadata: claimData(state),
  }
}

/** A recorded transaction with other facts: `amount` is before tax, `amount_paid` with it. */
function transactionData(order: ProviderOrder): Json {
  const { subscription: _subscription, period_start: _start, period_end: _end, ...transaction } = transactions[0]!
  return {
    ...transaction,
    id: order.id,
    amount: order.amount - (order.taxAmount ?? 0),
    amount_paid: order.amount,
    currency: order.currency.toUpperCase(),
    type: order.subscriptionId ? 'invoice' : 'payment',
    tax_amount: order.taxAmount,
    status: 'paid',
    refunded_amount: null,
    customer: order.customerId,
    created_at: order.paidAt,
    // A one-time payment has no subscription and no period.
    ...(order.subscriptionId ? { subscription: order.subscriptionId, period_start: order.periodStart, period_end: order.periodEnd } : {}),
  }
}

/**
 * A `subscription.paid`: the subscription whole, with the transaction that
 * paid for it. A transaction has no time of change, so the event is at the
 * subscription's: the suite's subscription in the order's period, last
 * changed when that period started. The store's paid subscriptions say so:
 * each one's `updated_at` is within two seconds of its period's start, on
 * either side of its charge (`sub_1ybq…` before it, `sub_4ccf…` after), and
 * never the order's own later times. A first charge's period starts just
 * before the subscription was created.
 */
function paidData(order: ProviderOrder): Json {
  const periodStart = order.periodStart ?? order.paidAt
  const state = subscriptionState({ id: order.subscriptionId ?? 'sub_1', customerId: order.customerId, entityId: order.entityId, ...(order.checkoutKey === undefined ? {} : { checkoutKey: order.checkoutKey }), productId: order.productId ?? 'prod_a', currentPeriodStart: periodStart, currentPeriodEnd: order.periodEnd, updatedAt: periodStart })
  return {
    ...subscriptionData(state),
    created_at: iso(order.reason === 'subscription_create' ? periodStart + 1400 : periodStart - 30 * DAY),
    last_transaction_id: order.id,
    last_transaction: { ...transactionData(order), customer: null },
    metadata: { ...order.metadata, ...claimData(order) },
  }
}

/** A completed one-time checkout, on the recorded order of the pack. Creem's order opens with the checkout and is updated when it is paid. */
function checkoutData(order: ProviderOrder): Json {
  const net = order.amount - (order.taxAmount ?? 0)
  return {
    id: order.checkoutId ?? 'ch_1',
    object: 'checkout',
    order: { ...store.packOrder, customer: order.customerId, product: order.productId, amount: net, sub_total: net, tax_amount: order.taxAmount, amount_due: order.amount, amount_paid: order.amount, currency: order.currency.toUpperCase(), transaction: order.id, created_at: iso(order.paidAt - 29_000), updated_at: iso(order.updatedAt ?? order.paidAt) },
    product: { ...store.pack, id: order.productId },
    units: 1,
    customer: { ...store.buyer, id: order.customerId },
    custom_fields: [],
    status: 'completed',
    metadata: { ...order.metadata, ...claimData(order) },
    mode: 'test',
  }
}

/** A refund or a dispute as Creem's docs sample one: of a transaction, with `created_at` and no `updated_at`; a dispute with no status at all. */
function reversalData(refund: Refund): Json {
  const transaction = { ...store.packTransaction, id: refund.orderId, status: refund.kind === 'dispute' ? 'chargeback' : 'refunded' }
  const around = { transaction, order: store.packOrder, customer: store.buyer, created_at: refund.createdAt, mode: 'test' }
  if (refund.kind === 'dispute') return { id: refund.id, object: 'dispute', amount: refund.amount, currency: refund.currency.toUpperCase(), ...around }
  return { id: refund.id, object: 'refund', status: refund.status, refund_amount: refund.amount, refund_currency: refund.currency.toUpperCase(), reason: refund.reason ?? 'requested_by_customer', ...around }
}

const orderEvent = (order: ProviderOrder, stamp: DeliveryStamp): string => order.subscriptionId ? envelope('subscription.paid', paidData(order), stamp) : envelope('checkout.completed', checkoutData(order), stamp)
const refundEvent = (refund: Refund, stamp: DeliveryStamp): string => envelope(refund.kind === 'dispute' ? 'dispute.created' : 'refund.created', reversalData(refund), stamp)

/** An object the API returned, as Creem would deliver it under `eventType`. */
const delivered = (eventType: string, object: Json) => (stamp: DeliveryStamp): string => envelope(eventType, object, stamp)
/** The recorded subscription in another state, under an event the store never sent. */
const built = (eventType: string, state: Partial<ProviderSubscription>, over: Json = {}) => (stamp: DeliveryStamp): string => envelope(eventType, { ...subscriptionData(subscriptionState(state)), ...over }, stamp)

const STUDIO = 'prod_Kc2Rv4LqnBePEpA52VWzR'
/** The trial of the store's trial subscription, as its 0.00 transaction dates it: one day. */
const TRIAL = { start: 1796748772575, end: 1796835172575 }

/** What the recorded subscriptions read as. */
const READ = {
  plain: { id: 'sub_1ybqpxUh508PU05rBBEbLC', customerId: 'cust_6dq6NT7sQAAkhxNpQjcPXy', entityId: 'kn71s5q20y5gbwf8zayxqgqc098kqfa0', productId: STUDIO, status: 'active', cancelAtPeriodEnd: false, startedAt: at('2026-12-08T16:42:25.248Z'), currentPeriodStart: at('2026-12-08T16:42:23.871Z'), currentPeriodEnd: at('2027-01-08T16:42:23.871Z'), trialEnd: null, endedAt: null, amount: 1200, currency: 'usd', pendingChange: null, resumesAt: null, updatedAt: at('2026-12-08T16:42:25.361Z') },
  trial: { id: 'sub_4ccfcOvYXmfgoUnGD7Qfsp', customerId: 'cust_2rL8HSEisf07pGhBkAAEkU', entityId: 'kn7edxqn3e49090g0r00f0mdjn8kpr03', productId: STUDIO, status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: at('2026-12-08T16:53:31.789Z'), currentPeriodEnd: at('2027-01-08T16:53:31.375Z'), trialEnd: null, endedAt: null, amount: 1200, currency: 'usd', pendingChange: null, resumesAt: null, updatedAt: at('2026-12-08T16:53:33.873Z') },
} satisfies Record<string, ProviderSubscription>

/** The first charge after the trial: 12.00 and 2.40 of tax, for the period its transaction names. */
const TRIAL_CHARGE: ProviderOrder = { id: 'tran_6mKOtXHWbAcjtio8ff6nPK', customerId: READ.trial.customerId, entityId: READ.trial.entityId, productId: STUDIO, subscriptionId: READ.trial.id, checkoutId: null, reason: 'subscription_cycle', amount: 1440, taxAmount: 240, currency: 'usd', invoiceNumber: null, periodStart: 1796748811789, periodEnd: 1799427211375, paidAt: 1796748812153, metadata: { openedBy: 'm97aqyp8tr3zkm3y3sa8kqgmf18kpwn8', entity_id: READ.trial.entityId }, updatedAt: null }

const subscriptionUpdated = (providerType: string, subscription: Record<string, unknown>) => ({ type: 'subscription.updated', providerType, subscription, version: expect.any(Number) })

const events: EventCase[] = [
  // The pack's checkout: the order is under its transaction's id, at the order's own `updated_at`.
  { name: 'checkout.completed', recorded: false, body: delivered('checkout.completed', { ...checkoutData(orderState({ checkoutId: 'ch_3hXkP0pack' })), order: store.packOrder, product: store.pack, customer: store.buyer, metadata: (store.yearly.metadata as Json) }), expect: [{ type: 'order.paid', providerType: 'checkout.completed', version: at('2026-12-08T15:38:15.108Z'), order: { id: 'tran_78CLljFch5I1U445wvbnbo', customerId: 'cust_3ABF8rkQRAnEJWvhzJPTdo', entityId: 'kn70en1w8rzh0rdak4kw25yefd8kq3sa', productId: 'prod_6Avq3cHUuz9QahelktvMp0', subscriptionId: null, checkoutId: 'ch_3hXkP0pack', reason: 'purchase', amount: 600, taxAmount: 100, currency: 'usd', invoiceNumber: null, periodStart: null, periodEnd: null, paidAt: at('2026-12-08T15:38:15.108Z'), updatedAt: at('2026-12-08T15:38:15.108Z') } }] },
  { name: 'subscription.active', recorded: false, body: delivered('subscription.active', store.plain), expect: [{ type: 'subscription.updated', providerType: 'subscription.active', subscription: READ.plain, version: READ.plain.updatedAt }] },
  // The whole subscription and the charge, as one event at the subscription's version.
  { name: 'subscription.paid', recorded: false, body: delivered('subscription.paid', store.trial), expect: [{ type: 'order.paid', providerType: 'subscription.paid', version: READ.trial.updatedAt, subscription: READ.trial, order: TRIAL_CHARGE }] },
  // The trial is the period: its end is the trial's end.
  { name: 'subscription.trialing', recorded: false, body: delivered('subscription.trialing', { ...store.trial, status: 'trialing', current_period_start_date: iso(TRIAL.start), current_period_end_date: iso(TRIAL.end) }), expect: [subscriptionUpdated('subscription.trialing', { id: READ.trial.id, status: 'trialing', currentPeriodStart: TRIAL.start, currentPeriodEnd: TRIAL.end, trialEnd: TRIAL.end })] },
  { name: 'subscription.update', recorded: false, body: built('subscription.update', { productId: 'prod_b', updatedAt: at('2026-12-02T10:00:00Z') }), expect: [{ type: 'subscription.updated', providerType: 'subscription.update', version: at('2026-12-02T10:00:00Z'), subscription: { productId: 'prod_b', status: 'active' } }] },
  // Still active until the period ends, a year out.
  { name: 'subscription.scheduled_cancel', recorded: false, body: delivered('subscription.scheduled_cancel', store.yearly), expect: [subscriptionUpdated('subscription.scheduled_cancel', { id: 'sub_1oYXCKN9UJuLQ0Nz3Uzs2L', productId: 'prod_2T8RW70vfr8EakOe2aOqDw', status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: at('2027-12-08T15:42:28.000Z'), endedAt: null, amount: 12_000, updatedAt: at('2026-12-08T15:43:15.794Z') })] },
  { name: 'subscription.past_due', recorded: false, body: built('subscription.past_due', { status: 'past_due' }), expect: [subscriptionUpdated('subscription.past_due', { status: 'past_due', cancelAtPeriodEnd: false })] },
  { name: 'subscription.unpaid', recorded: false, body: built('subscription.unpaid', {}, { status: 'unpaid' }), expect: [subscriptionUpdated('subscription.unpaid', { status: 'past_due', endedAt: null })] },
  // The period ended unpaid and the status is whatever it was: Creem may still collect.
  { name: 'subscription.expired', recorded: false, body: built('subscription.expired', { status: 'past_due' }), expect: [subscriptionUpdated('subscription.expired', { status: 'past_due', endedAt: null })] },
  { name: 'subscription.paused', recorded: false, body: built('subscription.paused', { status: 'paused' }), expect: [subscriptionUpdated('subscription.paused', { status: 'paused', resumesAt: null })] },
  { name: 'subscription.canceled', recorded: false, body: built('subscription.canceled', { status: 'ended', currentPeriodEnd: null, endedAt: at('2026-12-03T09:00:00Z'), updatedAt: at('2026-12-03T09:00:01Z') }), expect: [subscriptionUpdated('subscription.canceled', { status: 'ended', cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: at('2026-12-03T09:00:00Z') })] },
  // The pack's refund, in full, tax included.
  { name: 'refund.created', recorded: false, body: delivered('refund.created', reversalData(refundState({ id: 'ref_4tZpack', orderId: 'tran_78CLljFch5I1U445wvbnbo', amount: 600, currency: 'usd', reason: null, createdAt: 1796744400000 }))), expect: [{ type: 'order.refunded', providerType: 'refund.created', version: 1796744400000, refund: { id: 'ref_4tZpack', kind: 'refund', orderId: 'tran_78CLljFch5I1U445wvbnbo', status: 'succeeded', amount: 600, currency: 'usd', reason: 'requested_by_customer', createdAt: 1796744400000, updatedAt: null } }] },
  { name: 'dispute.created', recorded: false, body: delivered('dispute.created', reversalData(refundState({ id: 'disp_7qRpack', kind: 'dispute', orderId: 'tran_78CLljFch5I1U445wvbnbo', amount: 600, currency: 'usd', createdAt: 1796744500000 }))), expect: [{ type: 'order.disputed', providerType: 'dispute.created', version: 1796744500000, refund: { id: 'disp_7qRpack', kind: 'dispute', orderId: 'tran_78CLljFch5I1U445wvbnbo', status: 'pending', amount: 600, currency: 'usd', reason: null, updatedAt: null } }] },
]

const refused = (status: number) => new Response(JSON.stringify({ trace_id: 'made-up', status, error: 'Refused', message: ['not shown'] }), { status })

/** Creem's answer for a search: one item a page. */
function page(item: unknown, world: World, request: SentRequest): Json {
  const current = Number(request.url.searchParams.get('page_number'))
  return { items: [item], pagination: { total_records: world.pages, total_pages: world.pages, current_page: current, next_page: current < world.pages ? current + 1 : null, prev_page: current > 1 ? current - 1 : null } }
}

/** The subscription the fake holds, its latest charge the fake's order, in a status of Creem's own when the case sets one. */
const subscriptionAnswer = (world: World): Json => ({ ...subscriptionData(world.subscription), last_transaction_id: world.order.id, ...(world.providerStatus ? { status: world.providerStatus } : {}) })

/** Each product's own `metadata`, by id, where the fake holds more than its key: Creem replaces the object whole on a write. */
const productMetadata = new Map<string, Json>()

/** A product of the fake's catalog as Creem answers it. */
const productAnswer = (product: World['products'][number]): Json => ({ id: product.id, object: 'product', name: product.name, price: product.prices[0]?.amount, currency: product.prices[0]?.currency.toUpperCase(), billing_type: product.interval ? 'recurring' : 'onetime', billing_period: product.interval ? `every-${product.interval}` : 'once', status: product.archived ? 'archived' : 'active', trial_period_days: product.trialDays, metadata: productMetadata.get(product.id) ?? (product.key ? { key: product.key } : {}) })

/**
 * Creem's two product writes, as its docs describe them: `POST /products`
 * upserts by `external_id`, `PATCH /products/{id}` updates by id (and may
 * set `external_id`). Both change only the fields sent: a field left out
 * keeps its value, and `trial_period_days: null` takes a trial off.
 */
function writeProduct(request: SentRequest, world: World, byId?: string): Json {
  const body = JSON.parse(request.body ?? '{}') as Json
  const held = byId ? world.products.find(product => product.id === byId) : world.products.find(product => product.key === body.external_id)
  if (byId && !held) return refused(404) as never
  const sent = (field: string) => Object.hasOwn(body, field)
  // One `external_id` a product: another's is refused.
  if (sent('external_id') && world.products.some(product => product.key === body.external_id && product.id !== held?.id)) return refused(409) as never
  const interval = sent('billing_period') ? (body.billing_period === 'every-year' ? 'year' as const : body.billing_period === 'every-month' ? 'month' as const : null) : held?.interval ?? null
  const product = {
    id: held?.id ?? `prod_made_${world.products.length + 1}`,
    key: sent('external_id') ? String(body.external_id) : held?.key ?? null,
    name: sent('name') ? String(body.name) : held?.name ?? '',
    archived: sent('status') ? body.status === 'archived' : held?.archived ?? false,
    interval,
    prices: sent('price') ? [{ currency: String(body.currency ?? held?.prices[0]?.currency).toLowerCase(), amount: Number(body.price) }] : held?.prices ?? [],
    trialDays: sent('trial_period_days') ? (typeof body.trial_period_days === 'number' ? body.trial_period_days : null) : held?.trialDays ?? null,
  }
  if (sent('metadata')) productMetadata.set(product.id, body.metadata as Json)
  world.products = [...world.products.filter(each => each.id !== product.id), product]
  return productAnswer(product)
}

/**
 * Creem's discounts, as its test store answered on 2026-12-31: `POST
 * /discounts` finds a live one by `external_id` and changes its name alone,
 * a code is one live discount's, and one is made up where none is sent.
 */
function writeDiscount(request: SentRequest, world: World): Json {
  const body = JSON.parse(request.body ?? '{}') as Json
  const held = world.objects.discounts ??= []
  const existing = held.find(discount => discount.external_id === body.external_id)
  if (existing && Object.entries(body).some(([field, value]) => field !== 'name' && JSON.stringify(existing[field]) !== JSON.stringify(value))) return refused(409) as never
  if (existing) return Object.assign(existing, body)
  if (body.code && held.some(discount => discount.code === body.code)) return refused(409) as never
  const made = { id: `dis_${held.length + 1}`, object: 'discount', mode: 'test', status: 'active', code: 'MADEUPBYCREEM', redeem_count: 0, created_at: iso(Date.UTC(2026, 11, 1)), updated_at: iso(Date.UTC(2026, 11, 1)), ...body }
  held.push(made)
  return made
}

/** The test store's API, as far as the adapter calls it. */
function api(request: SentRequest, world: World): unknown {
  const route = `${request.method} ${request.url.pathname.replace('/v1/', '').replace(/^subscriptions\/[^/]+\/(?=upgrade|cancel|resume|pause)/, 'subscriptions/:id/').replace(/^products\/(?!search$)[^/]+$/, 'products/:id').replace(/^discounts\/[^/]+\/delete$/, 'discounts/:id/delete')}`
  switch (route) {
    case 'POST checkouts': return { id: 'ch_1', object: 'checkout', status: 'pending', checkout_url: world.url ?? 'https://checkout.example/ch_1', mode: 'test' }
    case 'GET checkouts': return { id: 'ch_1', object: 'checkout', status: 'completed', order: { ...store.packOrder, transaction: world.order.id }, subscription: subscriptionAnswer(world) }
    case 'POST customers/billing': return { customer_portal_link: world.url ?? 'https://portal.example/session' }
    case 'GET customers': return world.customerExists ? { ...store.buyer, id: 'cus_1' } : refused(404)
    case 'GET subscriptions':
    case 'POST subscriptions/:id/upgrade':
    case 'POST subscriptions/:id/cancel':
    case 'POST subscriptions/:id/resume':
    case 'POST subscriptions/:id/pause': return subscriptionAnswer(world)
    case 'GET subscriptions/search': return page(subscriptionAnswer(world), world, request)
    case 'GET transactions': return transactionData(world.order)
    case 'GET transactions/search': return page(transactionData(world.order), world, request)
    case 'POST refunds': return { status: 'pending' }
    case 'GET discounts': return { id: request.url.searchParams.get('discount_id'), object: 'discount', status: 'active', code: 'TAKE20' }
    case 'GET discounts/search': return { items: world.objects.discounts ?? [], pagination: { next_page: null } }
    case 'POST discounts': return writeDiscount(request, world)
    case 'DELETE discounts/:id/delete': {
      const deleted = world.objects.discounts?.find(({ id }) => request.url.pathname.includes(`/${id}/`))
      // Its code and its `external_id` are free again.
      return deleted && deleted.status !== 'deleted' ? Object.assign(deleted, { status: 'deleted', code: deleted.id, external_id: null }) : refused(404)
    }
    case 'POST products': return writeProduct(request, world)
    case 'PATCH products/:id': return writeProduct(request, world, request.url.pathname.split('/').pop())
    case 'GET products': {
      const id = request.url.searchParams.get('product_id') ?? ''
      // A product the suite's catalog did not write: a plan of the store's, with no trial of its own.
      return productAnswer(world.products.find(held => held.id === id) ?? { id, key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    }
    case 'GET products/search': return { items: world.products.map(productAnswer), pagination: { next_page: null } }
    default: throw new Error(`The Creem fake has no ${route}.`)
  }
}

/** Creem's scheme, on Node's own HMAC: the hex digest of the body under the secret's text. */
const signature = (body: string, secret: string): string => createHmac('sha256', secret).update(body).digest('hex')
const sign: ProviderFixtures['sign'] = (body, { secret }) => ({ body, headers: new Headers({ 'creem-signature': signature(body, secret) }) })

// Signed outside this file and the adapter, by Node's `createHmac` as
// Creem's docs verify one (`createHmac('sha256', secret).update(payload)
// .digest('hex')`), with a key made up for the vector. The same procedure
// verified every delivery of the live run on 2026-12-08.
const VECTOR_AT = Date.UTC(2026, 11, 10, 12)
const vectors: ProviderFixtures['vectors'] = [{
  name: 'the hex HMAC-SHA256 of the body under the secret\'s own text',
  secret: () => ['whsec', 'madeUpForTheCreemVectorOnly01'].join('_'),
  body: `{"id":"evt_vector","eventType":"subscription.update","created_at":${VECTOR_AT},"object":{}}`,
  at: VECTOR_AT,
  headers: { 'creem-signature': '895669d300e1c8174161cbd10a3dc9c84758d02ee7902ca51f65360b1dd0d300' },
}]

const WHSEC = ['wh', 'sec_'].join('')

const fixtures: ProviderFixtures = {
  window: { past: 24 * 60 * 60_000, ahead: 5 * 60_000 },
  secret: () => fakeCredential(WHSEC),
  // Fifteen characters in all: under twenty whichever part of it is the key.
  shortSecret: () => fakeCredential(WHSEC).slice(0, 15),
  sign,
  vectors,
  // Creem signs the body alone: no header names the delivery, and none may.
  unsignedIdHeaders: { 'webhook-id': 'msg_forged', 'creem-event-id': 'msg_forged', 'x-creem-delivery': 'msg_forged' },
  ordering: 'timestamp',
  // A transaction (the package's order) carries `created_at` alone, and getOrder reads one with `updatedAt: null`; a refund and a dispute carry `created_at` alone and are never read. A subscription carries `updated_at`.
  timeless: ['order', 'refund'],
  lacks: { pendingChange: true, refundRead: true, reversalOutcomes: true, discountTerms: ['startsAt', 'perCustomer'] },
  subscriptionEvent: (state, stamp) => envelope('subscription.update', subscriptionData(state), stamp),
  statusEvent: (status, stamp, state) => envelope('subscription.update', { ...subscriptionData(subscriptionState(state)), status }, stamp),
  // The entity under every key but the subscription's own `entity_id`: other keys of its metadata, the customer's metadata and external id, the checkout's `request_id`.
  entityDecoy: (stamp) => {
    const data = subscriptionData(subscriptionState({ entityId: null }))
    return envelope('subscription.update', { ...data, entity_id: 'entity_1', request_id: 'entity_1', metadata: { entityId: 'entity_1', user_id: 'entity_1', referenceId: 'entity_1' }, customer: { ...(data.customer as Json), external_id: 'entity_1', metadata: { entity_id: 'entity_1' } } }, stamp)
  },
  orderEvent,
  // Creem sends no event for an order touched after it was paid.
  orderUpdatedEvent: null,
  refundEvent,
  customerDeletedEvent: null,
  unknownEvent: stamp => ({ providerType: 'credits.granted', body: envelope('credits.granted', { id: 'ctx_1', object: 'credit_transaction', customer: 'cus_1', amount: 100 }, stamp) }),
  idempotencyHeader: null,
  subscribed: CREEM_WEBHOOK_EVENTS,
  events,
  statuses: { incomplete: 'incomplete', trialing: 'trialing', active: 'active', scheduled_cancel: 'active', past_due: 'past_due', unpaid: 'past_due', expired: 'past_due', paused: 'paused', canceled: 'ended' },
  api,
}

describeProvider('creem', createCreemProvider, fixtures)

/** An adapter over a recording `fetch` that answers each request with `answer`. */
function wire(answer: (request: SentRequest) => unknown = () => ({}), environment: 'sandbox' | 'production' = 'sandbox') {
  const sent: SentRequest[] = []
  const apiKey = fakeCredential('creem_test_')
  const fetchImpl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const request: SentRequest = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
    sent.push(request)
    const body = answer(request)
    return body instanceof Response ? body : new Response(JSON.stringify(body ?? {}), { status: 200 })
  }) as typeof fetch
  return { adapter: createCreemProvider({ apiKey, environment, fetch: fetchImpl }), apiKey, sent, calls: (): string[] => sent.map(request => `${request.method} ${request.url.pathname}`), bodies: (): Json[] => sent.flatMap(request => request.body ? [JSON.parse(request.body) as Json] : []) }
}

const entity = { id: 'entity_1', kind: 'workspace' as const, email: 'delivered+creem@resend.dev' }

/** An adapter over the fake store's API, holding `products`. */
function storeOf(products: World['products']) {
  const world: World = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products, objects: {}, endpoints: [], rotatedSecret: '' }
  return { ...wire(request => api(request, world)), world }
}
const checkout = { productId: 'prod_a', kind: 'one_time' as const, entity, successUrl: 'https://app.example/thanks', idempotencyKey: 'checkout-key-9' }
const opened = () => ({ id: 'ch_1', checkout_url: 'https://checkout.example/ch_1' })
const NOW = Date.UTC(2026, 11, 8, 17)
let sequence = 0

/** Sign a body as Creem does and read it with an adapter that calls nothing. */
async function read(eventType: string, object: Json, options: { secret?: string, now?: number, stamp?: Partial<DeliveryStamp> } = {}): Promise<ProviderEvent[] | null> {
  const secret = options.secret ?? fakeCredential(WHSEC)
  const body = envelope(eventType, object, { id: `evt_${++sequence}`, at: NOW, ...options.stamp })
  return (await wire().adapter.verifyWebhook(body, new Headers({ 'creem-signature': signature(body, secret) }), [secret], options.now ?? NOW))?.events ?? null
}

describe('creem, reading what Creem sends', () => {
  it('counts a recorded refund of the whole as exactly what its transaction was paid, the tax included', () => {
    for (const [transaction, amount, taxAmount] of [[byId(transactions, 'tran_2eS9d0nMsXhXBp0oeeiPhu'), 1440, 240], [store.packTransaction, 600, 100]] as const) {
      expect(creemOrder(transaction)).toMatchObject({ amount, taxAmount })
      expect(transaction.refunded_amount).toBe(amount)
    }
  })

  it('Creem: subscription.paid carries the whole subscription with its order (Dec 8)', async () => {
    const [paid, ...rest] = await read('subscription.paid', store.plain) ?? []
    expect(rest).toEqual([])
    // One event: the subscription as its own events read it, and the charge, at the subscription's version.
    const [state] = await read('subscription.active', store.plain) ?? []
    expect(state).toMatchObject({ type: 'subscription.updated', subscription: READ.plain })
    expect(paid).toEqual({
      type: 'order.paid',
      providerType: 'subscription.paid',
      version: READ.plain.updatedAt,
      subscription: READ.plain,
      // The first charge: its period starts 1.4 seconds before the subscription's `created_at`. Refunded since, and paid all the same.
      order: { id: 'tran_2eS9d0nMsXhXBp0oeeiPhu', customerId: READ.plain.customerId, entityId: READ.plain.entityId, productId: STUDIO, subscriptionId: READ.plain.id, checkoutId: null, reason: 'subscription_create', amount: 1440, taxAmount: 240, currency: 'usd', invoiceNumber: null, periodStart: 1796748143871, periodEnd: 1799426543871, paidAt: 1796748145827, metadata: { openedBy: 'm973h2bfn7ksvvvrp4tgcntmx58kqg4v', entity_id: READ.plain.entityId }, updatedAt: null },
    })
  })

  it('Creem: checkout.completed for a subscription completes its checkout alone; the order is subscription.paid\'s', async () => {
    const subscribing = { ...checkoutData(orderState()), subscription: { ...store.plain, product: STUDIO, customer: READ.plain.customerId } }
    // The charge names no checkout: this is the word the checkout was paid (A3b2a review: else it was called abandoned a day on).
    expect(await read('checkout.completed', subscribing)).toEqual([{ type: 'checkout.completed', providerType: 'checkout.completed', checkoutId: 'ch_1', orderId: orderState().id, subscriptionId: READ.plain.id }])
    // A one-time checkout is the order itself, under its transaction's id.
    const pack = orderState({ id: 'tran_9', subscriptionId: null, checkoutId: 'ch_9', reason: 'purchase', periodStart: null, periodEnd: null, metadata: { gift: 'yes' } })
    expect(await read('checkout.completed', checkoutData(pack))).toEqual([{ type: 'order.paid', providerType: 'checkout.completed', version: pack.updatedAt, order: { ...pack, paidAt: pack.updatedAt, metadata: { gift: 'yes', entity_id: 'entity_1' } } }])
  })

  it('reads every recorded subscription, and the entity from its own metadata though the customer\'s names one too', async () => {
    for (const subscription of subscriptions) {
      const [event] = await read('subscription.update', subscription) ?? []
      if (event?.type !== 'subscription.updated') throw new Error(`Read as ${event?.type}.`)
      expect(event.subscription.entityId).toBe((subscription.metadata as Json).entity_id)
      expect(event.version).toBe(at(String(subscription.updated_at)))
    }
    // A subscription made in the dashboard for a customer who once checked out for another entity: no entity of its own.
    const { metadata: _metadata, ...bare } = store.plain
    expect((store.plain.customer as { metadata: Json }).metadata.entity_id).toBe(READ.plain.entityId)
    expect(await read('subscription.update', bare)).toMatchObject([{ type: 'subscription.updated', subscription: { entityId: null } }])
  })

  it('reads what a renewal charges from the embedded product, for each unit, and nothing where the product is an id', async () => {
    const three = { ...store.plain, items: [{ ...(store.plain.items as Json[])[0], units: 3 }] }
    expect(await read('subscription.update', three)).toMatchObject([{ subscription: { amount: 3600, currency: 'usd' } }])
    expect(await read('subscription.update', { ...store.plain, product: STUDIO })).toMatchObject([{ subscription: { productId: STUDIO, amount: null, currency: null } }])
  })

  it('a trial ends with its period, and a subscription past it has none', async () => {
    const trialing = { ...store.trial, status: 'trialing', current_period_start_date: iso(TRIAL.start), current_period_end_date: iso(TRIAL.end) }
    expect(await read('subscription.trialing', trialing)).toMatchObject([{ subscription: { status: 'trialing', trialEnd: TRIAL.end } }])
    // Ended early on 2026-12-08: active, in the paid period, and no trial left to read as running.
    expect(await read('subscription.active', store.trial)).toMatchObject([{ subscription: { status: 'active', trialEnd: null, currentPeriodStart: READ.trial.currentPeriodStart } }])
  })

  it('only canceled is over: expired and unpaid keep the plan while Creem may still collect', async () => {
    for (const status of ['expired', 'unpaid']) expect(await read('subscription.update', { ...store.plain, status }), status).toMatchObject([{ subscription: { status: 'past_due', endedAt: null, currentPeriodEnd: READ.plain.currentPeriodEnd } }])
    const over = { ...store.plain, status: 'canceled', canceled_at: '2026-12-09T08:00:00.000Z', updated_at: '2026-12-09T08:00:01.000Z' }
    expect(await read('subscription.canceled', over)).toMatchObject([{ subscription: { status: 'ended', endedAt: at('2026-12-09T08:00:00.000Z'), currentPeriodEnd: null } }])
    // No `canceled_at`: it ended when it last changed.
    expect(await read('subscription.canceled', { ...over, canceled_at: null })).toMatchObject([{ subscription: { endedAt: at('2026-12-09T08:00:01.000Z') } }])
  })

  it('a payload it cannot read whole is unreadable, never a sparse record', async () => {
    // A status with no word here, or one that is only a key of an object's prototype.
    for (const status of ['error', 'toString']) expect(await read('subscription.update', { ...store.plain, status }), status).toEqual([{ type: 'unreadable', providerType: 'subscription.update', objectId: READ.plain.id, refetch: { kind: 'subscription', id: READ.plain.id } }])
    // No `updated_at`: nothing to order the state by.
    const { updated_at: _updatedAt, ...unversioned } = store.plain
    expect(await read('subscription.update', unversioned)).toMatchObject([{ type: 'unreadable', objectId: READ.plain.id }])
    // A paid event whose transaction is missing: the state is applied, the charge is read by its id.
    const { last_transaction: _charge, ...chargeless } = store.plain
    expect(await read('subscription.paid', chargeless)).toEqual([
      { type: 'subscription.updated', providerType: 'subscription.paid', subscription: READ.plain, version: READ.plain.updatedAt },
      { type: 'unreadable', providerType: 'subscription.paid', objectId: 'tran_2eS9d0nMsXhXBp0oeeiPhu', refetch: { kind: 'order', id: 'tran_2eS9d0nMsXhXBp0oeeiPhu' } },
    ])
    // One that is not paid yet is no order.
    expect(await read('subscription.paid', { ...store.plain, last_transaction: { ...(store.plain.last_transaction as Json), status: 'pending' } })).toMatchObject([{ type: 'subscription.updated' }, { type: 'unreadable', refetch: { kind: 'order' } }])
    // A checkout with no order, or one whose order is not paid: logged under the checkout, with nothing the API could answer in its place.
    expect(await read('checkout.completed', { id: 'ch_bare', object: 'checkout' })).toEqual([{ type: 'unreadable', providerType: 'checkout.completed', objectId: 'ch_bare' }])
    expect(await read('checkout.completed', { ...checkoutData(orderState({ subscriptionId: null })), order: { ...store.packOrder, status: 'pending' } })).toEqual([{ type: 'unreadable', providerType: 'checkout.completed', objectId: 'ch_1' }])
    expect(await read('refund.created', { id: 'ref_bare', object: 'refund', status: 'succeeded' })).toEqual([{ type: 'unreadable', providerType: 'refund.created', objectId: 'ref_bare' }])
  })

  it('reads each refund status Creem documents, and a dispute as open whatever it holds', async () => {
    const refundOf = async (status: string) => (await read('refund.created', { ...reversalData(refundState()), status }))?.[0]
    for (const [status, word] of [['pending', 'pending'], ['requiresAction', 'pending'], ['succeeded', 'succeeded'], ['failed', 'failed'], ['canceled', 'failed']] as const) expect(await refundOf(status), status).toMatchObject({ type: 'order.refunded', refund: { status: word, orderId: 'ord_1', amount: 1200, currency: 'eur', updatedAt: null }, version: refundState().createdAt })
    expect(await refundOf('reversed')).toMatchObject({ type: 'unreadable', objectId: 'ref_1' })
    // Creem's dispute has no status and no later event: it reads as open, of its transaction, with no reason.
    const dispute = reversalData(refundState({ id: 'disp_1', kind: 'dispute', status: 'succeeded' }))
    expect(dispute).not.toHaveProperty('status')
    expect(await read('dispute.created', { ...dispute, status: 'lost' })).toEqual([{ type: 'order.disputed', providerType: 'dispute.created', version: refundState().createdAt, refund: { id: 'disp_1', kind: 'dispute', orderId: 'ord_1', status: 'pending', amount: 1200, currency: 'eur', reason: null, createdAt: refundState().createdAt, updatedAt: null } }])
  })

  it('reads Creem\'s own credit events, and any name it does not know, as ignored', async () => {
    for (const eventType of ['credits.granted', 'credits.consumed', 'customer_credits.exhausted', 'marketplace.grant.requested', 'constructor']) expect(await read(eventType, store.plain)).toEqual([{ type: 'ignored', providerType: eventType }])
    expect(CREEM_WEBHOOK_EVENTS).toHaveLength(13)
  })
})

describe('creem, verifying a delivery', () => {
  it('freshness is the body\'s own created_at, read after the signature: every automatic retry passes, a day-old body is stale', async () => {
    for (const retry of [30_000, 5 * 60_000, 30 * 60_000, 6 * 60 * 60_000]) expect(await read('subscription.update', store.plain, { now: NOW + retry }), String(retry)).not.toBeNull()
    await expect(read('subscription.update', store.plain, { now: NOW + 24 * 60 * 60_000 + 1 })).rejects.toBeInstanceOf(StaleDelivery)
    await expect(read('subscription.update', store.plain, { now: NOW - 5 * 60_000 - 1 })).rejects.toBeInstanceOf(StaleDelivery)
    // An ISO time reads as one; none at all, or no event id, is no delivery.
    const secret = fakeCredential(WHSEC)
    const verified = async (payload: Json) => {
      const body = JSON.stringify(payload)
      return wire().adapter.verifyWebhook(body, new Headers({ 'creem-signature': signature(body, secret) }), [secret], NOW)
    }
    expect(await verified({ id: 'evt_iso', eventType: 'credits.granted', created_at: new Date(NOW).toISOString(), object: {} })).toMatchObject({ provider: 'creem', deliveryId: 'evt_iso', sentAt: NOW, ordering: 'timestamp' })
    expect(await verified({ id: 'evt_untimed', eventType: 'credits.granted', object: {} })).toBeNull()
    expect(await verified({ eventType: 'credits.granted', created_at: NOW, object: {} })).toBeNull()
    expect(await verified({ id: '', eventType: 'credits.granted', created_at: NOW, object: {} })).toBeNull()
  })

  it('takes the signature in any case and with spaces around it, and a secret of Creem\'s own lengths: 21 or 22 characters after the prefix', async () => {
    const body = envelope('credits.granted', {}, { id: 'evt_case', at: NOW })
    const secret = fakeCredential(WHSEC).slice(0, 6 + 22)
    const { adapter } = wire()
    // The store of 2026-12-22 was issued 21: every delivery it signed was refused.
    for (const issued of [secret, secret.slice(0, 6 + 21)]) expect(await adapter.verifyWebhook(body, new Headers({ 'creem-signature': ` ${signature(body, issued).toUpperCase()} ` }), [issued], NOW)).not.toBeNull()
    const short = secret.slice(0, 6 + 19)
    expect(await adapter.verifyWebhook(body, new Headers({ 'creem-signature': signature(body, short) }), [short], NOW)).toBeNull()
    // A short secret on the list does not stop the good one after it.
    expect(await adapter.verifyWebhook(body, new Headers({ 'creem-signature': signature(body, secret) }), [short, secret], NOW)).not.toBeNull()
  })
})

describe('creem, through the pipeline', () => {
  const secret = fakeCredential(WHSEC)
  /** What Creem holds while the deliveries arrive: each subscription as its latest delivery had it. */
  const run = () => {
    const held = new Map<string, Json>()
    const transactions = new Map<string, Json>()
    const { adapter, calls } = wire((request) => {
      const subscription = held.get(request.url.searchParams.get('subscription_id') ?? '')
      if (request.url.pathname === '/v1/transactions') return transactions.get(request.url.searchParams.get('transaction_id') ?? '') ?? refused(404)
      return request.url.pathname === '/v1/subscriptions' && subscription ? subscription : refused(404)
    })
    const rows = memoryPipeline({ provider: 'creem', read: adapter, now: () => NOW })
    // Recorded before a checkout carried its key: the customers are linked already.
    for (const { customerId, entityId } of [...Object.values(READ), orderState()]) rows.customers.set(customerId, [entityId!])
    let count = 0
    return {
      ...rows,
      calls,
      held,
      transactions,
      arrive: async (eventType: string, object: Json, id = `evt_run_${++count}`): Promise<string> => {
        if (object.object === 'subscription') held.set(String(object.id), object)
        const body = envelope(eventType, object, { id, at: NOW })
        return (await rows.deliver(await adapter.verifyWebhook(body, new Headers({ 'creem-signature': signature(body, secret) }), [secret], NOW))).outcomes.join(',') || 'ignored'
      },
    }
  }

  it('a subscription never recorded is stored from its first paid event (Dec 8: Creem)', async () => {
    const rows = run()
    // What the test store sent at a checkout on 2026-12-08: `subscription.paid` and `checkout.completed`, and no `subscription.active`.
    expect(await rows.arrive('subscription.paid', store.plain)).toBe('applied')
    expect(await rows.arrive('checkout.completed', { ...checkoutData(orderState()), subscription: { id: READ.plain.id } })).toBe('unchanged')
    // An id the records did not hold: read once, and stored as the provider holds it.
    expect(rows.calls()).toEqual(['GET /v1/subscriptions'])
    expect(rows.subscriptions.get(READ.plain.id)).toMatchObject({ status: 'active', productId: STUDIO, entityId: READ.plain.entityId, currentPeriodStart: READ.plain.currentPeriodStart, providerUpdatedAt: READ.plain.updatedAt })
    expect(rows.orders.get('tran_2eS9d0nMsXhXBp0oeeiPhu')).toMatchObject({ status: 'paid', announced: true, amount: 1440, entityId: READ.plain.entityId })
    expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: 'tran_2eS9d0nMsXhXBp0oeeiPhu', productId: STUDIO, subscriptionId: READ.plain.id, periodStart: READ.plain.currentPeriodStart, periodEnd: READ.plain.currentPeriodEnd }])
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])

    // The renewal a month on: the paid event brings the new period itself, and nothing is read.
    const next = { start: READ.plain.currentPeriodEnd, end: READ.plain.currentPeriodEnd + 31 * DAY }
    const renewed = { ...store.plain, current_period_start_date: iso(next.start), current_period_end_date: iso(next.end), updated_at: iso(next.start + 2000), last_transaction_id: 'tran_renewal', last_transaction: { ...(store.plain.last_transaction as Json), id: 'tran_renewal', status: 'paid', refunded_amount: null, period_start: next.start, period_end: next.end, created_at: next.start + 1000 } }
    expect(await rows.arrive('subscription.paid', renewed)).toBe('applied')
    expect(rows.orders.get('tran_renewal')).toMatchObject({ reason: 'subscription_cycle', periodStart: next.start })
    expect(rows.planGrants().get(READ.plain.id)).toMatchObject({ orderId: 'tran_renewal', periodStart: next.start, periodEnd: next.end })
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.renewed', 'order.paid'])
    expect(rows.calls()).toHaveLength(1)
  })

  // What the test store sent on 2026-12-29, both ways: the charge first, with the plan and the period being left, and `subscription.update` two to four seconds later.
  describe.each([['a month to a year', 31, 365], ['a year to a month', 365, 31]] as const)('a change from %s, charged before the subscription moves', (_name, from, to) => {
    const start = READ.plain.currentPeriodStart
    /** The change some time after the purchase: after seconds, only the periods' ends tell the two apart. */
    const changed = async (after: number) => {
      const rows = run()
      const before = { ...store.plain, current_period_end_date: iso(start + from * DAY), last_transaction: { ...(store.plain.last_transaction as Json), period_end: start + from * DAY } }
      expect(await rows.arrive('subscription.paid', before)).toBe('applied')
      const at = start + after
      const charge = { ...(store.plain.last_transaction as Json), id: 'tran_change', subscription: READ.plain.id, period_start: at, period_end: at + to * DAY, created_at: at + 3000 }
      rows.transactions.set('tran_change', charge)
      const leaving = { ...before, last_transaction_id: 'tran_change', last_transaction: charge }
      const moved = { ...leaving, product: { ...(store.plain.product as Json), id: 'prod_next' }, current_period_start_date: iso(at), current_period_end_date: iso(at + to * DAY), updated_at: iso(at + 5000) }
      return { rows, leaving, moved, at }
    }
    const grantsOf = (rows: ReturnType<typeof run>) => rows.ledger.filter(move => move.kind === 'order.grant' && move.orderId === 'tran_change')

    it.each([['days', 2 * DAY], ['seconds', 17_000]] as const)('grants the plan that was paid for, %s after the purchase', async (_when, after) => {
      const { rows, leaving, moved, at } = await changed(after)
      // Read at once the subscription has not moved: the delivery fails, so Creem sends it again, and nothing is granted meanwhile.
      await expect(rows.arrive('subscription.paid', leaving, 'evt_change')).rejects.toThrow('answered 503')
      expect(grantsOf(rows)).toEqual([])
      const { last_transaction: _charge, last_transaction_id: _id, ...update } = moved
      expect(await rows.arrive('subscription.update', update)).toBe('applied')
      // The delivery left the charge out: Creem's own answer names it.
      rows.held.set(READ.plain.id, moved)
      // The same delivery, sent again.
      expect((await rows.deliver(await wire().adapter.verifyWebhook(...signedRetry(leaving, secret, 'subscription.paid', 'evt_change')))).outcomes).toContain('applied')
      expect(rows.orders.get('tran_change')).toMatchObject({ productId: 'prod_next', periodEnd: at + to * DAY })
      expect(grantsOf(rows)).toEqual([expect.objectContaining({ productId: 'prod_next', periodStart: at, periodEnd: at + to * DAY })])
      // Its charge was read by id, as it had to be: the delivery is handled, and the doctor has nothing to report.
      expect(rows.unreadable).toEqual([])
      expect(rows.claimed.has('evt_change')).toBe(true)
    })
  })

  it('the store\'s trial subscription: a day\'s trial, ended early, and its first charge', async () => {
    const rows = run()
    const trialing = { ...store.trial, status: 'trialing', current_period_start_date: iso(TRIAL.start), current_period_end_date: iso(TRIAL.end), updated_at: store.trial.created_at }
    expect(await rows.arrive('subscription.trialing', trialing)).toBe('applied')
    expect(rows.subscriptions.get(READ.trial.id)).toMatchObject({ status: 'trialing', trialEnd: TRIAL.end, activated: false })
    // `POST …/end-trial` sent `subscription.active` and `subscription.paid` (2026-12-08): one state, the second with the charge.
    expect(await rows.arrive('subscription.active', store.trial)).toBe('applied')
    expect(await rows.arrive('subscription.paid', store.trial)).toBe('applied')
    // Its trial ended where the paid period starts: Creem's read names no trial any more (#292).
    expect(rows.subscriptions.get(READ.trial.id)).toMatchObject({ status: 'active', trialEnd: READ.trial.currentPeriodStart, activated: true, currentPeriodStart: READ.trial.currentPeriodStart, providerUpdatedAt: READ.trial.updatedAt })
    expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: TRIAL_CHARGE.id, productId: STUDIO, subscriptionId: READ.trial.id, periodStart: READ.trial.currentPeriodStart, periodEnd: READ.trial.currentPeriodEnd }])
    expect(rows.effects()).toEqual(['subscription.created', 'subscription.activated', 'order.paid'])
    // The two in the other order come to the same records.
    const other = run()
    await other.arrive('subscription.trialing', trialing)
    expect([await other.arrive('subscription.paid', store.trial), await other.arrive('subscription.active', store.trial)]).toEqual(['applied', 'unchanged'])
    expect(other.effects()).toEqual(rows.effects())
    expect(other.ledger).toEqual(rows.ledger)
  })

  it('a manual resend is a new event id: it runs again and changes nothing, a refund\'s included', async () => {
    const rows = run()
    const pack = orderState({ id: 'tran_pack', subscriptionId: null, reason: 'purchase', periodStart: null, periodEnd: null })
    const refund = reversalData(refundState({ orderId: 'tran_pack' }))
    expect(await rows.arrive('checkout.completed', checkoutData(pack))).toBe('applied')
    expect(await rows.arrive('refund.created', refund)).toBe('applied')
    expect(rows.orders.get('tran_pack')).toMatchObject({ status: 'refunded', refundedAmount: 1200 })
    expect([await rows.arrive('checkout.completed', checkoutData(pack)), await rows.arrive('refund.created', refund)]).toEqual(['unchanged', 'unchanged'])
    expect(rows.effects()).toEqual(['order.paid', 'order.refunded'])
    expect(rows.ledger.map(move => move.kind)).toEqual(['order.grant', 'order.revoke'])
    // An automatic retry keeps the event's id, and is not run at all.
    expect(await rows.arrive('refund.created', refund, 'evt_retried')).toBe('unchanged')
    expect((await rows.deliver(await wire().adapter.verifyWebhook(...signedRetry(refund, secret)))).duplicate).toBe(true)
    expect(rows.calls()).toEqual([])
  })

  describe('a pack priced in euros and paid in pounds', () => {
    // As Creem's SDK 2.5.0 documents the order since 2026-12-16: `amount_paid` in the product's currency, `fx_*` in the buyer's. The transaction and its refunds are in the buyer's.
    const charged = orderState({ id: 'tran_pack', subscriptionId: null, reason: 'purchase', periodStart: null, periodEnd: null, amount: 850, taxAmount: 142, currency: 'gbp' })
    const checkout = checkoutData({ ...charged, amount: 1000, taxAmount: 167, currency: 'eur' })
    const paid = { ...checkout, order: { ...(checkout.order as Json), fx_amount: 708, fx_currency: 'GBP', fx_rate: 0.85, fx_tax_amount: 142, fx_amount_due: 850, fx_amount_paid: 850 } }
    const refundOf = (amount: number, id = 'ref_1') => reversalData(refundState({ id, orderId: 'tran_pack', amount, currency: 'gbp' }))

    it('is an order in the currency the buyer was charged, so its whole refund is one', async () => {
      const rows = run()
      expect(await rows.arrive('checkout.completed', paid)).toBe('applied')
      expect(rows.orders.get('tran_pack')).toMatchObject({ amount: 850, taxAmount: 142, currency: 'gbp' })
      expect(await rows.arrive('refund.created', refundOf(425))).toBe('applied')
      expect(rows.orders.get('tran_pack')).toMatchObject({ status: 'partially_refunded', refundedAmount: 425 })
      expect(await rows.arrive('refund.created', refundOf(425, 'ref_2'))).toBe('applied')
      expect(rows.orders.get('tran_pack')).toMatchObject({ status: 'refunded', refundedAmount: 850 })
      expect(rows.calls()).toEqual([])
    })

    it('stored in the product\'s currency by an earlier version, is read again before its refund counts', async () => {
      const rows = run()
      expect(await rows.arrive('checkout.completed', checkout)).toBe('applied')
      expect(rows.orders.get('tran_pack')).toMatchObject({ amount: 1000, currency: 'eur' })
      rows.transactions.set('tran_pack', transactionData(charged))
      expect(await rows.arrive('refund.created', refundOf(850))).toBe('applied')
      expect(rows.orders.get('tran_pack')).toMatchObject({ status: 'refunded', refundedAmount: 850, amount: 850, currency: 'gbp', productId: charged.productId })
      expect(rows.effects()).toEqual(['order.paid', 'order.refunded'])
      expect(rows.calls()).toEqual(['GET /v1/transactions'])
    })

    it('reads what was due where Creem names no amount paid, and is no order without a currency', async () => {
      const order = paid.order as Json
      const due = run()
      expect(await due.arrive('checkout.completed', { ...paid, order: { ...order, fx_amount_paid: null } })).toBe('applied')
      expect(due.orders.get('tran_pack')).toMatchObject({ amount: 850, currency: 'gbp' })
      const unnamed = run()
      await unnamed.arrive('checkout.completed', { ...paid, order: { ...order, currency: null, fx_currency: null } })
      expect(unnamed.orders.size).toBe(0)
    })

    it.each([['cannot be read', undefined], ['still names the other currency', 'eur']])('counts the refund all the same when the order %s, and asks once', async (_name, currency) => {
      const rows = run()
      await rows.arrive('checkout.completed', checkout)
      if (currency) rows.transactions.set('tran_pack', transactionData({ ...charged, currency }))
      expect(await rows.arrive('refund.created', refundOf(850))).toBe('applied')
      expect(rows.orders.get('tran_pack')).toMatchObject({ refundedAmount: 850 })
      expect(rows.calls()).toEqual(['GET /v1/transactions'])
    })
  })

  it('a dispute takes its order back from the day it opens, and stays open: Creem sends nothing of its outcome', async () => {
    const rows = run()
    const pack = orderState({ id: 'tran_pack', subscriptionId: null, reason: 'purchase', periodStart: null, periodEnd: null })
    await rows.arrive('checkout.completed', checkoutData(pack))
    expect(await rows.arrive('dispute.created', reversalData(refundState({ id: 'disp_1', kind: 'dispute', orderId: 'tran_pack' })))).toBe('applied')
    expect(rows.orders.get('tran_pack')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
    expect(rows.refunds.get('disp_1')).toMatchObject({ kind: 'dispute', status: 'pending' })
    expect(rows.effects()).toEqual(['order.paid', 'order.disputed'])
  })
})

/** The body and headers of the delivery `evt_retried`, as Creem sends it again. */
function signedRetry(object: Json, secret: string, eventType = 'refund.created', id = 'evt_retried'): [string, Headers, string[], number] {
  const body = envelope(eventType, object, { id, at: NOW })
  return [body, new Headers({ 'creem-signature': signature(body, secret) }), [secret], NOW]
}

describe('creem, on the wire', () => {
  it('opens a checkout on the test host, the key in x-api-key, the entity in the metadata after the caller\'s keys, and no idempotency key', async () => {
    const { adapter, apiKey, sent, bodies } = wire(opened)
    expect(await adapter.createCheckout({ ...checkout, metadata: { gift: 'yes', entity_id: 'forged', entity_kind: 'forged' }, locale: 'fr', currency: 'eur' })).toEqual({ id: 'ch_1', url: 'https://checkout.example/ch_1', expiresAt: null })
    expect(sent[0]!.url.href).toBe('https://test-api.creem.io/v1/checkouts')
    expect(sent[0]!.headers['x-api-key']).toBe(apiKey)
    // All Creem's checkout is sent: no `request_id`, no trial, no currency.
    expect(bodies()).toEqual([{ product_id: 'prod_a', customer: { email: entity.email }, success_url: 'https://app.example/thanks', metadata: { gift: 'yes', entity_id: 'entity_1', entity_kind: 'workspace', checkout_key: checkout.idempotencyKey } }])
    const live = wire(opened, 'production')
    await live.adapter.createCheckout({ ...checkout, customerId: 'cust_1' })
    expect(live.sent[0]!.url.href).toBe('https://api.creem.io/v1/checkouts')
    // A customer the app knows is named by id, and no address is sent.
    expect(live.bodies()[0]!.customer).toEqual({ id: 'cust_1' })
  })

  it('Creem: a success URL with a port is left out of the request (Dec 8)', async () => {
    const successUrlOf = async (successUrl: string) => {
      const { adapter, bodies } = wire(opened)
      await adapter.createCheckout({ ...checkout, successUrl })
      return bodies()[0]!.success_url
    }
    for (const kept of ['https://comics.my/thanks', 'https://app.localhost/billing', 'https://localhost:8443/billing', 'http://localhost:3000/billing']) expect(await successUrlOf(kept), kept).toBe(kept)
    // A port on any host but `localhost`, an IP host, or no URL at all: the checkout still opens, on Creem's own success page.
    for (const refusedUrl of ['https://nuxt-backend.localhost:8443/billing', 'https://example.com:8443/billing', 'http://127.0.0.1:3000/billing', 'http://[::1]:3000/billing', 'not a url']) expect(await successUrlOf(refusedUrl), refusedUrl).toBeUndefined()
  })

  it('a trial is the checkout\'s: granted, it goes as `trial_period_days`; a product carrying its own is refused before opening', async () => {
    const product = (trial: number | null) => ({ ...products[3], id: 'prod_a', trial_period_days: trial })
    const plain = wire(request => request.url.pathname.endsWith('/products') ? product(null) : opened())
    expect(await plain.adapter.createCheckout({ ...checkout, kind: 'subscription', trialDays: 7 })).toMatchObject({ id: 'ch_1' })
    expect(plain.bodies().at(-1)).toMatchObject({ trial_period_days: 7 })
    // No trial granted (the owner used theirs): none is sent, and the product runs none.
    await plain.adapter.createCheckout({ ...checkout, kind: 'subscription' })
    expect(plain.bodies().at(-1)).not.toHaveProperty('trial_period_days')
    expect(plain.calls()).toEqual(['GET /v1/products', 'POST /v1/checkouts', 'GET /v1/products', 'POST /v1/checkouts'])
    // Creem cannot take a product's own trial off one checkout: it would run for a used trial too.
    const own = wire(request => request.url.pathname.endsWith('/products') ? product(7) : opened())
    await expect(own.adapter.createCheckout({ ...checkout, kind: 'subscription' })).rejects.toBeInstanceOf(BillingUnsupportedError)
    expect(own.calls()).toEqual(['GET /v1/products'])
    // A one-time purchase has no trial, and reads no product.
    const pack = wire(opened)
    await pack.adapter.createCheckout({ ...checkout, trialDays: 7 })
    expect(pack.calls()).toEqual(['POST /v1/checkouts'])
    expect(pack.bodies()[0]).not.toHaveProperty('trial_period_days')
    expect(plain.adapter.capabilities.trials).toBe(true)
  })

  it('a discount of the catalog is sent as its code, read from Creem; a code is sent as it is', async () => {
    const { adapter, calls, bodies, sent } = wire(request => request.method === 'GET' ? { id: 'dis_1', code: 'LAUNCH20' } : opened())
    await adapter.createCheckout({ ...checkout, discountId: 'dis_1' })
    expect(calls()).toEqual(['GET /v1/discounts', 'POST /v1/checkouts'])
    expect(sent[0]!.url.searchParams.get('discount_id')).toBe('dis_1')
    expect(bodies()[0]!.discount_code).toBe('LAUNCH20')
    sent.length = 0
    await adapter.createCheckout({ ...checkout, discountId: 'dis_1', discountCode: 'TYPED' })
    expect(calls()).toEqual(['POST /v1/checkouts'])
    expect(bodies()[0]!.discount_code).toBe('TYPED')
    // A discount with no code cannot ride a checkout.
    const codeless = wire(() => ({ id: 'dis_1' }))
    await expect(codeless.adapter.createCheckout({ ...checkout, discountId: 'dis_1' })).rejects.toBeInstanceOf(ProviderAnswerError)
    expect(codeless.calls()).toEqual(['GET /v1/discounts'])
  })

  it('reads a checkout back: completed with its transaction and subscription, else open or expired', async () => {
    const completed = wire(() => ({ id: 'ch_1', status: 'completed', order: { ...store.packOrder }, subscription: { id: 'sub_1' } }))
    expect(await completed.adapter.getCheckout('ch_1')).toEqual({ status: 'completed', orderId: 'tran_78CLljFch5I1U445wvbnbo', subscriptionId: 'sub_1' })
    expect(completed.sent[0]!.url.search).toBe('?checkout_id=ch_1')
    for (const [status, word] of [['pending', 'open'], ['processing', 'open'], ['expired', 'expired']] as const) expect(await wire(() => ({ id: 'ch_1', status, order: store.packOrder })).adapter.getCheckout('ch_1'), status).toEqual({ status: word, orderId: null, subscriptionId: null })
    await expect(wire(() => ({ id: 'ch_1' })).adapter.getCheckout('ch_1')).rejects.toBeInstanceOf(ProviderAnswerError)
  })

  it('verifyRedirect checks Creem\'s signature: SHA-256 over the pairs in the URL\'s order, the empty and the null ones left out, the API key last', async () => {
    const { adapter, apiKey, sent } = wire()
    const digest = createHash('sha256').update(`checkout_id=ch_1|order_id=ord_1|customer_id=cust_1|product_id=prod_1|salt=${apiKey}`).digest('hex')
    const search = `?checkout_id=ch_1&order_id=ord_1&customer_id=cust_1&subscription_id=&request_id=null&product_id=prod_1&signature=${digest}`
    expect(await adapter.verifyRedirect(search)).toBe(true)
    expect(await adapter.verifyRedirect(new URLSearchParams(search))).toBe(true)
    expect(await adapter.verifyRedirect(search.replace(digest, digest.toUpperCase()))).toBe(true)
    expect(await adapter.verifyRedirect(search.replace('ord_1', 'ord_2'))).toBe(false)
    expect(await adapter.verifyRedirect(search.replace('checkout_id=ch_1&order_id=ord_1', 'order_id=ord_1&checkout_id=ch_1'))).toBe(false)
    expect(await adapter.verifyRedirect('?checkout_id=ch_1')).toBe(false)
    // Under another key it is someone else's.
    expect(await wire().adapter.verifyRedirect(search)).toBe(false)
    expect(sent).toEqual([])
  })

  it('says whether a discount is on the subscription, which Creem lets no change past', async () => {
    const discount = { id: 'dis_1', discountCode: 'FIRST', type: 'percentage', amount: 50, duration: 'once' }
    for (const [held, holds] of [[store.plain, false], [{ ...store.plain as Json, discount: null }, false], [{ ...store.plain as Json, discount }, true]] as const) {
      expect(await wire(() => held).adapter.discountHoldsPlan!('sub_1')).toBe(holds)
    }
  })

  it('drives the portal and each subscription action, and reads the subscription after each', async () => {
    const { adapter, calls, bodies, sent } = wire(request => request.url.pathname.endsWith('/customers/billing') ? { customer_portal_link: 'https://portal.example/1' } : request.method === 'GET' ? store.plain : {})
    expect(await adapter.createPortal('cust_1', { returnUrl: 'https://app.example/settings' })).toEqual({ url: 'https://portal.example/1' })
    expect(await adapter.getSubscription(READ.plain.id)).toEqual(READ.plain)
    expect(await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_y', proration: 'immediately' })).toEqual(READ.plain)
    await adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_y', proration: 'next_period' })
    await adapter.cancelSubscription('sub_1', { reason: 'too_expensive', comment: 'not sent' })
    await adapter.cancelSubscription('sub_1', { immediately: true })
    await adapter.uncancelSubscription('sub_1')
    await adapter.pauseSubscription('sub_1')
    await adapter.resumeSubscription('sub_1')
    // Creem schedules no plan change: taking one back is a read.
    expect(await adapter.cancelPlanChange('sub_1')).toEqual(READ.plain)
    expect(calls().filter(call => call !== 'GET /v1/subscriptions')).toEqual([
      'POST /v1/customers/billing',
      'POST /v1/subscriptions/sub_1/upgrade',
      'POST /v1/subscriptions/sub_1/upgrade',
      'POST /v1/subscriptions/sub_1/cancel',
      'POST /v1/subscriptions/sub_1/cancel',
      'POST /v1/subscriptions/sub_1/resume',
      'POST /v1/subscriptions/sub_1/pause',
      'POST /v1/subscriptions/sub_1/resume',
    ])
    expect(calls().filter(call => call === 'GET /v1/subscriptions')).toHaveLength(9)
    expect(sent[1]!.url.search).toBe(`?subscription_id=${READ.plain.id}`)
    expect(bodies()).toEqual([{ customer_id: 'cust_1' }, { product_id: 'prod_y', update_behavior: 'proration-charge-immediately' }, { product_id: 'prod_y', update_behavior: 'proration-none' }, { mode: 'scheduled' }, { mode: 'immediate' }])
  })

  it('an id in an action\'s path is one segment', async () => {
    const { adapter, sent } = wire(() => store.plain)
    await adapter.cancelSubscription('sub_1/../../refunds?x=1#y')
    expect(sent[0]!.url.pathname).toBe('/v1/subscriptions/sub_1%2F..%2F..%2Frefunds%3Fx%3D1%23y/cancel')
    expect(sent[1]!.url.searchParams.get('subscription_id')).toBe('sub_1/../../refunds?x=1#y')
  })

  it('refunds a whole order through POST /v1/refunds, and leaves part of one to the dashboard', async () => {
    const charged = byId(transactions, 'tran_6mKOtXHWbAcjtio8ff6nPK')
    const { adapter, calls, bodies, sent } = wire(request => request.method === 'GET' ? charged : { status: 'pending' })
    const before = Date.now()
    const refund = await adapter.refundOrder({ orderId: 'tran_6mKOtXHWbAcjtio8ff6nPK', reason: 'customer_request', idempotencyKey: 'refund-key-9' })
    // Creem answers a status alone: the id is the transaction's until `refund.created` brings the refund's own, the amount what the transaction had left.
    expect(refund).toEqual({ id: 'tran_6mKOtXHWbAcjtio8ff6nPK', kind: 'refund', orderId: 'tran_6mKOtXHWbAcjtio8ff6nPK', status: 'pending', amount: 1440, currency: 'usd', reason: null, createdAt: expect.any(Number), updatedAt: null })
    expect(refund.createdAt).toBeGreaterThanOrEqual(before)
    expect(calls()).toEqual(['GET /v1/transactions', 'POST /v1/refunds'])
    // The transaction and nothing else: Creem rejects a reason, and takes no key.
    expect(bodies()).toEqual([{ transaction_id: 'tran_6mKOtXHWbAcjtio8ff6nPK' }])
    expect(JSON.stringify(sent)).not.toContain('refund-key-9')
    await expect(adapter.refundOrder({ orderId: 'tran_1', amount: 100, idempotencyKey: 'refund-key-9' })).rejects.toThrow(/dashboard/)
    expect(sent).toHaveLength(2)
  })

  it('reads why Creem refused from its message, which is all it says it in', async () => {
    const said = async (body: unknown) => await wire(() => new Response(JSON.stringify(body), { status: 400 })).adapter.getSubscription('sub_1').catch((error: { code?: string }) => error.code)
    expect(await said({ status: 400, error: 'Bad Request', message: ['Insufficient balance'] })).toBe('insufficient_balance')
    expect(await said({ status: 400, error: 'Bad Request', message: ['Insufficient balance. Please wait for incoming payments before requesting this refund.'] })).toBe('insufficient_balance')
    expect(await said({ status: 409, code: 'subscription_has_active_discount', message: ['A discount is active'] })).toBe('subscription_has_active_discount')
    // Nothing, an address, or a whole paragraph is no code.
    for (const message of [undefined, [], ['ada@example.com is taken'], ['x'.repeat(81)]]) expect(await said({ status: 400, error: 'Bad Request', message })).toBeUndefined()
  })

  it('a refund Creem cancelled or failed took nothing back; any other answer is open until refund.created settles it', async () => {
    const answered = async (status: unknown) => (await wire(request => request.method === 'GET' ? { ...store.packTransaction, refunded_amount: 200 } : { status }).adapter.refundOrder({ orderId: 'tran_1', idempotencyKey: 'k' }))
    for (const status of ['canceled', 'failed']) expect(await answered(status), status).toMatchObject({ status: 'failed', amount: 400 })
    // `succeeded` too: the refund's own id is not in the answer, so it is counted once, when its event names it.
    for (const status of ['pending', 'requiresAction', 'succeeded', undefined]) expect(await answered(status), String(status)).toMatchObject({ status: 'pending' })
    // A transaction that cannot be read is refunded blind by no one.
    const unread = wire(() => ({ id: 'tran_1' }))
    await expect(unread.adapter.refundOrder({ orderId: 'tran_1', idempotencyKey: 'k' })).rejects.toBeInstanceOf(ProviderAnswerError)
    expect(unread.calls()).toEqual(['GET /v1/transactions'])
  })

  it('getRefund refuses before any request: Creem reads neither a refund nor a dispute by id (sandbox, 2026-12-10: /v1/refunds and /v1/disputes answer 404)', async () => {
    const { adapter, sent } = wire()
    for (const id of ['ref_4tZpack', 'disp_7qRpack']) await expect(adapter.getRefund(id)).rejects.toBeInstanceOf(BillingUnsupportedError)
    expect(sent).toEqual([])
  })

  it('getOrder reads the transaction and, for the entity and the product, the subscription it paid for', async () => {
    const answer = (request: SentRequest): unknown => request.url.pathname === '/v1/transactions' ? byId(transactions, request.url.searchParams.get('transaction_id')!) : byId(subscriptions, request.url.searchParams.get('subscription_id')!)
    const first = wire(answer)
    expect(await first.adapter.getOrder(TRIAL_CHARGE.id)).toEqual(TRIAL_CHARGE)
    expect(first.calls()).toEqual(['GET /v1/transactions', 'GET /v1/subscriptions'])
    // The trial's own 0.00 transaction: an older charge of the same subscription, whose product Creem no longer says.
    expect(await wire(answer).adapter.getOrder('tran_3IPXJ0GhlqBumaJZgz98iP')).toMatchObject({ amount: 0, taxAmount: 0, productId: null, entityId: READ.trial.entityId, reason: 'subscription_create', periodStart: TRIAL.start, periodEnd: TRIAL.end })
    // The monthly charge the move to yearly refunded: not the yearly product's.
    expect(await wire(answer).adapter.getOrder('tran_6pgXjiCohUObVGWvFBZY04')).toMatchObject({ amount: 1440, productId: null, subscriptionId: 'sub_1oYXCKN9UJuLQ0Nz3Uzs2L', reason: 'subscription_create' })
    expect(await wire(answer).adapter.getOrder('tran_5UksFfCVAorz9JI8UCbvtm')).toMatchObject({ amount: 14_400, productId: 'prod_2T8RW70vfr8EakOe2aOqDw', reason: 'subscription_cycle' })
    // A one-time payment names no subscription: one request, and no entity or product to read.
    const pack = wire(answer)
    expect(await pack.adapter.getOrder('tran_78CLljFch5I1U445wvbnbo')).toEqual({ id: 'tran_78CLljFch5I1U445wvbnbo', customerId: 'cust_3ABF8rkQRAnEJWvhzJPTdo', entityId: null, productId: null, subscriptionId: null, checkoutId: null, reason: 'purchase', amount: 600, taxAmount: 100, currency: 'usd', invoiceNumber: null, periodStart: null, periodEnd: null, paidAt: 1796744295310, metadata: {}, updatedAt: null })
    expect(pack.calls()).toEqual(['GET /v1/transactions'])
  })

  it('listOrders reads the store\'s transactions, leaves out one never paid, and fails on one it cannot read', async () => {
    const pending = { ...transactions[0], id: 'tran_pending', status: 'pending' }
    const listed = wire(() => ({ items: [...transactions, pending], pagination: { next_page: null } }))
    const { items, next } = await listed.adapter.listOrders('cust_1')
    expect(next).toBeNull()
    expect(items.map(order => [order.id.slice(0, 9), order.amount, order.reason, order.subscriptionId?.slice(0, 8) ?? null])).toEqual([['tran_6mKO', 1440, 'subscription_cycle', 'sub_4ccf'], ['tran_3IPX', 0, 'subscription_cycle', 'sub_4ccf'], ['tran_2eS9', 1440, 'subscription_cycle', 'sub_1ybq'], ['tran_5Uks', 14_400, 'subscription_cycle', 'sub_1oYX'], ['tran_78CL', 600, 'purchase', null], ['tran_6pgX', 1440, 'subscription_cycle', 'sub_1oYX']])
    // A list is one request a page: no order of it names a product or an entity.
    expect(items.every(order => order.productId === null && order.entityId === null && order.updatedAt === null)).toBe(true)
    expect(listed.sent[0]!.url.search).toBe('?customer_id=cust_1&page_number=1&page_size=100')
    const odd = wire(() => ({ items: [...transactions, { ...transactions[0], id: 'tran_odd', status: 'a_status_of_next_year' }] }))
    await expect(odd.adapter.listOrders('cust_1')).rejects.toMatchObject({ code: 'unreadable_answer', objectId: 'tran_odd' })
    await expect(wire(() => ({ items: 'none' })).adapter.listOrders('cust_1')).rejects.toBeInstanceOf(ProviderAnswerError)
  })

  it('reads whose address a customer has, and starts a checkout for nobody where none is known', async () => {
    const found = wire(() => ({ id: 'cust_1', email: 'ada@example.com' }))
    expect(await found.adapter.customers.emailOf!('cust_1')).toBe('ada@example.com')
    expect(found.sent[0]!.url.search).toBe('?customer_id=cust_1')
    expect(await wire(() => refused(404)).adapter.customers.emailOf!('cust_1')).toBeNull()
    expect([await found.adapter.customers.known('cust_1'), await wire(() => refused(404)).adapter.customers.known('cust_1')]).toEqual([true, false])
    await expect(wire(() => refused(500)).adapter.customers.emailOf!('cust_1')).rejects.toMatchObject({ statusCode: 500 })
    const open = wire(() => ({ id: 'ch_1', checkout_url: 'https://checkout.example/ch_1' }))
    await open.adapter.createCheckout({ ...checkout, entity: { ...entity, email: '' } })
    expect(JSON.parse(open.sent.at(-1)!.body!)).not.toHaveProperty('customer')
  })

  it('finds a customer by the address, and creates or deletes none', async () => {
    const found = wire(() => store.buyer)
    expect(await found.adapter.customers.find(entity)).toEqual({ id: 'cust_3ABF8rkQRAnEJWvhzJPTdo' })
    expect(found.sent[0]!.url.searchParams.get('email')).toBe(entity.email)
    expect(await wire(() => refused(404)).adapter.customers.find(entity)).toBeNull()
    await expect(wire(() => refused(500)).adapter.customers.find(entity)).rejects.toMatchObject({ statusCode: 500, retryable: true })
    const { adapter, sent } = wire()
    await expect(adapter.customers.create(entity, 'customer:entity_1')).rejects.toBeInstanceOf(BillingUnsupportedError)
    await expect(adapter.customers.delete('cust_1')).rejects.toBeInstanceOf(BillingUnsupportedError)
    expect(sent).toEqual([])
  })

  it('reads the store\'s catalog page by page and writes none of it', async () => {
    const { adapter, sent } = wire(request => request.url.searchParams.get('page_number') === '1' ? { items: products.slice(0, 2), pagination: { next_page: 2 } } : { items: products.slice(2), pagination: { next_page: null } })
    expect(await adapter.catalog.list()).toEqual([
      { id: 'prod_2jERyCT9oDauCBKClQS07k', key: null, name: '500 credits', archived: false, interval: null, prices: [{ currency: 'usd', amount: 2000 }], trialDays: null },
      { id: 'prod_6Avq3cHUuz9QahelktvMp0', key: null, name: '100 credits', archived: false, interval: null, prices: [{ currency: 'usd', amount: 500 }], trialDays: null },
      { id: 'prod_2T8RW70vfr8EakOe2aOqDw', key: null, name: 'Studio (yearly)', archived: false, interval: 'year', prices: [{ currency: 'usd', amount: 12_000 }], trialDays: null },
      { id: STUDIO, key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null },
    ])
    expect(sent.map(request => request.url.pathname + request.url.search)).toEqual(['/v1/products/search?page_number=1&page_size=100', '/v1/products/search?page_number=2&page_size=100'])
    // A trial is the product's own, as is the key a catalog gave it.
    const trial = wire(() => ({ items: [{ ...products[3], trial_period_days: 7, status: 'archived', metadata: { key: 'studio' } }] }))
    expect(await trial.adapter.catalog.list()).toMatchObject([{ key: 'studio', trialDays: 7, archived: true }])
    // One billed in a period no catalog has is listed beside the others and says so: it is the seller's own, and no reason to read none.
    const others = ['every-day', 'every-three-months', 'every-six-months', 'custom'].map(billing_period => ({ ...products[3], billing_period }))
    expect(await wire(() => ({ items: [...others, products[3]] })).adapter.catalog.list()).toMatchObject([
      { interval: null, otherPeriod: 'every day' }, { interval: null, otherPeriod: 'every three months' }, { interval: null, otherPeriod: 'every six months' }, { interval: null, otherPeriod: 'in a custom period' }, { interval: 'month' },
    ])
    // A recurring product that names no period is an answer nobody can read.
    await expect(wire(() => ({ items: [{ ...products[3], billing_period: undefined }] })).adapter.catalog.list()).rejects.toMatchObject({ code: 'unreadable_answer', objectId: STUDIO })
    // A next page that is not past the one read would loop: the listing fails as an answer it cannot read, after one request.
    for (const next of [1, 0]) {
      const looping = wire(() => ({ items: products.slice(0, 1), pagination: { next_page: next } }))
      await expect(looping.adapter.catalog.list()).rejects.toMatchObject({ code: 'unreadable_answer' })
      await expect(looping.adapter.listSubscriptions('cust_1')).rejects.toBeInstanceOf(ProviderAnswerError)
      expect(looping.sent).toHaveLength(2)
    }
    expect(sent).toHaveLength(2)
  })

  it('creates a catalog product by its key as `external_id`, updates a held one by id, and archives by id', async () => {
    const { adapter, bodies, calls } = wire(request => ({ ...products[3], ...JSON.parse(request.body ?? '{}') as Json, id: request.method === 'POST' ? 'prod_new' : STUDIO }))
    expect(await adapter.catalog.upsert({ key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: 7 })).toMatchObject({ id: 'prod_new', key: 'studio', trialDays: 7, archived: false })
    expect(bodies()[0]).toEqual({ name: 'Studio', description: 'Studio', price: 1200, currency: 'USD', billing_type: 'recurring', billing_period: 'every-month', tax_category: 'saas', trial_period_days: 7, external_id: 'studio', metadata: { key: 'studio' }, status: 'active' })
    await adapter.catalog.upsert({ key: 'credits100', name: '100 credits', interval: null, prices: [{ currency: 'usd', amount: 500 }], trialDays: null })
    // Creem refuses to create a one-time product that names the period `once` (live, 2026-12-22).
    expect(bodies()[1]).toEqual({ name: '100 credits', description: '100 credits', price: 500, currency: 'USD', billing_type: 'onetime', tax_category: 'saas', external_id: 'credits100', metadata: { key: 'credits100' }, status: 'active' })
    // A held product: read for its metadata, then updated by its id, its tax category left as it was made.
    await adapter.catalog.upsert({ id: STUDIO, key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    expect(calls().slice(2, 4)).toEqual([`GET /v1/products`, `PATCH /v1/products/${STUDIO}`])
    expect(bodies()[2]).not.toHaveProperty('tax_category')
    await adapter.catalog.archive(STUDIO)
    expect(calls()[4]).toBe(`PATCH /v1/products/${STUDIO}`)
    expect(bodies()[3]).toEqual({ status: 'archived' })
  })

  it('takes a held product\'s own trial off with `trial_period_days: null`, as Creem changes only the fields sent (review of A3b1)', async () => {
    const { adapter } = storeOf([{ id: 'prod_trial', key: 'studio', name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: 14 }])
    const [held] = await adapter.catalog.list()
    expect(held?.trialDays).toBe(14)
    await adapter.catalog.upsert({ id: held!.id, key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    expect((await adapter.catalog.list())[0]).toMatchObject({ id: 'prod_trial', trialDays: null })
  })

  it('keeps an adopted product\'s own metadata beside the catalog key, as Creem replaces the object whole (re-review of A3b1)', async () => {
    productMetadata.set('prod_dashboard', { tier: 'gold' })
    const { adapter, world } = storeOf([{ id: 'prod_dashboard', key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null }])
    await adapter.catalog.upsert({ id: 'prod_dashboard', key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })
    expect(productMetadata.get('prod_dashboard')).toEqual({ tier: 'gold', key: 'studio' })
    expect(world.products[0]?.key).toBe('studio')
    productMetadata.delete('prod_dashboard')
  })

  it('names both products when the catalog key is another\'s `external_id` (409), and how to settle it (re-review of A3b1)', async () => {
    const { adapter } = storeOf([
      { id: 'prod_dashboard', key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null },
      { id: 'prod_keyed', key: 'studio', name: 'Studio (old)', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null },
    ])
    const error = await adapter.catalog.upsert({ id: 'prod_dashboard', key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null }).catch((thrown: Error) => thrown)
    expect((error as Error).message).toContain('Creem refused the catalog key \'studio\' as the `external_id` of product prod_dashboard: product prod_keyed holds it')
    expect((error as Error).message).toContain('--adopt studio=prod_keyed')
  })

  it('adopts a product made in the dashboard by giving it the catalog key as `external_id`, never a second product (review of A3b1)', async () => {
    const { adapter } = storeOf([{ id: 'prod_dashboard', key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null }])
    expect(await adapter.catalog.upsert({ id: 'prod_dashboard', key: 'studio', name: 'Studio', interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null })).toMatchObject({ id: 'prod_dashboard', key: 'studio' })
    expect(await adapter.catalog.list()).toEqual([expect.objectContaining({ id: 'prod_dashboard', key: 'studio' })])
  })
})

describe('creem, the catalog\'s discounts', () => {
  const writesOf = (sent: SentRequest[]) => sent.filter(request => request.method !== 'GET').map(request => [`${request.method} ${request.url.pathname}`, request.body ? JSON.parse(request.body) as Json : undefined])
  const beta = { key: 'beta30', name: 'Beta', code: 'BETA30', percentOff: 30, months: 3, endsAt: Date.UTC(2027, 2, 31), maxRedemptions: 500, productIds: ['prod_a'] }

  it('makes a discount under the catalog key, whose `external_id` says whether its code is public', async () => {
    const { adapter, sent, world } = storeOf([])
    expect(await adapter.discounts.upsert(beta)).toMatchObject({ ...beta, id: 'dis_1', managed: true, duration: 'repeating', startsAt: null, perCustomer: null, redemptions: 0 })
    const stay = await adapter.discounts.upsert({ key: 'stay', name: 'Stay', amountOff: { eur: 500 }, productIds: ['prod_a'] })
    // Creem made up a code, and nobody is told of it.
    expect(world.objects.discounts?.[1]?.code).toBe('MADEUPBYCREEM')
    expect(stay).toMatchObject({ key: 'stay', managed: true, code: null, amountOff: { eur: 500 }, percentOff: null, duration: 'once', endsAt: null })
    expect(writesOf(sent)).toEqual([
      ['POST /v1/discounts', { external_id: 'nuxt-backend:beta30:BETA30', code: 'BETA30', name: 'Beta', type: 'percentage', percentage: 30, duration: 'repeating', duration_in_months: 3, expiry_date: '2027-03-31T00:00:00.000Z', max_redemptions: 500, applies_to_products: ['prod_a'] }],
      ['POST /v1/discounts', { external_id: 'nuxt-backend:stay', name: 'Stay', type: 'fixed', amount: 500, currency: 'EUR', duration: 'once', applies_to_products: ['prod_a'] }],
    ])
  })

  it('changes a name in place, and makes a new discount for anything else, the redemptions counted on', async () => {
    const { adapter, sent, world } = storeOf([])
    const { id } = await adapter.discounts.upsert(beta)
    const terms = { type: 'percentage', percentage: 30, duration: 'repeating', duration_in_months: 3, applies_to_products: ['prod_a'] }
    expect(await adapter.discounts.upsert({ id, key: 'beta30', name: 'Beta testers' })).toMatchObject({ id, name: 'Beta testers', code: 'BETA30' })
    world.objects.discounts![0]!.redeem_count = 120
    // The same code: the old one goes first, and frees it.
    const endless = await adapter.discounts.upsert({ id, key: 'beta30', endsAt: null })
    expect(endless).toMatchObject({ id: 'dis_2', key: 'beta30', code: 'BETA30', endsAt: null, maxRedemptions: 500, redemptions: 120 })
    world.objects.discounts![1]!.redeem_count = 5
    expect(await adapter.discounts.upsert({ id: 'dis_2', key: 'beta30', name: 'Beta' })).toMatchObject({ id: 'dis_2', name: 'Beta', redemptions: 125 })
    // Another code: the new one is there before the old one goes.
    const recoded = await adapter.discounts.upsert({ id: 'dis_2', key: 'beta30', code: 'TESTERS' })
    expect(recoded).toMatchObject({ id: 'dis_3', code: 'TESTERS', maxRedemptions: 500, redemptions: 125 })
    expect(writesOf(sent).slice(1)).toEqual([
      ['POST /v1/discounts', { external_id: 'nuxt-backend:beta30:BETA30', name: 'Beta testers' }],
      ['DELETE /v1/discounts/dis_1/delete', undefined],
      ['POST /v1/discounts', { ...terms, external_id: 'nuxt-backend:beta30:BETA30:120', code: 'BETA30', name: 'Beta testers', max_redemptions: 380 }],
      ['POST /v1/discounts', { external_id: 'nuxt-backend:beta30:BETA30:120', name: 'Beta' }],
      ['POST /v1/discounts', { ...terms, external_id: 'nuxt-backend:beta30:TESTERS:125', code: 'TESTERS', name: 'Beta', max_redemptions: 375 }],
      ['DELETE /v1/discounts/dis_2/delete', undefined],
    ])
    // A deleted one stays in Creem's list, and in no answer here.
    expect(await adapter.discounts.list()).toEqual([recoded])
    // One without a code keeps its count too, and says that it has none.
    expect(await adapter.discounts.upsert({ id: 'dis_3', key: 'beta30', code: null })).toMatchObject({ code: null, redemptions: 125 })
    expect(world.objects.discounts!.at(-1)).toMatchObject({ external_id: 'nuxt-backend:beta30::125' })
    // Its cap used up, it is refused with the old one still there.
    await expect(adapter.discounts.upsert({ id: 'dis_4', key: 'beta30', maxRedemptions: 100 })).rejects.toThrow('redeemed 125 times')
    expect(await adapter.discounts.list()).toMatchObject([{ id: 'dis_4' }])
    // A dry run asks the same first, and writes nothing. A name changes in place, whatever is left.
    const [used] = await adapter.discounts.list()
    const written = writesOf(sent).length
    await expect(adapter.discounts.check!(used, { id: 'dis_4', key: 'beta30', maxRedemptions: 125 })).rejects.toThrow('redeemed 125 times, and its `maxRedemptions` is 125')
    await expect(adapter.discounts.check!({ ...used!, redemptions: 1 }, { id: 'dis_4', key: 'beta30', maxRedemptions: 1 })).rejects.toThrow('redeemed once, and its')
    await adapter.discounts.check!(used, { id: 'dis_4', key: 'beta30', maxRedemptions: 126 })
    await adapter.discounts.check!({ ...used!, maxRedemptions: 125 }, { id: 'dis_4', key: 'beta30', name: 'Beta' })
    await adapter.discounts.check!(undefined, beta)
    expect(writesOf(sent)).toHaveLength(written)
    await expect(adapter.discounts.upsert({ id: 'dis_1', key: 'beta30', name: 'Gone' })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('reads a discount made in the dashboard as nobody\'s, its code with it', () => {
    const own = { id: 'dis_9', status: 'expired', name: 'Summer', code: 'SUMMER', type: 'fixed', amount: 300, currency: 'USD', duration: 'forever', redeem_count: 4, applies_to_products: [], created_at: '2026-12-01T00:00:00.000Z' }
    expect(readCreemDiscount(own)).toMatchObject({ key: null, managed: false, code: 'SUMMER', amountOff: { usd: 300 }, duration: 'forever', months: null, redemptions: 4 })
    expect(readCreemDiscount({ ...own, external_id: 'summer-sale' })).toMatchObject({ key: null, managed: false, code: 'SUMMER' })
    expect(readCreemDiscount({ ...own, duration: 'weekly' })).toBeNull()
  })
})
