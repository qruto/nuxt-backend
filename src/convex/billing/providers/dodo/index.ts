import { BILLING_CAPABILITIES } from '../capabilities.js'
import { everyPage } from '../listing.js'
import { claimFor, ENTITY_METADATA_KEY, INVOICE_MAX_BYTES, loggableId, millis, pathSegment, providerClient, providerUrl, sameUrl, str, strs, TRIAL_CHECKOUT_MS } from '../http.js'
import type { ProviderCall } from '../http.js'
import { type BillingProvider, type BillingProviderOptions, type CheckoutInput, type ProductWrite, type ProviderPage, solePrice } from '../provider.js'
import type { ProviderOrder, Refund, ProviderSubscription } from '../records.js'
import { ProviderAnswerError, BillingHttpError, BillingUnsupportedError, orMissing } from '../types.js'
import { dodoDiscounts, readDodoDiscount } from './discounts.js'
import { dodoCardUpdate, dodoEvent, inPaidCurrency, readDodoDispute, readDodoOrder, readDodoProduct, readDodoRefund, readDodoSubscription } from './read.js'
import { verifyDodoSignature } from './webhook.js'

export { DODO_WEBHOOK_EVENTS } from './read.js'

// Dodo Payments: a merchant of record. One adapter among four, over
// `fetch`, with no SDK. Sources: docs.dodopayments.com (read 2026-12-10)
// and `GET` reads of a test-mode business made the same day.
//
// - API: `test.dodopayments.com` and `live.dodopayments.com`, each with its
//   own key, sent as a bearer token. A list is `{ items }`, paged by
//   `page_number` from 0 with nothing that says a next page exists: a page
//   shorter than asked is the last.
// - Webhooks: Standard Webhooks (webhook.ts). A delivery is
//   `{ business_id, type, timestamp, data }`, `data` the object as the API
//   returns it. An attempt is given 30 seconds and retried up to 8 times
//   under the same `webhook-id`.
// - Ordering: `refetch`. No subscription, refund or dispute carries a time
//   of its last change, and the envelope's `timestamp` dates the event,
//   not the state sent with it (read.ts). Every event names its object,
//   and the pipeline reads it here.
// - The entity is the `entity_id` metadata key of the checkout, which Dodo
//   copies onto the subscription and onto every payment of it: renewals,
//   plan changes and payment-method updates carried it on the test host.
// - `Idempotency-Key` is honored on `POST` and `PATCH` for 24 hours
//   (docs.dodopayments.com/api-reference/idempotency): sent with a checkout,
//   a customer and a refund, the three creates the caller keys.

const BASE_URLS = { sandbox: 'https://test.dodopayments.com/', production: 'https://live.dodopayments.com/' } as const

/** Ten seconds a request: a third of what Dodo gives a webhook handler, so a delivery's reads fit in it. */
const TIMEOUT_MS = 10_000

/** The most a list returns a page. */
const PAGE_SIZE = 100
/** Payments a page: each one listed is read by id, and a subscription's with its line items, so a page is up to twice this many requests more. */
const ORDER_PAGE_SIZE = 25

type Raw = Record<string, unknown>

/** A product as Dodo's `POST /products` and `PATCH /products/{id}` take it: its one price, recurring for a plan, once for a pack. A plan renews until it is canceled: its subscription period is Dodo's longest, 20 years (its docs: the subscription expires once the period ends, and 20 years is both the recommended value and the maximum). */
function dodoProductBody(product: ProductWrite): Raw {
  const price = solePrice('Dodo Payments', product)
  const amount = { price: price.amount, currency: price.currency.toUpperCase(), discount: 0, purchasing_power_parity: false }
  return {
    name: product.name,
    tax_category: 'saas',
    metadata: { key: product.key },
    price: product.interval
      ? { type: 'recurring_price', ...amount, payment_frequency_count: 1, payment_frequency_interval: product.interval === 'year' ? 'Year' : 'Month', subscription_period_count: 20, subscription_period_interval: 'Year', trial_period_days: product.trialDays ?? 0 }
      : { type: 'one_time_price', ...amount },
  }
}

function readAs<T>(operation: string, read: T | null): T {
  if (read === null) throw new ProviderAnswerError('dodo', operation)
  return read
}

/** The customer when the app knows one; else Dodo makes one of the address, and the first delivery links it. With neither, the buyer types theirs. */
function buyerOf({ customerId, entity: { email }, name }: CheckoutInput): Record<string, string> | undefined {
  if (customerId) return { customer_id: customerId }
  return email ? { email, ...(name ? { name } : {}) } : undefined
}

const keyed = (idempotencyKey: string): Record<string, string> => ({ 'Idempotency-Key': idempotencyKey })

/** How a list is read: each item by `read`, which answers `'skip'` for one the package does not keep and `null` for one it cannot read. */
interface Listing<T> {
  operation: string
  path: string
  query?: Record<string, string>
  size: number
  /** The field an item's id is in, to name the one that could not be read. */
  id: string
  read: (item: unknown) => T | 'skip' | null | Promise<T | 'skip' | null>
}

/**
 * One page of a Dodo list; the cursor is the page number. An item the
 * reader cannot read fails the whole listing, naming the object: a resync
 * must never take "could not read" for "is not there".
 */
async function pageOf<T>(call: ProviderCall, { operation, path, query, size, id, read }: Listing<T>, cursor?: string): Promise<ProviderPage<T>> {
  const page = Number(cursor ?? 0)
  const answer = await call<{ items?: unknown }>(operation, { method: 'GET', path, query: { ...query, page_size: size, page_number: page } })
  if (!Array.isArray(answer?.items)) throw new ProviderAnswerError('dodo', operation)
  const items: T[] = []
  for (const item of answer.items as unknown[]) {
    const record = await read(item)
    if (record === null) throw new ProviderAnswerError('dodo', operation, 200, loggableId((item as Raw | null)?.[id]))
    if (record !== 'skip') items.push(record)
  }
  return { items, next: answer.items.length >= size ? String(page + 1) : null }
}

/** Dodo's own words for why a customer leaves; anything else is sent as `other`, with the text as the comment. */
const CANCELLATION_FEEDBACK = new Set(['too_expensive', 'missing_features', 'switched_service', 'unused', 'customer_service', 'low_quality', 'too_complex', 'other'])

/** What a cancellation says of its reason, in the fields Dodo takes with one. */
function feedbackOf(options: { reason?: string, comment?: string } = {}): Raw {
  if (options.reason === undefined) return { cancellation_comment: options.comment }
  const known = CANCELLATION_FEEDBACK.has(options.reason)
  return { cancellation_feedback: known ? options.reason : 'other', cancellation_comment: options.comment ?? (known ? undefined : options.reason) }
}

/** A refund's reason as Dodo takes one: 5 to 3,000 characters, so a shorter one is replaced. */
const refundReason = (reason?: string): string => (reason && reason.length >= 5 ? reason : 'Refund requested by the customer').slice(0, 3000)

/** The line of a payment with the most left to refund: a plan change's first line is the old plan's credit, which is none. */
function refundableLine(lines: Raw | undefined): Raw | null {
  const items = (Array.isArray(lines?.items) ? lines.items : []) as Array<Raw | null>
  return items.reduce<Raw | null>((most, line) => Number(line?.refundable_amount ?? 0) > Number(most?.refundable_amount ?? Number.NEGATIVE_INFINITY) ? line : most, null)
}

/** How long a plan change waits between two looks at its payment, and how many times it looks: some eight seconds, which a card's answer fits in. */
const PLAN_CHANGE_WAIT_MS = 1000
const PLAN_CHANGE_LOOKS = 8
/** How much earlier than this backend's clock a payment asked for just now may be dated. */
const CLOCK_SLACK_MS = 2000

/** The statuses of a payment that did not go through and will not without another try. */
const DECLINED = new Set(['failed', 'cancelled', 'requires_payment_method'])

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** The latest of a list's payments that is a plan change's, or none. */
function latestPlanChange(listed: Raw | null): Raw | null {
  const items = (Array.isArray(listed?.items) ? listed.items : []) as Array<Raw | null>
  return items.filter(item => item?.charge_type === 'plan_change').reduce<Raw | null>((latest, item) => (millis(item?.created_at) ?? 0) > (millis(latest?.created_at) ?? 0) ? item : latest, null)
}

/** The Dodo Payments adapter. */
export function createDodoProvider({ apiKey, environment, fetch: fetchImpl, timeoutMs = TIMEOUT_MS, onRefusal }: BillingProviderOptions, paging: { subscriptions?: number, orders?: number, planChangeMs?: number } = {}): BillingProvider {
  const base = BASE_URLS[environment]
  const call = providerClient('dodo', base, { authorization: `Bearer ${apiKey}` }, fetchImpl, { timeoutMs, onRefusal })
  const id = pathSegment
  const getSubscription = async (operation: string, subscriptionId: string): Promise<ProviderSubscription> =>
    readAs(operation, readDodoSubscription(await call(operation, { method: 'GET', path: `subscriptions/${id(subscriptionId)}` })))
  // A `PATCH` answers the subscription as it is after it.
  const patchSubscription = async (operation: string, subscriptionId: string, body: Raw): Promise<ProviderSubscription> =>
    readAs(operation, readDodoSubscription(await call(operation, { method: 'PATCH', path: `subscriptions/${id(subscriptionId)}`, body })))
  const getPayment = async (operation: string, paymentId: string): Promise<Raw> => await call<Raw>(operation, { method: 'GET', path: `payments/${id(paymentId)}` }) ?? {}
  const endpointAt = async (url: string): Promise<Raw | undefined> => {
    const endpoints: Raw[] = []
    let iterator: string | undefined
    do {
      const page = await call<Raw>('webhook endpoint list', { method: 'GET', path: 'webhooks', query: { limit: PAGE_SIZE, iterator } })
      if (!Array.isArray(page?.data)) throw new ProviderAnswerError('dodo', 'webhook endpoint list')
      endpoints.push(...page.data as Raw[])
      iterator = page.done === false ? str(page.iterator) ?? undefined : undefined
    } while (iterator)
    return endpoints.find(endpoint => sameUrl(endpoint?.url, url))
  }
  const getLines = (paymentId: string, currency?: string): Promise<Raw | undefined> => call<Raw | undefined>('payment line items read', { method: 'GET', path: `payments/${id(paymentId)}/line-items`, query: { currency } })

  /**
   * A payment as an order, whole: the payment by id, and for a
   * subscription's charge its line items, the one place Dodo names the
   * product it paid for (it has no cart). `'skip'` for a card update,
   * which is no order.
   */
  const wholeOrder = async (operation: string, paymentId: string): Promise<ProviderOrder | 'skip' | null> => {
    const payment = await getPayment(operation, paymentId)
    if (dodoCardUpdate(payment)) return 'skip'
    const charged = payment.status === 'succeeded' && str(payment.subscription_id) !== null
    return readDodoOrder(payment, charged ? await getLines(paymentId) : undefined)
  }

  /** The item a partial refund names, and the currency its amount is in: the one the customer paid in. */
  const partOf = async (paymentId: string, amount: number): Promise<Raw> => {
    const payment = await getPayment('payment read', paymentId)
    const lines = await getLines(paymentId, str(payment.currency) ?? undefined)
    if (lines?.partial_refund_allowed === false) throw new BillingUnsupportedError('dodo', 'refund part of this payment', 'its payment method refunds in full only: refund the whole order.')
    const itemId = str(refundableLine(lines)?.items_id)
    if (!itemId) throw new BillingUnsupportedError('dodo', 'refund part of this payment', 'it has no line item to refund part of: refund the whole order.')
    return { items: [{ item_id: itemId, amount }], currency: str(lines?.currency) ?? str(payment.currency) }
  }

  /** The payment of a plan change asked for at `since`: by the id the change answered, else the latest one made from then on. `null` while there is none, and when it could not be read. */
  const planChangePayment = async (subscriptionId: string, paymentId: string | null, since: number): Promise<Raw | null> => {
    try {
      if (paymentId) return await getPayment('plan change payment read', paymentId)
      return latestPlanChange(await call<Raw>('plan change payment read', { method: 'GET', path: 'payments', query: { subscription_id: subscriptionId, created_at_gte: new Date(since - CLOCK_SLACK_MS).toISOString(), page_size: PAGE_SIZE } }))
    }
    catch {
      // The change was accepted: a payment that can't be read says nothing against it.
      return null
    }
  }

  /**
   * The subscription a plan change made at once leaves. Dodo answers that it
   * took the request, then charges, and moves the plan once that went
   * through: so its payment is looked at until the plan is the new one. A
   * declined one is refused as a 402, for Dodo keeps the old plan. One that
   * takes longer (the bank asks the customer first) answers the subscription
   * as it is, and the delivery brings the new plan.
   */
  const changedPlan = async (subscriptionId: string, productId: string, paymentId: string | null, since: number): Promise<ProviderSubscription> => {
    let subscription = await getSubscription('plan change', subscriptionId)
    for (let look = 0; look < PLAN_CHANGE_LOOKS && subscription.productId !== productId; look++) {
      const payment = await planChangePayment(subscriptionId, paymentId, since)
      if (DECLINED.has(String(payment?.status))) throw new BillingHttpError('dodo', 'plan change', 402, loggableId(payment?.error_code))
      await wait(paging.planChangeMs ?? PLAN_CHANGE_WAIT_MS)
      subscription = await getSubscription('plan change', subscriptionId)
    }
    return subscription
  }

  const everyItem = <T>(listing: Omit<Listing<T>, 'size'>): Promise<T[]> => everyPage('dodo', listing.operation, cursor => pageOf(call, { ...listing, size: PAGE_SIZE }, cursor))
  const listProducts = () => everyItem({ operation: 'product list', path: 'products', id: 'product_id', read: readDodoProduct })

  const emailOf = (customerId: string): Promise<string | null> =>
    orMissing(call<Raw>('customer read', { method: 'GET', path: `customers/${id(customerId)}` }).then(customer => readAs('customer read', str(customer?.email))), null)

  return {
    name: 'dodo',
    environment,
    capabilities: BILLING_CAPABILITIES.dodo,
    createCheckout: async (input) => {
      // The checkout takes codes, not ids: a discount of the catalog is read for its code first.
      const discount = input.discountId ? await call<Raw>('discount read', { method: 'GET', path: `discounts/${id(input.discountId)}` }) : undefined
      const codes = [input.discountId ? readAs('discount read', str(discount?.code)) : undefined, input.discountCode].filter(code => code !== undefined)
      const trial = input.kind === 'subscription' && Boolean(input.trialDays)
      const opened = Date.now()
      const session = await call<Raw>('checkout', {
        method: 'POST',
        path: 'checkouts',
        headers: keyed(input.idempotencyKey),
        body: {
          product_cart: [{ product_id: input.productId, quantity: 1 }],
          customer: buyerOf(input),
          return_url: input.successUrl,
          // After the caller's keys, so neither can be overridden. Dodo copies them onto the subscription and its payments.
          metadata: { ...input.metadata, ...claimFor(input), entity_kind: input.entity.kind },
          discount_codes: codes.length ? codes : undefined,
          // The codes passed above apply either way: this is the buyer's own field.
          feature_flags: input.allowDiscountCodes === false ? { allow_discount_code: false } : undefined,
          // Always set on a subscription: it overrides any trial the product's price carries, so one runs only where the server granted it (0 for none).
          subscription_data: input.kind === 'subscription' ? { trial_period_days: input.trialDays ?? 0 } : undefined,
          // Dodo's own is a day: a trial's page ends while the trial is held for it.
          session_expires_in_minutes: trial ? TRIAL_CHECKOUT_MS / 60_000 : undefined,
          // The page's language: Dodo takes a language (`en`, `es`), so a locale's region is left off.
          customization: input.locale ? { force_language: input.locale.split('-')[0]!.toLowerCase() } : undefined,
        },
      })
      // Dodo's answer names no end: the one asked for, else its own day, which the records count.
      return { id: readAs('checkout', str(session?.session_id)), url: providerUrl('dodo', 'checkout', session?.checkout_url), expiresAt: trial ? opened + TRIAL_CHECKOUT_MS : null }
    },
    getCheckout: async (checkoutId) => {
      const checkout = await call<Raw>('checkout read', { method: 'GET', path: `checkouts/${id(checkoutId)}` })
      const orderId = str(checkout?.payment_id)
      // Nothing says a session expired: one not paid is open, and the caller's own clock closes it.
      if (checkout?.payment_status !== 'succeeded' || !orderId) return { status: 'open', orderId: null, subscriptionId: null }
      // A checkout names its payment, and only the payment names the subscription.
      const payment = await getPayment('checkout payment read', orderId)
      return { status: 'completed', orderId, subscriptionId: str(payment.subscription_id) }
    },
    createPortal: async (customerId, options) => {
      const session = await call<Raw>('portal session', { method: 'POST', path: `customers/${id(customerId)}/customer-portal/session`, query: { return_url: options?.returnUrl } })
      return { url: providerUrl('dodo', 'portal session', session?.link) }
    },
    verifyRedirect: async () => {
      throw new BillingUnsupportedError('dodo', 'verify a checkout redirect', 'Dodo signs nothing on the return URL: read the checkout back by its id.')
    },
    customers: {
      // Dodo filters customers by email alone, and the API cannot search metadata: the one of the entity is the match that carries its id.
      find: async (entity) => {
        const { items } = await pageOf(call, { operation: 'customer search', path: 'customers', query: { email: entity.email }, size: PAGE_SIZE, id: 'customer_id', read: item => item as Raw | null })
        const found = items.find(customer => str((customer.metadata as Raw | undefined)?.[ENTITY_METADATA_KEY]) === entity.id)
        return found ? { id: readAs('customer search', str(found.customer_id)) } : null
      },
      emailOf,
      known: async customerId => await emailOf(customerId) !== null,
      // Under the entity's own key: Dodo answers a retry with the customer the first call made.
      create: async (entity, idempotencyKey) => {
        const created = await call<Raw>('customer creation', {
          method: 'POST',
          path: 'customers',
          headers: keyed(idempotencyKey),
          // Dodo asks for a name; the buyer's own replaces it at the checkout.
          body: { email: entity.email, name: entity.email.split('@')[0] || entity.email, metadata: { [ENTITY_METADATA_KEY]: entity.id, entity_kind: entity.kind } },
        })
        return { id: readAs('customer creation', str(created?.customer_id)) }
      },
      delete: async () => {
        throw new BillingUnsupportedError('dodo', 'delete a customer', 'Dodo has no endpoint that deletes one: record that its copy stays, or ask Dodo\'s support.')
      },
    },
    getSubscription: subscriptionId => getSubscription('subscription read', subscriptionId),
    listSubscriptions: (customerId, cursor) => pageOf(call, { operation: 'subscription list', path: 'subscriptions', query: { customer_id: customerId }, size: paging.subscriptions ?? PAGE_SIZE, id: 'subscription_id', read: readDodoSubscription }, cursor),
    getOrder: async (orderId) => {
      const order = await wholeOrder('order read', orderId)
      return readAs('order read', order === 'skip' ? null : order)
    },
    // The list leaves out a payment's tax, its cart, its `updated_at` and whether it is a card update: each listed payment is read by id.
    listOrders: (customerId, cursor) => pageOf<ProviderOrder>(call, {
      operation: 'order list',
      path: 'payments',
      query: { customer_id: customerId, status: 'succeeded' },
      size: paging.orders ?? ORDER_PAGE_SIZE,
      id: 'payment_id',
      read: (item) => {
        // An item with no id is one the listing cannot read, never a request for an empty path.
        const paymentId = str((item as Raw | null)?.payment_id)
        return paymentId ? wholeOrder('order list', paymentId) : null
      },
    }, cursor),
    // The change answers that it was taken, not the subscription, which is read after it (`changedPlan`).
    // A change for the next period is scheduled at the next billing date, which takes `full_immediately`
    // alone: the new plan's whole price is charged there in place of the renewal. With `prevent_change`
    // a failed charge keeps the current plan. Either one replaces a change scheduled before it.
    changePlan: async ({ subscriptionId, productId, proration, trial }) => {
      const now = trial === undefined ? 'prorated_immediately' : trial === 'keep' ? 'do_not_bill' : 'full_immediately'
      const since = Date.now()
      const taken = await call<Raw | null>('plan change', {
        method: 'POST',
        path: `subscriptions/${id(subscriptionId)}/change-plan`,
        body: {
          product_id: productId,
          quantity: 1,
          ...(proration === 'immediately' ? { proration_billing_mode: now, effective_at: 'immediately' } : { proration_billing_mode: 'full_immediately', effective_at: 'next_billing_date' }),
          on_payment_failure: 'prevent_change',
          cancel_scheduled_change_plan: true,
        },
      })
      return proration === 'immediately' ? changedPlan(subscriptionId, productId, str(taken?.payment_id), since) : getSubscription('plan change', subscriptionId)
    },
    cancelPlanChange: async (subscriptionId) => {
      // 404: no change is scheduled, which is what was asked for. A subscription that is not there fails the read below.
      await orMissing(call('plan change cancellation', { method: 'DELETE', path: `subscriptions/${id(subscriptionId)}/change-plan/scheduled` }), null)
      return getSubscription('plan change cancellation', subscriptionId)
    },
    cancelSubscription: (subscriptionId, options) => patchSubscription('cancellation', subscriptionId, {
      ...(options?.immediately ? { status: 'cancelled', cancel_reason: 'cancelled_by_customer' } : { cancel_at_next_billing_date: true }),
      ...feedbackOf(options),
    }),
    // Clearing the flag a scheduled cancellation set (run on the test host, #292).
    uncancelSubscription: subscriptionId => patchSubscription('uncancellation', subscriptionId, { cancel_at_next_billing_date: false }),
    // At the period's end, until the date, as on Polar: Dodo keeps the subscription `active` until the
    // period is over, and charges a new one on the date. Its other pause starts at once, which takes away
    // days already paid for until the plan resumes. The fields of a pause are sent alone, or Dodo answers 422.
    pauseSubscription: async (subscriptionId, options) => {
      if (options?.until === undefined) throw new BillingUnsupportedError('dodo', 'pause a subscription with no date', 'pass `resumesAt`: the package pauses a plan on Dodo until a date.')
      return patchSubscription('pause', subscriptionId, { pause_at_next_billing_date: true, resumes_at: new Date(options.until).toISOString() })
    },
    // Only a paused subscription resumes; one still running has its pause taken back.
    resumeSubscription: (subscriptionId, options) => patchSubscription('resume', subscriptionId, options?.scheduled ? { pause_at_next_billing_date: false } : { status: 'active' }),
    refundOrder: async ({ orderId, amount, reason, idempotencyKey }) => {
      // The whole payment without an amount; a part names the line it comes off, tax included.
      const part = amount === undefined ? undefined : await partOf(orderId, amount)
      const refund = await call('refund', { method: 'POST', path: 'refunds', headers: keyed(idempotencyKey), body: { payment_id: orderId, ...part, reason: refundReason(reason) } }).catch((error: unknown) => {
        // An earlier refund made in the settlement currency (in the dashboard) leaves the payment refundable in that currency only.
        if (part && error instanceof BillingHttpError && error.code === 'REFUND_CURRENCY_NOT_SUPPORTED') throw new BillingUnsupportedError('dodo', 'refund part of this payment in the currency the customer paid', 'an earlier refund was made in the settlement currency: refund the rest in the Dodo dashboard.')
        throw error
      })
      return readAs<Refund>('refund', readDodoRefund(refund))
    },
    // A payment carries its refunds.
    listRefunds: async (orderId) => {
      const payment = await getPayment('refund list', orderId)
      return (Array.isArray(payment.refunds) ? payment.refunds : []).map(refund => inPaidCurrency(readAs<Refund>('refund list', readDodoRefund(refund)), payment))
    },
    // One id, two lists: a refund's, and when Dodo has no such refund, a dispute's. A refund's payment says what its amount is a part of.
    getRefund: async (refundId) => {
      const found = await orMissing(call('refund read', { method: 'GET', path: `refunds/${id(refundId)}` }), null)
      if (found !== null) {
        const refund = readAs<Refund>('refund read', readDodoRefund(found))
        return refund.orderId ? inPaidCurrency(refund, await getPayment('refund read', refund.orderId)) : refund
      }
      return readAs('dispute read', readDodoDispute(await call('dispute read', { method: 'GET', path: `disputes/${id(refundId)}` })))
    },
    // The PDF is served by the API itself, under the key: the server reads the bytes it proxies, and no URL of it reaches a browser.
    getInvoice: async (orderId) => {
      const payment = await getPayment('invoice read', orderId)
      // A payment with no invoice yet, or never (a card update's), names none.
      if (!str(payment.invoice_id)) return { state: 'pending' }
      return { state: 'ready', kind: 'pdf', bytes: await call<ArrayBuffer>('invoice read', { method: 'GET', path: `invoices/payments/${id(orderId)}`, binary: { types: ['application/pdf', 'application/octet-stream'], maxBytes: INVOICE_MAX_BYTES } }) }
    },
    catalog: {
      list: listProducts,
      // A product of one price; a trial is the price's own (`trial_period_days`), as a checkout's can be.
      upsert: async (product) => {
        const body = dodoProductBody(product)
        if (product.id) {
          await call('product update', { method: 'PATCH', path: `products/${id(product.id)}`, body })
          return readAs('product read', readDodoProduct(await call('product read', { method: 'GET', path: `products/${id(product.id)}` })))
        }
        return readAs('product creation', readDodoProduct(await call('product creation', { method: 'POST', path: 'products', body })))
      },
      archive: async (productId) => {
        await call('product archive', { method: 'DELETE', path: `products/${id(productId)}` })
      },
    },
    discounts: dodoDiscounts({
      call,
      list: () => everyItem({ operation: 'discount list', path: 'discounts', id: 'discount_id', read: readDodoDiscount }),
      products: listProducts,
    }),
    webhooks: {
      find: async (url) => {
        const endpoint = await endpointAt(url)
        // The secret is a read of its own on Dodo: `ensure` makes it.
        return endpoint ? { id: readAs('webhook endpoint list', str(endpoint.id)), enabled: endpoint.disabled !== true, events: strs(endpoint.filter_types), secret: null } : null
      },
      ensure: async (url, events) => {
        const existing = str((await endpointAt(url))?.id)
        const endpoint = existing
          ? await call<Raw>('webhook endpoint update', { method: 'PATCH', path: `webhooks/${id(existing)}`, body: { filter_types: events, disabled: false } })
          : await call<Raw>('webhook endpoint creation', { method: 'POST', path: 'webhooks', body: { url, filter_types: events, description: 'nuxt-backend' } })
        const endpointId = readAs('webhook endpoint write', str(endpoint?.id))
        // Dodo reveals an endpoint's signing key to its own API key, at any time.
        const key = await call<Raw>('webhook secret read', { method: 'GET', path: `webhooks/${id(endpointId)}/secret` })
        return { id: endpointId, secret: str(key?.secret) }
      },
      update: async (endpointId, { events, enabled }) => {
        await call('webhook endpoint update', { method: 'PATCH', path: `webhooks/${id(endpointId)}`, body: { ...(events ? { filter_types: events } : {}), ...(enabled ? { disabled: false } : {}) } })
      },
    },
    verifyWebhook: async (body, headers, secrets, now = Date.now()) => {
      const verified = await verifyDodoSignature(body, headers, secrets, now)
      if (!verified) return null
      let payload: unknown
      try {
        payload = JSON.parse(body)
      }
      catch {
        // Signed, and not JSON: nothing Dodo sends.
        return null
      }
      return { provider: 'dodo', ...verified, ordering: 'refetch', events: [dodoEvent(payload)] }
    },
  }
}
