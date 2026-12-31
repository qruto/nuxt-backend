import { backendError } from '../../../core/errors.js'
import { BILLING_CAPABILITIES } from '../capabilities.js'
import { everyPage, type Listing, listedItems } from '../listing.js'
import { ENTITY_METADATA_KEY, idOf, millis, num, pathSegment, providerClient, providerUrl, sameAddress, sameUrl, str, strs, stripeForm } from '../http.js'
import type { ProviderCall } from '../http.js'
import type { BillingProvider, BillingProviderOptions, CheckoutInput, ProviderPage } from '../provider.js'
import type { Invoice, ProviderOrder, Refund, ProviderSubscription } from '../records.js'
import { ProviderAnswerError, BillingHttpError, BillingUnsupportedError, orMissing } from '../types.js'
import { stripeDiscounts } from './discounts.js'
import { heldPriceChange, stripeCancellationDetails, stripeChangePhases, stripeCheckoutForm, stripePriceForm, stripeTrialEnd } from './forms.js'
import { stripeEvent } from './events.js'
import { stripeDisputeOf, stripeInvoiceOfSubscription, stripeInvoicePayment, stripeListed, stripeObject, stripeOrderOfInvoice, stripeOrderOfSession, stripeProductOf, stripeRefundOf, stripeSubscriptionOf } from './read.js'
import { stripeSignedAt } from './webhook.js'

export { STRIPE_WEBHOOK_EVENTS } from './events.js'

// Stripe Managed Payments: Stripe as the merchant of record. One adapter
// among four, over `fetch`: no `stripe` SDK.
//
// - API: https://docs.stripe.com/api, one host for test and live (the key
//   says which), forms in, JSON out, lists by cursor (`starting_after`,
//   `has_more`). Every request pins `Stripe-Version`; Managed Payments
//   needs `2025-03-31.basil` or later.
// - Webhooks: `Stripe-Signature` (webhook.ts). A delivery is one Event,
//   `{ id, type, data: { object } }`, rendered at the endpoint's API
//   version, which `webhooks.ensure` pins to the adapter's own.
// - Ordering: none. Stripe does not deliver in order and says never to
//   order by `created`; no object carries a time of its last change. Every
//   event names the object to read (events.ts), and the read is the state.
// - The entity is the `entity_id` metadata key the checkout writes on the
//   session, the subscription and the PaymentIntent.
// - An order is a subscription's paid invoice (`in_…`), or a one-time
//   Checkout Session's PaymentIntent (`pi_…`), which a refund names.
// - `Idempotency-Key` on a POST that has one to send: Stripe answers a
//   retry within 24 hours with the first answer.
//   https://docs.stripe.com/api/idempotent_requests (read 2026-12-10)

const BASE_URL = 'https://api.stripe.com/v1/'

/** The API version every request is made at, and the endpoint's events are rendered at. */
const API_VERSION = '2026-04-22.dahlia'

/** Ten seconds, the package's own number for one request made for a delivery. */
const TIMEOUT_MS = 10_000

/**
 * What a subscription is read with, to be whole: its schedule, for the
 * change it holds, and its price's `currency_options`, which Stripe
 * returns only when asked, for the amount billed in another currency.
 */
const WHOLE = ['schedule', 'items.data.price.currency_options']

type Raw = Record<string, unknown>
type Query = Record<string, string | number | boolean | undefined>

/** A nested object as a query's keys: how a GET and a DELETE carry what a POST carries in its form. */
const queryOf = (value: Raw): Query => Object.fromEntries(stripeForm(value))

/** The record a reader made of an answer, or the failure of an answer it could not read. */
function readAs<T>(operation: string, read: T | null): T {
  if (read === null) throw new ProviderAnswerError('stripe', operation)
  return read
}

/** One page of a Stripe list; the cursor is the last object's id. */
async function pageOf<T>(call: ProviderCall, listing: Listing<T, Raw>, cursor?: string): Promise<ProviderPage<T>> {
  const answer = await call<Raw | undefined>(listing.operation, { method: 'GET', path: listing.path, query: queryOf({ ...listing.query, limit: 100, starting_after: cursor }) })
  if (!Array.isArray(answer?.data)) throw new ProviderAnswerError('stripe', listing.operation)
  const items = listedItems('stripe', listing, answer.data, item => stripeObject(item)?.id)
  const last = str(stripeObject(answer.data.at(-1))?.id)
  return { items, next: answer.has_more === true && last ? last : null }
}

/** Every page of a Stripe list. */
const everyStripePage = <T>(call: ProviderCall, listing: Listing<T, Raw>): Promise<T[]> => everyPage('stripe', listing.operation, cursor => pageOf(call, listing, cursor))

/** An entity's id as a value of Stripe's search language: quoted, its own quotes and backslashes escaped. */
const searchValue = (value: string): string => `'${value.replace(/[\\']/g, '\\$&')}'`

/** The Stripe Managed Payments adapter. */
export function createStripeProvider({ apiKey, environment, fetch: fetchImpl, timeoutMs = TIMEOUT_MS, onRefusal }: BillingProviderOptions): BillingProvider {
  const call = providerClient('stripe', BASE_URL, { 'authorization': `Bearer ${apiKey}`, 'stripe-version': API_VERSION }, fetchImpl, { timeoutMs, onRefusal })
  const id = pathSegment
  const get = (operation: string, path: string, query?: Raw) => call<Raw | undefined>(operation, { method: 'GET', path, query: query && queryOf(query) })
  const post = (operation: string, path: string, body: Raw, idempotencyKey?: string) =>
    call<Raw | undefined>(operation, { method: 'POST', path, body: stripeForm(body), ...(idempotencyKey ? { headers: { 'idempotency-key': idempotencyKey } } : {}) })
  const endpointAt = async (url: string): Promise<Raw | undefined> => {
    const endpoints = await everyStripePage(call, { operation: 'webhook endpoint list', path: 'webhook_endpoints', read: stripeObject })
    return endpoints.find(endpoint => sameUrl(endpoint.url, url))
  }

  const { discounts, refuseUsedUp } = stripeDiscounts({
    post,
    remove: (operation, path) => call(operation, { method: 'DELETE', path }),
    all: listing => everyStripePage(call, listing),
  })

  /**
   * The account's own tax code, for a product without one: Managed
   * Payments refuses to sell a product that names none, and never falls
   * back to this setting itself (seen in a sandbox, 2026-12-28).
   */
  const accountTaxCode = async (): Promise<string> => {
    const code = idOf(stripeObject((await get('tax settings read', 'tax/settings'))?.defaults)?.tax_code)
    if (!code) throw new Error('[nuxt-backend] billing sync: your Stripe account has no default tax code, and Managed Payments sells no product without one. Choose it at https://dashboard.stripe.com/settings/tax, then sync again.')
    return code
  }

  /**
   * The Stripe product a catalog product's price goes on, by its key: the
   * held price's (renamed, active again), else one a run made whose price
   * then failed (it sells nothing and lists no price, so the search finds
   * it), else a new one. A tax code it has stays.
   */
  const catalogProduct = async (product: { key: string | null, name: string }, heldProduct: Raw | null): Promise<string> => {
    const held = heldProduct ?? (product.key === null ? undefined : stripeListed(await get('product search', 'products/search', { query: `metadata['key']:${searchValue(product.key)} AND active:'true'`, limit: 1 }))[0])
    const productId = str(held?.id)
    const tag = { name: product.name, metadata: { key: product.key }, tax_code: idOf(held?.tax_code) ? undefined : await accountTaxCode() }
    if (!productId) return readAs('product creation', str((await post('product creation', 'products', tag))?.id))
    await post('product update', `products/${id(productId)}`, { ...tag, active: true })
    return productId
  }

  const readSubscription = (subscriptionId: string) => get('subscription read', `subscriptions/${id(subscriptionId)}`, { expand: WHOLE })
  const subscriptionOf = (operation: string, answer: unknown): ProviderSubscription => readAs(operation, stripeSubscriptionOf(answer))
  const getSubscription = async (subscriptionId: string): Promise<ProviderSubscription> => subscriptionOf('subscription read', await readSubscription(subscriptionId))
  /** A subscription's own update, answered whole. */
  const updateSubscription = (operation: string, subscriptionId: string, body: Raw) => post(operation, `subscriptions/${id(subscriptionId)}`, { ...body, expand: WHOLE })

  /**
   * Release the schedule a subscription runs on, if it has one: the
   * subscription stays as it is now, and the change the schedule held for
   * later goes. Whether there was one.
   */
  const release = async (schedule: unknown): Promise<boolean> => {
    const scheduleId = idOf(schedule)
    if (scheduleId) await post('subscription schedule release', `subscription_schedules/${id(scheduleId)}/release`, {})
    return scheduleId !== null
  }

  /**
   * Hold a plan change for the end of the current period, as Stripe
   * recommends for a downgrade: the subscription's schedule (made from it
   * when it has none) keeps the price until the period ends, then moves to
   * the new one and lets go of the subscription.
   */
  const scheduleChange = async (subscription: Raw | undefined, productId: string): Promise<void> => {
    const price = await get('price read', `prices/${id(productId)}`)
    const schedule = stripeObject(subscription?.schedule) ?? await post('subscription schedule', 'subscription_schedules', { from_subscription: subscription?.id })
    const scheduleId = readAs('subscription schedule', str(schedule?.id))
    const phases = readAs('plan change', stripeChangePhases(subscription ?? {}, schedule ?? {}, price ?? {}))
    await post('plan change', `subscription_schedules/${id(scheduleId)}`, { end_behavior: 'release', proration_behavior: 'none', phases })
  }

  /**
   * A promotion code or a coupon for the checkout: Checkout takes ids, so a
   * code a buyer typed is looked up first. Refused where the customer
   * redeemed it as often as the catalog lets one.
   */
  const discountOf = async (input: CheckoutInput): Promise<Raw | undefined> => {
    if (input.discountId?.startsWith('promo_')) {
      const held = await get('promotion code read', `promotion_codes/${id(input.discountId)}`, { expand: ['promotion.coupon'] })
      await refuseUsedUp(stripeObject(stripeObject(held?.promotion)?.coupon) ?? undefined, input.customerId)
      return { promotion_code: input.discountId }
    }
    if (input.discountId) {
      await refuseUsedUp(await get('coupon read', `coupons/${id(input.discountId)}`), input.customerId)
      return { coupon: input.discountId }
    }
    if (!input.discountCode) return undefined
    const found = stripeListed(await get('promotion code lookup', 'promotion_codes', { code: input.discountCode, active: true, limit: 1, expand: ['data.promotion.coupon'] }))[0]
    const promotion = str(found?.id)
    // A code Stripe does not hold is a refusal of the checkout, and no retry changes it.
    if (!promotion) throw new BillingHttpError('stripe', 'promotion code lookup', 404, 'promotion_code_not_found')
    await refuseUsedUp(stripeObject(stripeObject(found?.promotion)?.coupon) ?? undefined, input.customerId)
    return { promotion_code: promotion }
  }

  /** The invoice a PaymentIntent paid, `null` for none. Managed Payments invoices a one-time payment too. */
  const invoiceOfPayment = async (paymentIntent: string): Promise<Raw | null> => {
    const payments = await get('invoice payment read', 'invoice_payments', { payment: { type: 'payment_intent', payment_intent: paymentIntent }, limit: 1, expand: ['data.invoice'] })
    return stripeObject(stripeListed(payments)[0]?.invoice)
  }

  /**
   * The order a refund or a dispute takes back. Both name a PaymentIntent
   * (a dispute may name its charge alone, which is read for it), which is
   * a one-time order's own id; a subscription's order is the invoice that
   * PaymentIntent paid.
   */
  const orderOfReversal = async (reversal: Raw | undefined): Promise<string | null> => {
    const charge = idOf(reversal?.charge)
    const paymentIntent = idOf(reversal?.payment_intent) ?? (charge ? idOf((await get('charge read', `charges/${id(charge)}`))?.payment_intent) : null)
    const invoice = paymentIntent ? await invoiceOfPayment(paymentIntent) : null
    return stripeInvoiceOfSubscription(invoice) ? idOf(invoice) : paymentIntent
  }

  /** The PaymentIntent that paid an order: itself, or the one that paid its invoice. `null` when nothing was charged. */
  const paymentOfOrder = async (orderId: string): Promise<string | null> => {
    if (orderId.startsWith('pi_')) return orderId
    if (orderId.startsWith('cs_')) return null
    const payments = await get('invoice payment read', 'invoice_payments', { invoice: orderId, status: 'paid', limit: 1 })
    return idOf(stripeObject(stripeListed(payments)[0]?.payment)?.payment_intent)
  }

  /**
   * Stripe declines a refund of a charge whose refund failed before with a
   * bare `invalid_request_error`: no code, only a message. The payment's
   * refunds say so in its place: one that failed makes the refusal
   * `refund_failed_before`, the package's own code. Any other refusal, or
   * a list that cannot be read, stays as Stripe answered.
   */
  const refundRefusal = async (error: unknown, paymentIntent: string): Promise<unknown> => {
    if (!(error instanceof BillingHttpError) || error.statusCode !== 400 || error.code !== 'invalid_request_error') return error
    const refunds = await get('refund list', 'refunds', { payment_intent: paymentIntent, limit: 100 }).catch(() => null)
    return stripeListed(refunds).some(refund => refund.status === 'failed') ? new BillingHttpError('stripe', 'refund', 400, 'refund_failed_before') : error
  }

  const getOrder = async (orderId: string): Promise<ProviderOrder> => {
    if (orderId.startsWith('pi_')) {
      // A one-time order is read from its session, which holds the entity, the product and the checkout; its charge says when it was paid.
      const session = stripeListed(await get('order read', 'checkout/sessions', { payment_intent: orderId, limit: 1, expand: ['data.line_items', 'data.payment_intent.latest_charge'] }))[0]
      if (!session) throw new BillingHttpError('stripe', 'order read', 404)
      return readAs('order read', stripeOrderOfSession(session))
    }
    if (orderId.startsWith('cs_')) return readAs('order read', stripeOrderOfSession(await get('order read', `checkout/sessions/${id(orderId)}`, { expand: ['line_items'] })))
    const order = readAs('order read', stripeOrderOfInvoice(await get('order read', `invoices/${id(orderId)}`, { expand: ['payments'] })))
    if (order.reason !== 'subscription_create' || !order.subscriptionId) return order
    // A subscription's first invoice does not name the checkout that made it: its session does.
    const session = stripeListed(await get('checkout read', 'checkout/sessions', { subscription: order.subscriptionId, limit: 1 }))[0]
    return { ...order, checkoutId: str(session?.id) }
  }

  return {
    name: 'stripe',
    environment,
    capabilities: BILLING_CAPABILITIES.stripe,
    createCheckout: async (input) => {
      const session = await post('checkout', 'checkout/sessions', stripeCheckoutForm(input, await discountOf(input)), input.idempotencyKey)
      return { id: readAs('checkout', str(session?.id)), url: providerUrl('stripe', 'checkout', session?.url), expiresAt: millis(session?.expires_at, 'seconds') }
    },
    getCheckout: async (checkoutId) => {
      const session = await get('checkout read', `checkout/sessions/${id(checkoutId)}`)
      const subscriptionId = idOf(session?.subscription)
      const amount = num(session?.amount_total)
      if (session?.status === 'expired') return { status: 'expired', orderId: null, subscriptionId: null, amount }
      if (session?.status !== 'complete') return { status: 'open', orderId: null, subscriptionId, amount }
      // One a delayed method still has to settle too: its order reads as unpaid until then.
      return { status: 'completed', orderId: session.mode === 'subscription' ? idOf(session.invoice) : idOf(session.payment_intent) ?? str(session.id), subscriptionId, amount }
    },
    createPortal: async (customerId, options) => {
      const session = await post('portal session', 'billing_portal/sessions', { customer: customerId, return_url: options?.returnUrl })
      return { url: providerUrl('stripe', 'portal session', session?.url) }
    },
    verifyRedirect: async () => {
      throw new BillingUnsupportedError('stripe', 'verify a checkout redirect', 'Stripe signs nothing on the success URL: read the checkout back by its id.')
    },
    customers: {
      // Stripe's search lags a write by up to a minute: a customer just made may not be found yet.
      // Checkout makes the customer and writes the entity on what it sold them: a subscription, or a payment.
      find: async (entity) => {
        for (const sold of ['subscriptions', 'payment_intents']) {
          const found = await get('customer search', `${sold}/search`, { query: `metadata['${ENTITY_METADATA_KEY}']:${searchValue(entity.id)}`, limit: 1 })
          const customerId = idOf(stripeListed(found)[0]?.customer)
          if (customerId) return { id: customerId }
        }
        return null
      },
      create: async (entity, idempotencyKey) => {
        const created = await post('customer creation', 'customers', { email: entity.email, metadata: { [ENTITY_METADATA_KEY]: entity.id, entity_kind: entity.kind } }, idempotencyKey)
        return { id: readAs('customer creation', str(created?.id)) }
      },
      handOver: async (customerId, { email, from }) => {
        const customer = await get('customer read', `customers/${id(customerId)}`)
        if (sameAddress(customer?.email, from)) await post('customer hand-over', `customers/${id(customerId)}`, { email })
      },
      // A deleted customer still answers, as `{ id, deleted: true }`.
      known: customerId => orMissing(get('customer read', `customers/${id(customerId)}`).then(customer => customer?.deleted !== true), false),
      // Already gone is what was asked for.
      delete: async customerId => void await orMissing(call('customer erasure', { method: 'DELETE', path: `customers/${id(customerId)}` }), null),
    },
    getSubscription,
    // Listed with each one's schedule, and not its price's `currency_options` (Stripe expands no deeper in a list): `amount` is `null` there for one billed in another currency than its price's own.
    listSubscriptions: (customerId, cursor) => pageOf(call, { operation: 'subscription list', path: 'subscriptions', query: { customer: customerId, status: 'all', expand: ['data.schedule'] }, read: stripeSubscriptionOf }, cursor),
    getOrder,
    // Paid invoices, each with its payments: a subscription's is its order, a one-time payment's is the order of the PaymentIntent that paid it.
    listOrders: (customerId, cursor) => pageOf<ProviderOrder>(call, {
      operation: 'order list',
      path: 'invoices',
      query: { customer: customerId, status: 'paid', expand: ['data.payments'] },
      read: stripeOrderOfInvoice,
      keep: invoice => stripeInvoiceOfSubscription(invoice) || stripeInvoicePayment(invoice) !== null,
    }, cursor),
    changePlan: async ({ subscriptionId, productId, proration, trial }) => {
      const current = await readSubscription(subscriptionId)
      if (proration === 'next_period') {
        await scheduleChange(current, productId)
        return getSubscription(subscriptionId)
      }
      // A pending update, as Stripe advises for a change it invoices at once: it applies only
      // when that invoice is paid, so a declined card leaves the plan as it was, and its schedule with it.
      const updated = await updateSubscription('plan change', subscriptionId, {
        items: [{ id: readAs('subscription read', str(stripeListed(current?.items)[0]?.id)), price: productId }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'pending_if_incomplete',
        ...stripeTrialEnd(current, trial),
        ...(current?.cancel_at_period_end === true ? { cancel_at_period_end: false } : {}),
      })
      if (updated?.pending_update) throw backendError('not_ready', { reason: 'not_paid' }, '[nuxt-backend] changePlan: Stripe could not charge for the change, so the plan stays as it was. The change is made once its invoice is paid, and dropped within 23 hours if it is not.')
      // The schedule goes only now that the change is made (#282): released first, a refused
      // update would have cost the customer the change they had scheduled, for nothing.
      if (!await release(updated?.schedule)) return subscriptionOf('plan change', updated)
      return getSubscription(subscriptionId)
    },
    cancelPlanChange: async (subscriptionId) => {
      const current = await readSubscription(subscriptionId)
      return await release(current?.schedule) ? getSubscription(subscriptionId) : subscriptionOf('subscription read', current)
    },
    cancelSubscription: async (subscriptionId, options) => {
      const details = stripeCancellationDetails(options)
      if (options?.immediately) {
        return subscriptionOf('cancellation', await call('cancellation', { method: 'DELETE', path: `subscriptions/${id(subscriptionId)}`, query: queryOf({ cancellation_details: details, expand: WHOLE }) }))
      }
      // Stripe refuses a cancellation set on a subscription its schedule manages: the schedule goes first, and the change it held with it.
      await release((await readSubscription(subscriptionId))?.schedule)
      return subscriptionOf('cancellation', await updateSubscription('cancellation', subscriptionId, { cancel_at_period_end: true, cancellation_details: details }))
    },
    // The same refusal holds for taking a cancellation back: a schedule that manages the subscription goes first.
    uncancelSubscription: async (subscriptionId) => {
      const current = await readSubscription(subscriptionId)
      await release(current?.schedule)
      // One set to end on a date of its own, as Stripe's dashboard can, has that date to clear.
      const dated = current?.cancel_at_period_end !== true && num(current?.cancel_at) !== null
      return subscriptionOf('uncancellation', await updateSubscription('uncancellation', subscriptionId, dated ? { cancel_at: '' } : { cancel_at_period_end: false }))
    },
    pauseSubscription: async () => {
      throw new BillingUnsupportedError('stripe', 'pause a Managed Payments subscription', 'cancel it at the period\'s end, or send the customer to the portal.')
    },
    resumeSubscription: async () => {
      throw new BillingUnsupportedError('stripe', 'resume a Managed Payments subscription', 'one that ended is bought again through a checkout.')
    },
    // In place of any the subscription had. A schedule holds the discounts of each of its phases, so a change it waits to make is written again with this one.
    applyDiscount: async (subscriptionId, couponId) => {
      const updated = await updateSubscription('discount change', subscriptionId, { discounts: couponId === null ? '' : [{ coupon: couponId }] })
      const subscription = subscriptionOf('discount change', updated)
      if (!subscription.pendingChange) return subscription
      await scheduleChange(updated, subscription.pendingChange.productId)
      return getSubscription(subscriptionId)
    },
    refundOrder: async ({ orderId, amount, reason, idempotencyKey }) => {
      const paymentIntent = await paymentOfOrder(orderId)
      // Nothing was charged: a refusal of the refund itself, which no retry changes.
      if (!paymentIntent) throw new BillingHttpError('stripe', 'refund', 400, 'order_not_charged')
      try {
        const refund = await post('refund', 'refunds', { payment_intent: paymentIntent, amount, reason: 'requested_by_customer', metadata: reason ? { reason: reason.slice(0, 500) } : undefined }, idempotencyKey)
        return { ...readAs<Refund>('refund', stripeRefundOf(refund)), orderId }
      }
      catch (error) {
        throw await refundRefusal(error, paymentIntent)
      }
    },
    listRefunds: async (orderId) => {
      const paymentIntent = await paymentOfOrder(orderId)
      if (!paymentIntent) return []
      const refunds = stripeListed(await get('refund list', 'refunds', { payment_intent: paymentIntent, limit: 100 }))
      return refunds.map(refund => ({ ...readAs<Refund>('refund list', stripeRefundOf(refund)), orderId }))
    },
    getRefund: async (refundId) => {
      const dispute = /^d[pu]_/.test(refundId)
      const answer = await get(dispute ? 'dispute read' : 'refund read', `${dispute ? 'disputes' : 'refunds'}/${id(refundId)}`)
      const refund = readAs('refund read', dispute ? stripeDisputeOf(answer) : stripeRefundOf(answer))
      return { ...refund, orderId: await orderOfReversal(answer) }
    },
    getInvoice: async (orderId): Promise<Invoice> => {
      // Named by its session, a one-time order charged nothing: no invoice, no receipt.
      if (orderId.startsWith('cs_')) return { state: 'pending' }
      const invoice = orderId.startsWith('pi_') ? await invoiceOfPayment(orderId) : await get('invoice read', `invoices/${id(orderId)}`) ?? null
      // A draft has no page yet; any other invoice has one, or its PDF.
      if (invoice?.status === 'draft') return { state: 'pending' }
      if (invoice) return { state: 'ready', url: providerUrl('stripe', 'invoice read', str(invoice.hosted_invoice_url) ?? str(invoice.invoice_pdf)), kind: 'link' }
      // A payment with no invoice: the charge's receipt is the document.
      const intent = await get('receipt read', `payment_intents/${id(orderId)}`, { expand: ['latest_charge'] })
      const receipt = str(stripeObject(intent?.latest_charge)?.receipt_url)
      return receipt ? { state: 'ready', url: providerUrl('stripe', 'receipt read', receipt), kind: 'link' } : { state: 'pending' }
    },
    catalog: {
      // What the package calls a product is a Stripe price: the id a checkout is opened with.
      list: () => everyStripePage(call, { operation: 'price list', path: 'prices', query: { expand: ['data.product', 'data.currency_options'] }, read: stripeProductOf }),
      // A product and its price, the catalog key as the price's lookup key. A price cannot change its amount: a new one takes the key over, and the old one still sells until `archive`.
      upsert: async (product) => {
        const read = product.id ? await get('price read', `prices/${id(product.id)}`, { expand: ['product', 'currency_options'] }) : undefined
        const held = read ? stripeProductOf(read) : null
        const productId = await catalogProduct(product, stripeObject(read?.product))
        const tag = { lookup_key: product.key, transfer_lookup_key: true, metadata: { key: product.key } }
        const written = (operation: string, price: Raw | undefined) => readAs(operation, stripeProductOf({ ...price, product: { name: product.name, active: true } }))
        const change = held && heldPriceChange(held, product)
        if (held && change) {
          // An adopted price takes the catalog key as its lookup key: the next sync finds it by key.
          if (held.key === product.key && Object.keys(change).length === 0) return { ...held, name: product.name }
          return written('price update', await post('price update', `prices/${id(held.id)}`, { ...change, ...tag, expand: ['currency_options'] }))
        }
        return written('price creation', await post('price creation', 'prices', {
          product: productId,
          ...stripePriceForm(product),
          ...(product.interval ? { recurring: { interval: product.interval } } : {}),
          ...tag,
          expand: ['currency_options'],
        }))
      },
      archive: async (priceId) => {
        await post('price archive', `prices/${id(priceId)}`, { active: false })
      },
    },
    discounts,
    webhooks: {
      find: async (url) => {
        const endpoint = await endpointAt(url)
        // Stripe reveals the secret once, when the endpoint is made.
        return endpoint ? { id: readAs('webhook endpoint list', str(endpoint.id)), enabled: endpoint.status !== 'disabled', events: strs(endpoint.enabled_events), secret: null } : null
      },
      ensure: async (url, events) => {
        const existing = str((await endpointAt(url))?.id)
        // Stripe reveals the signing secret once, when the endpoint is made; an endpoint keeps the API version it was made with.
        const endpoint = existing
          ? await post('webhook endpoint update', `webhook_endpoints/${id(existing)}`, { enabled_events: [...events], disabled: false })
          : await post('webhook endpoint creation', 'webhook_endpoints', { url, enabled_events: [...events], api_version: API_VERSION })
        return { id: readAs('webhook endpoint write', str(endpoint?.id)), secret: existing ? null : str(endpoint?.secret) }
      },
      update: async (endpointId, { events, enabled }) => {
        await post('webhook endpoint update', `webhook_endpoints/${id(endpointId)}`, { ...(events ? { enabled_events: [...events] } : {}), ...(enabled ? { disabled: false } : {}) })
      },
    },
    verifyWebhook: async (body, headers, secrets, now = Date.now()) => {
      const sentAt = await stripeSignedAt(body, headers, secrets, now)
      if (sentAt === null) return null
      let payload: unknown
      try {
        payload = JSON.parse(body)
      }
      catch {
        // Signed, and not JSON: nothing Stripe sends.
        return null
      }
      // The event's own id, inside the signed body: a resend keeps it.
      const deliveryId = str(stripeObject(payload)?.id)
      return deliveryId ? { provider: 'stripe', deliveryId, sentAt, ordering: 'refetch', events: [stripeEvent(payload)] } : null
    },
  }
}
