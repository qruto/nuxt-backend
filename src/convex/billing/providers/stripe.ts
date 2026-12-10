import { constantTimeEqual, ENTITY_METADATA_KEY, hmacSha256Hex, idOf, millis, num, providerClient, str, stringMetadata, stripeForm } from './http.js'
import { backendError } from '../../core/errors.js'
import { PROVIDER_CAPABILITIES } from './capabilities.js'
import type {
  CheckoutRequest,
  CommerceProvider,
  InvoiceAnswer,
  NeutralBillingEvent,
  NeutralOrder,
  NeutralRefund,
  NeutralSubscription,
  NeutralSubscriptionStatus,
  ProviderOptions,
  VerifiedDelivery,
} from './types.js'
import { ProviderHttpError, ProviderUnsupportedError } from './types.js'

// Stripe Managed Payments: Stripe sells as merchant of record through its
// Checkout, with `managed_payments[enabled]=true` on every session. Stripe
// then calculates, collects, files and remits sales tax and VAT, sends the
// receipts and invoices (from Link), and answers payment support and
// disputes. Each product needs a tax code Stripe marks "Eligible for Managed
// Payments"; `billing doctor` cannot check that for you yet.
// https://docs.stripe.com/payments/managed-payments/set-up

/**
 * The API version every request pins. `2026-04-22.dahlia` is the first that
 * types `managed_payments` on Checkout Sessions, Payment Links and
 * Subscriptions. Set the webhook endpoint to the same version, or the
 * deliveries keep an older shape.
 */
export const STRIPE_API_VERSION = '2026-04-22.dahlia'

/** How far a delivery's `t=` may be from now, in seconds: Stripe's own default tolerance. */
export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300

const STRIPE_STATUSES: Readonly<Record<string, NeutralSubscriptionStatus>> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  paused: 'paused',
  canceled: 'ended',
  incomplete: 'incomplete',
  incomplete_expired: 'ended',
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the provider's JSON, read field by field */

/**
 * The plan change a subscription's schedule holds for later: the first
 * phase after the one running now whose price is another. `undefined` when
 * the schedule is named by id only (a webhook's), so nothing can be said.
 */
function scheduledChangeOf(subscription: any, price: string | null, now = Date.now()): NeutralSubscription['scheduledChange'] {
  const schedule = subscription.schedule
  if (schedule === null || schedule === undefined) return null
  if (typeof schedule !== 'object') return undefined
  const phases: any[] = Array.isArray(schedule.phases) ? schedule.phases : []
  // By the schedule's own clock where it says (a phase starts once the running one ends), which a test clock moves ahead of ours.
  const runningEnd = num(schedule.current_phase?.end_date)
  const next = phases.find(phase => (runningEnd === null ? (num(phase.start_date) ?? 0) * 1000 > now : (num(phase.start_date) ?? 0) >= runningEnd) && idOf(phase.items?.[0]?.price) !== price)
  const productId = idOf(next?.items?.[0]?.price)
  return productId ? { productId, appliesAt: num(next.start_date)! * 1000 } : null
}

/** What both phases of a scheduled change carry from the subscription: its currency, its metadata and its discounts. */
function sharedPhase(subscription: any, current: any): Record<string, unknown> {
  const discounts = (Array.isArray(subscription.discounts) ? subscription.discounts : []).flatMap((discount: unknown) => idOf(discount) ?? [])
  return {
    currency: str(current?.currency) ?? str(subscription.currency) ?? undefined,
    metadata: stringMetadata(subscription.metadata),
    ...(discounts.length > 0 ? { discounts: discounts.map((discount: string) => ({ discount })) } : {}),
  }
}

/** The phase of a subscription schedule running now: the one its `current_phase` starts, else its first. */
function runningPhase(schedule: any): any {
  const phases: any[] = Array.isArray(schedule.phases) ? schedule.phases : []
  return phases.find(phase => phase.start_date === schedule.current_phase?.start_date) ?? phases[0]
}

/**
 * A schedule's phases for a change at the period's end: the price running
 * now until the period ends, then `next.price` for a period of its own
 * interval. The subscription's metadata (its billing entity), currency
 * and discounts ride on both, and a trial runs on to its end: Stripe unsets
 * what a phase leaves out, and a schedule made from the subscription
 * copied them into the running phase.
 */
function changePhases(subscription: any, schedule: any, next: { price: string, quantity: number | undefined, recurring: any }): unknown[] {
  const item = subscription.items?.data?.[0]
  const current = runningPhase(schedule)
  const count = num(item?.quantity) ?? 1
  const shared = sharedPhase(subscription, current)
  const trialEnd = subscription.status === 'trialing' ? num(subscription.trial_end) : null
  const periodEnd = num(item?.current_period_end) ?? num(subscription.current_period_end) ?? schedule.current_phase?.end_date
  return [
    { items: [{ price: idOf(item?.price), quantity: count }], start_date: schedule.current_phase?.start_date ?? current?.start_date, end_date: periodEnd, ...(trialEnd === null ? {} : { trial_end: trialEnd }), ...shared },
    { items: [{ price: next.price, quantity: next.quantity ?? count }], duration: { interval: next.recurring?.interval ?? 'month', interval_count: next.recurring?.interval_count ?? 1 }, proration_behavior: 'none', ...shared },
  ]
}

/** A price's `unit_amount` is in its own currency; one it is billed in besides is in its `currency_options`. */
function billedUnitAmount(price: any, currency: string | undefined): number | null {
  const priceCurrency = str(price?.currency)?.toLowerCase()
  return !currency || !priceCurrency || priceCurrency === currency ? num(price?.unit_amount) : num(price?.currency_options?.[currency]?.unit_amount)
}

/** A Stripe subscription in neutral words. The period end moved onto the items in `2025-03-31.basil`; both places are read. */
export function stripeSubscription(subscription: any): NeutralSubscription {
  const item = subscription.items?.data?.[0]
  const metadata = stringMetadata(subscription.metadata)
  const price = idOf(item?.price) ?? idOf(item?.plan)
  const currency = str(subscription.currency)?.toLowerCase()
  const unitAmount = billedUnitAmount(item?.price, currency)
  const scheduledChange = scheduledChangeOf(subscription, price)
  return {
    id: String(subscription.id),
    customerId: idOf(subscription.customer),
    entityId: metadata[ENTITY_METADATA_KEY] ?? null,
    productId: price,
    status: STRIPE_STATUSES[subscription.status] ?? 'incomplete',
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end) || num(subscription.cancel_at) !== null,
    currentPeriodStart: millis(item?.current_period_start ?? subscription.current_period_start, 'seconds'),
    currentPeriodEnd: millis(item?.current_period_end ?? subscription.current_period_end, 'seconds'),
    // The price Stripe bills each renewal, in the currency it is set in (Adaptive Pricing converts it for the buyer at payment).
    ...(unitAmount === null ? {} : { amount: unitAmount * (num(item?.quantity) ?? 1) }),
    ...(currency ? { currency } : {}),
    ...(scheduledChange === undefined ? {} : { scheduledChange }),
    metadata,
  }
}

/** The subscription an invoice bills: under `parent.subscription_details` since basil, on the invoice before it. */
function invoiceSubscription(invoice: any): { id: string | null, metadata: Record<string, string> } {
  const details = invoice.parent?.subscription_details
  return {
    id: idOf(details?.subscription) ?? idOf(invoice.subscription),
    metadata: { ...stringMetadata(invoice.metadata), ...stringMetadata(details?.metadata) },
  }
}

/**
 * The line an invoice charges for: a plan change's invoice lists the
 * unused time on the old price first, as a credit, so the first line that
 * charges something names the price paid for, else the first line (a
 * trial's $0 charge).
 */
function chargedLine(invoice: any): any {
  const lines: any[] = Array.isArray(invoice.lines?.data) ? invoice.lines.data : []
  return lines.find(line => (num(line.amount) ?? 0) > 0) ?? lines[0]
}

/** A paid subscription invoice (a subscription's charge) as an order: the invoice id is the order id. */
export function stripeInvoiceOrder(invoice: any): NeutralOrder {
  const line = chargedLine(invoice)
  const { id: subscriptionId, metadata } = invoiceSubscription(invoice)
  const taxes = Array.isArray(invoice.total_taxes) ? invoice.total_taxes.reduce((sum: number, tax: any) => sum + (num(tax.amount) ?? 0), 0) : num(invoice.tax)
  return {
    id: String(invoice.id),
    customerId: idOf(invoice.customer),
    entityId: metadata[ENTITY_METADATA_KEY] ?? null,
    productId: str(line?.pricing?.price_details?.price) ?? idOf(line?.price),
    subscriptionId,
    amount: num(invoice.amount_paid) ?? 0,
    taxAmount: taxes ?? null,
    currency: String(invoice.currency ?? '').toLowerCase(),
    metadata,
  }
}

/** A paid one-time Checkout Session as an order: its PaymentIntent is the order id, which a refund names. */
export function stripeSessionOrder(session: any): NeutralOrder {
  const metadata = stringMetadata(session.metadata)
  return {
    id: idOf(session.payment_intent) ?? String(session.id),
    customerId: idOf(session.customer),
    entityId: metadata[ENTITY_METADATA_KEY] ?? str(session.client_reference_id),
    productId: metadata.product_id ?? null,
    subscriptionId: null,
    amount: num(session.amount_total) ?? 0,
    taxAmount: num(session.total_details?.amount_tax),
    currency: String(session.currency ?? '').toLowerCase(),
    metadata,
  }
}

function stripeRefund(refund: any): NeutralRefund {
  return {
    id: String(refund.id),
    orderId: idOf(refund.payment_intent) ?? idOf(refund.charge),
    subscriptionId: null,
    amount: num(refund.amount),
    currency: str(refund.currency)?.toLowerCase() ?? null,
    status: refund.status === 'succeeded' ? 'succeeded' : refund.status === 'failed' || refund.status === 'canceled' ? 'failed' : 'pending',
  }
}

/** A verified Stripe event in neutral words. */
export function readStripeEvent(event: any): NeutralBillingEvent {
  const providerType = String(event.type)
  const object = event.data?.object ?? {}
  switch (providerType) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      // A subscription's first charge arrives as `invoice.paid`, so only a
      // paid one-time session is an order here; an async method (a bank
      // debit) completes unpaid and pays later.
      return object.mode === 'payment' && object.payment_status === 'paid'
        ? { type: 'order.paid', order: stripeSessionOrder(object), providerType }
        : { type: 'ignored', providerType }
    case 'invoice.paid': {
      // Managed Payments invoices a one-time Checkout payment too
      // (`billing_reason: manual`, no subscription): its session is the
      // order, so only a subscription's invoice is one here.
      const order = stripeInvoiceOrder(object)
      return order.subscriptionId ? { type: 'order.paid', order, providerType } : { type: 'ignored', providerType }
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed': {
      const at = millis(event.created, 'seconds')
      return { type: 'subscription.updated', subscription: { ...stripeSubscription(object), ...(at === null ? {} : { observedAt: at }) }, providerType }
    }
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
      return { type: 'order.refunded', refund: stripeRefund(object), providerType }
    case 'charge.dispute.created':
      return { type: 'order.disputed', orderId: idOf(object.payment_intent) ?? idOf(object.charge), subscriptionId: null, providerType }
    default:
      return { type: 'ignored', providerType }
  }
}

/**
 * Whether `header` (`Stripe-Signature: t=…,v1=…[,v1=…]`) signs `body` under
 * one of `secrets` within the tolerance. Stripe keys the HMAC with the whole
 * `whsec_…` string and signs `${t}.${body}`; a rotation sends one `v1` per
 * live secret.
 */
export async function verifyStripeSignature(body: string, header: string | null, secrets: readonly string[], now = Date.now()): Promise<boolean> {
  if (!header) return false
  let timestamp: string | undefined
  const signatures: string[] = []
  for (const part of header.split(',')) {
    const [key, value] = part.split('=', 2)
    if (key?.trim() === 't') timestamp = value?.trim()
    else if (key?.trim() === 'v1' && value) signatures.push(value.trim())
  }
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || signatures.length === 0) return false
  if (Math.abs(now / 1000 - Number(timestamp)) > STRIPE_WEBHOOK_TOLERANCE_SECONDS) return false
  for (const secret of secrets) {
    if (!secret) continue
    const expected = await hmacSha256Hex(secret, `${timestamp}.${body}`)
    if (signatures.some(signature => constantTimeEqual(signature, expected))) return true
  }
  return false
}

/** The Stripe Managed Payments adapter. */
export function createStripeProvider({ apiKey, environment, fetch: fetchImpl }: ProviderOptions): CommerceProvider {
  // Stripe has one host; a test key (`sk_test_…`) is its sandbox.
  const call = providerClient('stripe', 'https://api.stripe.com/v1', {
    'authorization': `Bearer ${apiKey}`,
    'stripe-version': STRIPE_API_VERSION,
  }, fetchImpl)

  /** A promotion code's id, from the code a buyer typed: Checkout takes ids only. */
  const promotionCodeId = async (code: string): Promise<string> => {
    const found = await call<{ data: Array<{ id: string }> }>('promotion code lookup', { method: 'GET', path: 'promotion_codes', query: { code, active: true, limit: 1 } })
    const id = found.data[0]?.id
    if (!id) throw new Error(`[nuxt-backend] Stripe has no active promotion code "${code}".`)
    return id
  }

  const createCheckout = async (request: CheckoutRequest) => {
    const metadata = { ...request.metadata, [ENTITY_METADATA_KEY]: request.customer.entityId, product_id: request.productId }
    const subscription = request.kind === 'subscription'
    const session = await call<{ id: string, url: string }>('checkout', {
      method: 'POST',
      path: 'checkout/sessions',
      headers: request.idempotencyKey ? { 'idempotency-key': request.idempotencyKey } : undefined,
      body: stripeForm({
        mode: subscription ? 'subscription' : 'payment',
        managed_payments: { enabled: true },
        line_items: [{ price: request.productId, quantity: request.quantity ?? 1 }],
        success_url: request.successUrl,
        cancel_url: request.cancelUrl,
        client_reference_id: request.customer.entityId,
        customer: request.customer.providerCustomerId,
        customer_email: request.customer.providerCustomerId ? undefined : request.customer.email,
        // A one-time buyer needs a customer for the portal and for their receipts later.
        customer_creation: subscription || request.customer.providerCustomerId ? undefined : 'always',
        locale: request.locale,
        metadata,
        discounts: request.discountCode ? [{ promotion_code: await promotionCodeId(request.discountCode) }] : undefined,
        subscription_data: subscription ? { metadata, trial_period_days: request.trialDays } : undefined,
        payment_intent_data: subscription ? undefined : { metadata },
      }),
    })
    return { id: session.id, url: session.url }
  }

  /**
   * The subscription as Stripe holds it, its schedule read whole for the
   * change it holds, and its price with the `currency_options` Stripe returns
   * only when asked, for the amount it bills in another currency.
   */
  const readSubscription = (subscriptionId: string) =>
    call<any>('subscription read', { method: 'GET', path: `subscriptions/${encodeURIComponent(subscriptionId)}`, query: { 'expand[0]': 'schedule', 'expand[1]': 'items.data.price.currency_options' } })

  const getSubscription = async (subscriptionId: string) => stripeSubscription(await readSubscription(subscriptionId))

  /**
   * Release the schedule a subscription runs on, if any, keeping the
   * subscription as it is now: what Stripe asks before the subscription is
   * changed directly (a cancellation, an immediate plan change), and how a
   * change scheduled for the period's end is taken back.
   */
  const releaseSchedule = async (subscription: any): Promise<void> => {
    const schedule = idOf(subscription.schedule)
    if (schedule) await call('subscription schedule release', { method: 'POST', path: `subscription_schedules/${encodeURIComponent(schedule)}/release` })
  }

  /**
   * Schedule a plan change for the end of the current period, as Stripe
   * recommends for a downgrade: the subscription's schedule (made from it
   * when it has none) keeps the current price until the period ends, then
   * moves to the new one for a period of its own and lets go of the
   * subscription. A change of interval, or from a free price to a paid one,
   * is billed there, at the renewal. The subscription's metadata (its
   * billing entity) and currency ride on both phases.
   */
  const scheduleChange = async (subscription: any, productId: string, quantity: number | undefined): Promise<void> => {
    const price = await call<any>('price read', { method: 'GET', path: `prices/${encodeURIComponent(productId)}` })
    const scheduleId = idOf(subscription.schedule)
      ?? (await call<{ id: string }>('subscription schedule', { method: 'POST', path: 'subscription_schedules', body: stripeForm({ from_subscription: subscription.id }) })).id
    const schedule = await call<any>('subscription schedule read', { method: 'GET', path: `subscription_schedules/${encodeURIComponent(scheduleId)}` })
    await call('plan change', {
      method: 'POST',
      path: `subscription_schedules/${encodeURIComponent(scheduleId)}`,
      body: stripeForm({ end_behavior: 'release', proration_behavior: 'none', phases: changePhases(subscription, schedule, { price: productId, quantity, recurring: price.recurring }) }),
    })
  }

  /** The PaymentIntent an order id names: itself, or the one that paid an invoice. */
  const paymentIntentOf = async (orderId: string): Promise<string> => {
    if (!orderId.startsWith('in_')) return orderId
    const payments = await call<{ data: any[] }>('invoice payment read', { method: 'GET', path: 'invoice_payments', query: { invoice: orderId, status: 'paid', limit: 1 } })
    const intent = idOf(payments.data[0]?.payment?.payment_intent)
    if (!intent) throw new Error(`[nuxt-backend] Stripe invoice ${orderId} has no paid PaymentIntent to refund.`)
    return intent
  }

  /**
   * The invoice order a PaymentIntent paid, as `order.paid` named it: a
   * refund or a dispute names the PaymentIntent, a subscription's order is
   * its invoice. `null` for a one-time order, whose id is the PaymentIntent,
   * though Managed Payments invoices that payment too.
   */
  const invoiceOrderOf = async (paymentIntent: string): Promise<{ orderId: string, subscriptionId: string | null } | null> => {
    const payments = await call<{ data: any[] }>('invoice payment read', {
      method: 'GET',
      path: 'invoice_payments',
      query: { 'payment[type]': 'payment_intent', 'payment[payment_intent]': paymentIntent, 'limit': 1, 'expand[]': 'data.invoice' },
    })
    const invoice = payments.data[0]?.invoice
    const orderId = idOf(invoice)
    const subscriptionId = idOf(invoice?.parent?.subscription_details?.subscription) ?? idOf(invoice?.subscription)
    return orderId && subscriptionId ? { orderId, subscriptionId } : null
  }

  /** A refund or dispute event with the order id `order.paid` gave it. */
  const withOrderIds = async (event: NeutralBillingEvent): Promise<NeutralBillingEvent> => {
    const named = event.type === 'order.refunded' ? event.refund.orderId : event.type === 'order.disputed' ? event.orderId : null
    if (!named?.startsWith('pi_')) return event
    const order = await invoiceOrderOf(named)
    if (!order) return event
    return event.type === 'order.refunded'
      ? { ...event, refund: { ...event.refund, ...order } }
      : { ...event, ...order }
  }

  /**
   * Stripe declines a refund of a charge whose refund failed before with a
   * bare `invalid_request_error`: no code, only its message ("A previous
   * attempt to refund charge … failed"). The payment's refunds say so instead
   * of the message: one that failed makes the refusal `refund_failed_before`,
   * the package's own code. Any other refusal, or a list that can't be read,
   * stays as Stripe answered.
   */
  const refundRefusal = async (error: unknown, paymentIntent: string): Promise<unknown> => {
    if (!(error instanceof ProviderHttpError) || error.statusCode !== 400 || error.code !== 'invalid_request_error') return error
    const refunds = await call<any>('refund list', { method: 'GET', path: 'refunds', query: { payment_intent: paymentIntent, limit: 100 } }).catch(() => null)
    const failedBefore = Array.isArray(refunds?.data) && refunds.data.some((refund: any) => refund?.status === 'failed')
    return failedBefore ? new ProviderHttpError('stripe', 'refund', error.statusCode, 'refund_failed_before') : error
  }

  /**
   * A subscription delivery billed in a currency its price holds among its
   * `currency_options`, which a webhook leaves out: the price is read with
   * them for the amount billed. A read that fails says nothing, and the row
   * takes the catalog's price, in the catalog's currency.
   */
  const withBilledAmount = async (event: NeutralBillingEvent, object: any): Promise<NeutralBillingEvent> => {
    const item = object.items?.data?.[0]
    const currency = str(object.currency)?.toLowerCase()
    const priceId = idOf(item?.price)
    if (event.type !== 'subscription.updated' || event.subscription.amount !== undefined || !priceId || !currency) return event
    if (str(item.price?.currency)?.toLowerCase() === currency || item.price?.currency_options) return event
    const price = await call<any>('price read', { method: 'GET', path: `prices/${encodeURIComponent(priceId)}`, query: { 'expand[]': 'currency_options' } }).catch(() => null)
    const unitAmount = billedUnitAmount(price, currency)
    return unitAmount === null ? event : { ...event, subscription: { ...event.subscription, amount: unitAmount * (num(item.quantity) ?? 1) } }
  }

  /**
   * A subscription delivery names its schedule by id only: the schedule is
   * read for the change it holds, one set in the Dashboard or the customer
   * portal too. Only a change found counts: a schedule `from_subscription`
   * has just made holds none until its phases are set, so it, a schedule no
   * longer running and a read that fails say nothing, and the change
   * recorded before stands.
   */
  const withSchedule = async (event: NeutralBillingEvent, object: any): Promise<NeutralBillingEvent> => {
    if (event.type !== 'subscription.updated' || typeof object.schedule !== 'string') return event
    const at = Date.now()
    const schedule = await call<any>('subscription schedule read', { method: 'GET', path: `subscription_schedules/${encodeURIComponent(object.schedule)}` }).catch(() => null)
    const running = schedule?.status === 'active' || schedule?.status === 'not_started'
    const change = running ? scheduledChangeOf({ ...object, schedule }, event.subscription.productId) : undefined
    return change ? { ...event, subscription: { ...event.subscription, scheduledChange: change, observedAt: at } } : event
  }

  /**
   * A schedule's own event (`subscription_schedule.updated` once its phases
   * are set, in the Dashboard too, where no subscription event follows, and
   * `.released`, which names the subscription it let go as
   * `released_subscription`): the subscription is read whole, schedule and
   * all, as a delivery of it, held as of the read's start. A read that fails
   * fails the delivery, for Stripe to send again. `null` for any other event.
   */
  const scheduleEvent = async (event: any): Promise<NeutralBillingEvent | null> => {
    const providerType = String(event.type)
    const subscriptionId = idOf(event.data?.object?.subscription) ?? idOf(event.data?.object?.released_subscription)
    if (!providerType.startsWith('subscription_schedule.') || !subscriptionId) return null
    const at = Date.now()
    return { type: 'subscription.updated', subscription: { ...stripeSubscription(await readSubscription(subscriptionId)), observedAt: at }, providerType }
  }

  return {
    name: 'stripe',
    environment,
    capabilities: PROVIDER_CAPABILITIES.stripe,
    createCheckout,
    customerPortalUrl: async (customerId, options) => {
      const session = await call<{ url: string }>('portal', { method: 'POST', path: 'billing_portal/sessions', body: stripeForm({ customer: customerId, return_url: options?.returnUrl }) })
      return session.url
    },
    getSubscription,
    changePlan: async ({ subscriptionId, productId, proration, quantity }) => {
      const current = await readSubscription(subscriptionId)
      if (proration === 'next_period') return scheduleChange(current, productId, quantity)
      // Changed directly, as one that runs on no schedule: a change scheduled before goes.
      await releaseSchedule(current)
      // A pending update, as Stripe advises for a change it invoices at once: it applies only once
      // that invoice is paid, so a declined card leaves the plan as it was, as Dodo's prevent_change does.
      const updated = await call<any>('plan change', {
        method: 'POST',
        path: `subscriptions/${encodeURIComponent(subscriptionId)}`,
        body: stripeForm({
          items: [{ id: current.items?.data?.[0]?.id, price: productId, quantity }],
          proration_behavior: 'always_invoice',
          payment_behavior: 'pending_if_incomplete',
          cancel_at_period_end: false,
        }),
      })
      if (updated?.pending_update) {
        throw backendError('not_ready', { reason: 'not_paid' }, '[nuxt-backend] Stripe holds this plan change until its invoice is paid, and the payment did not go through, so the plan is as it was. It applies if the customer pays it (Stripe emails a link when the bank asks to confirm), else Stripe drops it within 23 hours; or update the card in the portal and change again.')
      }
    },
    cancelScheduledChange: async (subscriptionId) => {
      await releaseSchedule(await readSubscription(subscriptionId))
    },
    // Stripe refuses a cancellation set on a subscription its schedule manages: the schedule goes first, and the change it held with it.
    cancelSubscription: async (subscriptionId, options) => {
      if (options?.immediately) {
        await call('cancellation', { method: 'DELETE', path: `subscriptions/${encodeURIComponent(subscriptionId)}` })
        return
      }
      await releaseSchedule(await readSubscription(subscriptionId))
      await call('cancellation', { method: 'POST', path: `subscriptions/${encodeURIComponent(subscriptionId)}`, body: stripeForm({ cancel_at_period_end: true }) })
    },
    uncancelSubscription: async (subscriptionId) => {
      await releaseSchedule(await readSubscription(subscriptionId))
      await call('uncancellation', { method: 'POST', path: `subscriptions/${encodeURIComponent(subscriptionId)}`, body: stripeForm({ cancel_at_period_end: false }) })
    },
    pauseSubscription: async () => {
      throw new ProviderUnsupportedError('stripe', 'pause a Managed Payments subscription', 'cancel it at period end instead, or let the customer manage it in the portal.')
    },
    resumeSubscription: async () => {
      throw new ProviderUnsupportedError('stripe', 'resume a Managed Payments subscription', 'a cancelled one is bought again through checkout.')
    },
    refundOrder: async ({ orderId, amount, reason, idempotencyKey }) => {
      const paymentIntent = await paymentIntentOf(orderId)
      const refund = await call('refund', {
        method: 'POST',
        path: 'refunds',
        headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : undefined,
        body: stripeForm({
          payment_intent: paymentIntent,
          amount,
          reason: 'requested_by_customer',
          metadata: reason ? { reason: reason.slice(0, 500) } : undefined,
        }),
      }).catch(async (error: unknown) => {
        throw await refundRefusal(error, paymentIntent)
      })
      return { ...stripeRefund(refund), orderId }
    },
    invoice: async (orderId): Promise<InvoiceAnswer> => {
      if (orderId.startsWith('in_')) {
        const invoice = await call<any>('invoice read', { method: 'GET', path: `invoices/${encodeURIComponent(orderId)}` })
        const url = str(invoice.hosted_invoice_url) ?? str(invoice.invoice_pdf)
        if (!url) throw new Error(`[nuxt-backend] Stripe invoice ${orderId} has no link yet: it is not finalized.`)
        return { kind: 'url', url }
      }
      // Managed Payments invoices a one-time payment as well: its invoice is
      // the document a buyer keeps, the charge's receipt the fallback.
      const payments = await call<{ data: any[] }>('invoice payment read', {
        method: 'GET',
        path: 'invoice_payments',
        query: { 'payment[type]': 'payment_intent', 'payment[payment_intent]': orderId, 'limit': 1, 'expand[]': 'data.invoice' },
      })
      const invoiced = payments.data?.[0]?.invoice
      const invoiceUrl = str(invoiced?.hosted_invoice_url) ?? str(invoiced?.invoice_pdf)
      if (invoiceUrl) return { kind: 'url', url: invoiceUrl }
      const intent = await call<any>('receipt read', { method: 'GET', path: `payment_intents/${encodeURIComponent(orderId)}`, query: { 'expand[]': 'latest_charge' } })
      const url = str(intent.latest_charge?.receipt_url)
      if (!url) throw new Error(`[nuxt-backend] Stripe order ${orderId} has no receipt link: Managed Payments emails it from Link.`)
      return { kind: 'url', url }
    },
    verifyWebhook: async (body, headers, secrets, now): Promise<VerifiedDelivery | null> => {
      if (!await verifyStripeSignature(body, headers.get('stripe-signature'), secrets, now)) return null
      const event = JSON.parse(body)
      const scheduled = await scheduleEvent(event)
      const object = event.data?.object ?? {}
      return { id: String(event.id), event: scheduled ?? await withOrderIds(await withBilledAmount(await withSchedule(readStripeEvent(event), object), object)) }
    },
    verifyCheckoutRedirect: async () => {
      throw new ProviderUnsupportedError('stripe', 'verify the success redirect', 'read the session with {CHECKOUT_SESSION_ID} in the success URL, or wait for order.paid.')
    },
  }
}

/* eslint-enable @typescript-eslint/no-explicit-any */
