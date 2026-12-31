import { BILLING_CAPABILITIES } from '../capabilities.js'
import { claimFor, ENTITY_METADATA_KEY, millis, num, pathSegment, providerClient, providerUrl, sameAddress, sameUrl, str, strs } from '../http.js'
import type { BillingProvider, BillingProviderOptions } from '../provider.js'
import type { ProviderEntity, ProviderOrder, Refund, ProviderSubscription } from '../records.js'
import { BillingHttpError, BillingUnsupportedError } from '../types.js'
import { type PolarCatalog, polarCatalog } from './catalog.js'
import { everyPolarPage, notFound, type Page, pageOf, type Raw, readAs } from './pages.js'
import { polarDispute, polarEvent, polarOrder, polarOrderPaid, polarRefund, polarSubscription } from './read.js'
import { olderVersion, versionedFetch } from './version.js'
import { verifyPolarSignature } from './webhook.js'

export { POLAR_READ_EVENTS } from './read.js'

// Polar: a merchant of record. One adapter among four, over `fetch`: no
// `@polar-sh/sdk`, no `@convex-dev/polar` component.
//
// - API: https://docs.polar.sh/api-reference, under `/v1` on
//   `sandbox-api.polar.sh` and `api.polar.sh`. Lists are pages
//   (`page`, `limit`, `pagination.max_page`). Polar dates its API: every
//   request names one version (version.ts), a webhook endpoint keeps the one
//   it was made with, and every delivery says which (`api_version`:
//   `2026-04` and `2026-10` on the sandbox). The fields read here are in
//   both, and in `2027-01`.
// - Webhooks: Standard Webhooks, under either reading of the secret
//   (webhook.ts). A delivery is `{ type, timestamp, data }`, `data` the
//   object as the API returns it.
// - Ordering: every object carries `modified_at` (`null` until first
//   modified: `created_at` then). Events sent for one change carry the same
//   one, so they read as one state and its repeats.
// - The entity is the customer's `external_id`, carried by every
//   subscription and order: set by the customer made before its first
//   checkout. A checkout that names no customer (`external_customer_id`)
//   is only for a buyer no address is known for: Polar then looks for the
//   customer by the address typed there, and may find another person's.
// - A workspace's customer is a `team`, with its owner as a member and no
//   email of its own. An individual customer is known by the address too,
//   and one customer holds one subscription by default: the second workspace
//   of a person would be refused ("You already have an active subscription.").
// - A handler has ten seconds; an endpoint is disabled after ten
//   deliveries fail in a row.
// - No idempotency key on any create: a write that got no answer is not
//   sent again (`retryable` says a request may pass later, never that it is
//   safe to repeat), and the delivery says what happened.

const BASE_URLS = { sandbox: 'https://sandbox-api.polar.sh/v1/', production: 'https://api.polar.sh/v1/' } as const

/** Ten seconds: what Polar gives a webhook handler, and so the most one request made for a delivery may take. */
const TIMEOUT_MS = 10_000

/** A record read from a listed object, with the id the list holds it under: a refund that carries a dispute reads under the dispute's. */
const withId = <T>(item: unknown, read: T | null): { listedId: string | null, read: T } | null => read === null ? null : { listedId: str((item as Raw | null)?.id), read }

/** Polar's own refund reasons; anything else is sent as `other`, with the text as the comment. */
const REFUND_REASONS = new Set(['duplicate', 'fraudulent', 'customer_request', 'service_disruption', 'satisfaction_guarantee', 'dispute_prevention', 'other'])

/** The Polar adapter, with what it has beyond the calls every provider answers. */
export interface PolarProvider extends Omit<BillingProvider, keyof PolarCatalog>, PolarCatalog {
  readonly webhooks: NonNullable<BillingProvider['webhooks']>
  readonly customers: BillingProvider['customers'] & Required<Pick<BillingProvider['customers'], 'known'>>
}

/** The Polar adapter. */
export function createPolarProvider({ apiKey, environment, fetch: fetchImpl, timeoutMs = TIMEOUT_MS, onRefusal }: BillingProviderOptions): PolarProvider {
  const versioned = versionedFetch(fetchImpl)
  const call = providerClient('polar', BASE_URLS[environment], { authorization: `Bearer ${apiKey}` }, versioned.fetch, { timeoutMs, onRefusal })
  const id = pathSegment
  const patchSubscription = async (operation: string, subscriptionId: string, body: Raw): Promise<ProviderSubscription> =>
    readAs(operation, polarSubscription(await call(operation, { method: 'PATCH', path: `subscriptions/${id(subscriptionId)}`, body })))
  const getOrder = async (orderId: string): Promise<Raw> => await call<Raw>('order read', { method: 'GET', path: `orders/${id(orderId)}` }) ?? {}
  const endpointAt = async (url: string): Promise<Raw | undefined> => {
    const endpoints = await everyPolarPage(call, { operation: 'webhook endpoint list', path: 'webhooks/endpoints', read: item => item as Raw | null })
    return endpoints.find(endpoint => sameUrl(endpoint.url, url))
  }

  /** What an entity's customer is made with: a person's address, or, for a `team`, its name and the owner who answers for it. Polar takes 256 characters of a name. */
  const customerOf = ({ email, name, owner = { email } }: ProviderEntity, team: boolean): Raw => {
    const person = { email: owner.email, name: owner.name?.slice(0, 256) || undefined }
    return team ? { type: 'team', name: name?.slice(0, 256) || undefined, owner: person } : person
  }

  const patchEndpoint = (endpointId: string, body: Raw) => call<Raw>('webhook endpoint update', { method: 'PATCH', path: `webhooks/endpoints/${id(endpointId)}`, body })

  const customers: PolarProvider['customers'] = {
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
      const make = async (team: boolean) => {
        const created = await call<Raw>('customer creation', { method: 'POST', path: 'customers/', body: { external_id: entity.id, ...customerOf(entity, team), metadata: { [ENTITY_METADATA_KEY]: entity.id, kind: entity.kind } } })
        return { id: readAs('customer creation', str(created?.id)) }
      }
      try {
        return await make(entity.kind === 'workspace')
      }
      catch (error) {
        if (!(error instanceof BillingHttpError) || error.retryable) throw error
        const existing = await customers.find(entity)
        if (existing) return existing
        // Another customer holds the person's address (one who paid through a payment link, an earlier account's): never theirs to share. A team has no address of its own.
        if (entity.kind === 'user') return await make(true)
        throw error
      }
    },
    handOver: async (customerId, { email, name, from }) => {
      const path = `customers/${id(customerId)}`
      const person = { email, name: name?.slice(0, 256) || undefined }
      const customer = await call<Raw>('customer read', { method: 'GET', path })
      if (customer?.type !== 'team') {
        if (sameAddress(customer?.email, from)) await call('customer hand-over', { method: 'PATCH', path, body: person })
        return
      }
      const listed = await call<Page>('customer members', { method: 'GET', path: `${path}/members`, query: { limit: 100 } })
      const members = (Array.isArray(listed?.items) ? listed.items : []) as Raw[]
      const owner = members.find(member => member.role === 'owner')
      // A team holds an address once: a member of it already becomes the owner, anyone else takes the owner's place.
      const held = members.find(member => sameAddress(member.email, email))
      const member = held ?? owner
      if (!member || held === owner) return
      await call('customer hand-over', { method: 'PATCH', path: `${path}/members/${id(readAs('customer members', str(member.id)))}`, body: held ? { role: 'owner' } : person })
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
      // One no address is known for stays Polar's to make, from what the buyer types. A person's is their account's own (`owner`), never one a client sent to prefill.
      const { entity } = input
      const known = Boolean(entity.owner?.email || (entity.kind === 'workspace' && entity.email))
      const customerId = input.customerId ?? (known ? (await customers.create(entity, `customer:${entity.id}`)).id : undefined)
      const created = await call<Raw>('checkout', {
        method: 'POST',
        path: 'checkouts/',
        body: {
          products: [input.productId],
          // The customer when there is one; else the entity's id, which Polar makes the new customer's external id.
          ...(customerId ? { customer_id: customerId } : { external_customer_id: input.entity.id, customer_email: input.entity.email, customer_name: input.name }),
          success_url: input.successUrl,
          discount_id: input.discountId,
          // A code applied up front needs codes allowed on the session it is applied to.
          allow_discount_codes: input.discountCode ? true : input.allowDiscountCodes ?? true,
          ...(input.trialDays ? { allow_trial: true, trial_interval: 'day', trial_interval_count: input.trialDays } : { allow_trial: false }),
          currency: input.currency,
          locale: input.locale,
          customer_ip_address: input.customerIpAddress,
          metadata: { ...input.metadata, ...claimFor(input) },
        },
      })
      const checkout = { id: readAs('checkout', str(created?.id)), url: providerUrl('polar', 'checkout', created?.url), expiresAt: millis(created?.expires_at) }
      const secret = str(created?.client_secret)
      // A code is applied as the buyer would type it: Polar checks it, and a refusal fails the call.
      // A discount by id is on the session already, its limit per customer unchecked until the buyer pays: an update that changes nothing has Polar check it now.
      if ((input.discountCode || input.discountId) && secret) await call('checkout discount', { method: 'PATCH', path: `checkouts/client/${id(secret)}`, body: input.discountCode ? { discount_code: input.discountCode } : {} })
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
      // A team's session names one of its members: the owner's, which an individual customer has too. A person's customer may be either (customers.create).
      const owners = await call<Page>('customer owner', { method: 'GET', path: `customers/${id(customerId)}/members`, query: { role: 'owner', limit: 1 } })
      const owner = (Array.isArray(owners?.items) ? owners.items[0] : undefined) as Raw | undefined
      const session = await call<Raw>('portal session', { method: 'POST', path: 'customer-sessions/', body: { customer_id: customerId, member_id: str(owner?.id) ?? undefined, return_url: options?.returnUrl } })
      return { url: providerUrl('polar', 'portal session', session?.customer_portal_url) }
    },
    verifyRedirect: async () => {
      throw new BillingUnsupportedError('polar', 'verify a checkout redirect', 'Polar signs nothing on the success URL: read the checkout back by its id.')
    },
    customers,
    getSubscription: async subscriptionId => readAs('subscription read', polarSubscription(await call('subscription read', { method: 'GET', path: `subscriptions/${id(subscriptionId)}` }))),
    listSubscriptions: (customerId, cursor) => pageOf(call, { operation: 'subscription list', path: 'subscriptions/', query: { customer_id: customerId }, read: polarSubscription }, cursor),
    getOrder: async orderId => readAs('order read', polarOrder(await getOrder(orderId))),
    // Paid ones only: a pending or void order of the list is nothing the package keeps.
    listOrders: (customerId, cursor) => pageOf<ProviderOrder>(call, { operation: 'order list', path: 'orders/', query: { customer_id: customerId }, read: polarOrder, keep: polarOrderPaid }, cursor),
    // A trial the change ends is ended by the same call: Polar then charges at once, and a declined card (402) leaves the plan and its trial as they were.
    // Left to end by itself, it is charged some 15 minutes after Polar called the new plan active (sandbox, 2026-12-30).
    changePlan: ({ subscriptionId, productId, proration, trial }) => patchSubscription('plan change', subscriptionId, { product_id: productId, proration_behavior: proration === 'immediately' ? 'invoice' : 'next_period', trial_end: trial === 'end' ? 'now' : undefined }),
    cancelPlanChange: subscriptionId => patchSubscription('plan change cancellation', subscriptionId, { pending_update: null }),
    cancelSubscription: (subscriptionId, options) => patchSubscription('cancellation', subscriptionId, {
      ...(options?.immediately ? { revoke: true } : { cancel_at_period_end: true }),
      customer_cancellation_reason: options?.reason,
      customer_cancellation_comment: options?.comment,
    }),
    uncancelSubscription: subscriptionId => patchSubscription('uncancellation', subscriptionId, { cancel_at_period_end: false }),
    // At the period's end, until the date: Polar keeps the subscription `active` until the period is over.
    pauseSubscription: async (subscriptionId, options) => {
      if (options?.until === undefined) throw new BillingUnsupportedError('polar', 'pause a subscription with no date', 'pass `until`: a pause on Polar ends on a date.')
      return patchSubscription('pause', subscriptionId, { pause_at_period_end: true, resumes_at: new Date(options.until).toISOString() })
    },
    // Polar resumes only a paused subscription; one still running has its pause taken back.
    resumeSubscription: (subscriptionId, options) => patchSubscription('resume', subscriptionId, options?.scheduled ? { pause_at_period_end: false } : { resume: true }),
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
    // A refund made to prevent a dispute reads as that dispute: no refund of the merchant's.
    listRefunds: async orderId => (await everyPolarPage(call, { operation: 'refund list', path: 'refunds/', query: { order_id: orderId }, read: polarRefund })).filter(refund => refund.kind === 'refund'),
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
    ...polarCatalog(call),
    webhooks: {
      find: async (url) => {
        const endpoint = await endpointAt(url)
        if (!endpoint) return null
        const wanted = versioned.version()
        return {
          id: readAs('webhook endpoint list', str(endpoint.id)),
          enabled: endpoint.enabled !== false,
          events: strs(endpoint.events),
          // Polar shows a secret only as it makes one: a read answers an empty one, and none from 2027-01 on.
          secret: str(endpoint.secret),
          ...(wanted && olderVersion(endpoint.api_version, wanted) ? { outdated: { from: endpoint.api_version, to: wanted } } : {}),
        }
      },
      ensure: async (url, events) => {
        const existing = await endpointAt(url)
        const endpoint = existing
          // One in a later version than the adapter's was put there by hand, and stays.
          ? await patchEndpoint(String(existing.id), { events, enabled: true, api_version: olderVersion(existing.api_version, versioned.version()) ? versioned.version() : undefined })
          : await call<Raw>('webhook endpoint creation', { method: 'POST', path: 'webhooks/endpoints', body: { url, format: 'raw', events, api_version: versioned.version() } })
        return { id: readAs('webhook endpoint write', str(endpoint?.id)), secret: str(endpoint?.secret) }
      },
      update: async (endpointId, change) => {
        await patchEndpoint(endpointId, change)
      },
    },
    usage: {
      // One way, ledger to meter. `external_id` is the ledger entry's id: Polar drops an event it already holds.
      ingest: async (records) => {
        if (records.length === 0) return
        await call('usage report', {
          method: 'POST',
          path: 'events/ingest',
          body: { events: records.map(record => ({ name: record.meter, customer_id: record.customerId, external_id: record.id, timestamp: new Date(record.at).toISOString(), metadata: { ...record.metadata, ...(record.property ? { [record.property]: record.units } : {}) } })) },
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
