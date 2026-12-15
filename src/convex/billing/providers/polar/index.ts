import { BILLING_CAPABILITIES } from '../capabilities.js'
import { everyPage, type Listing, listedItems } from '../listing.js'
import { ENTITY_METADATA_KEY, millis, num, pathSegment, providerClient, providerUrl, sameUrl, str, strs } from '../http.js'
import type { ProviderCall } from '../http.js'
import { type BillingProvider, type BillingProviderOptions, MANAGED_BY, type ProviderPage, type ProviderProduct } from '../provider.js'
import type { Order, Refund, ProviderSubscription } from '../records.js'
import { ProviderAnswerError, ProviderHttpError, ProviderUnsupportedError } from '../types.js'
import { polarDispute, polarEvent, polarOrder, polarOrderPaid, polarProduct, polarRefund, polarSubscription } from './read.js'
import { verifyPolarSignature } from './webhook.js'

export { POLAR_READ_EVENTS } from './read.js'

// Polar: a merchant of record. One adapter among four, over `fetch`: no
// `@polar-sh/sdk`, no `@convex-dev/polar` component.
//
// - API: https://docs.polar.sh/api-reference, under `/v1` on
//   `sandbox-api.polar.sh` and `api.polar.sh`. Lists are pages
//   (`page`, `limit`, `pagination.max_page`). Polar dates its API: a webhook
//   endpoint keeps the version it was made with and every delivery says
//   which (`api_version`: `2026-04` and `2026-10` on the sandbox). The
//   fields read here are in both.
// - Webhooks: Standard Webhooks, under either reading of the secret
//   (webhook.ts). A delivery is `{ type, timestamp, data }`, `data` the
//   object as the API returns it.
// - Ordering: every object carries `modified_at` (`null` until first
//   modified: `created_at` then). Events sent for one change carry the same
//   one, so they read as one state and its repeats.
// - The entity is the customer's `external_id`: set by the checkout
//   (`external_customer_id`) and carried by every subscription and order.
// - A handler has ten seconds; an endpoint is disabled after ten
//   deliveries fail in a row.
// - No idempotency key on any create: a write that got no answer is not
//   sent again (`retryable` says a request may pass later, never that it is
//   safe to repeat), and the delivery says what happened.

const BASE_URLS = { sandbox: 'https://sandbox-api.polar.sh/v1/', production: 'https://api.polar.sh/v1/' } as const

/** Ten seconds: what Polar gives a webhook handler, and so the most one request made for a delivery may take. */
const TIMEOUT_MS = 10_000

type Raw = Record<string, unknown>
type Page = { items?: unknown, pagination?: { max_page?: number } } | undefined

/** The record a reader made of an answer, or the failure of an answer it could not read. */
function readAs<T>(operation: string, read: T | null): T {
  if (read === null) throw new ProviderAnswerError('polar', operation)
  return read
}

/** Whether a failure is the provider saying the thing is not there. */
const notFound = (error: unknown): boolean => error instanceof ProviderHttpError && error.statusCode === 404

/** One page of a Polar list; the cursor is the page number. */
async function pageOf<T>(call: ProviderCall, listing: Listing<T, Record<string, string>>, cursor?: string): Promise<ProviderPage<T>> {
  const page = Number(cursor ?? 1)
  const answer = await call<Page>(listing.operation, { method: 'GET', path: listing.path, query: { ...listing.query, limit: 100, page } })
  if (!Array.isArray(answer?.items)) throw new ProviderAnswerError('polar', listing.operation)
  const items = listedItems('polar', listing, answer.items, item => (item as Raw | null)?.id)
  return { items, next: page < (answer.pagination?.max_page ?? 1) ? String(page + 1) : null }
}

/** Every page of a Polar list. */
const everyPolarPage = <T>(call: ProviderCall, listing: Listing<T, Record<string, string>>): Promise<T[]> => everyPage('polar', listing.operation, cursor => pageOf(call, listing, cursor))

/** A record read from a listed object, with the id the list holds it under: a refund that carries a dispute reads under the dispute's. */
const withId = <T>(item: unknown, read: T | null): { listedId: string | null, read: T } | null => read === null ? null : { listedId: str((item as Raw | null)?.id), read }

/** Polar's own refund reasons; anything else is sent as `other`, with the text as the comment. */
const REFUND_REASONS = new Set(['duplicate', 'fraudulent', 'customer_request', 'service_disruption', 'satisfaction_guarantee', 'dispute_prevention', 'other'])

/** A product as the catalog writes it: one fixed price per currency, the catalog key in the metadata. */
function productBody(product: Omit<ProviderProduct, 'id' | 'archived'>): Raw {
  return {
    name: product.name,
    prices: product.prices.map(price => ({ amount_type: 'fixed', price_amount: price.amount, price_currency: price.currency })),
    metadata: { ...(product.key ? { key: product.key } : {}), managedBy: MANAGED_BY },
    trial_interval: product.trialDays ? 'day' : null,
    trial_interval_count: product.trialDays ?? null,
  }
}

/** The Polar adapter. */
export function createPolarProvider({ apiKey, environment, fetch: fetchImpl, timeoutMs = TIMEOUT_MS }: BillingProviderOptions): BillingProvider {
  const call = providerClient('polar', BASE_URLS[environment], { authorization: `Bearer ${apiKey}` }, fetchImpl, { timeoutMs })
  const id = pathSegment
  const patchSubscription = async (operation: string, subscriptionId: string, body: Raw): Promise<ProviderSubscription> =>
    readAs(operation, polarSubscription(await call(operation, { method: 'PATCH', path: `subscriptions/${id(subscriptionId)}`, body })))
  const getOrder = async (orderId: string): Promise<Raw> => await call<Raw>('order read', { method: 'GET', path: `orders/${id(orderId)}` }) ?? {}
  const endpointAt = async (url: string): Promise<Raw | undefined> => {
    const endpoints = await everyPolarPage(call, { operation: 'webhook endpoint list', path: 'webhooks/endpoints', read: item => item as Raw | null })
    return endpoints.find(endpoint => sameUrl(endpoint.url, url))
  }

  const customers: BillingProvider['customers'] = {
    find: async (entity) => {
      try {
        const found = await call<Raw>('customer read', { method: 'GET', path: `customers/external/${id(entity.id)}` })
        return { id: readAs('customer read', str(found?.id)) }
      }
      catch (error) {
        if (notFound(error)) return null
        throw error
      }
    },
    // No idempotency key: Polar refuses a second customer with the same external id, and the first one is the answer.
    create: async (entity) => {
      try {
        const created = await call<Raw>('customer creation', { method: 'POST', path: 'customers/', body: { external_id: entity.id, email: entity.email, metadata: { [ENTITY_METADATA_KEY]: entity.id, kind: entity.kind } } })
        return { id: readAs('customer creation', str(created?.id)) }
      }
      catch (error) {
        const existing = error instanceof ProviderHttpError && !error.retryable ? await customers.find(entity) : null
        if (existing) return existing
        throw error
      }
    },
    delete: async (customerId) => {
      try {
        await call('customer erasure', { method: 'DELETE', path: `customers/${id(customerId)}`, query: { anonymize: true } })
      }
      catch (error) {
        // Already gone is what was asked for.
        if (!notFound(error)) throw error
      }
    },
    known: async (customerId) => {
      try {
        await call('customer read', { method: 'GET', path: `customers/${id(customerId)}` })
        return true
      }
      catch (error) {
        if (notFound(error)) return false
        throw error
      }
    },
    deleteByEntity: async (entityId) => {
      try {
        await call('customer erasure', { method: 'DELETE', path: `customers/external/${id(entityId)}`, query: { anonymize: true } })
      }
      catch (error) {
        // No customer under the entity's id: none was ever made, or it is gone already.
        if (!notFound(error)) throw error
      }
    },
  }

  return {
    name: 'polar',
    environment,
    capabilities: BILLING_CAPABILITIES.polar,
    createCheckout: async (input) => {
      const created = await call<Raw>('checkout', {
        method: 'POST',
        path: 'checkouts/',
        body: {
          products: [input.productId],
          // The customer when the app knows one; else the entity's id, which Polar makes the new customer's external id.
          ...(input.customerId ? { customer_id: input.customerId } : { external_customer_id: input.entity.id, customer_email: input.entity.email, customer_name: input.name }),
          success_url: input.successUrl,
          discount_id: input.discountId,
          // A code applied up front needs codes allowed on the session it is applied to.
          allow_discount_codes: input.discountCode ? true : input.allowDiscountCodes ?? true,
          ...(input.trialDays ? { allow_trial: true, trial_interval: 'day', trial_interval_count: input.trialDays } : { allow_trial: false }),
          currency: input.currency,
          locale: input.locale,
          customer_ip_address: input.customerIpAddress,
          metadata: { ...input.metadata, [ENTITY_METADATA_KEY]: input.entity.id },
        },
      })
      const checkout = { id: readAs('checkout', str(created?.id)), url: providerUrl('polar', 'checkout', created?.url), expiresAt: millis(created?.expires_at) }
      const secret = str(created?.client_secret)
      // A code is applied as the buyer would type it: Polar checks it, and a refusal fails the call.
      if (input.discountCode && secret) await call('checkout discount', { method: 'PATCH', path: `checkouts/client/${id(secret)}`, body: { discount_code: input.discountCode } })
      return checkout
    },
    getCheckout: async (checkoutId) => {
      const checkout = await call<Raw>('checkout read', { method: 'GET', path: `checkouts/${id(checkoutId)}` })
      const status = str(checkout?.status)
      if (status !== 'succeeded') return { status: status === 'expired' || status === 'failed' ? 'expired' : 'open', orderId: null, subscriptionId: null }
      // A checkout does not name its order: the order names its checkout.
      const orders = await call<Page>('checkout order', { method: 'GET', path: 'orders/', query: { checkout_id: checkoutId, limit: 1 } })
      const order = (Array.isArray(orders?.items) ? orders.items[0] : undefined) as Raw | undefined
      return { status: 'completed', orderId: str(order?.id), subscriptionId: str(order?.subscription_id) ?? str(checkout?.subscription_id) }
    },
    createPortal: async (customerId, options) => {
      const session = await call<Raw>('portal session', { method: 'POST', path: 'customer-sessions/', body: { customer_id: customerId, return_url: options?.returnUrl } })
      return { url: providerUrl('polar', 'portal session', session?.customer_portal_url) }
    },
    verifyRedirect: async () => {
      throw new ProviderUnsupportedError('polar', 'verify a checkout redirect', 'Polar signs nothing on the success URL: read the checkout back by its id.')
    },
    customers,
    getSubscription: async subscriptionId => readAs('subscription read', polarSubscription(await call('subscription read', { method: 'GET', path: `subscriptions/${id(subscriptionId)}` }))),
    listSubscriptions: (customerId, cursor) => pageOf(call, { operation: 'subscription list', path: 'subscriptions/', query: { customer_id: customerId }, read: polarSubscription }, cursor),
    getOrder: async orderId => readAs('order read', polarOrder(await getOrder(orderId))),
    // Paid ones only: a pending or void order of the list is nothing the package keeps.
    listOrders: (customerId, cursor) => pageOf<Order>(call, { operation: 'order list', path: 'orders/', query: { customer_id: customerId }, read: polarOrder, keep: polarOrderPaid }, cursor),
    changePlan: ({ subscriptionId, productId, proration }) => patchSubscription('plan change', subscriptionId, { product_id: productId, proration_behavior: proration === 'immediately' ? 'invoice' : 'next_period' }),
    cancelPlanChange: subscriptionId => patchSubscription('plan change cancellation', subscriptionId, { pending_update: null }),
    cancelSubscription: (subscriptionId, options) => patchSubscription('cancellation', subscriptionId, {
      ...(options?.immediately ? { revoke: true } : { cancel_at_period_end: true }),
      customer_cancellation_reason: options?.reason,
      customer_cancellation_comment: options?.comment,
    }),
    uncancelSubscription: subscriptionId => patchSubscription('uncancellation', subscriptionId, { cancel_at_period_end: false }),
    // At the period's end, until the date: Polar keeps the subscription `active` until the period is over.
    pauseSubscription: async (subscriptionId, options) => {
      if (options?.until === undefined) throw new ProviderUnsupportedError('polar', 'pause a subscription with no date', 'pass `until`: a pause on Polar ends on a date.')
      return patchSubscription('pause', subscriptionId, { pause_at_period_end: true, resumes_at: new Date(options.until).toISOString() })
    },
    resumeSubscription: subscriptionId => patchSubscription('resume', subscriptionId, { resume: true }),
    redeliver: async (deliveryId) => {
      await call('webhook redelivery', { method: 'POST', path: `webhooks/events/${id(deliveryId)}/redeliver` })
    },
    applyDiscount: (subscriptionId, discountId) => patchSubscription('discount change', subscriptionId, { discount_id: discountId }),
    refundOrder: async ({ orderId, amount, reason }) => {
      // Polar refunds an amount before tax and adds the tax itself; the package's amounts include it.
      const order = await getOrder(orderId)
      const refundable = num(order.refundable_amount) ?? 0
      const total = num(order.total_amount) ?? 0
      const net = num(order.net_amount) ?? total
      const part = amount === undefined || total <= 0 ? refundable : Math.min(refundable, Math.round(amount * net / total))
      const known = reason !== undefined && REFUND_REASONS.has(reason)
      const refund = await call('refund', { method: 'POST', path: 'refunds/', body: { order_id: orderId, amount: part, reason: known ? reason : reason ? 'other' : 'customer_request', comment: known ? undefined : reason, revoke_benefits: false } })
      return readAs<Refund>('refund', polarRefund(refund))
    },
    // One id, two objects: a refund, which Polar reads through the list by
    // its id, and when it holds no such refund, a dispute (`disputes:read`).
    // A refund made to prevent a dispute reads as that dispute.
    getRefund: async (refundId) => {
      const { items } = await pageOf(call, { operation: 'refund read', path: 'refunds/', query: { id: refundId }, read: item => withId(item, polarRefund(item)) })
      const refund = items.find(item => item.listedId === refundId)?.read
      if (refund) return refund
      return readAs('dispute read', polarDispute(await call('dispute read', { method: 'GET', path: `disputes/${id(refundId)}` })))
    },
    getInvoice: async (orderId) => {
      const order = await getOrder(orderId)
      if (order.is_invoice_generated !== true) {
        // Polar makes the invoice when first asked, and it is there on a later call.
        await call('invoice generation', { method: 'POST', path: `orders/${id(orderId)}/invoice` })
        return { state: 'pending' }
      }
      const invoice = await call<Raw>('invoice read', { method: 'GET', path: `orders/${id(orderId)}/invoice` })
      return { state: 'ready', url: providerUrl('polar', 'invoice read', invoice?.url), kind: 'link' }
    },
    catalog: {
      list: () => everyPolarPage(call, { operation: 'product list', path: 'products/', read: polarProduct }),
      upsert: async ({ id: productId, ...product }) => {
        const answer = productId
          ? await call('product update', { method: 'PATCH', path: `products/${id(productId)}`, body: productBody(product) })
          : await call('product creation', { method: 'POST', path: 'products/', body: { ...productBody(product), recurring_interval: product.interval } })
        return readAs('product write', polarProduct(answer))
      },
      archive: async (productId) => {
        await call('product archive', { method: 'PATCH', path: `products/${id(productId)}`, body: { is_archived: true } })
      },
    },
    webhooks: {
      find: async (url) => {
        const endpoint = await endpointAt(url)
        // Polar reveals an endpoint's secret on every read.
        return endpoint ? { id: readAs('webhook endpoint list', str(endpoint.id)), enabled: endpoint.enabled !== false, events: strs(endpoint.events), secret: str(endpoint.secret) } : null
      },
      ensure: async (url, events) => {
        const existing = await endpointAt(url)
        const endpoint = existing
          ? await call<Raw>('webhook endpoint update', { method: 'PATCH', path: `webhooks/endpoints/${id(String(existing.id))}`, body: { events, enabled: true } })
          : await call<Raw>('webhook endpoint creation', { method: 'POST', path: 'webhooks/endpoints', body: { url, format: 'raw', events } })
        return { id: readAs('webhook endpoint write', str(endpoint?.id)), secret: str(endpoint?.secret) }
      },
    },
    discounts: {
      list: () => everyPolarPage(call, {
        operation: 'discount list',
        path: 'discounts/',
        read: (item) => {
          const discount = item as Raw | null
          const discountId = str(discount?.id)
          return discountId ? { id: discountId, code: str(discount?.code), key: str((discount?.metadata as Raw | undefined)?.key) } : null
        },
      }),
      upsert: async ({ id: discountId, key, code, percent, amount, currency, months, productIds }) => {
        const body = {
          name: key,
          code,
          products: productIds,
          metadata: { key, managedBy: MANAGED_BY },
          ...(percent !== undefined ? { type: 'percentage', basis_points: Math.round(percent * 100) } : { type: 'fixed', amount, currency }),
          ...(months ? { duration: 'repeating', duration_in_months: months } : { duration: 'once' }),
        }
        const answer = discountId
          ? await call<Raw>('discount update', { method: 'PATCH', path: `discounts/${id(discountId)}`, body: { name: body.name, code, products: productIds, metadata: body.metadata } })
          : await call<Raw>('discount creation', { method: 'POST', path: 'discounts/', body })
        return { id: readAs('discount write', str(answer?.id)) }
      },
      archive: async (discountId) => {
        await call('discount removal', { method: 'DELETE', path: `discounts/${id(discountId)}` })
      },
    },
    usage: {
      // One way, ledger to meter. `external_id` is the ledger entry's id: Polar drops an event it already holds.
      ingest: async (records) => {
        if (records.length === 0) return
        await call('usage report', {
          method: 'POST',
          path: 'events/ingest',
          body: { events: records.map(record => ({ name: record.meter, customer_id: record.customerId, external_id: record.id, timestamp: new Date(record.at).toISOString(), metadata: record.property ? { [record.property]: record.units } : {} })) },
        })
      },
    },
    rotateSecret: async (endpointId) => {
      const endpoint = await call<Raw>('webhook secret rotation', { method: 'PATCH', path: `webhooks/endpoints/${id(endpointId)}/secret` })
      return { secret: readAs('webhook secret rotation', str(endpoint?.secret)) }
    },
    verifyWebhook: async (body, headers, secrets, now = Date.now()) => {
      const verified = await verifyPolarSignature(body, headers, secrets, now)
      if (!verified) return null
      let payload: unknown
      try {
        payload = JSON.parse(body)
      }
      catch {
        // Signed, and not JSON: nothing Polar sends.
        return null
      }
      return { provider: 'polar', ...verified, ordering: 'timestamp', events: [polarEvent(payload)] }
    },
  }
}
