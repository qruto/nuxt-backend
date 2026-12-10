import { BILLING_CAPABILITIES } from '../capabilities.js'
import { constantTimeEqual, ENTITY_METADATA_KEY, idOf, loggableId, num, pathSegment, providerClient, providerUrl, sha256Hex, str } from '../http.js'
import type { ProviderCall } from '../http.js'
import type { BillingProvider, BillingProviderOptions, ProviderPage, ProviderProduct } from '../provider.js'
import type { Refund, Subscription } from '../records.js'
import { ProviderAnswerError, ProviderHttpError, ProviderUnsupportedError } from '../types.js'
import { creemEvents, creemOrder, creemProduct, creemRefundStatus, readCreemSubscription, creemTransactionKept } from './read.js'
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

/** The record a reader made of an answer, or the failure of an answer it could not read. */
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
 * One page of a Creem search; the cursor is the page's number. `read`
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

/** A call Creem's API does not offer. */
function unsupported(operation: string, hint: string): never {
  throw new ProviderUnsupportedError('creem', operation, hint)
}

/** The Creem adapter. */
export function createCreemProvider({ apiKey, environment, fetch: fetchImpl, timeoutMs = TIMEOUT_MS }: BillingProviderOptions): BillingProvider {
  const call = providerClient('creem', BASE_URLS[environment], { 'x-api-key': apiKey }, fetchImpl, { timeoutMs })
  const get = (operation: string, path: string, query: Record<string, string>): Promise<Raw | undefined> => call<Raw | undefined>(operation, { method: 'GET', path, query })
  const subscriptionOf = (operation: string, subscriptionId: string): Promise<Raw | undefined> => get(operation, 'subscriptions', { subscription_id: queryId(subscriptionId) })
  const transactionOf = (operation: string, orderId: string): Promise<Raw | undefined> => get(operation, 'transactions', { transaction_id: queryId(orderId) })
  const getSubscription = async (subscriptionId: string): Promise<Subscription> => readAs('subscription read', readCreemSubscription(await subscriptionOf('subscription read', subscriptionId)))
  /**
   * One of Creem's subscription actions, then the subscription as it is
   * after it: read, so the answer has the shape every other read has.
   */
  const act = async (operation: string, subscriptionId: string, action: string, body?: Raw): Promise<Subscription> => {
    await call(operation, { method: 'POST', path: `subscriptions/${pathSegment(subscriptionId)}/${action}`, body })
    return getSubscription(subscriptionId)
  }

  return {
    name: 'creem',
    environment,
    capabilities: BILLING_CAPABILITIES.creem,
    createCheckout: async (input) => {
      if (input.trialDays) unsupported('open a checkout with trial days', 'a trial on Creem is the product\'s own (`trial_period_days`): set it on the product.')
      // Creem's checkout takes a code, not a discount's id: the code is read from the discount.
      const discountCode = input.discountCode ?? (input.discountId ? readAs('discount read', str((await get('discount read', 'discounts', { discount_id: queryId(input.discountId) }))?.code)) : undefined)
      const created = await call<Raw | undefined>('checkout', {
        method: 'POST',
        path: 'checkouts',
        body: {
          product_id: input.productId,
          discount_code: discountCode,
          // The customer when the app knows one; else the address Creem makes one for, or finds one by.
          customer: input.customerId ? { id: input.customerId } : { email: input.entity.email },
          // Left out where Creem would refuse it: the buyer then lands on Creem's own page.
          success_url: takesSuccessUrl(input.successUrl) ? input.successUrl : undefined,
          metadata: { ...input.metadata, [ENTITY_METADATA_KEY]: input.entity.id, entity_kind: input.entity.kind },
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
      find: async (entity) => {
        try {
          const found = await get('customer read', 'customers', { email: entity.email })
          return { id: readAs('customer read', str(found?.id)) }
        }
        catch (error) {
          if (error instanceof ProviderHttpError && error.statusCode === 404) return null
          throw error
        }
      },
      create: async () => unsupported('create a customer', 'Creem makes the customer at the checkout, from the address it is opened with.'),
      delete: async () => unsupported('delete a customer', 'Creem has no endpoint that deletes one: ask its support.'),
    },
    getSubscription,
    listSubscriptions: (customerId, cursor) => searched(call, 'subscription list', 'subscriptions/search', { customer_id: customerId }, cursor, readCreemSubscription),
    getOrder: async (orderId) => {
      const transaction = await transactionOf('order read', orderId)
      // A transaction names neither its product nor the entity: the subscription it paid for does.
      const subscriptionId = idOf(transaction?.subscription)
      return readAs('order read', creemOrder(transaction, subscriptionId ? await subscriptionOf('order read', subscriptionId) : null))
    },
    // Transactions, the paid ones: one request a page, so none is read with its subscription, and none names a product or an entity.
    listOrders: (customerId, cursor) => searched(call, 'order list', 'transactions/search', { customer_id: customerId }, cursor, item => creemTransactionKept(item) ? creemOrder(item) : undefined),
    // Creem switches the product at once either way: it charges the difference now, or bills the new price from the renewal.
    changePlan: ({ subscriptionId, productId, proration }) => act('plan change', subscriptionId, 'upgrade', { product_id: productId, update_behavior: proration === 'immediately' ? 'proration-charge-immediately' : 'proration-none' }),
    // Creem schedules no plan change: there is never one to take back.
    cancelPlanChange: getSubscription,
    cancelSubscription: (subscriptionId, options) => act('cancellation', subscriptionId, 'cancel', { mode: options?.immediately ? 'immediate' : 'scheduled' }),
    // Creem's resume is also what takes a scheduled cancellation back.
    uncancelSubscription: subscriptionId => act('uncancellation', subscriptionId, 'resume'),
    pauseSubscription: async (subscriptionId, options) => {
      if (options?.until !== undefined) unsupported('pause a subscription until a date', 'a pause on Creem lasts until it is resumed: call it without `until`.')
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
      list: async () => {
        const products: ProviderProduct[] = []
        let cursor: string | undefined
        do {
          const page = await searched(call, 'product list', 'products/search', {}, cursor, creemProduct)
          products.push(...page.items)
          cursor = page.next ?? undefined
        } while (cursor)
        return products
      },
      upsert: async () => unsupported('write a product', 'the adapter reads Creem\'s catalog and does not write it: make the product in Creem\'s dashboard.'),
      archive: async () => unsupported('archive a product', 'the adapter reads Creem\'s catalog and does not write it: archive the product in Creem\'s dashboard.'),
    },
    verifyWebhook: async (body, headers, secrets, now = Date.now()) => {
      const verified = await verifyCreemDelivery(body, headers, secrets, now)
      return verified && { provider: 'creem', deliveryId: verified.deliveryId, sentAt: verified.sentAt, ordering: 'timestamp', events: creemEvents(verified.payload) }
    },
  }
}
