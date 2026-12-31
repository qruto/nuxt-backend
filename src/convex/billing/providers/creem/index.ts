import { BILLING_CAPABILITIES } from '../capabilities.js'
import { claimFor, constantTimeEqual, idOf, loggableId, num, pathSegment, providerClient, providerUrl, sha256Hex, str, stringMetadata } from '../http.js'
import type { ProviderCall } from '../http.js'
import { everyPage } from '../listing.js'
import { type BillingProvider, type BillingProviderOptions, type ProductWrite, type ProviderPage, solePrice } from '../provider.js'
import type { Refund, ProviderSubscription } from '../records.js'
import { ProviderAnswerError, BillingHttpError, BillingUnsupportedError, orMissing } from '../types.js'
import { creemDiscounts, readCreemDiscount } from './discounts.js'
import { creemBehindCharge, creemEvents, creemOrder, creemProduct, creemRefundStatus, readCreemSubscription, creemTransactionKept } from './read.js'
import { verifyCreemDelivery } from './webhook.js'

export { CREEM_WEBHOOK_EVENTS } from './read.js'

// Creem: a merchant of record. One adapter among four, over `fetch`: no
// `creem` SDK.
//
// - API: https://docs.creem.io/api-reference, under `/v1` on
//   `test-api.creem.io` and `api.creem.io`, the key in `x-api-key`. One
//   object is read by a query value (`GET /v1/subscriptions?subscription_id=`),
//   never by a path; a list is `…/search`, in pages (`page_number`,
//   `page_size`, `pagination.next_page`).
// - Webhooks: an HMAC of the body alone (webhook.ts). A delivery is
//   `{ id, eventType, created_at, object }`, `object` as the API returns it.
// - Ordering: a subscription carries `updated_at`, in a delivery and in a
//   read. A transaction, a refund and a dispute carry `created_at` only.
// - What a charge is: a transaction (`tran_…`). Creem's own "order" is one
//   per checkout and is moved by every later charge, so the package's order
//   is the transaction, which is also what a refund names.
// - The entity is the `entity_id` key of the checkout's metadata, which
//   Creem copies to the subscription.
// - No idempotency key on a checkout or a refund: a write that got no
//   answer is not sent again, and the delivery says what happened.
// - Not in the API: a refund or a dispute read by id, an invoice, a
//   customer's deletion, a scheduled plan change. A trial is the product's.

const BASE_URLS = { sandbox: 'https://test-api.creem.io/v1/', production: 'https://api.creem.io/v1/' } as const

/** Ten seconds: Creem gives a webhook handler fifteen, and a request made for a delivery must leave room for the rest. */
const TIMEOUT_MS = 10_000

/** The most items one page of a search is asked for. */
const PAGE_SIZE = 100

type Raw = Record<string, unknown>
type Search = { items?: unknown, pagination?: { next_page?: unknown } } | undefined

/**
 * A product as Creem takes it, its catalog key as `external_id`. Both of
 * Creem's writes change only the fields sent, so an update says what a
 * product must not have as well: `trial_period_days: null` takes a trial
 * off (the field's minimum is 1, and a create leaves it out). The tax
 * category is set once, at creation.
 */
function creemProductBody(product: ProductWrite, write: 'create' | 'update'): Raw {
  const price = solePrice('Creem', product)
  const trial = product.interval && product.trialDays ? { trial_period_days: product.trialDays } : product.interval && write === 'update' ? { trial_period_days: null } : {}
  return {
    name: product.name,
    description: product.name,
    price: price.amount,
    currency: price.currency.toUpperCase(),
    // A one-time product names no period: Creem refuses to create one that says `once`, the period it then answers.
    ...(product.interval ? { billing_type: 'recurring', billing_period: product.interval === 'year' ? 'every-year' : 'every-month' } : { billing_type: 'onetime' }),
    ...(write === 'create' ? { tax_category: 'saas' } : {}),
    ...trial,
    external_id: product.key,
    metadata: { key: product.key },
    status: 'active',
  }
}

/**
 * The refusal of a catalog key another Creem product holds as its
 * `external_id` (409): both products named, and how to settle it.
 */
function keyTakenError(key: string | null, productId: string | undefined, holder: string | undefined, cause: BillingHttpError): Error {
  const what = productId ? `product ${productId}` : 'a new product'
  const by = holder ? `product ${holder}` : 'another product'
  return new Error(`[nuxt-backend] billing sync: Creem refused the catalog key '${key}' as the \`external_id\` of ${what}: ${by} holds it. Archive ${by} in Creem or take its external id off${holder ? `, or adopt it instead with --adopt ${key}=${holder}` : ''}.`, { cause })
}

function readAs<T>(operation: string, read: T | null): T {
  if (read === null) throw new ProviderAnswerError('creem', operation)
  return read
}

/** An id as a query value: refused when empty, `.` or `..`, as one that goes into a path is. */
function queryId(id: string): string {
  pathSegment(id)
  return id
}

/**
 * One page of a Creem search; the cursor is the page's number, and a
 * `next_page` that is not past it fails the page (a list that would loop). `read`
 * answers `undefined` for an item the package does not keep and `null` for
 * one it cannot read, which fails the whole page, naming the object: a
 * resync must never take "could not read" for "is not there".
 */
async function searched<T>(call: ProviderCall, operation: string, path: string, query: Record<string, string>, cursor: string | undefined, read: (item: unknown) => T | null | undefined): Promise<ProviderPage<T>> {
  const answer = await call<Search>(operation, { method: 'GET', path, query: { ...query, page_number: cursor ?? '1', page_size: PAGE_SIZE } })
  if (!Array.isArray(answer?.items)) throw new ProviderAnswerError('creem', operation)
  const items: T[] = []
  for (const item of answer.items as unknown[]) {
    const record = read(item)
    if (record === null) throw new ProviderAnswerError('creem', operation, 200, loggableId((item as Raw | null)?.id))
    if (record !== undefined) items.push(record)
  }
  const next = num(answer.pagination?.next_page)
  if (next !== null && next <= Number(cursor ?? '1')) throw new ProviderAnswerError('creem', operation)
  return { items, next: next === null ? null : String(next) }
}

/**
 * Whether Creem takes `url` as a checkout's success URL: it refuses an IP
 * host, and a port on any host but `localhost` (400 "URL must be valid",
 * checked on the sandbox on 2026-12-08). A dev server at
 * `https://app.localhost:8443` cannot be returned to.
 */
function takesSuccessUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    return false
  }
  const named = !/^[\d.]+$|^\[/.test(parsed.hostname)
  return named && (parsed.port === '' || parsed.hostname === 'localhost')
}

/**
 * Whether the query on a success URL is Creem's own: `signature` is the
 * SHA-256 hex of the other pairs as `key=value`, in the URL's order, the
 * empty and the `null` ones left out, joined by `|`, with `salt=<API key>`
 * last.
 */
async function redirectSigned(search: string | URLSearchParams, apiKey: string): Promise<boolean> {
  const query = new URLSearchParams(search)
  const signature = query.get('signature')
  if (!signature) return false
  const signedPairs = [...query].filter(([key, value]) => key !== 'signature' && value !== '' && value !== 'null').map(pair => pair.join('='))
  return constantTimeEqual(signature.toLowerCase(), await sha256Hex([...signedPairs, `salt=${apiKey}`].join('|')))
}

/**
 * The code of a refusal of Creem's. It names one in few of its bodies
 * (`subscription_has_active_discount`), and in the others says why in
 * `message` alone, a list of texts: the first one's first sentence, in the
 * shape of a code (`insufficient_balance`). One with an address in it is left out, as a code
 * is logged.
 */
function creemRefusalCode(body: unknown): string | undefined {
  const { code, message } = (body ?? {}) as { code?: unknown, message?: unknown }
  if (typeof code === 'string') return code
  const said = String(Array.isArray(message) ? message[0] ?? '' : message ?? '').split(/[.!?](?:\s|$)/)[0]!
  if (said.length > 80 || said.includes('@')) return undefined
  return said.toLowerCase().replace(/[^a-z\d]+/g, '_').replace(/^_|_$/g, '') || undefined
}

/** A call Creem's API does not offer. */
function unsupported(operation: string, hint: string): never {
  throw new BillingUnsupportedError('creem', operation, hint)
}

/** The Creem adapter. */
export function createCreemProvider({ apiKey, environment, fetch: fetchImpl, timeoutMs = TIMEOUT_MS, onRefusal }: BillingProviderOptions): BillingProvider {
  const call = providerClient('creem', BASE_URLS[environment], { 'x-api-key': apiKey }, fetchImpl, { timeoutMs, onRefusal, codeOf: creemRefusalCode })
  const get = (operation: string, path: string, query: Record<string, string>): Promise<Raw | undefined> => call<Raw | undefined>(operation, { method: 'GET', path, query })
  const subscriptionOf = (operation: string, subscriptionId: string): Promise<Raw | undefined> => get(operation, 'subscriptions', { subscription_id: queryId(subscriptionId) })
  const transactionOf = (operation: string, orderId: string): Promise<Raw | undefined> => get(operation, 'transactions', { transaction_id: queryId(orderId) })
  const getSubscription = async (subscriptionId: string): Promise<ProviderSubscription> => readAs('subscription read', readCreemSubscription(await subscriptionOf('subscription read', subscriptionId)))
  /**
   * One of Creem's subscription actions, then the subscription as it is
   * after it: read, so the answer has the shape every other read has.
   */
  const act = async (operation: string, subscriptionId: string, action: string, body?: Raw): Promise<ProviderSubscription> => {
    await call(operation, { method: 'POST', path: `subscriptions/${pathSegment(subscriptionId)}/${action}`, body })
    return getSubscription(subscriptionId)
  }

  const listProducts = () => everyPage('creem', 'product list', cursor => searched(call, 'product list', 'products/search', {}, cursor, creemProduct))
  /** The 409 of a key another product holds, with that product looked up by the key; a listing that fails leaves it unnamed. */
  const keyTaken = async (key: string | null, productId: string | undefined, cause: BillingHttpError): Promise<Error> =>
    keyTakenError(key, productId, await listProducts().then(products => products.find(each => each.key === key && each.id !== productId)?.id, () => undefined), cause)

  const emailOf = async (customerId: string): Promise<string | null> =>
    orMissing(get('customer read', 'customers', { customer_id: queryId(customerId) }).then(customer => readAs('customer read', str(customer?.email))), null)

  return {
    name: 'creem',
    environment,
    capabilities: BILLING_CAPABILITIES.creem,
    createCheckout: async (input) => {
      // A trial is the checkout's (`trial_period_days`), for an owner whose one trial is unused. Creem cannot take a
      // product's own trial off one checkout, so a subscription product that carries one is refused: it would run for everyone.
      if (input.kind === 'subscription') {
        const held = creemProduct(await get('product read', 'products', { product_id: queryId(input.productId) }))
        if (held?.trialDays) unsupported('open a checkout on a product that carries its own trial', `a trial on Creem is set per checkout, and this product runs ${held.trialDays} days for every buyer: run \`npx nuxt-backend billing sync\` to take it off.`)
      }
      // Creem's checkout takes a code, not a discount's id: the code is read from the discount.
      const discountCode = input.discountCode ?? (input.discountId ? readAs('discount read', str((await get('discount read', 'discounts', { discount_id: queryId(input.discountId) }))?.code)) : undefined)
      const created = await call<Raw | undefined>('checkout', {
        method: 'POST',
        path: 'checkouts',
        body: {
          product_id: input.productId,
          discount_code: discountCode,
          trial_period_days: input.kind === 'subscription' && input.trialDays ? input.trialDays : undefined,
          // The customer when the app knows one; else the address Creem makes one for, or finds one by. With neither, the buyer types theirs.
          customer: input.customerId ? { id: input.customerId } : input.entity.email ? { email: input.entity.email } : undefined,
          // Left out where Creem would refuse it: the buyer then lands on Creem's own page.
          success_url: takesSuccessUrl(input.successUrl) ? input.successUrl : undefined,
          metadata: { ...input.metadata, ...claimFor(input), entity_kind: input.entity.kind },
        },
      })
      return { id: readAs('checkout', str(created?.id)), url: providerUrl('creem', 'checkout', created?.checkout_url), expiresAt: null }
    },
    getCheckout: async (checkoutId) => {
      const checkout = await get('checkout read', 'checkouts', { checkout_id: queryId(checkoutId) })
      const status = readAs('checkout read', str(checkout?.status))
      if (status !== 'completed') return { status: status === 'expired' ? 'expired' : 'open', orderId: null, subscriptionId: null }
      // The order of the package is the transaction; right after a checkout, the one Creem's order names is the one that paid for it.
      return { status: 'completed', orderId: idOf((checkout?.order as Raw | null | undefined)?.transaction), subscriptionId: idOf(checkout?.subscription) }
    },
    createPortal: async (customerId) => {
      const portal = await call<Raw | undefined>('portal link', { method: 'POST', path: 'customers/billing', body: { customer_id: customerId } })
      return { url: providerUrl('creem', 'portal link', portal?.customer_portal_link) }
    },
    verifyRedirect: search => redirectSigned(search, apiKey),
    customers: {
      // Creem knows a customer by the address: it has no external id to find one by.
      find: entity => orMissing(get('customer read', 'customers', { email: entity.email }).then(found => ({ id: readAs('customer read', str(found?.id)) })), null),
      emailOf,
      known: async customerId => await emailOf(customerId) !== null,
      create: async () => unsupported('create a customer', 'Creem makes the customer at the checkout, from the address it is opened with.'),
      delete: async () => unsupported('delete a customer', 'Creem has no endpoint that deletes one: ask its support.'),
    },
    getSubscription,
    listSubscriptions: (customerId, cursor) => searched(call, 'subscription list', 'subscriptions/search', { customer_id: customerId }, cursor, readCreemSubscription),
    getOrder: async (orderId) => {
      const transaction = await transactionOf('order read', orderId)
      // A transaction names neither its product nor the entity: the subscription it paid for does.
      const subscriptionId = idOf(transaction?.subscription)
      const subscription = subscriptionId ? await subscriptionOf('order read', subscriptionId) : null
      // Charged for a plan the subscription is still moving to: no answer yet, so the delivery is sent again.
      if (subscription?.last_transaction_id === orderId && creemBehindCharge(subscription, transaction)) throw new BillingHttpError('creem', 'order read', 0, 'subscription_changing')
      return readAs('order read', creemOrder(transaction, subscription))
    },
    // Transactions, the paid ones: one request a page, so none is read with its subscription, and none names a product or an entity.
    listOrders: (customerId, cursor) => searched(call, 'order list', 'transactions/search', { customer_id: customerId }, cursor, item => creemTransactionKept(item) ? creemOrder(item) : undefined),
    // Creem switches the product at once either way: it charges the difference now, or bills the new price from the renewal. A change that waits is kept by the backend, which asks for it shortly before the period ends (billing/pipeline/planned.ts).
    // It refuses any change in a trial (`trialChanges`) and while a discount is on the subscription, even one its first payment used up (sandbox, 2026-12-29).
    changePlan: ({ subscriptionId, productId, proration }) =>
      act('plan change', subscriptionId, 'upgrade', { product_id: productId, update_behavior: proration === 'next_period' ? 'proration-none' : 'proration-charge-immediately' }),
    discountHoldsPlan: async subscriptionId => Boolean((await subscriptionOf('plan change', subscriptionId))?.discount),
    // Creem schedules no plan change: one that waits is the backend's own, taken back there.
    cancelPlanChange: getSubscription,
    cancelSubscription: (subscriptionId, options) => act('cancellation', subscriptionId, 'cancel', { mode: options?.immediately ? 'immediate' : 'scheduled' }),
    // Creem's resume is also what takes a scheduled cancellation back.
    uncancelSubscription: subscriptionId => act('uncancellation', subscriptionId, 'resume'),
    pauseSubscription: async (subscriptionId, options) => {
      if (options?.until !== undefined) unsupported('pause a subscription until a date', 'a pause on Creem lasts until it is resumed: call it without `resumesAt`.')
      return act('pause', subscriptionId, 'pause')
    },
    resumeSubscription: subscriptionId => act('resume', subscriptionId, 'resume'),
    refundOrder: async ({ orderId, amount }) => {
      if (amount !== undefined) unsupported('refund part of an order', 'Creem refunds a transaction whole: refund a part of one in its dashboard.')
      const transaction = await transactionOf('refund', orderId)
      const paid = num(transaction?.amount_paid)
      const currency = str(transaction?.currency)
      if (paid === null || !currency) throw new ProviderAnswerError('creem', 'refund')
      const answer = await call<Raw | undefined>('refund', { method: 'POST', path: 'refunds', body: { transaction_id: orderId } })
      // Creem answers a status and nothing else: no id, no amount, no time. The refund itself arrives as
      // `refund.created`, under its own id, once it succeeded: until then this is the transaction's open refund.
      const refund: Refund = { id: orderId, kind: 'refund', orderId, status: creemRefundStatus(answer?.status) === 'failed' ? 'failed' : 'pending', amount: paid - (num(transaction?.refunded_amount) ?? 0), currency: currency.toLowerCase(), reason: null, createdAt: Date.now(), updatedAt: null }
      return refund
    },
    getRefund: async () => unsupported('read a refund or a dispute', 'Creem\'s API reads neither by id: `refund.created` and `dispute.created` carry all there is.'),
    getInvoice: async () => unsupported('read an invoice', 'Creem emails each receipt and lists invoices in its customer portal.'),
    catalog: {
      list: listProducts,
      // A held product is updated by its id (`PATCH`), which also gives one made in the dashboard its catalog key as
      // `external_id`; a new one is created, Creem's `POST` keying it by `external_id`.
      upsert: async ({ id: productId, ...product }) => {
        const body = creemProductBody(product, productId ? 'update' : 'create')
        // Creem replaces `metadata` whole: a held product keeps its own keys beside the catalog's.
        if (productId) body.metadata = { ...stringMetadata((await get('product read', 'products', { product_id: queryId(productId) }))?.metadata), key: product.key }
        try {
          return readAs('product write', creemProduct(productId
            ? await call('product write', { method: 'PATCH', path: `products/${pathSegment(productId)}`, body })
            : await call('product write', { method: 'POST', path: 'products', body })))
        }
        catch (error) {
          if (error instanceof BillingHttpError && error.statusCode === 409) throw await keyTaken(product.key, productId, error)
          throw error
        }
      },
      archive: async (productId) => {
        await call('product archive', { method: 'PATCH', path: `products/${pathSegment(productId)}`, body: { status: 'archived' } })
      },
    },
    discounts: creemDiscounts({
      call,
      list: () => everyPage('creem', 'discount list', cursor => searched(call, 'discount list', 'discounts/search', {}, cursor, readCreemDiscount)),
    }),
    verifyWebhook: async (body, headers, secrets, now = Date.now()) => {
      const verified = await verifyCreemDelivery(body, headers, secrets, now)
      return verified && { provider: 'creem', deliveryId: verified.deliveryId, sentAt: verified.sentAt, ordering: 'timestamp', events: creemEvents(verified.payload) }
    },
  }
}
