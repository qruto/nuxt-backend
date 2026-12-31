import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Webhook } from 'standardwebhooks'
import { beforeEach, describe, expect, it } from 'vitest'
import { hmacSha256Base64 } from '../../src/convex/billing/providers/http'
import { createPolarProvider, POLAR_READ_EVENTS } from '../../src/convex/billing/providers/polar'
import { polarOrder, polarRefund } from '../../src/convex/billing/providers/polar/read'
import { POLAR_API_VERSION } from '../../src/convex/billing/providers/polar/version'
import { polarWebhookKey, verifyPolarSignature } from '../../src/convex/billing/providers/polar/webhook'
import { ProviderAnswerError } from '../../src/convex/billing/providers/types'
import type { ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'
import { fakeCredential, signingSecret } from '../helpers/secrets'
import { describeProvider, memoryPipeline, orderState, refundState, subscriptionState } from './billing-provider-suite'
import type { DeliveryStamp, EventCase, ProviderFixtures, SentRequest, World } from './billing-provider-suite'

// Polar under the conformance suite, and then on the wire.
//
// The payloads are the sandbox's own: test/fixtures/billing/polar/*.json
// holds deliveries read back from `GET /v1/webhooks/deliveries` on
// 2026-12-10 and scrubbed. The builders below vary a recorded payload
// (another status, another id), so a built body has every field Polar
// sends. What the sandbox never sent (a refund, a failed renewal, a pause,
// an un-cancellation, a deleted customer) is built on a recorded
// subscription or, for a refund, from the API's schema: `recorded: false`.

type Json = Record<string, unknown>
interface Recorded { type: string, payload: { type: string, timestamp: string, data: Json } & Json }

const recorded = (file: string): Recorded[] => (JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/billing/polar/${file}.json`, import.meta.url)), 'utf8')) as { events: Recorded[] }).events
const pick = (events: Recorded[], type: string, where: (data: Json) => boolean = () => true): Recorded => {
  const found = events.find(event => event.type === type && where(event.payload.data))
  if (!found) throw new Error(`No recorded ${type}.`)
  return found
}

const paid = recorded('paid-subscription')
const over = recorded('ended-subscription')
const free = recorded('free-subscription')
const purchase = recorded('purchase')
const others = recorded('other-events')
const renewal = recorded('renewal')

const base = {
  subscription: pick(paid, 'subscription.updated', data => data.modified_at !== null).payload,
  order: pick(paid, 'order.paid').payload,
  customer: pick(others, 'customer.updated').payload,
}

const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString()
const envelope = (type: string, data: Json, at: number, from: Json = base.subscription): string => JSON.stringify({ ...from, type, timestamp: iso(at), data })

/** The package's statuses in Polar's words. */
const POLAR_WORD: Record<ProviderSubscription['status'], string> = { incomplete: 'incomplete', trialing: 'trialing', active: 'active', past_due: 'past_due', paused: 'paused', ended: 'canceled' }

/** A recorded subscription in another state. */
function subscriptionData(state: ProviderSubscription): Json {
  const customer = base.subscription.data.customer as Json
  const isEnded = state.status === 'ended'
  return {
    ...base.subscription.data,
    id: state.id,
    customer_id: state.customerId,
    product_id: state.productId,
    status: POLAR_WORD[state.status],
    cancel_at_period_end: state.cancelAtPeriodEnd,
    current_period_start: iso(state.currentPeriodStart),
    // Polar keeps the last period's end on a subscription that is over.
    current_period_end: iso(state.currentPeriodEnd ?? state.endedAt),
    trial_end: iso(state.trialEnd),
    ended_at: iso(state.endedAt),
    ends_at: iso(isEnded || state.cancelAtPeriodEnd ? state.endedAt ?? state.currentPeriodEnd : null),
    amount: state.amount,
    currency: state.currency,
    pending_update: state.pendingChange && { created_at: iso(state.updatedAt), modified_at: null, id: 'pending_1', applies_at: iso(state.pendingChange.appliesAt), product_id: state.pendingChange.productId, seats: null },
    paused_at: state.status === 'paused' ? iso(state.updatedAt) : null,
    resumes_at: iso(state.resumesAt),
    modified_at: iso(state.updatedAt),
    customer: { ...customer, id: state.customerId, external_id: state.entityId },
  }
}

/** A recorded order with other facts. */
function orderData(order: ProviderOrder): Json {
  const data = base.order.data
  const item = (data.items as Json[])[0]!
  return {
    ...data,
    id: order.id,
    customer_id: order.customerId,
    product_id: order.productId,
    subscription_id: order.subscriptionId,
    checkout_id: order.checkoutId,
    billing_reason: order.reason,
    status: 'paid',
    paid: true,
    total_amount: order.amount,
    tax_amount: order.taxAmount,
    invoice_number: order.invoiceNumber,
    net_amount: order.amount - (order.taxAmount ?? 0),
    refundable_amount: order.amount - (order.taxAmount ?? 0),
    refundable_tax_amount: order.taxAmount ?? 0,
    currency: order.currency,
    created_at: iso(order.paidAt),
    modified_at: iso(order.updatedAt),
    metadata: order.metadata,
    items: [{ ...item, start_timestamp: iso(order.periodStart), end_timestamp: iso(order.periodEnd) }],
    customer: { ...(data.customer as Json), id: order.customerId, external_id: order.entityId },
  }
}

const DISPUTE_WORD: Record<Refund['status'], string> = { pending: 'needs_response', succeeded: 'lost', failed: 'won' }

/** A dispute as the API's schema has it (`GET /v1/disputes/{id}`, `dispute.*`; the sandbox holds none), its status in Polar's words. */
function disputeData(dispute: Refund, status = DISPUTE_WORD[dispute.status]): Json {
  return {
    created_at: iso(dispute.createdAt),
    modified_at: iso(dispute.updatedAt),
    id: dispute.id,
    status,
    resolved: status === 'won' || status === 'lost',
    closed: status === 'won' || status === 'lost' || status === 'prevented',
    amount: dispute.amount,
    tax_amount: 0,
    currency: dispute.currency,
    reason: dispute.reason,
    evidence_due_by: null,
    past_due: false,
    order_id: dispute.orderId,
    payment_id: 'payment_1',
    customer: { ...base.customer.data, id: 'cus_1', external_id: 'entity_1' },
    case_id: null,
  }
}

/** A refund as the API's schema has it (the sandbox holds none); `dispute` makes it the refund Polar made to prevent that dispute. */
function refundData(refund: Refund, dispute: Json | null = null): Json {
  return {
    created_at: iso(refund.createdAt),
    modified_at: iso(refund.updatedAt),
    id: refund.id,
    metadata: {},
    status: refund.status,
    reason: dispute ? 'dispute_prevention' : refund.reason ?? 'other',
    amount: refund.amount,
    tax_amount: 0,
    currency: refund.currency,
    organization_id: base.customer.data.organization_id,
    order_id: refund.orderId,
    subscription_id: null,
    customer_id: 'cus_1',
    revoke_benefits: false,
    dispute,
  }
}

/** A reversal's webhook body: a refund's own event, or a dispute's. */
const reversalEvent = (reversal: Refund, at: number): string => reversal.kind === 'dispute' ? envelope('dispute.updated', disputeData(reversal), at) : envelope('refund.updated', refundData(reversal), at)

/** A body as recorded. */
const asRecorded = (event: Recorded) => (): string => JSON.stringify(event.payload)
/** A recorded subscription under another event name and state: what the sandbox never sent. */
const built = (type: string, state: Partial<ProviderSubscription>) => ({ at }: DeliveryStamp): string => envelope(type, subscriptionData(subscriptionState(state)), at)

const ENTITY = 'kn7bnf8e2g30eegqy40s61vyad8khj2a'

/** What each delivery of paid-subscription.json comes to, in the order Polar sent them. */
const RECORDED_PAID = [
  'subscription.created free',
  'subscription.active free',
  'subscription.updated free',
  'subscription.updated applied',
  'order.created ignored',
  // Sent before `order.paid`: the order's facts, and no news of its payment.
  'order.updated applied',
  'order.paid applied',
  'order.updated unchanged',
  'order.created ignored',
]
const started = { type: 'subscription.updated', subscription: { id: expect.stringMatching(/^b60e5363-/), customerId: expect.stringMatching(/^09f14db3-/), entityId: ENTITY, status: 'active', cancelAtPeriodEnd: false, currentPeriodStart: 1796503392772, currentPeriodEnd: 1799181792772, endedAt: null, amount: 0, currency: 'eur', pendingChange: null, updatedAt: 1796503392774 }, version: 1796503392774 }

const events: EventCase[] = [
  // Never modified: `modified_at` is null, and the version is `created_at`.
  { name: 'subscription.created', recorded: true, body: asRecorded(pick(paid, 'subscription.created')), expect: [{ ...started, providerType: 'subscription.created' }] },
  { name: 'subscription.active', recorded: true, body: asRecorded(pick(paid, 'subscription.active')), expect: [{ ...started, providerType: 'subscription.active' }] },
  // The plan change of the same subscription: another product, a new period, `modified_at` set.
  { name: 'subscription.updated', recorded: true, body: asRecorded(pick(paid, 'subscription.updated', data => data.modified_at !== null)), expect: [{ type: 'subscription.updated', providerType: 'subscription.updated', version: 1796503453660, subscription: { productId: expect.stringMatching(/^498851d1-/), currentPeriodStart: 1796503453657, amount: 1200, updatedAt: 1796503453660 } }] },
  // Cancelled for the period's end: still active. Its customer has no external id.
  { name: 'subscription.canceled', recorded: true, body: asRecorded(pick(over, 'subscription.canceled', data => data.status === 'active')), expect: [{ type: 'subscription.updated', subscription: { status: 'active', cancelAtPeriodEnd: true, entityId: null, currentPeriodEnd: 1792668908682, endedAt: null, updatedAt: 1790078327844 } }] },
  // Revoked at once: over, with no period left.
  { name: 'subscription.revoked', recorded: true, body: asRecorded(pick(over, 'subscription.revoked', data => data.cancel_at_period_end === false)), expect: [{ type: 'subscription.updated', subscription: { id: expect.stringMatching(/^b60e5363-/), status: 'ended', cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: 1796503519000, updatedAt: 1796503519001 } }] },
  { name: 'subscription.uncanceled', recorded: false, body: built('subscription.uncanceled', {}), expect: [{ type: 'subscription.updated', providerType: 'subscription.uncanceled', subscription: { status: 'active', cancelAtPeriodEnd: false } }] },
  { name: 'subscription.past_due', recorded: false, body: built('subscription.past_due', { status: 'past_due' }), expect: [{ type: 'subscription.updated', providerType: 'subscription.past_due', subscription: { status: 'past_due' } }] },
  { name: 'subscription.paused', recorded: false, body: built('subscription.paused', { status: 'paused', resumesAt: Date.UTC(2027, 1, 1) }), expect: [{ type: 'subscription.updated', subscription: { status: 'paused', resumesAt: Date.UTC(2027, 1, 1) } }] },
  { name: 'subscription.resumed', recorded: false, body: built('subscription.resumed', {}), expect: [{ type: 'subscription.updated', providerType: 'subscription.resumed', subscription: { status: 'active', resumesAt: null } }] },
  // A plan change's charge: 10.00 and 2.00 of tax, for the period its item names.
  { name: 'order.paid', recorded: true, body: asRecorded(pick(paid, 'order.paid')), expect: [{ type: 'order.paid', providerType: 'order.paid', version: 1796503455036, order: { id: expect.stringMatching(/^e75f71ad-/), entityId: ENTITY, subscriptionId: expect.stringMatching(/^b60e5363-/), checkoutId: expect.stringMatching(/^ecfe1b56-/), reason: 'subscription_update', amount: 1200, taxAmount: 200, currency: 'eur', invoiceNumber: 'QRUTO-XJXPLBPJES-0001', periodStart: 1796503453657, periodEnd: 1799181853657, paidAt: 1796503454558, updatedAt: 1796503455036, metadata: { openedBy: 'm9794rhcebvek32rak63szxvfs8k8qmg' } } }] },
  // A one-time purchase, updated after it was paid: the same order, a later version, no period. Its facts, and no news.
  { name: 'order.updated', recorded: true, body: asRecorded(purchase.findLast(event => event.type === 'order.updated')!), expect: [{ type: 'order.paid', providerType: 'order.updated', history: true, version: 1793189655492, order: { id: expect.stringMatching(/^c698f2f4-/), reason: 'purchase', amount: 1100, taxAmount: 176, currency: 'usd', subscriptionId: null, periodStart: null, periodEnd: null, checkoutId: expect.stringMatching(/^38dfa5c7-/), paidAt: 1793189650054, updatedAt: 1793189655492 } }] },
  { name: 'order.refunded', recorded: false, body: ({ at }) => envelope('order.refunded', { ...orderData(orderState()), status: 'refunded', refunded_amount: 1000, refunded_tax_amount: 200 }, at, base.order), expect: [{ type: 'order.paid', providerType: 'order.refunded', history: true, order: { id: 'ord_1', amount: 1200 } }] },
  { name: 'refund.created', recorded: false, body: ({ at }) => envelope('refund.created', refundData(refundState({ status: 'pending' })), at), expect: [{ type: 'order.refunded', providerType: 'refund.created', refund: { id: 'ref_1', status: 'pending', orderId: 'ord_1' } }] },
  { name: 'refund.updated', recorded: false, body: ({ at }) => envelope('refund.updated', { ...refundData(refundState()), tax_amount: 200, amount: 1000 }, at), expect: [{ type: 'order.refunded', providerType: 'refund.updated', version: expect.any(Number), refund: { id: 'ref_1', status: 'succeeded', amount: 1200 } }] },
  { name: 'dispute.created', recorded: false, body: ({ at }) => envelope('dispute.created', { ...disputeData(refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent' })), tax_amount: 200, amount: 1000 }, at), expect: [{ type: 'order.disputed', providerType: 'dispute.created', version: expect.any(Number), refund: { id: 'dp_1', kind: 'dispute', orderId: 'ord_1', status: 'pending', amount: 1200, reason: 'fraudulent' } }] },
  { name: 'dispute.updated', recorded: false, body: ({ at }) => envelope('dispute.updated', disputeData(refundState({ id: 'dp_1', kind: 'dispute', status: 'succeeded' })), at), expect: [{ type: 'order.disputed', providerType: 'dispute.updated', refund: { id: 'dp_1', kind: 'dispute', status: 'succeeded' } }] },
  { name: 'customer.deleted', recorded: false, body: ({ at }) => envelope('customer.deleted', { ...base.customer.data, id: 'cus_1', deleted_at: iso(at) }, at, base.customer), expect: [{ type: 'customer.deleted', customerId: 'cus_1' }] },
  { name: 'checkout.expired', recorded: true, body: asRecorded(pick(others, 'checkout.expired')), expect: [{ type: 'checkout.expired', providerType: 'checkout.expired', checkoutId: expect.stringMatching(/^a5a71ff9-/) }] },
]

/** Polar's answer for a list: one item a page. */
const page = (item: unknown, world: World) => ({ items: [item], pagination: { total_count: world.pages, max_page: world.pages } })
/** A refusal, which names the API version it was made under as every answer of Polar's does. */
const refused = (status: number) => new Response(JSON.stringify({ error: 'refused', detail: 'not shown' }), { status, headers: { 'polar-version': POLAR_API_VERSION } })
const bodyOf = (request: SentRequest): Json => request.body ? JSON.parse(request.body) as Json : {}

/** The products the fake holds, as Polar returns one. */
function productAnswer(product: World['products'][number], world: World): Json {
  return {
    id: product.id,
    name: product.name,
    is_archived: product.archived,
    recurring_interval: product.interval,
    metadata: { key: product.key, managedBy: 'nuxt-backend' },
    trial_interval: product.trialDays ? 'day' : null,
    trial_interval_count: product.trialDays,
    prices: product.prices.map(price => ({ id: `price_${price.currency}`, amount_type: 'fixed', price_amount: price.amount, price_currency: price.currency, is_archived: false })),
    benefits: (world.objects.benefits ?? []).filter(benefit => product.features?.some(feature => feature.id === benefit.id)),
  }
}

/** Write a product into the fake's world from a request's body. */
function writeProduct(request: SentRequest, world: World, id: string): Json {
  const body = bodyOf(request)
  const existing = world.products.find(product => product.id === id)
  // A price named by its id is one the product has: kept as it is.
  const prices = (body.prices as Array<{ id: string } | { price_amount: number, price_currency: string }> | undefined)?.map(price => 'id' in price
    ? existing!.prices.find(held => `price_${held.currency}` === price.id)!
    : { currency: price.price_currency, amount: price.price_amount })
  const next = {
    id,
    key: (body.metadata as { key?: string } | undefined)?.key ?? existing?.key ?? null,
    name: (body.name as string | undefined) ?? existing?.name ?? '',
    archived: (body.is_archived as boolean | undefined) ?? existing?.archived ?? false,
    interval: 'recurring_interval' in body ? body.recurring_interval as 'month' | 'year' | null : existing?.interval ?? null,
    prices: prices ?? existing?.prices ?? [],
    trialDays: 'trial_interval_count' in body ? body.trial_interval_count as number | null : existing?.trialDays ?? null,
  }
  world.products = [...world.products.filter(product => product.id !== id), next]
  return productAnswer(next, world)
}

/** The words of Polar's paths: any other segment is an id. */
const RESOURCES = new Set(['checkouts', 'client', 'customer-sessions', 'customers', 'external', 'members', 'subscriptions', 'orders', 'invoice', 'refunds', 'disputes', 'products', 'discounts', 'webhooks', 'endpoints', 'secret', 'events', 'ingest'])

/** The subscription the fake holds, in a status of Polar's own when the case sets one. */
const subscriptionAnswer = (world: World): Json => ({ ...subscriptionData(world.subscription), ...(world.providerStatus ? { status: world.providerStatus } : {}) })

/** The kinds the fake keeps as they were sent, in `world.objects`. */
const KEPT_KINDS = new Set(['discounts', 'meters', 'benefits', 'custom-fields', 'checkout-links', 'organizations'])

/** The organization behind the token, until a case changes it. */
const ORGANIZATION = {
  id: 'org_1',
  slug: 'acme',
  default_presentment_currency: 'EUR',
  subscription_settings: { allow_multiple_subscriptions: false, proration_behavior: 'invoice', benefit_revocation_grace_period: 3, prevent_trial_abuse: false },
  customer_email_settings: { order_confirmation: true, subscription_cycled: false, subscription_paused: false },
  customer_portal_settings: { subscription: { update_plan: true, pause: false } },
}

/** The catalog's objects the fake keeps as they were sent: `undefined` for a route of none. */
function kept(request: SentRequest, world: World): unknown {
  const [kind = '', id, sub] = request.url.pathname.replace('/v1/', '').split('/').filter(Boolean)
  if (kind === 'products' && sub === 'benefits') {
    const product = world.products.find(held => held.id === id)!
    const features = new Set(bodyOf(request).benefits as string[])
    product.features = (world.objects.benefits ?? []).flatMap(held => features.has(held.id) ? [{ id: held.id }] : []) as typeof product.features
    return productAnswer(product, world)
  }
  if (!KEPT_KINDS.has(kind)) return undefined
  const items = world.objects[kind] ??= kind === 'organizations' ? [ORGANIZATION] : []
  if (sub === 'quantities') return { quantities: [], total: 42 }
  if (!id && request.method === 'GET') return { items, pagination: { total_count: items.length, max_page: 1 } }
  if (request.method === 'DELETE') {
    world.objects[kind] = items.filter(item => item.id !== id)
    return new Response(null, { status: 204 })
  }
  if (id) return Object.assign(items.find(item => item.id === id)!, withProducts(bodyOf(request)))
  const made = { id: `${kind}_${items.length + 1}`, ...withProducts(bodyOf(request)) }
  items.push(made)
  return made
}

/** A body whose products are ids, answered as Polar does: objects. */
const withProducts = (body: Json): Json => Array.isArray(body.products) ? { ...body, products: body.products.map(id => ({ id })) } : body

/** The webhook endpoints the fake holds: `undefined` for any other route. */
function managed(route: string, request: SentRequest, world: World): unknown {
  const body = bodyOf(request)
  const all = <T>(items: T[]) => ({ items, pagination: { total_count: items.length, max_page: 1 } })
  switch (route) {
    case 'GET webhooks/endpoints': return all(world.endpoints)
    case 'POST webhooks/endpoints':
      world.endpoints.push({ id: 'endpoint_1', url: body.url as string, events: body.events as string[] })
      return { id: 'endpoint_1', secret: 'made-up' }
    case 'PATCH webhooks/endpoints/:id': {
      const held = world.endpoints.find(endpoint => endpoint.id === request.url.pathname.split('/')[4])
      if (!held) return refused(404)
      held.events = body.events as string[] | undefined ?? held.events
      return { id: held.id }
    }
    case 'PATCH webhooks/endpoints/:id/secret': return { id: request.url.pathname.split('/')[4], secret: world.rotatedSecret }
    default: return undefined
  }
}

/** The sandbox's API, as far as the adapter calls it. */
function api(request: SentRequest, world: World): unknown {
  const path = request.url.pathname.replace('/v1/', '')
  const route = `${request.method} ${path.split('/').map(segment => segment === '' || RESOURCES.has(segment) ? segment : ':id').join('/')}`
  const held = kept(request, world) ?? managed(route, request, world)
  if (held !== undefined) return held
  switch (route) {
    case 'POST checkouts/': return { id: 'chk_1', url: world.url ?? 'https://sandbox.polar.sh/checkout/chk_1', client_secret: 'made-up-client-secret', expires_at: '2026-12-02T12:00:00Z', status: 'open' }
    case 'PATCH checkouts/client/:id': return world.discountUsedUp ? refused(403) : { id: 'chk_1' }
    case 'GET checkouts/:id': return { id: 'chk_1', status: 'succeeded', subscription_id: null }
    case 'POST customer-sessions/': return { customer_portal_url: world.url ?? 'https://sandbox.polar.sh/portal/session' }
    case 'GET customers/external/:id': return world.customerExists ? { id: 'cus_1', external_id: 'entity_1' } : refused(404)
    case 'POST customers/': return world.customerExists || (world.addressTaken && bodyOf(request).type !== 'team') ? refused(422) : { id: 'cus_1', external_id: 'entity_1' }
    case 'DELETE customers/:id': return new Response(null, { status: 204 })
    case 'GET customers/:id/members': return { items: [{ id: 'mem_owner', role: 'owner', external_id: null, email: 'delivered+wire@resend.dev' }], pagination: { total_count: 1, max_page: 1 } }
    case 'GET subscriptions/': return page(subscriptionAnswer(world), world)
    case 'GET subscriptions/:id':
    case 'PATCH subscriptions/:id': return subscriptionAnswer(world)
    case 'GET orders/': return page(orderData(world.order), world)
    case 'GET orders/:id': return { ...orderData(world.order), is_invoice_generated: world.invoiceReady }
    case 'POST orders/:id/invoice': return {}
    case 'GET orders/:id/invoice': return { url: world.url ?? 'https://sandbox.polar.sh/invoices/ord_1.pdf' }
    case 'POST refunds/': return refundData(world.refund)
    // A dispute is no refund: the list by its id holds nothing, and the dispute is read on its own.
    case 'GET refunds/': return world.refund.kind === 'dispute' ? { items: [], pagination: { total_count: 0, max_page: 1 } } : page(refundData(world.refund), world)
    case 'GET disputes/:id': return world.refund.kind === 'dispute' && path.endsWith(`/${world.refund.id}`) ? disputeData(world.refund) : refused(404)
    case 'GET products/': return { items: world.products.map(product => productAnswer(product, world)), pagination: { max_page: 1 } }
    case 'GET products/:id': return productAnswer(world.products.find(product => path.endsWith(`/${product.id}`))!, world)
    case 'POST products/': return writeProduct(request, world, 'prod_new')
    case 'PATCH products/:id': return writeProduct(request, world, path.split('/')[1]!)
    case 'POST events/ingest': return { inserted: 2 }
    default: throw new Error(`The Polar fake has no ${route}.`)
  }
}

const sign: ProviderFixtures['sign'] = (body, { secret, id, at }) => ({ body, headers: new Headers({ 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at / 1000)), 'webhook-signature': new Webhook(secret).sign(id, new Date(at), body) }) })

// Signed with Node's own HMAC over `<id>.<seconds>.<body>`, outside the
// adapter and the webhook library, with keys made up for this file. The
// procedure was held once to Polar's SDK (`validateEvent`, the UTF-8
// reading) and to `standardwebhooks` (the base64 reading).
const VECTOR_AT = Date.UTC(2026, 11, 10, 12)
const VECTOR_BODY = '{"type":"subscription.updated","timestamp":"2026-12-10T12:00:00Z","data":{}}'
const vectors: ProviderFixtures['vectors'] = [
  { name: 'Standard Webhooks: the base64 after the prefix', secret: () => `${['wh', 'sec'].join('')}_${btoa(String.fromCharCode(...Array.from({ length: 24 }, (_, index) => index + 1)))}`, body: VECTOR_BODY, at: VECTOR_AT, headers: { 'webhook-id': 'vector-base64', 'webhook-timestamp': String(VECTOR_AT / 1000), 'webhook-signature': 'v1,Rp14TR89BvwSD5r5irsYIf5VvWcUkQ0v/infmFjxkaQ=' } },
]

const fixtures: ProviderFixtures = {
  secret: () => signingSecret(),
  // Eight bytes of key: 12 characters after the prefix, too few.
  shortSecret: () => signingSecret(8),
  sign,
  vectors,
  unsignedIdHeaders: { 'svix-id': 'msg_forged', 'x-webhook-id': 'msg_forged', 'x-polar-delivery': 'msg_forged' },
  ordering: 'timestamp',
  timeless: [],
  subscriptionEvent: (state, { at }) => envelope('subscription.updated', subscriptionData(state), at),
  statusEvent: (status, { at }, state) => envelope('subscription.updated', { ...subscriptionData(subscriptionState(state)), status }, at),
  // The entity under every key but the customer's external id: the metadata of the subscription, of the customer, and Polar's own `user_id`.
  entityDecoy: ({ at }) => {
    const data = subscriptionData(subscriptionState({ entityId: null }))
    return envelope('subscription.updated', { ...data, user_id: 'entity_1', metadata: { entity_id: 'entity_1', userId: 'entity_1' }, customer: { ...(data.customer as Json), metadata: { entity_id: 'entity_1', userId: 'entity_1' } } }, at)
  },
  orderEvent: (order, { at }) => envelope('order.paid', orderData(order), at, base.order),
  // Sent before `order.paid` for the same charge, and for any later touch of the order.
  orderUpdatedEvent: (order, { at }) => envelope('order.updated', orderData(order), at, base.order),
  refundEvent: (refund, { at }) => reversalEvent(refund, at),
  customerDeletedEvent: (customerId, { at }) => envelope('customer.deleted', { ...base.customer.data, id: customerId }, at, base.customer),
  unknownEvent: ({ at }) => ({ providerType: 'benefit_grant.created', body: JSON.stringify({ ...pick(others, 'benefit_grant.created').payload, timestamp: iso(at) }) }),
  idempotencyHeader: null,
  subscribed: POLAR_READ_EVENTS,
  events,
  statuses: { incomplete: 'incomplete', incomplete_expired: 'ended', trialing: 'trialing', active: 'active', past_due: 'past_due', paused: 'paused', canceled: 'ended', unpaid: 'ended' },
  api,
}

describeProvider('polar', createPolarProvider, fixtures)

describe('polar, as the sandbox recorded it', () => {
  it('counts what an order can be refunded as its whole amount: the tax, which a refund names apart, and no balance the customer paid with', () => {
    const recordedOrder = pick(purchase, 'order.paid').payload.data
    const wholeOf = (data: Json) => polarRefund({ id: 'ref_1', order_id: data.id, status: 'succeeded', currency: data.currency, amount: data.refundable_amount, tax_amount: data.refundable_tax_amount, created_at: data.created_at })!.amount
    expect(polarOrder(recordedOrder)).toMatchObject({ amount: 1100, taxAmount: 176 })
    expect(wholeOf(recordedOrder)).toBe(1100)
    expect(wholeOf({ ...recordedOrder, refundable_tax_amount: 0 })).toBe(924)
    // 300 of it paid from the customer's balance at Polar: 800 were charged, and 800 can go back (Polar's `refundable_amount` is net of it).
    const credited = { ...recordedOrder, applied_balance_amount: -300, refundable_amount: 624 }
    expect(polarOrder(credited)).toMatchObject({ amount: 800, taxAmount: 176 })
    expect(wholeOf(credited)).toBe(800)
    expect(polarOrder({ ...recordedOrder, applied_balance_amount: -1100 })).toMatchObject({ amount: 0 })
  })

  const secret = signingSecret()
  /** What Polar holds while the recorded deliveries arrive: each object as the latest delivery had it. */
  const held = new Map<string, Json>()
  const requests: string[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const adapter = createPolarProvider({
    apiKey: fakeCredential('polar_oat_'),
    environment: 'sandbox',
    fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push(`${init?.method ?? 'GET'} ${url.pathname}`)
      const [resource, id] = url.pathname.replace('/v1/', '').split('/')
      if (!id) return json({ items: [...held].flatMap(([key, data]) => key.startsWith(`${resource}/`) ? [data] : []), pagination: { total_count: held.size, max_page: 1 } })
      const data = held.get(`${resource}/${id}`)
      return data ? json(data) : json({ error: 'ResourceNotFound' }, 404)
    }) as typeof fetch,
  })
  let count = 0
  const verified = async (event: Recorded) => {
    const at = Date.parse(event.payload.timestamp)
    const signed = await sign(JSON.stringify(event.payload), { secret, id: `recorded_${++count}`, at })
    const delivery = await adapter.verifyWebhook(signed.body, signed.headers, [secret], at)
    if (!delivery?.events[0]) throw new Error(`The recorded ${event.type} did not verify.`)
    return delivery
  }
  const read = async (event: Recorded) => (await verified(event)).events[0]!
  /** The pipeline over the recorded deliveries, with the catalog's free product. Each arrival is also what Polar holds of its object by then. */
  const run = (freeProduct: unknown) => {
    const rows = memoryPipeline({ provider: 'polar', free: new Set([String(freeProduct)]), read: adapter, now: () => 0 })
    return {
      ...rows,
      arrive: async (event: Recorded): Promise<string> => {
        held.set(`${event.type.startsWith('order.') ? 'orders' : 'subscriptions'}/${String(event.payload.data.id)}`, event.payload.data)
        return `${event.type} ${(await rows.deliver(await verified(event))).outcomes.join(',') || 'ignored'}`
      },
    }
  }
  /** A recorded delivery as Polar would send it for a later change: the same object, modified at `modified`. */
  const later = (event: Recorded, modified: string): Recorded => ({ type: 'subscription.updated', payload: { ...event.payload, type: 'subscription.updated', timestamp: modified, data: { ...event.payload.data, modified_at: modified } } })
  const born = pick(paid, 'subscription.created')
  const subscriptionId = String(born.payload.data.id)

  beforeEach(() => {
    held.clear()
    requests.length = 0
  })

  it('reads every recorded delivery: the ones it keeps whole, the others as ignored', async () => {
    const kept = new Set(POLAR_READ_EVENTS)
    for (const event of [...paid, ...over, ...free, ...purchase, ...others, ...renewal]) {
      const type = (await read(event)).type
      expect(type, `${event.type} of ${String(event.payload.data.id)}`).not.toBe('unreadable')
      // An order that is not paid yet is nothing to keep, under any name.
      const unpaid = event.type.startsWith('order.') && event.payload.data.paid !== true
      expect(type === 'ignored', `${event.type} of ${String(event.payload.data.id)}`).toBe(!kept.has(event.type) || unpaid)
    }
  })

  it('reads both API versions the sandbox\'s endpoints deliver', () => {
    expect([...new Set([...paid, ...over, ...renewal].map(event => event.payload.api_version))].sort()).toEqual(['2026-04', '2026-10'])
  })

  it('reads the events sent for one change as one state: the same version, so the second is a repeat', async () => {
    const states = await Promise.all(over.filter(event => event.payload.data.cancel_at_period_end === false).map(read))
    expect(states.map(event => event.providerType)).toEqual(['subscription.updated', 'subscription.canceled', 'subscription.revoked'])
    const [first, ...repeats] = states.map(event => event.type === 'subscription.updated' ? event.subscription : null)
    for (const repeat of repeats) expect(repeat).toEqual(first)
  })

  it('reads a renewal\'s order with the period it pays for, some minutes after the period began', async () => {
    const state = await read(pick(renewal, 'subscription.updated'))
    const order = await read(pick(renewal, 'order.paid'))
    if (state.type !== 'subscription.updated' || order.type !== 'order.paid') throw new Error('Not a renewal.')
    expect(order.order).toMatchObject({ reason: 'subscription_cycle', subscriptionId: state.subscription.id, periodStart: state.subscription.currentPeriodStart, periodEnd: state.subscription.currentPeriodEnd, amount: 0 })
    // Polar bills a cycle about fifteen minutes into it: the grant follows the charge.
    expect(order.order.paidAt - state.subscription.currentPeriodStart).toBe(900_262)
  })

  it('the recorded subscription b60e5363: born on the free product, moved to a paid one and charged, then revoked', async () => {
    const rows = run(born.payload.data.product_id)
    const arrived: string[] = []
    for (const event of paid) arrived.push(await rows.arrive(event))
    expect(arrived).toEqual(RECORDED_PAID)
    // One read: the first paid state of an id the records did not hold.
    expect(requests).toEqual([`GET /v1/subscriptions/${subscriptionId}`])
    const row = rows.subscriptions.get(subscriptionId)!
    expect(row).toMatchObject({ status: 'active', free: false, activated: true, productId: expect.stringMatching(/^498851d1-/), entityId: ENTITY, currentPeriodStart: 1796503453657, providerUpdatedAt: 1796503453660 })
    // The charge is granted once, under the subscription's period, by `order.paid` and not by the update sent before it.
    expect(rows.ledger).toEqual([{ kind: 'order.grant', orderId: expect.stringMatching(/^e75f71ad-/), productId: row.productId, subscriptionId, periodStart: row.currentPeriodStart, periodEnd: row.currentPeriodEnd }])
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
    expect(rows.effectIds()).toEqual([`sub:polar:${subscriptionId}:subscription.created:1796503453660`, expect.stringMatching(/^order:polar:e75f71ad-.*:paid$/)])

    // Revoked: three events of one change, at one version.
    const endings = over.filter(event => event.payload.data.id === subscriptionId)
    const ended: string[] = []
    for (const event of endings) ended.push(await rows.arrive(event))
    expect(ended).toEqual(['subscription.updated applied', 'subscription.canceled final', 'subscription.revoked final'])
    expect(rows.subscriptions.get(subscriptionId)).toMatchObject({ status: 'ended', endedAt: 1796503519000 })
    expect(rows.planGrants().size).toBe(0)
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.ended'])
    expect(requests).toHaveLength(1)
  })

  it('the same subscription back on the free product and then paid again keeps its row and runs again', async () => {
    const rows = run(born.payload.data.product_id)
    const charged = pick(paid, 'subscription.updated', data => data.modified_at !== null)
    for (const event of paid) await rows.arrive(event)
    expect(await rows.arrive(later(born, '2026-12-06T10:00:00.000Z'))).toBe('subscription.updated applied')
    expect(rows.subscriptions.get(subscriptionId)).toMatchObject({ status: 'active', free: true })
    expect(rows.planGrants().size).toBe(0)
    expect(await rows.arrive(later(charged, '2026-12-07T10:00:00.000Z'))).toBe('subscription.updated applied')
    expect(rows.subscriptions.get(subscriptionId)).toMatchObject({ status: 'active', free: false, providerUpdatedAt: Date.parse('2026-12-07T10:00:00.000Z') })
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'subscription.ended', 'subscription.created'])
    expect(requests).toHaveLength(1)
  })

  it('a subscription of the catalog\'s free product is no paid plan: nothing stored, no effect, no request (ruling 4)', async () => {
    const rows = run(pick(free, 'subscription.updated').payload.data.product_id)
    const arrived: string[] = []
    for (const event of free) arrived.push(await rows.arrive(event))
    expect(arrived.map(line => line.split(' ')[1])).toEqual(['free', 'free', 'free', 'free', 'free', 'free'])
    expect([rows.subscriptions.size, rows.orders.size, rows.ledger.length, rows.effects().length]).toEqual([0, 0, 0, 0])
    expect(requests).toEqual([])
  })

  it('a resync lists the same subscription, stores nothing of it, and leaves it at Polar', async () => {
    const listed = pick(free, 'subscription.updated')
    held.set(`subscriptions/${String(listed.payload.data.id)}`, listed.payload.data)
    const rows = run(listed.payload.data.product_id)
    const { items } = await adapter.listSubscriptions(String(listed.payload.data.customer_id))
    expect(items).toHaveLength(1)
    await rows.resync({ subscriptions: items })
    expect([rows.subscriptions.size, rows.effects().length]).toEqual([0, 0])
    expect(requests).toEqual(['GET /v1/subscriptions/'])
  })
})

describe('polar on the wire', () => {
  const sent: SentRequest[] = []
  const world: World = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [], objects: {}, endpoints: [], rotatedSecret: 'made-up-again' }
  const token = fakeCredential('polar_oat_')
  const make = (environment: 'sandbox' | 'production') => createPolarProvider({
    apiKey: token,
    environment,
    fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
      const request = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
      sent.push(request)
      const answer = api(request, world)
      return answer instanceof Response ? answer : new Response(JSON.stringify(answer))
    }) as typeof fetch,
  })
  const adapter = make('sandbox')
  const last = () => ({ ...sent.at(-1)!, json: bodyOf(sent.at(-1)!) })
  const entity = { id: 'entity_1', kind: 'user' as const, email: 'delivered+wire@resend.dev' }
  const workspace = { ...entity, kind: 'workspace' as const, name: 'Acme', owner: { email: 'delivered+owner@resend.dev', name: 'Ada Lovelace' } }
  const routes = () => sent.map(request => `${request.method} ${request.url.pathname.replace('/v1/', '')}${request.url.search}`)

  it('calls the sandbox or production under /v1, with the token as a bearer', async () => {
    await adapter.getSubscription('sub_1')
    expect(last().url.href).toBe('https://sandbox-api.polar.sh/v1/subscriptions/sub_1')
    expect(last().headers).toMatchObject({ 'authorization': `Bearer ${token}`, 'polar-version': POLAR_API_VERSION })
    await make('production').getSubscription('sub/1')
    expect(last().url.href).toBe('https://api.polar.sh/v1/subscriptions/sub%2F1')
  })

  it('opens a checkout for the entity as the customer\'s external id, or for the customer the app already knows', async () => {
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity, successUrl: 'https://app.example/return', trialDays: 7, currency: 'eur', customerIpAddress: '203.0.113.7', metadata: { openedBy: 'user_1', entity_id: 'forged' }, idempotencyKey: 'k' })
    expect(last().json).toMatchObject({ products: ['prod_a'], external_customer_id: 'entity_1', customer_email: entity.email, success_url: 'https://app.example/return', allow_trial: true, trial_interval: 'day', trial_interval_count: 7, currency: 'eur', customer_ip_address: '203.0.113.7', metadata: { openedBy: 'user_1', entity_id: 'entity_1' } })
    await adapter.createCheckout({ productId: 'prod_a', kind: 'one_time', entity, customerId: 'cus_1', successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(last().json).toMatchObject({ customer_id: 'cus_1', allow_trial: false })
    expect(last().json).not.toHaveProperty('external_customer_id')
  })

  // Polar holds an address for one individual customer, and one subscription for a customer: a person's second workspace could not subscribe.
  it('makes a workspace\'s own customer first, a team its owner answers for, and checks out with it', async () => {
    const ask = { productId: 'prod_a', kind: 'subscription' as const, successUrl: 'https://app.example/return', idempotencyKey: 'k' }
    sent.length = 0
    await adapter.createCheckout({ ...ask, entity: workspace })
    expect(routes()).toEqual(['POST customers/', 'POST checkouts/'])
    expect(bodyOf(sent[0]!)).toEqual({ type: 'team', external_id: 'entity_1', name: 'Acme', owner: { email: 'delivered+owner@resend.dev', name: 'Ada Lovelace' }, metadata: { entity_id: 'entity_1', kind: 'workspace' } })
    expect(last().json).toMatchObject({ customer_id: 'cus_1', metadata: { entity_id: 'entity_1' } })
    for (const field of ['external_customer_id', 'customer_email', 'customer_name']) expect(last().json).not.toHaveProperty(field)
    // One whose owner and name the app does not know: the buyer answers for it.
    await adapter.createCheckout({ ...ask, entity: { ...entity, kind: 'workspace' } })
    expect(bodyOf(sent[2]!)).toEqual({ type: 'team', external_id: 'entity_1', owner: { email: entity.email }, metadata: { entity_id: 'entity_1', kind: 'workspace' } })
    // Nor any address: the buyer types one, and Polar makes the customer.
    sent.length = 0
    await adapter.createCheckout({ ...ask, entity: { ...entity, kind: 'workspace', email: '' } })
    expect(routes()).toEqual(['POST checkouts/'])
    expect(last().json).toMatchObject({ external_customer_id: 'entity_1' })
    // Its customer is known once it paid: one request.
    sent.length = 0
    await adapter.createCheckout({ ...ask, entity: workspace, customerId: 'cus_paid' })
    expect(routes()).toEqual(['POST checkouts/'])
    expect(last().json).toMatchObject({ customer_id: 'cus_paid' })
  })

  it('checks out with the customer a workspace has already: one a first checkout at the same moment made, or an individual one from before', async () => {
    world.customerExists = true
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity: workspace, successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(routes()).toEqual(['POST customers/', 'GET customers/external/entity_1', 'POST checkouts/'])
    expect(last().json).toMatchObject({ customer_id: 'cus_1' })
    world.customerExists = false
  })

  // Polar finds an individual customer by the address, whatever external id a checkout names: another person's customer would take the purchase.
  it('makes a person\'s own customer first, at their account\'s address, whatever address the client asked to prefill', async () => {
    const person = { ...entity, email: 'delivered+prefilled@resend.dev', owner: { email: entity.email, name: 'Ada Lovelace' } }
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity: person, successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(routes()).toEqual(['POST customers/', 'POST checkouts/'])
    expect(bodyOf(sent[0]!)).toEqual({ external_id: 'entity_1', email: entity.email, name: 'Ada Lovelace', metadata: { entity_id: 'entity_1', kind: 'user' } })
    expect(last().json).toMatchObject({ customer_id: 'cus_1' })
    for (const field of ['external_customer_id', 'customer_email', 'customer_name']) expect(last().json).not.toHaveProperty(field)
    // One an earlier checkout made is found, and one known already needs no request.
    world.customerExists = true
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity: person, successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(routes()).toEqual(['POST customers/', 'GET customers/external/entity_1', 'POST checkouts/'])
    world.customerExists = false
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity: person, customerId: 'cus_paid', successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(routes()).toEqual(['POST checkouts/'])
  })

  it('gives a person whose address another customer holds a customer of their own, never that one', async () => {
    world.addressTaken = true
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity: { ...entity, owner: { email: entity.email } }, successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(routes()).toEqual(['POST customers/', 'GET customers/external/entity_1', 'POST customers/', 'POST checkouts/'])
    expect(bodyOf(sent[2]!)).toEqual({ type: 'team', external_id: 'entity_1', owner: { email: entity.email }, metadata: { entity_id: 'entity_1', kind: 'user' } })
    expect(last().json).toMatchObject({ customer_id: 'cus_1' })
    world.addressTaken = false
  })

  it('leaves the customer of a buyer with no address of their own Polar\'s to make', async () => {
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity, successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(routes()).toEqual(['POST checkouts/'])
    expect(last().json).toMatchObject({ external_customer_id: 'entity_1', customer_email: entity.email })
  })

  it('prefills the buyer\'s name beside the email on a new customer\'s checkout', async () => {
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity, name: 'Ada Lovelace', successUrl: 'https://app.example/return', idempotencyKey: 'k' })
    expect(last().json).toMatchObject({ customer_email: entity.email, customer_name: 'Ada Lovelace' })
  })

  it('applies a discount code to the checkout it opened, as the buyer would', async () => {
    sent.length = 0
    await adapter.createCheckout({ productId: 'prod_a', kind: 'subscription', entity, successUrl: 'https://app.example/return', discountCode: 'LAUNCH', idempotencyKey: 'k' })
    expect(sent.map(request => `${request.method} ${request.url.pathname}`)).toEqual(['POST /v1/checkouts/', 'PATCH /v1/checkouts/client/made-up-client-secret'])
    expect(last().json).toEqual({ discount_code: 'LAUNCH' })
  })

  // Polar opens a session with a discount its customer has used up, and refuses it only at the payment, or at any update of the session.
  it('has Polar check a discount by id when the checkout opens, and hears a refusal', async () => {
    const ask = { productId: 'prod_a', kind: 'subscription' as const, entity, customerId: 'cus_1', successUrl: 'https://app.example/return', discountId: 'disc_1', idempotencyKey: 'k' }
    sent.length = 0
    await adapter.createCheckout(ask)
    expect(routes()).toEqual(['POST checkouts/', 'PATCH checkouts/client/made-up-client-secret'])
    expect(bodyOf(sent[0]!)).toMatchObject({ customer_id: 'cus_1', discount_id: 'disc_1' })
    expect(last().json).toEqual({})
    world.discountUsedUp = true
    await expect(adapter.createCheckout(ask)).rejects.toMatchObject({ statusCode: 403, retryable: false })
    world.discountUsedUp = false
  })

  it('reads a paid checkout\'s order from the orders that name it', async () => {
    expect(await adapter.getCheckout('chk_1')).toEqual({ status: 'completed', orderId: 'ord_1', subscriptionId: 'sub_1' })
    expect(last().url.search).toBe('?checkout_id=chk_1&limit=1')
  })

  it('opens the portal with a customer session', async () => {
    expect(await adapter.createPortal('cus_1', { returnUrl: 'https://app.example/settings' })).toEqual({ url: 'https://sandbox.polar.sh/portal/session' })
    expect(last().json).toMatchObject({ customer_id: 'cus_1', return_url: 'https://app.example/settings' })
  })

  it('totals a meter by the day, the last one ending before `until`: Polar counts whole the day a window ends in', async () => {
    await adapter.meters.total('meter_1', { from: Date.UTC(2026, 10, 1), until: Date.UTC(2026, 11, 1) })
    expect(Object.fromEntries(last().url.searchParams)).toEqual({ start_timestamp: '2026-11-01T00:00:00.000Z', end_timestamp: '2026-11-30T23:59:59.999Z', interval: 'day' })
  })

  it('opens a portal as the customer\'s owner member, which Polar asks for: "member_id is required for team customers."', async () => {
    sent.length = 0
    await adapter.createPortal('cus_1', { returnUrl: 'https://app.example/settings' })
    expect(routes()).toEqual(['GET customers/cus_1/members?role=owner&limit=1', 'POST customer-sessions/'])
    expect(last().json).toEqual({ customer_id: 'cus_1', member_id: 'mem_owner', return_url: 'https://app.example/settings' })
  })

  it('creates a customer under the entity\'s id and anonymizes one it deletes', async () => {
    await adapter.customers.create(entity, 'customer:entity_1')
    expect(last().json).toEqual({ external_id: 'entity_1', email: entity.email, metadata: { entity_id: 'entity_1', kind: 'user' } })
    await adapter.customers.delete('cus_1')
    expect(`${last().method} ${last().url.pathname}${last().url.search}`).toBe('DELETE /v1/customers/cus_1?anonymize=true')
  })

  describe('handing a customer over', () => {
    const to = { email: 'delivered+new@resend.dev', name: 'Grace Hopper', from: 'Delivered+Owner@resend.dev' }
    /** Polar's customer `cus_1` and its members, and what a hand-over asked of them. */
    async function handedOver(customer: Json, members: Json[] = [], owner = to) {
      const asked: Array<[string, Json]> = []
      const provider = createPolarProvider({ apiKey: token, environment: 'sandbox', fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
        const path = new URL(String(input)).pathname.replace('/v1/', '')
        if (init?.method === 'PATCH') asked.push([path, JSON.parse(init.body as string) as Json])
        return Response.json(path.endsWith('/members') ? { items: members, pagination: { total_count: members.length, max_page: 1 } } : { id: 'cus_1', ...customer })
      }) as typeof fetch })
      await provider.customers.handOver!('cus_1', owner)
      return asked
    }
    const owner = { id: 'mem_owner', role: 'owner', email: 'delivered+owner@resend.dev' }

    it('puts a team\'s new owner in the last one\'s place', async () => {
      expect(await handedOver({ type: 'team', email: null }, [owner])).toEqual([['customers/cus_1/members/mem_owner', { email: to.email, name: to.name }]])
      expect(await handedOver({ type: 'team', email: null }, [owner], { ...to, name: '' })).toEqual([['customers/cus_1/members/mem_owner', { email: to.email }]])
    })

    // Polar refuses an address a team holds twice.
    it('makes a member who has the address already the owner, and asks nothing for the owner it has', async () => {
      expect(await handedOver({ type: 'team', email: null }, [owner, { id: 'mem_new', role: 'member', email: 'Delivered+New@resend.dev' }])).toEqual([['customers/cus_1/members/mem_new', { role: 'owner' }]])
      expect(await handedOver({ type: 'team', email: null }, [{ ...owner, email: to.email }])).toEqual([])
      expect(await handedOver({ type: 'team', email: null })).toEqual([])
    })

    it('changes the address of a customer of one person only while it is the last owner\'s', async () => {
      expect(await handedOver({ type: 'individual', email: 'delivered+owner@resend.dev' })).toEqual([['customers/cus_1', { email: to.email, name: to.name }]])
      expect(await handedOver({ type: 'individual', email: 'billing@acme.example' })).toEqual([])
      expect(await handedOver({ type: 'individual', email: 'delivered+owner@resend.dev' }, [], { ...to, from: null } as never)).toEqual([])
    })
  })

  it('changes, schedules, cancels, revokes, pauses and resumes with one PATCH each', async () => {
    const patches: unknown[] = []
    const patched = async (call: Promise<unknown>) => {
      await call
      patches.push(last().json)
    }
    await patched(adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'immediately' }))
    await patched(adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'next_period' }))
    // Inside a trial: one that goes on, and one the change ends, charged in the same call.
    await patched(adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'immediately', trial: 'keep' }))
    await patched(adapter.changePlan({ subscriptionId: 'sub_1', productId: 'prod_b', proration: 'immediately', trial: 'end' }))
    await patched(adapter.cancelPlanChange('sub_1'))
    await patched(adapter.cancelSubscription('sub_1', { reason: 'too_expensive', comment: 'later' }))
    await patched(adapter.cancelSubscription('sub_1', { immediately: true }))
    await patched(adapter.uncancelSubscription('sub_1'))
    await patched(adapter.pauseSubscription('sub_1', { until: Date.UTC(2027, 0, 1) }))
    await patched(adapter.resumeSubscription('sub_1'))
    await patched(adapter.resumeSubscription('sub_1', { scheduled: true }))
    expect(patches).toEqual([
      { product_id: 'prod_b', proration_behavior: 'invoice' },
      { product_id: 'prod_b', proration_behavior: 'next_period' },
      { product_id: 'prod_b', proration_behavior: 'invoice' },
      { product_id: 'prod_b', proration_behavior: 'invoice', trial_end: 'now' },
      { pending_update: null },
      { cancel_at_period_end: true, customer_cancellation_reason: 'too_expensive', customer_cancellation_comment: 'later' },
      { revoke: true },
      { cancel_at_period_end: false },
      { pause_at_period_end: true, resumes_at: '2027-01-01T00:00:00.000Z' },
      { resume: true },
      { pause_at_period_end: false },
    ])
  })

  it('refunds before tax, as Polar counts: the whole of what is left, or the part\'s share', async () => {
    // The suite's order: 12.00 charged, 2.00 of it tax.
    await adapter.refundOrder({ orderId: 'ord_1', idempotencyKey: 'r1' })
    expect(last().json).toEqual({ order_id: 'ord_1', amount: 1000, reason: 'customer_request', revoke_benefits: false })
    await adapter.refundOrder({ orderId: 'ord_1', amount: 600, reason: 'the print was late', idempotencyKey: 'r2' })
    expect(last().json).toEqual({ order_id: 'ord_1', amount: 500, reason: 'other', comment: 'the print was late', revoke_benefits: false })
    await adapter.refundOrder({ orderId: 'ord_1', amount: 99_999, reason: 'duplicate', idempotencyKey: 'r3' })
    expect(last().json).toMatchObject({ amount: 1000, reason: 'duplicate' })
  })

  it('asks for an invoice that is not made yet, and answers pending', async () => {
    world.invoiceReady = false
    expect(await adapter.getInvoice('ord_1')).toEqual({ state: 'pending' })
    expect(`${last().method} ${last().url.pathname}`).toBe('POST /v1/orders/ord_1/invoice')
    world.invoiceReady = true
    expect(await adapter.getInvoice('ord_1')).toEqual({ state: 'ready', url: 'https://sandbox.polar.sh/invoices/ord_1.pdf', kind: 'link' })
  })

  it('writes a product with one fixed price per currency and the catalog key', async () => {
    await adapter.catalog.upsert({ key: 'studio', name: 'Studio', interval: 'year', prices: [{ currency: 'eur', amount: 12_000 }, { currency: 'usd', amount: 13_000 }], trialDays: null })
    expect(last().json).toEqual({ name: 'Studio', recurring_interval: 'year', metadata: { key: 'studio', managedBy: 'nuxt-backend' }, prices: [{ amount_type: 'fixed', price_amount: 12_000, price_currency: 'eur' }, { amount_type: 'fixed', price_amount: 13_000, price_currency: 'usd' }] })
  })

  it('reads one refund through the list, by its id', async () => {
    expect(await adapter.getRefund('ref_1')).toMatchObject({ id: 'ref_1', orderId: 'ord_1', status: 'succeeded' })
    expect(`${last().method} ${last().url.pathname}`).toBe('GET /v1/refunds/')
    expect(last().url.searchParams.get('id')).toBe('ref_1')
    await expect(adapter.getRefund('ref_other')).rejects.toMatchObject({ statusCode: 404, retryable: false })
  })

  it('fails a listing on an object it cannot read, names it, and leaves out only orders that are not paid', async () => {
    const listing = (answer: unknown) => createPolarProvider({ apiKey: token, environment: 'sandbox', fetch: (async () => new Response(JSON.stringify(answer))) as typeof fetch })
    const items = (...all: Json[]) => ({ items: all, pagination: { max_page: 1 } })
    const subscription = subscriptionData(subscriptionState())
    await expect(listing(items(subscription, { ...subscription, id: 'sub_2', current_period_start: null })).listSubscriptions('cus_1')).rejects.toMatchObject({ code: 'unreadable_answer', objectId: 'sub_2', retryable: false })
    const order = orderData(orderState())
    expect((await listing(items({ ...order, id: 'ord_pending', paid: false, status: 'pending' }, order)).listOrders('cus_1')).items.map(item => item.id)).toEqual(['ord_1'])
    await expect(listing(items(order, { ...order, id: 'ord_2', billing_reason: 'a_reason_of_next_year' })).listOrders('cus_1')).rejects.toMatchObject({ code: 'unreadable_answer', objectId: 'ord_2' })
    // An answer with no list in it is not an empty list.
    await expect(listing({ pagination: { max_page: 1 } }).listOrders('cus_1')).rejects.toBeInstanceOf(ProviderAnswerError)
    await expect(listing(null).listSubscriptions('cus_1')).rejects.toBeInstanceOf(ProviderAnswerError)
  })

  it('writes a discount under its catalog key, and rotates an endpoint\'s secret', async () => {
    await adapter.discounts!.upsert({ key: 'launch', code: 'LAUNCH', percentOff: 20, months: 3, productIds: ['prod_a'] })
    expect(last().json).toEqual({ name: 'launch', code: 'LAUNCH', products: ['prod_a'], metadata: { key: 'launch', managedBy: 'nuxt-backend' }, type: 'percentage', basis_points: 2000, duration: 'repeating', duration_in_months: 3 })
    await adapter.discounts!.upsert({ key: 'welcome', amountOff: { eur: 500, usd: 600 }, productIds: [] })
    expect(last().json).toMatchObject({ type: 'fixed', amounts: { eur: 500, usd: 600 }, duration: 'once' })
    expect(await adapter.rotateSecret!('endpoint_1')).toEqual({ secret: 'made-up-again' })
    expect(`${last().method} ${last().url.pathname}`).toBe('PATCH /v1/webhooks/endpoints/endpoint_1/secret')
  })

  it('sends the limit per customer with the discount, and retires one by its end, its tag and no code', async () => {
    const made = await adapter.discounts.upsert({ key: 'launch', code: 'LAUNCH', percentOff: 20, productIds: ['prod_a'], perCustomer: 1, metadata: { team: 'growth' } })
    expect(last().json).toMatchObject({ max_redemptions_per_customer: 1 })
    expect(made.perCustomer).toBe(1)
    await adapter.discounts.retire!(made)
    expect(last().json).toEqual({ ends_at: expect.any(String), code: null, metadata: { team: 'growth', key: 'launch', managedBy: 'nuxt-backend', retired: true } })
    // One that has ended keeps the end it had.
    await adapter.discounts.retire!({ ...made, endsAt: 1 })
    expect(last().json).not.toHaveProperty('ends_at')
  })

  it('reads what only Polar has: the organization, the checkout fields and the checkout links that still sell', async () => {
    world.objects['checkout-links'] = [{ id: 'link_1', label: 'Launch', products: [{ id: 'prod_a' }, { id: 'prod_old', is_archived: true }] }, { id: 'link_2', label: null, products: [] }]
    expect(await adapter.organization.read()).toEqual({ slug: 'acme', multipleSubscriptions: false, proration: 'invoice', featureGracePeriod: 3, portal: { updatePlan: true, pause: false } })
    expect(await adapter.checkoutLinks.list()).toEqual([{ label: 'Launch', productIds: ['prod_a'] }, { label: null, productIds: [] }])
    const field = await adapter.checkoutFields.create({ key: 'size', type: 'select', slug: 'size', name: 'Size', options: [{ value: 's', label: 'Small' }] })
    expect(last().json).toEqual({ type: 'select', slug: 'size', name: 'Size', properties: { options: [{ value: 's', label: 'Small' }] }, metadata: { key: 'size', managedBy: 'nuxt-backend' } })
    expect(await adapter.checkoutFields.list()).toEqual([{ id: field.id, key: 'size', managed: true }])
  })

  it('makes a feature the generic kind where the organization refuses feature flags, and never on a failure that may pass', async () => {
    const asked: Json[] = []
    const refusing = (status: number) => createPolarProvider({ apiKey: token, environment: 'sandbox', fetch: (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Json
      asked.push(body)
      return body.type === 'feature_flag' ? refused(status) : new Response(JSON.stringify({ id: 'ben_1', ...body }))
    }) as typeof fetch })
    expect(await refusing(422).features.upsert({ key: 'priority', description: 'Priority support' })).toMatchObject({ id: 'ben_1', key: 'priority', kind: 'note' })
    expect(asked.map(body => body.type)).toEqual(['feature_flag', 'custom'])
    await expect(refusing(503).features.upsert({ key: 'priority', description: 'Priority support' })).rejects.toMatchObject({ statusCode: 503 })
    expect(asked).toHaveLength(3)
  })

  it('turns an endpoint back on as it ensures it, and an update changes only what it names', async () => {
    const patches: Json[] = []
    const endpoint = { id: 'endpoint_1', url: 'https://app.example/billing/events', events: ['order.paid'], enabled: false, secret: 'made-up' }
    const held = createPolarProvider({ apiKey: token, environment: 'sandbox', fetch: (async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)) as Json)
      return new Response(JSON.stringify(init?.method === 'PATCH' ? endpoint : { items: [endpoint], pagination: { max_page: 1 } }))
    }) as typeof fetch })
    await held.webhooks.ensure(endpoint.url, ['order.paid'])
    await held.webhooks.update(endpoint.id, { events: ['order.paid', 'order.refunded'] })
    await held.webhooks.update(endpoint.id, { enabled: true })
    expect(patches).toEqual([{ events: ['order.paid'], enabled: true }, { events: ['order.paid', 'order.refunded'] }, { enabled: true }])
  })

  it('reads no secret off an endpoint, and moves one whose payloads come in an older version to the adapter\'s own', async () => {
    const url = 'https://app.example/billing/events'
    const patches: Json[] = []
    const holding = (api_version: string) => createPolarProvider({ apiKey: token, environment: 'sandbox', fetch: (async (_url: unknown, init?: RequestInit) => {
      // Polar answers a read, and an update, without the secret.
      const endpoint = { id: 'endpoint_1', url, events: ['order.paid'], enabled: true, api_version }
      if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)) as Json)
      return new Response(JSON.stringify(init?.method === 'PATCH' ? endpoint : { items: [endpoint], pagination: { max_page: 1 } }))
    }) as typeof fetch }).webhooks
    expect(await holding('2026-04').find(url)).toEqual({ id: 'endpoint_1', enabled: true, events: ['order.paid'], secret: null, outdated: { from: '2026-04', to: POLAR_API_VERSION } })
    expect(await holding(POLAR_API_VERSION).find(url)).toEqual({ id: 'endpoint_1', enabled: true, events: ['order.paid'], secret: null })
    expect(await holding('2026-04').ensure(url, ['order.paid'])).toEqual({ id: 'endpoint_1', secret: null })
    // One set to a later version by hand stays there.
    expect(await holding('2027-04').find(url)).not.toHaveProperty('outdated')
    await holding('2027-04').ensure(url, ['order.paid'])
    expect(patches).toEqual([{ events: ['order.paid'], enabled: true, api_version: POLAR_API_VERSION }, { events: ['order.paid'], enabled: true }])
  })

  it('goes on under Polar\'s current version once Polar has removed its own, and never reads that 404 as a thing that is not there', async () => {
    const asked: Array<string | undefined> = []
    const served = createPolarProvider({ apiKey: token, environment: 'sandbox', fetch: (async (input: URL, init?: RequestInit) => {
      const version = (init?.headers as Record<string, string>)['polar-version']
      asked.push(version)
      // As the sandbox answers a version it does not serve (2026-12-31): no `error`, and no version named.
      if (version) return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 })
      const headers = { 'polar-version': '2027-10' }
      if (input.pathname.endsWith('/nobody')) return new Response(JSON.stringify({ error: 'ResourceNotFound' }), { status: 404, headers })
      if (init?.method === 'POST') return new Response(JSON.stringify({ id: 'endpoint_1', secret: 'made-up' }), { headers })
      return new Response(JSON.stringify({ id: 'cus_1', items: [] }), { headers })
    }) as typeof fetch })
    expect(await served.customers.known('nobody')).toBe(false)
    expect(await served.customers.known('cus_1')).toBe(true)
    expect(asked).toEqual([POLAR_API_VERSION, undefined, POLAR_API_VERSION, undefined])
    // Told once, it asks for the current version from then on, and makes an endpoint in it.
    expect(await served.customers.find({ id: 'entity_1', kind: 'user', email: 'delivered+wire@resend.dev' })).toEqual({ id: 'cus_1' })
    expect(asked.slice(4)).toEqual([undefined])
    expect(await served.webhooks.ensure('https://app.example/billing/events', ['order.paid'])).toEqual({ id: 'endpoint_1', secret: 'made-up' })
  })

  it('creates the endpoint in the raw format, and reports usage by the customer and the ledger entry\'s id', async () => {
    expect(await adapter.webhooks!.ensure('https://app.example/billing/events', POLAR_READ_EVENTS)).toEqual({ id: 'endpoint_1', secret: 'made-up' })
    expect(last().json).toEqual({ url: 'https://app.example/billing/events', format: 'raw', events: [...POLAR_READ_EVENTS], api_version: POLAR_API_VERSION })
    // A sum meter reads the units where `billing sync` made it sum them; a count meter counts the event.
    await adapter.usage!.ingest([{ id: 'spend_1', customerId: 'cus_1', meter: 'credits', property: 'amount', units: 3, at: Date.UTC(2026, 11, 1), metadata: { userId: 'ada', amount: 99 } }, { id: 'spend_2', customerId: 'cus_1', meter: 'renders', units: 1, at: Date.UTC(2026, 11, 1) }])
    expect(last().json).toEqual({ events: [{ name: 'credits', customer_id: 'cus_1', external_id: 'spend_1', timestamp: '2026-12-01T00:00:00.000Z', metadata: { userId: 'ada', amount: 3 } }, { name: 'renders', customer_id: 'cus_1', external_id: 'spend_2', timestamp: '2026-12-01T00:00:00.000Z', metadata: {} }] })
  })
})

describe('polar disputes, scheduled pauses and meter cycles', () => {
  const secret = signingSecret()
  const world: World = { subscription: subscriptionState(), order: orderState(), refund: refundState(), customerExists: false, pages: 1, invoiceReady: true, products: [], objects: {}, endpoints: [], rotatedSecret: 'made-up-again' }
  const sent: SentRequest[] = []
  const adapter = createPolarProvider({
    apiKey: fakeCredential('polar_oat_'),
    environment: 'sandbox',
    fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
      const request = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === 'string' ? init.body : undefined }
      sent.push(request)
      const answer = api(request, world)
      return answer instanceof Response ? answer : new Response(JSON.stringify(answer))
    }) as typeof fetch,
  })
  const AT = Date.UTC(2026, 11, 1, 12)
  let count = 0
  const verified = async (body: string) => {
    const signed = await sign(body, { secret, id: `msg_${++count}`, at: AT })
    const delivery = await adapter.verifyWebhook(signed.body, signed.headers, [secret], AT)
    if (!delivery) throw new Error('The delivery did not verify.')
    return delivery
  }
  const read = async (body: string) => (await verified(body)).events[0]!
  const P1 = subscriptionState().currentPeriodStart
  const DAY = 86_400_000
  const dispute = (status: string, modified: number, over: Partial<Refund> = {}) => disputeData(refundState({ id: 'dp_1', kind: 'dispute', reason: 'fraudulent', updatedAt: modified, ...over }), status)

  beforeEach(() => {
    sent.length = 0
    world.refund = refundState()
  })

  it('maps every dispute status of Polar\'s: open while it warns, needs a response or is reviewed; lost or prevented, the money left; won, it came back', async () => {
    const words = { early_warning: 'pending', needs_response: 'pending', under_review: 'pending', lost: 'succeeded', prevented: 'succeeded', won: 'failed' }
    for (const [status, word] of Object.entries(words)) {
      expect(await read(envelope('dispute.updated', dispute(status, P1 + DAY), AT)), status).toMatchObject({ type: 'order.disputed', refund: { id: 'dp_1', kind: 'dispute', status: word } })
    }
    // A status of next year is never guessed open: it is read again, by the dispute's id, as a refund is.
    expect(await read(envelope('dispute.updated', dispute('a_status_of_next_year', P1 + DAY), AT))).toEqual({ type: 'unreadable', objectId: 'dp_1', providerType: 'dispute.updated', refetch: { kind: 'refund', id: 'dp_1' } })
  })

  it('reads the refund Polar made to prevent a dispute as that dispute: one record, under the dispute\'s id and version', async () => {
    const prevention = refundData(refundState({ id: 'ref_9', status: 'succeeded', updatedAt: P1 + 2 * DAY }), dispute('prevented', P1 + 3 * DAY))
    expect(await read(envelope('refund.created', prevention, AT))).toMatchObject({ type: 'order.disputed', version: P1 + 3 * DAY, refund: { id: 'dp_1', kind: 'dispute', status: 'succeeded', amount: 1200, reason: 'fraudulent', updatedAt: P1 + 3 * DAY } })
  })

  it('counts a chargeback once from the day it opens, through its prevention refund, and never takes a later state back with a stale delivery', async () => {
    const rows = memoryPipeline({ provider: 'polar', read: adapter, now: () => AT })
    await rows.deliver(await verified(envelope('subscription.updated', subscriptionData(subscriptionState()), AT)))
    await rows.deliver(await verified(envelope('order.paid', orderData(orderState()), AT, base.order)))
    expect((await rows.deliver(await verified(envelope('dispute.created', dispute('early_warning', P1 + DAY), AT)))).outcomes).toEqual(['applied'])
    expect(rows.orders.get('ord_1')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
    // Polar refunds to prevent it: the refund names the dispute, and is the same reversal.
    const prevention = refundData(refundState({ id: 'ref_9', updatedAt: P1 + 2 * DAY }), dispute('prevented', P1 + 2 * DAY))
    expect((await rows.deliver(await verified(envelope('refund.created', prevention, AT)))).outcomes).toEqual(['applied'])
    expect((await rows.deliver(await verified(envelope('dispute.updated', dispute('prevented', P1 + 2 * DAY), AT)))).outcomes).toEqual(['unchanged'])
    // The early warning sent again, late: older than the state held.
    expect((await rows.deliver(await verified(envelope('dispute.updated', dispute('early_warning', P1 + DAY), AT)))).outcomes).toEqual(['stale'])
    expect([...rows.refunds.keys()]).toEqual(['dp_1'])
    expect(rows.orders.get('ord_1')).toMatchObject({ status: 'disputed', refundedAmount: 1200 })
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.disputed', 'order.dispute_lost'])
  })

  it('a dispute that is won gives back what it took', async () => {
    const rows = memoryPipeline({ provider: 'polar', read: adapter, now: () => AT })
    await rows.deliver(await verified(envelope('subscription.updated', subscriptionData(subscriptionState()), AT)))
    await rows.deliver(await verified(envelope('order.paid', orderData(orderState()), AT, base.order)))
    await rows.deliver(await verified(envelope('dispute.created', dispute('needs_response', P1 + DAY), AT)))
    await rows.deliver(await verified(envelope('dispute.updated', dispute('under_review', P1 + 2 * DAY), AT)))
    await rows.deliver(await verified(envelope('dispute.updated', dispute('won', P1 + 3 * DAY), AT)))
    expect(rows.orders.get('ord_1')).toMatchObject({ refundedAmount: 0 })
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid', 'order.disputed', 'order.dispute_won'])
  })

  it('reads a dispute back on its own route when Polar holds no refund by its id, and a prevention refund by the refund\'s id', async () => {
    world.refund = refundState({ id: 'dp_1', kind: 'dispute', status: 'pending', reason: 'fraudulent', updatedAt: P1 + DAY })
    expect(await adapter.getRefund('dp_1')).toMatchObject({ id: 'dp_1', kind: 'dispute', status: 'pending', amount: 1200, updatedAt: P1 + DAY })
    expect(sent.map(request => `${request.method} ${request.url.pathname}`)).toEqual(['GET /v1/refunds/', 'GET /v1/disputes/dp_1'])
    const listing = createPolarProvider({ apiKey: fakeCredential('polar_oat_'), environment: 'sandbox', fetch: (async () => new Response(JSON.stringify({ items: [refundData(refundState({ id: 'ref_9' }), dispute('prevented', P1 + 2 * DAY))], pagination: { max_page: 1 } }))) as typeof fetch })
    expect(await listing.getRefund('ref_9')).toMatchObject({ id: 'dp_1', kind: 'dispute', status: 'succeeded' })
  })

  it('keeps a pause scheduled for the period\'s end, with its resume date, while the subscription is still active', async () => {
    const resumesAt = Date.UTC(2027, 1, 1)
    const scheduled = { ...subscriptionData(subscriptionState()), pause_at_period_end: true, resumes_at: iso(resumesAt) }
    expect(await read(envelope('subscription.updated', scheduled, AT))).toMatchObject({ type: 'subscription.updated', subscription: { status: 'active', resumesAt } })
    // None scheduled, or over: no date.
    expect(await read(envelope('subscription.updated', { ...scheduled, pause_at_period_end: false }, AT))).toMatchObject({ subscription: { status: 'active', resumesAt: null } })
    expect(await read(envelope('subscription.revoked', { ...scheduled, status: 'canceled', ended_at: iso(P1 + DAY) }, AT))).toMatchObject({ subscription: { status: 'ended', resumesAt: null } })
  })

  it('reads a meter cycle\'s order as a charge inside the period: no renewal, history, and no plan credits granted again', async () => {
    const usage = { ...orderData(orderState({ id: 'ord_usage', amount: 300, taxAmount: 0, paidAt: P1 + 10 * DAY, updatedAt: P1 + 10 * DAY })), billing_reason: 'subscription_meter_cycle' }
    expect(await read(envelope('order.paid', usage, AT, base.order))).toMatchObject({ type: 'order.paid', history: true, order: { id: 'ord_usage', reason: 'subscription_update', amount: 300 } })
    const rows = memoryPipeline({ provider: 'polar', read: adapter, now: () => AT })
    await rows.deliver(await verified(envelope('subscription.updated', subscriptionData(subscriptionState()), AT)))
    await rows.deliver(await verified(envelope('order.paid', orderData(orderState()), AT, base.order)))
    expect((await rows.deliver(await verified(envelope('order.paid', usage, AT, base.order)))).outcomes).toEqual(['applied'])
    expect(rows.orders.get('ord_usage')).toMatchObject({ reason: 'subscription_update', amount: 300 })
    expect(rows.ledger.filter(move => move.kind === 'order.grant').map(move => move.kind === 'order.grant' && move.orderId)).toEqual(['ord_1'])
    expect(rows.effects()).toEqual(['subscription.created', 'order.paid'])
  })
})

describe('a Polar webhook secret\'s key', () => {
  it('is the base64 after the prefix, decoded, with 16 bytes of key at least', () => {
    expect(polarWebhookKey(signingSecret(24))).toHaveLength(24)
    expect(polarWebhookKey(signingSecret(16))).toHaveLength(16)
    expect(polarWebhookKey(signingSecret(15))).toBeNull()
    expect(polarWebhookKey(['wh', 'sec_'].join(''))).toBeNull()
    expect(polarWebhookKey('')).toBeNull()
  })

  // The legacy signing key is cut: a secret issued before 2026-09-08 signed with its own text, and verifies nothing until rotated.
  it('is never a secret\'s own text: a legacy secret signs nothing that verifies', async () => {
    const legacy = fakeCredential('polar_whs_')
    expect(polarWebhookKey(legacy)).toBeNull()
    const body = '{"type":"order.paid","data":{}}'
    const sentAt = Math.floor(Date.now() / 1000)
    const signature = await hmacSha256Base64(new TextEncoder().encode(legacy), `msg_1.${sentAt}.${body}`)
    const headers = new Headers({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(sentAt), 'webhook-signature': `v1,${signature}` })
    expect(await verifyPolarSignature(body, headers, [legacy], Date.now())).toBeNull()
  })
})
