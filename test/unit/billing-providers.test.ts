import { Webhook } from 'standardwebhooks'
import { describe, expect, it, vi } from 'vitest'
import { createCommerceWebhookHandler } from '../../src/convex/billing/commerce-webhooks'
import {
  billingProviderName,
  commerceProviderFromEnv,
  consentFromMetadata,
  consentMetadata,
  PROVIDER_CAPABILITIES,
  ProviderHttpError,
  ProviderUnsupportedError,
  recordDigitalContentConsent,
  webhookSecretsFromEnv,
} from '../../src/convex/billing/providers'
import { createCreemProvider, creemCheckoutOrder, creemRenewalOrder, creemSubscription, readCreemEvent } from '../../src/convex/billing/providers/creem'
import { createDodoProvider, dodoOrder, dodoSubscription, readDodoEvent } from '../../src/convex/billing/providers/dodo'
import { hmacSha256Hex, idOf, loggableId, millis, pathSegment, providerClient, providerUrl, sha256Hex, stringMetadata } from '../../src/convex/billing/providers/http'
import { createStripeProvider, readStripeEvent, STRIPE_API_VERSION, stripeInvoiceOrder, stripeSessionOrder, stripeSubscription, verifyStripeSignature } from '../../src/convex/billing/providers/stripe'
import { ProviderAnswerError } from '../../src/convex/billing/providers/types'
import { providerFailurePasses, markPassing } from '../../src/convex/billing/provider-failure'
import { backendError } from '#hub/errors'
import { signingSecret } from '../helpers/secrets'

// The commerce adapters for Stripe Managed Payments, Dodo Payments and
// Creem: what each sends its provider (a fake `fetch` records it), how each
// verifies a delivery, and how each reads a provider's event into the
// package's neutral words. Payload shapes follow each provider's docs as of
// 2026-11-24.

interface Sent { url: URL, method: string, headers: Record<string, string>, body: string | undefined }

function fakeFetch(answer: (sent: Sent) => unknown, status = 200) {
  const sent: Sent[] = []
  const impl = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const request: Sent = { url: new URL(String(input)), method: init?.method ?? 'GET', headers: init?.headers as Record<string, string>, body: init?.body as string | undefined }
    sent.push(request)
    const value = answer(request)
    if (value instanceof ArrayBuffer) return new Response(value, { status })
    return new Response(JSON.stringify(value ?? {}), { status, headers: { 'content-type': 'application/json' } })
  })
  return { impl: impl as unknown as typeof fetch, sent }
}

const NOW = Date.UTC(2026, 10, 24, 12)

describe('choosing a provider', () => {
  it('defaults to Polar and refuses a name it does not know', () => {
    expect(billingProviderName(undefined)).toBe('polar')
    expect(billingProviderName(' Stripe ')).toBe('stripe')
    expect(() => billingProviderName('paddle')).toThrow(/BILLING_PROVIDER/)
  })

  it('builds the adapter the env names, and none for Polar', () => {
    expect(commerceProviderFromEnv({}, 'sandbox')).toBeNull()
    expect(commerceProviderFromEnv({ BILLING_PROVIDER: 'dodo', BILLING_ACCESS_TOKEN: 'k' }, 'sandbox')?.name).toBe('dodo')
    expect(() => commerceProviderFromEnv({ BILLING_PROVIDER: 'creem' }, 'sandbox')).toThrow(/BILLING_ACCESS_TOKEN/)
    expect(webhookSecretsFromEnv({ BILLING_WEBHOOK_SECRET: ' new , old ,' })).toEqual(['new', 'old'])
  })

  it('says every provider sells as merchant of record, and what Creem\'s API lacks', () => {
    for (const capabilities of Object.values(PROVIDER_CAPABILITIES)) expect(capabilities.merchantOfRecord).toBe(true)
    expect(PROVIDER_CAPABILITIES.creem.refundApi).toBe(true)
    expect(PROVIDER_CAPABILITIES.creem.invoices).toBe(false)
  })
})

describe('stripe managed payments', () => {
  const secret = signingSecret()
  const signed = async (body: string, at = NOW, key = secret) => `t=${Math.floor(at / 1000)},v1=${await hmacSha256Hex(key, `${Math.floor(at / 1000)}.${body}`)}`

  it('verifies a signature, a rotation, and refuses a stale or foreign one', async () => {
    const body = '{"id":"evt_1"}'
    expect(await verifyStripeSignature(body, await signed(body), [secret], NOW)).toBe(true)
    expect(await verifyStripeSignature(body, await signed(body), [signingSecret(), secret], NOW)).toBe(true)
    expect(await verifyStripeSignature(body, await signed(body, NOW - 301_000), [secret], NOW)).toBe(false)
    expect(await verifyStripeSignature(body, await signed(body, NOW, signingSecret()), [secret], NOW)).toBe(false)
    expect(await verifyStripeSignature(`${body} `, await signed(body), [secret], NOW)).toBe(false)
    expect(await verifyStripeSignature(body, null, [secret], NOW)).toBe(false)
    expect(await verifyStripeSignature(body, 't=abc,v1=00', [secret], NOW)).toBe(false)
  })

  it('opens a Managed Payments checkout on the pinned API version', async () => {
    const { impl, sent } = fakeFetch(() => ({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' }))
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    const session = await stripe.createCheckout({
      productId: 'price_issue1',
      kind: 'one_time',
      customer: { entityId: 'ws_1', email: 'reader@example.com' },
      successUrl: 'https://comics.my/thanks',
      idempotencyKey: 'checkout-1',
      metadata: { dc_consent_v: 'v1' },
    })
    expect(session).toEqual({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' })
    const [request] = sent
    expect(request!.url.pathname).toBe('/v1/checkout/sessions')
    expect(request!.headers['stripe-version']).toBe(STRIPE_API_VERSION)
    expect(request!.headers['idempotency-key']).toBe('checkout-1')
    const form = new URLSearchParams(request!.body)
    expect(form.get('managed_payments[enabled]')).toBe('true')
    expect(form.get('mode')).toBe('payment')
    expect(form.get('line_items[0][price]')).toBe('price_issue1')
    expect(form.get('customer_email')).toBe('reader@example.com')
    expect(form.get('customer_creation')).toBe('always')
    expect(form.get('metadata[entity_id]')).toBe('ws_1')
    expect(form.get('payment_intent_data[metadata][dc_consent_v]')).toBe('v1')
    // Managed Payments refuses these: the adapter never sends them.
    for (const key of ['automatic_tax[enabled]', 'tax_id_collection[enabled]', 'payment_method_types[0]', 'invoice_creation[enabled]']) expect(form.has(key)).toBe(false)
  })

  it('carries the entity onto a subscription, and looks a promotion code up', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('promotion_codes') ? { data: [{ id: 'promo_1' }] } : { id: 'cs_2', url: 'u' })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    await stripe.createCheckout({ productId: 'price_monthly', kind: 'subscription', customer: { entityId: 'ws_1', providerCustomerId: 'cus_1' }, successUrl: 'https://x', discountCode: 'LAUNCH', trialDays: 7 })
    expect(sent[0]!.url.searchParams.get('code')).toBe('LAUNCH')
    const form = new URLSearchParams(sent[1]!.body)
    expect(form.get('mode')).toBe('subscription')
    expect(form.get('customer')).toBe('cus_1')
    expect(form.has('customer_email')).toBe(false)
    expect(form.get('subscription_data[metadata][entity_id]')).toBe('ws_1')
    expect(form.get('subscription_data[trial_period_days]')).toBe('7')
    expect(form.get('discounts[0][promotion_code]')).toBe('promo_1')
  })

  it('reads a paid one-time session, a paid invoice (basil shape) and a subscription', () => {
    const paid = readStripeEvent({ type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_1', customer: 'cus_1', amount_total: 499, currency: 'EUR', total_details: { amount_tax: 80 }, metadata: { entity_id: 'ws_1', product_id: 'price_issue1' } } } })
    expect(paid).toMatchObject({ type: 'order.paid', order: { id: 'pi_1', entityId: 'ws_1', productId: 'price_issue1', amount: 499, taxAmount: 80, currency: 'eur' } })
    expect(readStripeEvent({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', payment_status: 'paid' } } }).type).toBe('ignored')
    expect(readStripeEvent({ type: 'checkout.session.completed', data: { object: { mode: 'payment', payment_status: 'unpaid' } } }).type).toBe('ignored')

    const invoice = readStripeEvent({ type: 'invoice.paid', data: { object: { id: 'in_1', customer: 'cus_1', amount_paid: 900, currency: 'usd', total_taxes: [{ amount: 50 }, { amount: 25 }], lines: { data: [{ pricing: { price_details: { price: 'price_monthly' } } }] }, parent: { subscription_details: { subscription: 'sub_1', metadata: { entity_id: 'ws_1' } } } } } })
    expect(invoice).toMatchObject({ type: 'order.paid', order: { id: 'in_1', subscriptionId: 'sub_1', entityId: 'ws_1', productId: 'price_monthly', taxAmount: 75 } })

    // Managed Payments invoices a one-time Checkout payment as well: that
    // invoice is the session's order again, never a second one.
    const oneTimeInvoice = { id: 'in_2', billing_reason: 'manual', customer: 'cus_1', amount_paid: 499, currency: 'eur', parent: null, lines: { data: [{ pricing: { price_details: { price: 'price_issue1' } } }] } }
    expect(readStripeEvent({ type: 'invoice.paid', data: { object: oneTimeInvoice } })).toEqual({ type: 'ignored', providerType: 'invoice.paid' })

    // A plan change's invoice lists the old price's unused time first, as a credit: the order is for the price it charges.
    const changeInvoice = { id: 'in_3', billing_reason: 'subscription_update', customer: 'cus_1', amount_paid: 11400, currency: 'usd', parent: { subscription_details: { subscription: 'sub_1', metadata: { entity_id: 'ws_1' } } }, lines: { data: [
      { amount: -600, pricing: { price_details: { price: 'price_monthly' } } },
      { amount: 12000, pricing: { price_details: { price: 'price_yearly' } } },
    ] } }
    expect(readStripeEvent({ type: 'invoice.paid', data: { object: changeInvoice } })).toMatchObject({ type: 'order.paid', order: { id: 'in_3', productId: 'price_yearly' } })
    // A trial's $0 invoice charges nothing: its one line names the price.
    const trialInvoice = { ...changeInvoice, id: 'in_4', amount_paid: 0, lines: { data: [{ amount: 0, pricing: { price_details: { price: 'price_monthly' } } }] } }
    expect(readStripeEvent({ type: 'invoice.paid', data: { object: trialInvoice } })).toMatchObject({ order: { productId: 'price_monthly' } })

    const subscription = readStripeEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at_period_end: true, metadata: { entity_id: 'ws_1' }, items: { data: [{ id: 'si_1', price: { id: 'price_monthly' }, current_period_start: 1_797_400_000, current_period_end: 1_800_000_000 }] } } } })
    expect(subscription).toMatchObject({ type: 'subscription.updated', subscription: { id: 'sub_1', status: 'active', cancelAtPeriodEnd: true, productId: 'price_monthly', currentPeriodStart: 1_797_400_000_000, currentPeriodEnd: 1_800_000_000_000 } })
    expect(readStripeEvent({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled' } } })).toMatchObject({ subscription: { status: 'ended' } })
    expect(readStripeEvent({ type: 'charge.dispute.created', data: { object: { payment_intent: 'pi_1' } } })).toMatchObject({ type: 'order.disputed', orderId: 'pi_1' })
  })

  it('refunds an invoice through the PaymentIntent that paid it', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('invoice_payments') ? { data: [{ payment: { payment_intent: 'pi_9' } }] } : { id: 're_1', payment_intent: 'pi_9', amount: 900, currency: 'usd', status: 'succeeded' })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    const refund = await stripe.refundOrder({ orderId: 'in_1', reason: 'EU withdrawal' })
    expect(refund).toMatchObject({ id: 're_1', orderId: 'in_1', status: 'succeeded' })
    const form = new URLSearchParams(sent[1]!.body)
    expect(form.get('payment_intent')).toBe('pi_9')
    expect(form.get('reason')).toBe('requested_by_customer')
    expect(form.get('metadata[reason]')).toBe('EU withdrawal')
  })

  it('names a subscription refund by the invoice order.paid named, and a one-time one by its PaymentIntent', async () => {
    const at = Math.floor(NOW / 1000)
    const secret = signingSecret()
    const deliver = async (stripe: ReturnType<typeof createStripeProvider>, event: object) => {
      const body = JSON.stringify(event)
      return stripe.verifyWebhook(body, new Headers({ 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(secret, `${at}.${body}`)}` }), [secret], NOW)
    }
    const { impl, sent } = fakeFetch(() => ({ data: [{ invoice: { id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } } }] }))
    const refund = await deliver(createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl }), { id: 'evt_r', type: 'refund.created', data: { object: { id: 're_1', payment_intent: 'pi_9', status: 'succeeded' } } })
    expect(refund?.event).toMatchObject({ type: 'order.refunded', refund: { orderId: 'in_1', subscriptionId: 'sub_1' } })
    expect(sent[0]!.url.searchParams.get('payment[payment_intent]')).toBe('pi_9')
    const oneTime = await deliver(createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({ data: [] })).impl }), { id: 'evt_d', type: 'charge.dispute.created', data: { object: { payment_intent: 'pi_1' } } })
    expect(oneTime?.event).toMatchObject({ type: 'order.disputed', orderId: 'pi_1', subscriptionId: null })
    // A one-time payment Managed Payments invoiced keeps its PaymentIntent, the id order.paid gave it.
    const invoiced = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({ data: [{ invoice: { id: 'in_2', parent: null } }] })).impl })
    const invoicedRefund = await deliver(invoiced, { id: 'evt_r2', type: 'refund.created', data: { object: { id: 're_2', payment_intent: 'pi_2', status: 'succeeded' } } })
    expect(invoicedRefund?.event).toMatchObject({ type: 'order.refunded', refund: { orderId: 'pi_2', subscriptionId: null } })
  })

  it('reads the schedule a subscription delivery names by id, and counts only a change it holds', async () => {
    const at = Math.floor(NOW / 1000)
    const secret = signingSecret()
    // Phases are judged against the real clock, as Stripe's are.
    const renewal = Math.floor(Date.now() / 1000) + 86_400
    const schedules: Record<string, unknown> = {
      sub_sched_set: { id: 'sub_sched_set', status: 'active', phases: [{ start_date: renewal - 86_400, items: [{ price: 'price_a' }] }, { start_date: renewal, items: [{ price: 'price_b' }] }] },
      sub_sched_new: { id: 'sub_sched_new', status: 'active', phases: [{ start_date: renewal - 86_400, items: [{ price: 'price_a' }] }] },
      sub_sched_gone: { id: 'sub_sched_gone', status: 'released', phases: [{ start_date: renewal - 86_400, items: [{ price: 'price_a' }] }, { start_date: renewal, items: [{ price: 'price_b' }] }] },
    }
    const impl = (async (input: string | URL) => {
      const held = schedules[new URL(String(input)).pathname.split('/').at(-1)!]
      return new Response(JSON.stringify(held ?? { error: { code: 'resource_missing' } }), { status: held ? 200 : 404 })
    }) as unknown as typeof fetch
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    const deliver = async (schedule: string) => {
      const body = JSON.stringify({ id: `evt_${schedule}`, type: 'customer.subscription.updated', data: { object: { id: 'sub_1', status: 'active', schedule, items: { data: [{ price: { id: 'price_a' } }] } } } })
      const delivery = await stripe.verifyWebhook(body, new Headers({ 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(secret, `${at}.${body}`)}` }), [secret], NOW)
      return delivery?.event.type === 'subscription.updated' ? delivery.event.subscription : null
    }
    expect((await deliver('sub_sched_set'))?.scheduledChange).toEqual({ productId: 'price_b', appliesAt: renewal * 1000 })
    // Just made from the subscription, its phases not set yet; released; unreadable: none can say.
    for (const schedule of ['sub_sched_new', 'sub_sched_gone', 'sub_sched_missing']) expect(await deliver(schedule)).not.toHaveProperty('scheduledChange')
  })

  it('schedules a change for the period\'s end on a subscription schedule, which bills it at the renewal, any interval', async () => {
    const periodStart = Math.floor(NOW / 1000) - 86_400
    const periodEnd = periodStart + 30 * 86_400
    const { impl, sent } = fakeFetch((r) => {
      if (r.url.pathname.endsWith('/prices/price_yearly')) return { id: 'price_yearly', recurring: { interval: 'year', interval_count: 1 } }
      if (r.url.pathname.endsWith('/subscription_schedules') && r.method === 'POST') return { id: 'sub_sched_1' }
      if (r.url.pathname.endsWith('/subscription_schedules/sub_sched_1') && r.method === 'GET') {
        return { id: 'sub_sched_1', current_phase: { start_date: periodStart, end_date: periodEnd }, phases: [{ start_date: periodStart, end_date: periodEnd, currency: 'usd' }] }
      }
      return { id: 'sub_1', currency: 'usd', schedule: null, metadata: { entity_id: 'ws_1' }, items: { data: [{ id: 'si_1', quantity: 1, current_period_end: periodEnd, price: { id: 'price_monthly', unit_amount: 1200, recurring: { interval: 'month', interval_count: 1 } } }] } }
    })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    await stripe.changePlan({ subscriptionId: 'sub_1', productId: 'price_yearly', proration: 'next_period' })
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual([
      'GET /v1/subscriptions/sub_1',
      'GET /v1/prices/price_yearly',
      'POST /v1/subscription_schedules',
      'GET /v1/subscription_schedules/sub_sched_1',
      'POST /v1/subscription_schedules/sub_sched_1',
    ])
    expect([sent[0]!.url.searchParams.get('expand[0]'), sent[0]!.url.searchParams.get('expand[1]')]).toEqual(['schedule', 'items.data.price.currency_options'])
    expect(new URLSearchParams(sent[2]!.body).get('from_subscription')).toBe('sub_1')
    const phases = new URLSearchParams(sent[4]!.body)
    // The price running now until the period ends, then the new one for a period of its own, and the schedule lets go.
    expect([phases.get('end_behavior'), phases.get('proration_behavior')]).toEqual(['release', 'none'])
    expect([phases.get('phases[0][items][0][price]'), phases.get('phases[0][start_date]'), phases.get('phases[0][end_date]')]).toEqual(['price_monthly', String(periodStart), String(periodEnd)])
    expect([phases.get('phases[1][items][0][price]'), phases.get('phases[1][duration][interval]'), phases.get('phases[1][duration][interval_count]')]).toEqual(['price_yearly', 'year', '1'])
    expect([phases.get('phases[0][metadata][entity_id]'), phases.get('phases[1][metadata][entity_id]'), phases.get('phases[1][currency]')]).toEqual(['ws_1', 'ws_1', 'usd'])
  })

  it('carries the subscription\'s discounts onto both phases of a scheduled change, and a running trial to its end', async () => {
    const periodStart = Math.floor(NOW / 1000) - 86_400
    const trialEnd = periodStart + 14 * 86_400
    const { impl, sent } = fakeFetch((r) => {
      if (r.url.pathname.endsWith('/prices/price_yearly')) return { id: 'price_yearly', recurring: { interval: 'year', interval_count: 1 } }
      if (r.url.pathname.endsWith('/subscription_schedules') && r.method === 'POST') return { id: 'sub_sched_1' }
      if (r.url.pathname.endsWith('/subscription_schedules/sub_sched_1') && r.method === 'GET') {
        return { id: 'sub_sched_1', current_phase: { start_date: periodStart, end_date: trialEnd }, phases: [{ start_date: periodStart, end_date: trialEnd, currency: 'usd' }] }
      }
      return { id: 'sub_1', status: 'trialing', trial_end: trialEnd, currency: 'usd', discounts: ['di_1', { id: 'di_2' }], schedule: null, metadata: { entity_id: 'ws_1' }, items: { data: [{ id: 'si_1', quantity: 1, current_period_end: trialEnd, price: { id: 'price_monthly', recurring: { interval: 'month', interval_count: 1 } } }] } }
    })
    await createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl }).changePlan({ subscriptionId: 'sub_1', productId: 'price_yearly', proration: 'next_period' })
    const phases = new URLSearchParams(sent.at(-1)!.body)
    // Stripe unsets what a phase leaves out: a discount the subscription carries, and the trial it is in.
    expect([phases.get('phases[0][discounts][0][discount]'), phases.get('phases[0][discounts][1][discount]'), phases.get('phases[1][discounts][1][discount]')]).toEqual(['di_1', 'di_2', 'di_2'])
    expect([phases.get('phases[0][trial_end]'), phases.get('phases[1][trial_end]')]).toEqual([String(trialEnd), null])
  })

  it('takes a subscription\'s amount in the currency it bills, from the price\'s currency options when another', () => {
    const subscription = (currency: string, price: Record<string, unknown>) => stripeSubscription({ id: 'sub_1', currency, items: { data: [{ quantity: 2, price: { id: 'price_monthly', ...price } }] } })
    expect(subscription('usd', { currency: 'usd', unit_amount: 1200 })).toMatchObject({ amount: 2400, currency: 'usd' })
    expect(subscription('eur', { currency: 'usd', unit_amount: 1200, currency_options: { eur: { unit_amount: 1100 } } })).toMatchObject({ amount: 2200, currency: 'eur' })
    // No option for it says nothing, rather than a dollar amount labelled in euros.
    expect(subscription('eur', { currency: 'usd', unit_amount: 1200 })).not.toHaveProperty('amount')
  })

  it('reads a delivered subscription\'s price for the currency options a webhook leaves out, only when it bills in another currency', async () => {
    const at = Math.floor(NOW / 1000)
    const secret = signingSecret()
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('/prices/price_monthly') && r.url.searchParams.get('expand[]') === 'currency_options'
      ? { id: 'price_monthly', currency: 'usd', unit_amount: 1200, currency_options: { eur: { unit_amount: 1100 } } }
      : { error: { code: 'resource_missing' } })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    const deliver = async (currency: string, price: Record<string, unknown>, provider = stripe) => {
      const body = JSON.stringify({ id: 'evt_1', type: 'customer.subscription.updated', data: { object: { id: 'sub_1', status: 'active', currency, items: { data: [{ quantity: 2, price: { currency: 'usd', unit_amount: 1200, ...price } }] } } } })
      const delivery = await provider.verifyWebhook(body, new Headers({ 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(secret, `${at}.${body}`)}` }), [secret], NOW)
      return delivery?.event.type === 'subscription.updated' ? delivery.event.subscription : null
    }
    expect(await deliver('eur', { id: 'price_monthly' })).toMatchObject({ amount: 2200, currency: 'eur' })
    expect(sent).toHaveLength(1)
    // Billed in the price's own currency: nothing to read.
    expect(await deliver('usd', { id: 'price_monthly' })).toMatchObject({ amount: 2400, currency: 'usd' })
    expect(sent).toHaveLength(1)
    // A price that can't be read says nothing: the row keeps what it recorded, or takes the catalog's price.
    expect(await deliver('eur', { id: 'price_gone' })).not.toHaveProperty('amount')
    const down = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({ error: { type: 'api_error' } }), 500).impl })
    expect(await deliver('eur', { id: 'price_monthly' }, down)).not.toHaveProperty('amount')
  })

  it('dates a subscription delivery by its event, to order it against live reads', () => {
    const updated = readStripeEvent({ type: 'customer.subscription.updated', created: 1_700_000_000, data: { object: { id: 'sub_1', items: { data: [] } } } })
    expect(updated).toMatchObject({ subscription: { observedAt: 1_700_000_000_000 } })
    expect(readDodoEvent({ type: 'subscription.plan_changed', timestamp: '2026-11-24T12:00:00Z', data: { subscription_id: 'sub_1' } })).toMatchObject({ subscription: { observedAt: NOW } })
    expect(readDodoEvent({ type: 'subscription.active', data: { subscription_id: 'sub_1' } })).not.toHaveProperty('subscription.observedAt')
  })

  it('reads the change a schedule holds, takes it back by releasing it, and releases it before a direct change or a cancellation', async () => {
    // The schedule is read against the clock: its next phase is a day ahead.
    const later = Math.floor(Date.now() / 1000) + 86_400
    const scheduled = {
      id: 'sub_1',
      currency: 'USD',
      schedule: { id: 'sub_sched_1', phases: [{ start_date: later - 30 * 86_400, items: [{ price: 'price_monthly' }] }, { start_date: later, items: [{ price: 'price_basic' }] }] },
      items: { data: [{ id: 'si_1', quantity: 2, price: { id: 'price_monthly', unit_amount: 1200 } }] },
    }
    expect(stripeSubscription({ ...scheduled, status: 'active' })).toMatchObject({ amount: 2400, currency: 'usd', scheduledChange: { productId: 'price_basic', appliesAt: later * 1000 } })
    expect(stripeSubscription({ ...scheduled, schedule: null }).scheduledChange).toBeNull()
    // A test clock runs Stripe's time ahead of ours: the schedule's running phase dates it, not the real clock.
    const ahead = later + 400 * 86_400
    const clocked = { id: 'sub_sched_1', current_phase: { start_date: ahead, end_date: ahead + 30 * 86_400 }, phases: [{ start_date: ahead - 365 * 86_400, end_date: ahead, items: [{ price: 'price_yearly' }] }, { start_date: ahead, end_date: ahead + 30 * 86_400, items: [{ price: 'price_monthly' }] }] }
    expect(stripeSubscription({ ...scheduled, schedule: clocked }).scheduledChange).toBeNull()
    const before = { ...clocked, current_phase: clocked.phases[0] }
    expect(stripeSubscription({ ...scheduled, items: { data: [{ id: 'si_1', price: { id: 'price_yearly' } }] }, schedule: before }).scheduledChange).toEqual({ productId: 'price_monthly', appliesAt: ahead * 1000 })
    // A webhook names the schedule by id only: nothing can be said of it.
    expect('scheduledChange' in stripeSubscription({ ...scheduled, schedule: 'sub_sched_1' })).toBe(false)

    const { impl, sent } = fakeFetch(() => scheduled)
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    await stripe.cancelScheduledChange('sub_1')
    await stripe.changePlan({ subscriptionId: 'sub_1', productId: 'price_pro', proration: 'immediately' })
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual([
      'GET /v1/subscriptions/sub_1',
      'POST /v1/subscription_schedules/sub_sched_1/release',
      'GET /v1/subscriptions/sub_1',
      'POST /v1/subscription_schedules/sub_sched_1/release',
      'POST /v1/subscriptions/sub_1',
    ])
    expect(new URLSearchParams(sent.at(-1)!.body).get('proration_behavior')).toBe('always_invoice')
    // Nothing to release: a subscription on no schedule is left alone.
    const plain = fakeFetch(() => ({ ...scheduled, schedule: null }))
    await createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: plain.impl }).cancelScheduledChange('sub_1')
    expect(plain.sent.map(r => r.method)).toEqual(['GET'])
  })

  it('answers a refusal as a ProviderHttpError a retry policy can read', async () => {
    const { impl } = fakeFetch(() => ({ error: { code: 'rate_limit', message: 'secret details' } }), 429)
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    const error = await stripe.getSubscription('sub_1').then(() => null, (caught: unknown) => caught as ProviderHttpError)
    expect(error).toBeInstanceOf(ProviderHttpError)
    if (!error) return
    expect(error.statusCode).toBe(429)
    expect(error.message).not.toContain('secret details')
    expect(providerFailurePasses(markPassing(backendError('unavailable', { service: 'billing', reason: 'provider_refused' }), error))).toBe(true)
  })

  it('drives the portal and each subscription endpoint, and links an invoice or a receipt', async () => {
    const { impl, sent } = fakeFetch((r) => {
      if (r.url.pathname.endsWith('/billing_portal/sessions')) return { url: 'https://billing.stripe.com/p/1' }
      if (r.url.pathname.endsWith('/invoices/in_1')) return { id: 'in_1', hosted_invoice_url: 'https://invoice.stripe.com/i/1' }
      if (r.url.pathname.endsWith('/invoices/in_draft')) return { id: 'in_draft' }
      if (r.url.pathname.endsWith('/payment_intents/pi_1')) return { id: 'pi_1', latest_charge: { receipt_url: 'https://pay.stripe.com/r/1' } }
      if (r.url.pathname.endsWith('/payment_intents/pi_link')) return { id: 'pi_link', latest_charge: {} }
      if (r.url.pathname.endsWith('/promotion_codes')) return { data: [] }
      if (r.url.pathname.endsWith('/invoice_payments')) {
        const paid = r.url.searchParams.get('payment[payment_intent]') === 'pi_invoiced'
        return { data: paid ? [{ invoice: { id: 'in_mp', hosted_invoice_url: 'https://invoice.stripe.com/i/mp' } }] : [] }
      }
      return { id: 'sub_1', status: 'active', items: { data: [] } }
    })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    expect(await stripe.customerPortalUrl('cus_1', { returnUrl: 'https://comics.my/account' })).toBe('https://billing.stripe.com/p/1')
    expect((await stripe.getSubscription('sub_1')).id).toBe('sub_1')
    await stripe.cancelSubscription('sub_1')
    await stripe.cancelSubscription('sub_1', { immediately: true })
    await stripe.uncancelSubscription('sub_1')
    // A cancellation at the period's end and its take-back read the subscription first, for a schedule to release.
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual([
      'POST /v1/billing_portal/sessions',
      'GET /v1/subscriptions/sub_1',
      'GET /v1/subscriptions/sub_1',
      'POST /v1/subscriptions/sub_1',
      'DELETE /v1/subscriptions/sub_1',
      'GET /v1/subscriptions/sub_1',
      'POST /v1/subscriptions/sub_1',
    ])
    expect(new URLSearchParams(sent[3]!.body).get('cancel_at_period_end')).toBe('true')
    expect(new URLSearchParams(sent[6]!.body).get('cancel_at_period_end')).toBe('false')

    expect(await stripe.invoice('in_1')).toEqual({ kind: 'url', url: 'https://invoice.stripe.com/i/1' })
    expect(await stripe.invoice('pi_1')).toEqual({ kind: 'url', url: 'https://pay.stripe.com/r/1' })
    // Managed Payments invoices a one-time payment too: that invoice is the link.
    expect(await stripe.invoice('pi_invoiced')).toEqual({ kind: 'url', url: 'https://invoice.stripe.com/i/mp' })
    await expect(stripe.invoice('in_draft')).rejects.toThrow(/not finalized/)
    await expect(stripe.invoice('pi_link')).rejects.toThrow(/receipt/)
    await expect(stripe.createCheckout({ productId: 'price_1', kind: 'one_time', customer: { entityId: 'ws_1' }, successUrl: 'https://comics.my/thanks', discountCode: 'NOPE' })).rejects.toThrow(/NOPE/)
  })

  it('reads a dispute without a PaymentIntent by its charge', () => {
    expect(readStripeEvent({ type: 'charge.dispute.created', data: { object: { id: 'dp_1', charge: 'ch_1', payment_intent: null } } }))
      .toMatchObject({ type: 'order.disputed', orderId: 'ch_1', subscriptionId: null })
  })
  it('has no pause or resume under Managed Payments', async () => {
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    await expect(stripe.pauseSubscription('sub_1')).rejects.toBeInstanceOf(ProviderUnsupportedError)
    await expect(stripe.resumeSubscription('sub_1')).rejects.toThrow(/checkout/)
  })
})

describe('dodo payments', () => {
  const secret = signingSecret(32)

  it('opens a checkout on the test host with the entity in its metadata', async () => {
    const { impl, sent } = fakeFetch(() => ({ session_id: 'cks_1', checkout_url: 'https://test.checkout.dodopayments.com/session/cks_1' }))
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    const session = await dodo.createCheckout({ productId: 'pdt_issue1', kind: 'one_time', customer: { entityId: 'ws_1', email: 'r@example.com', name: 'R' }, successUrl: 'https://comics.my/thanks', discountCode: 'LAUNCH' })
    expect(session.id).toBe('cks_1')
    expect(sent[0]!.url.href).toBe('https://test.dodopayments.com/checkouts')
    expect(sent[0]!.headers.authorization).toBe('Bearer dodo_test_1')
    expect(JSON.parse(sent[0]!.body!)).toMatchObject({ product_cart: [{ product_id: 'pdt_issue1', quantity: 1 }], customer: { email: 'r@example.com' }, return_url: 'https://comics.my/thanks', metadata: { entity_id: 'ws_1' }, discount_codes: ['LAUNCH'] })
  })

  it('calls the live host in production, and each subscription endpoint', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.includes('customer-portal') ? { link: 'https://portal' } : {})
    const dodo = createDodoProvider({ apiKey: 'dodo_live_1', environment: 'production', fetch: impl })
    expect(await dodo.customerPortalUrl('cus_1', { returnUrl: 'https://comics.my/account' })).toBe('https://portal')
    await dodo.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_yearly', proration: 'immediately' })
    await dodo.cancelSubscription('sub_1')
    await dodo.cancelSubscription('sub_1', { immediately: true })
    await dodo.pauseSubscription('sub_1')
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual([
      'POST /customers/cus_1/customer-portal/session',
      'POST /subscriptions/sub_1/change-plan',
      'PATCH /subscriptions/sub_1',
      'PATCH /subscriptions/sub_1',
      'PATCH /subscriptions/sub_1',
    ])
    expect(sent[0]!.url.origin).toBe('https://live.dodopayments.com')
    expect(sent[0]!.url.searchParams.get('return_url')).toBe('https://comics.my/account')
    expect(JSON.parse(sent[1]!.body!)).toMatchObject({ proration_billing_mode: 'prorated_immediately', effective_at: 'immediately' })
    expect(JSON.parse(sent[2]!.body!)).toEqual({ cancel_at_next_billing_date: true })
    expect(JSON.parse(sent[3]!.body!)).toMatchObject({ status: 'cancelled' })
    expect(JSON.parse(sent[4]!.body!)).toEqual({ status: 'paused' })
  })

  it('refunds part of a payment by its line item, and serves the invoice PDF', async () => {
    const pdf = new TextEncoder().encode('%PDF').buffer as ArrayBuffer
    const { impl, sent } = fakeFetch((r) => {
      if (r.url.pathname.endsWith('/line-items')) return { currency: 'EUR', partial_refund_allowed: true, items: [{ items_id: 'pdt_issue1', amount: 499, tax: 80, refundable_amount: 499 }] }
      if (r.url.pathname.startsWith('/payments/')) return { currency: 'EUR', product_cart: [{ product_id: 'pdt_issue1' }] }
      if (r.url.pathname.startsWith('/invoices/')) return pdf
      return { refund_id: 'ref_1', payment_id: 'pay_1', amount: 200, currency: 'EUR', status: 'pending' }
    })
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    expect(await dodo.refundOrder({ orderId: 'pay_1', amount: 200 })).toMatchObject({ id: 'ref_1', orderId: 'pay_1', status: 'pending', currency: 'eur' })
    expect(sent[1]!.url.searchParams.get('currency')).toBe('EUR')
    expect(JSON.parse(sent[2]!.body!)).toMatchObject({ payment_id: 'pay_1', items: [{ item_id: 'pdt_issue1', amount: 200 }], currency: 'EUR' })
    expect(JSON.parse(sent[2]!.body!).reason.length).toBeGreaterThanOrEqual(5)
    const invoice = await dodo.invoice('pay_1')
    expect(invoice.kind).toBe('pdf')
  })

  it('refunds part of a subscription charge by the line it was charged for, after a plan change too', async () => {
    const { impl, sent } = fakeFetch((r) => {
      // The subscription has since moved to pdt_yearly; the payment's own line still names pdt_monthly.
      if (r.url.pathname.endsWith('/line-items')) return { currency: 'USD', partial_refund_allowed: true, items: [{ items_id: 'pdt_monthly', amount: 900, tax: 0, refundable_amount: 900 }] }
      if (r.url.pathname.startsWith('/payments/')) return { currency: 'USD', subscription_id: 'sub_1' }
      return { refund_id: 'ref_2', payment_id: 'pay_2', status: 'pending' }
    })
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await dodo.refundOrder({ orderId: 'pay_2', amount: 300 })
    expect(sent.some(r => r.url.pathname.startsWith('/subscriptions/'))).toBe(false)
    expect(JSON.parse(sent[2]!.body!)).toMatchObject({ items: [{ item_id: 'pdt_monthly', amount: 300 }], currency: 'USD' })
  })

  it('reads a subscription, takes a cancellation back, resumes, and defers a plan change', async () => {
    const { impl, sent } = fakeFetch(r => r.method === 'GET' ? { subscription_id: 'sub_1', status: 'active', product_id: 'pdt_m', customer: { customer_id: 'cus_1' }, metadata: { entity_id: 'ws_1' } } : {})
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    expect((await dodo.getSubscription('sub_1')).id).toBe('sub_1')
    await dodo.uncancelSubscription('sub_1')
    await dodo.resumeSubscription('sub_1')
    await dodo.changePlan({ subscriptionId: 'sub_1', productId: 'pdt_y', proration: 'next_period' })
    expect(JSON.parse(sent[1]!.body!)).toEqual({ cancel_at_next_billing_date: false })
    expect(JSON.parse(sent[2]!.body!)).toEqual({ status: 'active' })
    // Dodo takes a change at the next billing date only in full_immediately, which bills the new plan there; a failed charge keeps the old one.
    expect(JSON.parse(sent[3]!.body!)).toEqual({ product_id: 'pdt_y', quantity: 1, proration_billing_mode: 'full_immediately', effective_at: 'next_billing_date', on_payment_failure: 'prevent_change', cancel_scheduled_change_plan: true })
    await expect(dodo.verifyCheckoutRedirect('?payment_id=pay_1')).rejects.toBeInstanceOf(ProviderUnsupportedError)
  })

  it('reads the change Dodo holds for the next billing date, what it bills, and takes the change back', async () => {
    const next = '2026-12-24T12:00:00Z'
    const held = { subscription_id: 'sub_1', status: 'active', product_id: 'pdt_m', recurring_pre_tax_amount: 1200, currency: 'EUR', next_billing_date: next, scheduled_change: { product_id: 'pdt_basic', effective_at: next }, metadata: { entity_id: 'ws_1' } }
    expect(dodoSubscription(held)).toMatchObject({ amount: 1200, currency: 'eur', scheduledChange: { productId: 'pdt_basic', appliesAt: Date.parse(next) } })
    expect(dodoSubscription({ ...held, scheduled_change: null }).scheduledChange).toBeNull()
    // A delivery without the field says nothing of a change.
    const { scheduled_change: _held, ...unsaid } = held
    expect('scheduledChange' in dodoSubscription(unsaid)).toBe(false)

    const { impl, sent } = fakeFetch(r => r.method === 'GET' ? held : {})
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await dodo.cancelScheduledChange('sub_1')
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual(['GET /subscriptions/sub_1', 'DELETE /subscriptions/sub_1/change-plan/scheduled'])
    // None held: nothing to take back.
    const none = fakeFetch(r => r.method === 'GET' ? { ...held, scheduled_change: null } : {})
    await createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: none.impl }).cancelScheduledChange('sub_1')
    expect(none.sent.map(r => r.method)).toEqual(['GET'])
  })

  it('refunds a whole payment with a reason long enough, and refuses a part of one with no line', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('/line-items') ? { items: [], currency: 'EUR' } : r.method === 'GET' ? { payment_id: 'pay_1', currency: 'EUR' } : { refund_id: 'ref_1', payment_id: 'pay_1', status: 'succeeded' })
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await dodo.refundOrder({ orderId: 'pay_1', reason: 'no' })
    expect(JSON.parse(sent[0]!.body!)).toEqual({ payment_id: 'pay_1', reason: 'Refund requested by the customer' })
    await expect(dodo.refundOrder({ orderId: 'pay_1', amount: 100 })).rejects.toThrow(/no line item/)
    expect(readDodoEvent({ type: 'dispute.opened', data: { payment_id: 'pay_1' } })).toMatchObject({ type: 'order.disputed', orderId: 'pay_1', subscriptionId: null })
  })

  it('says where to go when an earlier refund left only the settlement currency', async () => {
    const impl = (async (input: URL | RequestInfo) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/line-items')) return Response.json({ currency: 'EUR', partial_refund_allowed: true, items: [{ items_id: 'pdt_1' }] })
      if (url.pathname.startsWith('/payments/')) return Response.json({ currency: 'EUR' })
      return Response.json({ code: 'REFUND_CURRENCY_NOT_SUPPORTED' }, { status: 422 })
    }) as typeof fetch
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await expect(dodo.refundOrder({ orderId: 'pay_4', amount: 100 })).rejects.toThrow(/dashboard/)
  })

  it('refuses a partial refund the payment method does not allow', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('/line-items') ? { currency: 'USD', partial_refund_allowed: false, items: [{ items_id: 'pdt_1' }] } : { currency: 'USD' })
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await expect(dodo.refundOrder({ orderId: 'pay_3', amount: 100 })).rejects.toBeInstanceOf(ProviderUnsupportedError)
    expect(sent.every(r => r.method === 'GET')).toBe(true)
  })

  it('verifies a Standard Webhooks delivery and reads its events', async () => {
    const body = JSON.stringify({ business_id: 'bus_1', type: 'payment.succeeded', timestamp: '2026-11-24T12:00:00Z', data: { payload_type: 'Payment', payment_id: 'pay_1', customer: { customer_id: 'cus_1', email: 'r@example.com' }, total_amount: 499, tax: 80, currency: 'EUR', metadata: { entity_id: 'ws_1' }, product_cart: [{ product_id: 'pdt_issue1', quantity: 1 }] } })
    const now = new Date()
    const headers = new Headers({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(Math.floor(now.getTime() / 1000)), 'webhook-signature': new Webhook(secret).sign('msg_1', now, body) })
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const delivery = await dodo.verifyWebhook(body, headers, [secret])
    expect(delivery).toMatchObject({ id: 'msg_1', event: { type: 'order.paid', order: { id: 'pay_1', entityId: 'ws_1', productId: 'pdt_issue1', amount: 499, taxAmount: 80, currency: 'eur' } } })
    expect(await dodo.verifyWebhook(`${body} `, headers, [secret])).toBeNull()

    expect(readDodoEvent({ type: 'subscription.on_hold', data: { subscription_id: 'sub_1', status: 'on_hold', product_id: 'pdt_m', customer: { customer_id: 'cus_1' }, previous_billing_date: '2026-11-24T00:00:00Z', next_billing_date: '2026-12-24T00:00:00Z', cancel_at_next_billing_date: false, metadata: {} } }))
      .toMatchObject({ type: 'subscription.updated', subscription: { id: 'sub_1', status: 'past_due', customerId: 'cus_1', currentPeriodStart: Date.UTC(2026, 10, 24), currentPeriodEnd: Date.UTC(2026, 11, 24) } })
    expect(readDodoEvent({ type: 'refund.succeeded', data: { refund_id: 'ref_1', payment_id: 'pay_1', status: 'succeeded' } })).toMatchObject({ type: 'order.refunded', refund: { orderId: 'pay_1', status: 'succeeded' } })
    expect(readDodoEvent({ type: 'payout.success', data: {} }).type).toBe('ignored')
    // A card saved in the portal pays 0 and is no order; one that also settles a failed renewal charges it, and is.
    const cardSaved = { payment_id: 'pay_2', subscription_id: 'sub_1', customer: { customer_id: 'cus_1' }, total_amount: 0, currency: 'EUR', charge_type: null, is_update_payment_method: true, product_cart: null, metadata: {} }
    expect(readDodoEvent({ type: 'payment.succeeded', data: cardSaved }).type).toBe('ignored')
    expect(readDodoEvent({ type: 'payment.succeeded', data: { ...cardSaved, total_amount: 1327 } })).toMatchObject({ type: 'order.paid', order: { id: 'pay_2', amount: 1327, subscriptionId: 'sub_1' } })
    expect(readDodoEvent({ type: 'payment.succeeded', data: { ...cardSaved, is_update_payment_method: false, charge_type: 'new' } }).type).toBe('order.paid')
  })

  it('reads a trial while its first period is not charged, never once a charge moved it', () => {
    const created = '2026-12-08T15:01:45.195395Z'
    const trial = { subscription_id: 'sub_1', status: 'active', trial_period_days: 1, created_at: created, previous_billing_date: '2026-12-08T15:01:45.195870Z', next_billing_date: '2026-12-09T15:01:48.492988Z', metadata: {} }
    expect(dodoSubscription(trial).status).toBe('trialing')
    expect(dodoSubscription({ ...trial, previous_billing_date: undefined }).status).toBe('trialing')
    // Charged, then its next billing date moved back inside the trial's day.
    expect(dodoSubscription({ ...trial, previous_billing_date: '2026-12-08T15:05:15Z', next_billing_date: '2026-12-08T15:07:00Z' }).status).toBe('active')
    expect(dodoSubscription({ ...trial, previous_billing_date: '2026-12-09T15:01:48Z', next_billing_date: '2027-01-09T15:01:48Z' }).status).toBe('active')
  })
})

describe('creem', () => {
  const secret = 'creem_whsec_test'

  it('opens a checkout on the test host with the API key header', async () => {
    const { impl, sent } = fakeFetch(() => ({ id: 'ch_1', checkout_url: 'https://checkout.creem.io/ch_1' }))
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: impl })
    expect(await creem.createCheckout({ productId: 'prod_1', kind: 'one_time', customer: { entityId: 'ws_1', email: 'r@example.com' }, successUrl: 'https://comics.my/thanks', idempotencyKey: 'req_1' })).toEqual({ id: 'ch_1', url: 'https://checkout.creem.io/ch_1' })
    expect(sent[0]!.url.href).toBe('https://test-api.creem.io/v1/checkouts')
    expect(sent[0]!.headers['x-api-key']).toBe('creem_test_1')
    expect(JSON.parse(sent[0]!.body!)).toMatchObject({ product_id: 'prod_1', request_id: 'req_1', customer: { email: 'r@example.com' }, metadata: { entity_id: 'ws_1' } })
  })

  it('verifies the body HMAC and reads its events', async () => {
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const body = JSON.stringify({ id: 'evt_1', eventType: 'checkout.completed', created_at: NOW, object: { id: 'ch_1', metadata: { entity_id: 'ws_1' }, product: { id: 'prod_1' }, customer: { id: 'cust_1', email: 'r@example.com' }, order: { id: 'ord_1', transaction: 'tran_1', amount: 499, amount_paid: 499, tax_amount: 80, currency: 'EUR', status: 'paid', type: 'one_time' } } })
    const headers = new Headers({ 'creem-signature': await hmacSha256Hex(secret, body) })
    expect(await creem.verifyWebhook(body, headers, ['old', secret])).toMatchObject({ id: 'evt_1', event: { type: 'order.paid', order: { id: 'tran_1', entityId: 'ws_1', productId: 'prod_1', customerId: 'cust_1', currency: 'eur' } } })
    expect(await creem.verifyWebhook(body, new Headers({ 'creem-signature': 'ab' }), [secret])).toBeNull()
    expect(await creem.verifyWebhook(body, new Headers(), [secret])).toBeNull()

    expect(readCreemEvent({ eventType: 'checkout.completed', object: { subscription: { id: 'sub_1' } } }).type).toBe('ignored')
    expect(readCreemEvent({ eventType: 'subscription.scheduled_cancel', object: { id: 'sub_1', status: 'scheduled_cancel', product: { id: 'prod_m' }, customer: { id: 'cust_1' }, current_period_start_date: '2026-11-24T00:00:00.000Z', current_period_end_date: '2026-12-24T00:00:00.000Z' } }))
      .toMatchObject({ subscription: { status: 'active', cancelAtPeriodEnd: true, productId: 'prod_m', currentPeriodStart: Date.UTC(2026, 10, 24), currentPeriodEnd: Date.UTC(2026, 11, 24) } })
    expect(readCreemEvent({ eventType: 'subscription.paid', object: { id: 'sub_1', product: { id: 'prod_m' }, last_transaction: { id: 'tran_2', amount: 900, currency: 'USD' }, metadata: { entity_id: 'ws_1' } } }))
      .toMatchObject({ type: 'order.paid', order: { id: 'tran_2', subscriptionId: 'sub_1', entityId: 'ws_1' }, subscription: { id: 'sub_1', productId: 'prod_m', entityId: 'ws_1' } })
    expect(readCreemEvent({ eventType: 'refund.created', object: { id: 'ref_1', status: 'succeeded', refund_amount: 499, refund_currency: 'EUR', transaction: { id: 'tran_1' } } }))
      .toMatchObject({ type: 'order.refunded', refund: { orderId: 'tran_1', amount: 499, status: 'succeeded' } })
  })

  it('checks the success redirect\'s signature', async () => {
    const pairs = 'checkout_id=ch_1|order_id=ord_1|customer_id=cust_1|product_id=prod_1'
    const signature = await sha256Hex(`${pairs}|salt=creem_test_1`)
    const search = `?checkout_id=ch_1&order_id=ord_1&customer_id=cust_1&subscription_id=&product_id=prod_1&signature=${signature}`
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    expect(await creem.verifyCheckoutRedirect(search)).toBe(true)
    expect(await creem.verifyCheckoutRedirect(search.replace('ord_1', 'ord_2'))).toBe(false)
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    await expect(stripe.verifyCheckoutRedirect(search)).rejects.toBeInstanceOf(ProviderUnsupportedError)
  })

  it('drives the portal and each subscription endpoint', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('/customers/billing') ? { customer_portal_link: 'https://creem.io/portal/1' } : r.method === 'GET' ? { id: 'sub_1', status: 'active', product: { id: 'prod_m' }, customer: { id: 'cust_1' } } : {})
    const creem = createCreemProvider({ apiKey: 'creem_1', environment: 'production', fetch: impl })
    expect(await creem.customerPortalUrl('cust_1')).toBe('https://creem.io/portal/1')
    expect((await creem.getSubscription('sub_1')).id).toBe('sub_1')
    await creem.changePlan({ subscriptionId: 'sub_1', productId: 'prod_y', proration: 'immediately' })
    await creem.changePlan({ subscriptionId: 'sub_1', productId: 'prod_y', proration: 'next_period' })
    await creem.cancelSubscription('sub_1')
    await creem.cancelSubscription('sub_1', { immediately: true })
    await creem.uncancelSubscription('sub_1')
    await creem.pauseSubscription('sub_1')
    await creem.resumeSubscription('sub_1')
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual([
      'POST /v1/customers/billing',
      'GET /v1/subscriptions',
      'POST /v1/subscriptions/sub_1/upgrade',
      'POST /v1/subscriptions/sub_1/upgrade',
      'POST /v1/subscriptions/sub_1/cancel',
      'POST /v1/subscriptions/sub_1/cancel',
      'POST /v1/subscriptions/sub_1/resume',
      'POST /v1/subscriptions/sub_1/pause',
      'POST /v1/subscriptions/sub_1/resume',
    ])
    expect(sent[1]!.url.searchParams.get('subscription_id')).toBe('sub_1')
    expect(JSON.parse(sent[2]!.body!)).toMatchObject({ update_behavior: 'proration-charge-immediately' })
    expect(JSON.parse(sent[3]!.body!)).toMatchObject({ update_behavior: 'proration-none' })
    expect(JSON.parse(sent[4]!.body!)).toEqual({ mode: 'scheduled' })
    expect(JSON.parse(sent[5]!.body!)).toEqual({ mode: 'immediate' })
    expect(readCreemEvent({ eventType: 'dispute.created', object: { id: 'dis_1', transaction: { id: 'tran_1' }, subscription: { id: 'sub_1' } } }))
      .toMatchObject({ type: 'order.disputed', orderId: 'tran_1', subscriptionId: 'sub_1' })
    expect(await creem.verifyCheckoutRedirect('?checkout_id=ch_1')).toBe(false)
  })

  it('refuses a quantity in a plan change, which its upgrade cannot carry', async () => {
    const { impl, sent } = fakeFetch(() => ({}))
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: impl })
    await expect(creem.changePlan({ subscriptionId: 'sub_1', productId: 'prod_y', proration: 'immediately', quantity: 3 })).rejects.toBeInstanceOf(ProviderUnsupportedError)
    expect(sent).toHaveLength(0)
  })

  it('refunds a whole order through POST /v1/refunds, and leaves part of one to the dashboard', async () => {
    const { impl, sent } = fakeFetch(() => ({ status: 'pending' }))
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: impl })
    expect(await creem.refundOrder({ orderId: 'tran_1', reason: 'customer_request' })).toEqual({ id: 'tran_1', orderId: 'tran_1', subscriptionId: null, amount: null, currency: null, status: 'pending' })
    expect(sent.map(r => `${r.method} ${r.url.pathname}`)).toEqual(['POST /v1/refunds'])
    expect(JSON.parse(sent[0]!.body!)).toEqual({ transaction_id: 'tran_1' })
    await expect(creem.refundOrder({ orderId: 'tran_1', amount: 100 })).rejects.toThrow(/dashboard/)
    expect(sent).toHaveLength(1)
    const canceled = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({ status: 'canceled' })).impl })
    expect((await canceled.refundOrder({ orderId: 'tran_1' })).status).toBe('failed')
  })

  it('has no invoice API, nor a scheduled plan change to take back: it says what to do instead', async () => {
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    await expect(creem.invoice('tran_1')).rejects.toBeInstanceOf(ProviderUnsupportedError)
    await expect(creem.cancelScheduledChange('sub_1')).rejects.toThrow(/change the plan back/)
  })

  it('leaves out a success URL Creem refuses, a port on a host but localhost or an IP host, so the checkout still opens', async () => {
    const successUrlOf = async (successUrl: string) => {
      const { impl, sent } = fakeFetch(() => ({ id: 'ch_1', checkout_url: 'https://checkout.creem.io/ch_1' }))
      await createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: impl }).createCheckout({ productId: 'prod_1', kind: 'one_time', customer: { entityId: 'ws_1' }, successUrl })
      return (JSON.parse(sent[0]!.body!) as { success_url?: string }).success_url
    }
    for (const kept of ['https://comics.my/thanks', 'https://app.localhost/billing', 'https://localhost:8443/billing', 'http://localhost:3000/billing']) expect(await successUrlOf(kept)).toBe(kept)
    for (const refused of ['https://nuxt-backend.localhost:8443/billing', 'https://example.com:8443/billing', 'http://127.0.0.1:3000/billing', 'http://[::1]:3000/billing']) expect(await successUrlOf(refused)).toBeUndefined()
  })
})

describe('the EU digital-content consent', () => {
  it('refuses anything but an explicit tick, and round-trips through metadata', async () => {
    await expect(recordDigitalContentConsent({ accepted: 'true' })).rejects.toThrow(/withdrawal/)
    await expect(recordDigitalContentConsent({ accepted: undefined })).rejects.toThrow()
    const consent = await recordDigitalContentConsent({ accepted: true, now: NOW })
    expect(consent.textHash).toMatch(/^[0-9a-f]{64}$/)
    const metadata = consentMetadata(consent)
    for (const [key, value] of Object.entries(metadata)) {
      expect(key.length).toBeLessThanOrEqual(40)
      expect(value.length).toBeLessThanOrEqual(500)
    }
    expect(consentFromMetadata(metadata)).toEqual(consent)
    expect(consentFromMetadata({})).toBeNull()
  })
})

describe('the commerce webhook route', () => {
  function logCtx() {
    const rows: Array<Record<string, unknown>> = []
    const ctx = {
      runQuery: vi.fn(async (_ref: unknown, args: { deliveryId: string }) => rows.find(row => row.deliveryId === args.deliveryId && row.outcome === 'ok') ?? null),
      runMutation: vi.fn(async (_ref: unknown, row: Record<string, unknown>) => {
        rows.push(row)
        return null
      }),
    }
    return { ctx, rows }
  }
  const webhookLog = { record: 'record', find: 'find', listRecent: 'listRecent' } as never
  const secret = signingSecret()

  it('verifies, hands the neutral event on once, and dedupes a redelivery by the body id', async () => {
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const onEvent = vi.fn(async (_ctx: unknown, _event: unknown) => {})
    const handler = createCommerceWebhookHandler({ provider: stripe, secrets: [secret], webhookLog, onEvent })
    const body = JSON.stringify({ id: 'evt_route', type: 'customer.subscription.created', data: { object: { id: 'sub_1', status: 'active', metadata: { entity_id: 'ws_1' } } } })
    const at = Math.floor(Date.now() / 1000)
    const request = async () => new Request('https://x/billing/events', { method: 'POST', body, headers: { 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(secret, `${at}.${body}`)}` } })
    const { ctx, rows } = logCtx()

    expect((await handler(ctx, await request())).status).toBe(200)
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onEvent.mock.calls[0]![1]).toMatchObject({ type: 'subscription.updated', subscription: { entityId: 'ws_1' } })
    expect(rows.at(-1)).toMatchObject({ service: 'billing', deliveryId: 'evt_route', outcome: 'ok', type: 'customer.subscription.created' })

    expect(await (await handler(ctx, await request())).text()).toBe('Already processed')
    expect(onEvent).toHaveBeenCalledTimes(1)
  })

  it('dedupes Stripe and Creem by the signed body id, never by a header a replay can change', async () => {
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const onEvent = vi.fn(async (_ctx: unknown, _event: unknown) => {})
    const handler = createCommerceWebhookHandler({ provider: creem, secrets: [secret], webhookLog, onEvent })
    const body = JSON.stringify({ id: 'evt_creem', eventType: 'subscription.active', object: { id: 'sub_1', status: 'active' } })
    const signature = await hmacSha256Hex(secret, body)
    const request = (id: string) => new Request('https://x/billing/events', { method: 'POST', body, headers: { 'creem-signature': signature, 'webhook-id': id } })
    const { ctx, rows } = logCtx()
    expect((await handler(ctx, request('first'))).status).toBe(200)
    expect(rows.at(-1)).toMatchObject({ deliveryId: 'evt_creem' })
    expect(await (await handler(ctx, request('other'))).text()).toBe('Already processed')
    expect(onEvent).toHaveBeenCalledTimes(1)
  })

  it('logs an event it does not use as ignored, and a signed body that is no JSON as unreadable', async () => {
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const onEvent = vi.fn(async () => {})
    const handler = createCommerceWebhookHandler({ provider: creem, secrets: [secret], webhookLog, onEvent })
    const send = async (body: string) => new Request('https://x/billing/events', { method: 'POST', body, headers: { 'creem-signature': await hmacSha256Hex(secret, body) } })
    const { ctx, rows } = logCtx()
    expect((await handler(ctx, await send(JSON.stringify({ id: 'evt_ign', eventType: 'checkout.completed', object: { subscription: { id: 'sub_1' } } })))).status).toBe(200)
    expect(rows.at(-1)).toMatchObject({ deliveryId: 'evt_ign', outcome: 'ok', note: 'ignored' })
    expect((await handler(ctx, await send('not json'))).status).toBe(400)
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('dedupes Dodo by the webhook-id its signature covers', async () => {
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const key = `whsec_${btoa('dodo-route-secret-0123456789abcd')}`
    const onEvent = vi.fn(async () => {})
    const handler = createCommerceWebhookHandler({ provider: dodo, secrets: [key], webhookLog, onEvent })
    const body = JSON.stringify({ type: 'dispute.opened', data: { payment_id: 'pay_1' } })
    const at = new Date()
    const request = () => new Request('https://x/billing/events', { method: 'POST', body, headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': new Webhook(key).sign('msg_1', at, body) } })
    const { ctx, rows } = logCtx()
    expect((await handler(ctx, request())).status).toBe(200)
    expect(rows.at(-1)).toMatchObject({ deliveryId: 'msg_1', outcome: 'ok' })
    expect(await (await handler(ctx, request())).text()).toBe('Already processed')
    expect(onEvent).toHaveBeenCalledTimes(1)
  })

  it('refuses a forged delivery, and answers 503 without a secret', async () => {
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({})).impl })
    const onEvent = vi.fn(async () => {})
    const forged = new Request('https://x/billing/events', { method: 'POST', body: '{"id":"evt_x","type":"invoice.paid"}', headers: { 'stripe-signature': 't=1,v1=00' } })
    const { ctx } = logCtx()
    expect((await createCommerceWebhookHandler({ provider: stripe, secrets: [secret], webhookLog, onEvent })(ctx, forged.clone())).status).toBe(403)
    expect((await createCommerceWebhookHandler({ provider: stripe, secrets: [], webhookLog, onEvent })(ctx, forged)).status).toBe(503)
    expect(onEvent).not.toHaveBeenCalled()
  })
})

describe('reading what a provider leaves out', () => {
  // A payload with only its id, as an older API version, a test event or a
  // dashboard action can send: every reader answers its neutral defaults,
  // never `undefined`, so the package's validators accept it.
  const sparseOrder = { customerId: null, entityId: null, productId: null, subscriptionId: null, amount: 0, taxAmount: null, currency: '', metadata: {} }

  it('reads a bare Stripe invoice, session and subscription, and the older shapes', () => {
    expect(stripeInvoiceOrder({ id: 'in_1' })).toEqual({ id: 'in_1', ...sparseOrder })
    expect(stripeSessionOrder({ id: 'cs_1' })).toEqual({ id: 'cs_1', ...sparseOrder })
    expect(stripeSessionOrder({ id: 'cs_2', client_reference_id: 'ws_1' }).entityId).toBe('ws_1')
    expect(stripeSubscription({ id: 'sub_1', status: 'something_new', cancel_at: 1_800_000_000 })).toMatchObject({ status: 'incomplete', cancelAtPeriodEnd: true, productId: null, currentPeriodEnd: null })
    // Before basil: the subscription and tax on the invoice, the price on the line.
    expect(stripeInvoiceOrder({ id: 'in_2', subscription: 'sub_1', tax: 80, lines: { data: [{ price: { id: 'price_1' } }] } }))
      .toMatchObject({ subscriptionId: 'sub_1', taxAmount: 80, productId: 'price_1' })
    expect(stripeInvoiceOrder({ id: 'in_3', total_taxes: [{ amount: 50 }, { amount: 'x' }] }).taxAmount).toBe(50)
  })

  it('reads each Stripe refund status, an unknown event, and an event with no object', () => {
    const refund = (status: string) => readStripeEvent({ type: 'refund.updated', data: { object: { id: 're_1', status, charge: 'ch_1' } } })
    expect(refund('succeeded')).toMatchObject({ refund: { status: 'succeeded', orderId: 'ch_1', currency: null } })
    expect(refund('failed')).toMatchObject({ refund: { status: 'failed' } })
    expect(refund('canceled')).toMatchObject({ refund: { status: 'failed' } })
    expect(refund('pending')).toMatchObject({ refund: { status: 'pending' } })
    expect(readStripeEvent({ type: 'customer.created' })).toEqual({ type: 'ignored', providerType: 'customer.created' })
  })

  it('reads an active Dodo subscription as trialing while its next charge is still the trial\'s end', () => {
    const created = '2026-12-01T10:00:00Z'
    const trial = { subscription_id: 'sub_1', customer_id: 'cus_1', status: 'active', created_at: created, previous_billing_date: created, trial_period_days: 14 }
    expect(dodoSubscription({ ...trial, next_billing_date: '2026-12-15T10:00:05Z' })).toMatchObject({ status: 'trialing', currentPeriodStart: Date.parse(created), currentPeriodEnd: Date.parse('2026-12-15T10:00:05Z') })
    // Charged once the trial ended: the next charge is a period later.
    expect(dodoSubscription({ ...trial, previous_billing_date: '2026-12-15T10:00:05Z', next_billing_date: '2027-01-15T10:00:05Z' }).status).toBe('active')
    expect(dodoSubscription({ ...trial, trial_period_days: 0, next_billing_date: '2027-01-01T10:00:00Z' }).status).toBe('active')
    expect(dodoSubscription({ ...trial, status: 'on_hold', next_billing_date: '2026-12-15T10:00:05Z' }).status).toBe('past_due')
  })

  it('reads a bare Dodo payment and subscription, and each refund status', () => {
    expect(dodoOrder({ payment_id: 'pay_1' })).toEqual({ id: 'pay_1', ...sparseOrder })
    expect(dodoSubscription({ subscription_id: 'sub_1', customer_id: 'cus_1', status: 'something_new' })).toMatchObject({ customerId: 'cus_1', status: 'incomplete', currentPeriodEnd: null })
    const refund = (status: string) => readDodoEvent({ type: 'refund.succeeded', data: { refund_id: 'ref_1', status } })
    expect(refund('succeeded')).toMatchObject({ refund: { status: 'succeeded', orderId: null } })
    expect(refund('failed')).toMatchObject({ refund: { status: 'failed' } })
    expect(refund('pending')).toMatchObject({ refund: { status: 'pending' } })
    expect(readDodoEvent({ type: 'license_key.created' })).toEqual({ type: 'ignored', providerType: 'license_key.created' })
  })

  it('reads a bare Creem checkout, renewal and subscription, and each refund status', () => {
    expect(creemCheckoutOrder({ id: 'ch_1' })).toEqual({ id: 'ch_1', ...sparseOrder })
    expect(creemCheckoutOrder({ id: 'ch_2', order: { id: 'ord_2', amount: 900, customer: 'cust_1', product: 'prod_1' } }))
      .toMatchObject({ id: 'ord_2', amount: 900, customerId: 'cust_1', productId: 'prod_1' })
    expect(creemRenewalOrder({ id: 'sub_1' })).toEqual({ id: 'sub_1', ...sparseOrder, subscriptionId: 'sub_1' })
    expect(creemRenewalOrder({ id: 'sub_1', last_transaction_id: 'tran_9', last_transaction: undefined }).id).toBe('tran_9')
    expect(creemRenewalOrder({ id: 'sub_1', last_transaction: { id: 'tran_8', amount: 700 } }).amount).toBe(700)
    expect(creemSubscription({ id: 'sub_1', status: 'something_new' })).toMatchObject({ status: 'incomplete', cancelAtPeriodEnd: false })
    const refund = (status: string) => readCreemEvent({ eventType: 'refund.created', object: { id: 'ref_1', status } })
    expect(refund('failed')).toMatchObject({ refund: { status: 'failed', orderId: null, currency: null } })
    expect(refund('pending')).toMatchObject({ refund: { status: 'pending' } })
    expect(readCreemEvent({ eventType: 'customer.created' })).toEqual({ type: 'ignored', providerType: 'customer.created' })
  })
})

describe('the provider requests the other options make', () => {
  it('sends a Dodo checkout for a returning customer with a code and a trial, and one for a guest', async () => {
    const { impl, sent } = fakeFetch(() => ({ session_id: 'cks_1', checkout_url: 'https://checkout.dodopayments.com/cks_1' }))
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await dodo.createCheckout({ productId: 'pdt_m', kind: 'subscription', customer: { entityId: 'ws_1', providerCustomerId: 'cus_1' }, successUrl: 'https://comics.my/thanks', discountCode: 'LAUNCH', trialDays: 7 })
    await dodo.createCheckout({ productId: 'pdt_1', kind: 'one_time', customer: { entityId: 'ws_1' }, successUrl: 'https://comics.my/thanks' })
    expect(JSON.parse(sent[0]!.body!)).toMatchObject({ customer: { customer_id: 'cus_1' }, discount_codes: ['LAUNCH'], subscription_data: { trial_period_days: 7 } })
    const guest = JSON.parse(sent[1]!.body!)
    expect(guest.customer).toBeUndefined()
    expect(guest.subscription_data).toBeUndefined()
    // The page offers a code unless the checkout turns it off, as a gift's does.
    expect(guest.feature_flags).toBeUndefined()
    await dodo.createCheckout({ productId: 'pdt_1', kind: 'one_time', customer: { entityId: 'ws_1' }, successUrl: 'https://comics.my/thanks', allowDiscountCodes: false })
    expect(JSON.parse(sent[2]!.body!)).toMatchObject({ feature_flags: { allow_discount_code: false } })
  })

  it('keeps a Dodo reason the customer gave, and passes any other refusal on as it is', async () => {
    const { impl, sent } = fakeFetch(() => ({ refund_id: 'ref_1', payment_id: 'pay_1', status: 'pending' }))
    const dodo = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: impl })
    await dodo.refundOrder({ orderId: 'pay_1', reason: 'Bought the wrong plan' })
    expect(JSON.parse(sent[0]!.body!).reason).toBe('Bought the wrong plan')
    const refusing = createDodoProvider({ apiKey: 'dodo_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({ code: 'PAYMENT_NOT_FOUND' }), 404).impl })
    await expect(refusing.refundOrder({ orderId: 'pay_x' })).rejects.toMatchObject({ statusCode: 404, code: 'PAYMENT_NOT_FOUND' })
  })

  it('sends a Creem checkout for a returning customer, and one with no customer at all', async () => {
    const { impl, sent } = fakeFetch(() => ({ id: 'ch_1', checkout_url: 'https://checkout.creem.io/ch_1' }))
    const creem = createCreemProvider({ apiKey: 'creem_test_1', environment: 'sandbox', fetch: impl })
    await creem.createCheckout({ productId: 'prod_1', kind: 'one_time', customer: { entityId: 'ws_1', providerCustomerId: 'cust_1' }, successUrl: 'https://comics.my/thanks' })
    await creem.createCheckout({ productId: 'prod_1', kind: 'one_time', customer: { entityId: 'ws_2' }, successUrl: 'https://comics.my/thanks' })
    expect(JSON.parse(sent[0]!.body!)).toMatchObject({ customer: { id: 'cust_1' }, request_id: 'ws_1' })
    expect(JSON.parse(sent[1]!.body!).customer).toBeUndefined()
    // The redirect check takes parsed params as well as the raw query.
    expect(await creem.verifyCheckoutRedirect(new URLSearchParams({ checkout_id: 'ch_1' }))).toBe(false)
  })

  it('refunds a Stripe one-time order with a key and a reason, and refuses an invoice nothing paid', async () => {
    const { impl, sent } = fakeFetch(r => r.url.pathname.endsWith('/invoice_payments') ? { data: [] } : { id: 're_1', status: 'pending', payment_intent: 'pi_1' })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    await stripe.refundOrder({ orderId: 'pi_1', amount: 200, reason: 'Duplicate purchase', idempotencyKey: 'refund_1' })
    expect(sent[0]!.headers['idempotency-key']).toBe('refund_1')
    const form = new URLSearchParams(sent[0]!.body)
    expect([form.get('payment_intent'), form.get('amount'), form.get('metadata[reason]')]).toEqual(['pi_1', '200', 'Duplicate purchase'])
    await expect(stripe.refundOrder({ orderId: 'in_unpaid' })).rejects.toThrow(/no paid PaymentIntent/)
    // A refusal whose refunds can't be listed stays as Stripe gave it.
    const refused = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: fakeFetch(() => ({ error: { type: 'invalid_request_error', message: 'A previous attempt to refund charge ch_1 failed' } }), 400).impl })
    const error = await refused.refundOrder({ orderId: 'pi_1' }).then(() => null, (caught: unknown) => caught as ProviderHttpError)
    expect(error).toMatchObject({ statusCode: 400, code: 'invalid_request_error' })
  })

  it('defers a Stripe plan change on the same interval on a schedule, and names a dispute by its invoice', async () => {
    const monthly = { recurring: { interval: 'month' } }
    const { impl, sent } = fakeFetch((r) => {
      if (r.url.pathname.includes('/prices/')) return monthly
      if (r.url.pathname.endsWith('/invoice_payments')) return { data: [{ invoice: { id: 'in_1', parent: { subscription_details: { subscription: 'sub_1' } } } }] }
      return { id: 'sub_1', items: { data: [{ id: 'si_1', price: { id: 'price_a', ...monthly } }] } }
    })
    const stripe = createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl })
    await stripe.changePlan({ subscriptionId: 'sub_1', productId: 'price_b', proration: 'next_period' })
    expect(sent.at(-1)!.url.pathname).toMatch(/^\/v1\/subscription_schedules\//)
    expect(new URLSearchParams(sent.at(-1)!.body).get('proration_behavior')).toBe('none')

    const secret = signingSecret()
    const body = JSON.stringify({ id: 'evt_dp', type: 'charge.dispute.created', data: { object: { id: 'dp_1', payment_intent: 'pi_1', charge: 'ch_1' } } })
    const at = Math.floor(NOW / 1000)
    const headers = new Headers({ 'stripe-signature': `t=${at},v1=${await hmacSha256Hex(secret, `${at}.${body}`)}` })
    expect((await stripe.verifyWebhook(body, headers, ['', secret], NOW))?.event).toMatchObject({ type: 'order.disputed', orderId: 'in_1', subscriptionId: 'sub_1' })
  })
})

describe('the shared provider client', () => {
  it('reads each shape of error code, an empty answer, and a base URL with its slash', async () => {
    const refusal = async (body: unknown) => {
      const impl = (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 400 })) as unknown as typeof fetch
      return createStripeProvider({ apiKey: 'sk_test_1', environment: 'sandbox', fetch: impl }).getSubscription('sub_1').catch((error: ProviderHttpError) => error.code)
    }
    expect(await refusal({ error: { type: 'invalid_request_error' } })).toBe('invalid_request_error')
    expect(await refusal({ code: 'NOT_FOUND' })).toBe('NOT_FOUND')
    expect(await refusal({ error: 'plain' })).toBeUndefined()
    expect(await refusal({ code: 'x'.repeat(81) })).toBeUndefined()
    expect(await refusal('null')).toBeUndefined()
    expect(await refusal('not json')).toBeUndefined()

    const empty = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch
    const call = providerClient('dodo', 'https://test.dodopayments.com/', {}, empty)
    expect(await call('pause', { method: 'PATCH', path: '/subscriptions/sub_1', query: { skip: undefined, flag: true } })).toBeUndefined()
    expect(String((empty as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toBe('https://test.dodopayments.com/subscriptions/sub_1?flag=true')
  })

  it('puts the whole exchange under the deadline, the reading of the body included', async () => {
    // The headers arrive; the body never does.
    const stalled = (async () => new Response(new ReadableStream({ start() {} }), { status: 200 })) as unknown as typeof fetch
    const slow = providerClient('dodo', 'https://test.dodopayments.com/', {}, stalled, { timeoutMs: 20 })
    await expect(slow('read', { method: 'GET', path: 'subscriptions/sub_1' })).rejects.toMatchObject({ statusCode: 0, retryable: true })
    await expect(slow('invoice', { method: 'GET', path: 'invoices/in_1', binary: true })).rejects.toMatchObject({ statusCode: 0, retryable: true })
    // A refusal under a deadline is still the provider's own, and an answer in time is the answer.
    const refusing = (async () => new Response('{"code":"NOPE"}', { status: 422 })) as unknown as typeof fetch
    await expect(providerClient('dodo', 'https://test.dodopayments.com/', {}, refusing, { timeoutMs: 1000 })('read', { method: 'GET', path: 'x' })).rejects.toMatchObject({ statusCode: 422, code: 'NOPE', retryable: false })
    const answering = (async () => new Response('{"id":"sub_1"}')) as unknown as typeof fetch
    expect(await providerClient('dodo', 'https://test.dodopayments.com/', {}, answering, { timeoutMs: 1000 })('read', { method: 'GET', path: 'x' })).toEqual({ id: 'sub_1' })
  })

  it('reads a 200 that is not JSON as an answer it cannot use, and keeps none of the body', async () => {
    const html = (async () => new Response('<html>the gateway, naming a customer</html>', { status: 200 })) as unknown as typeof fetch
    for (const options of [{}, { timeoutMs: 1000 }]) {
      const error = await providerClient('dodo', 'https://test.dodopayments.com/', {}, html, options)('read', { method: 'GET', path: 'x' }).catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(ProviderAnswerError)
      expect(error).toMatchObject({ provider: 'dodo', statusCode: 200, code: 'unreadable_answer', retryable: false })
      expect(`${(error as Error).message} ${JSON.stringify(error)}`).not.toMatch(/gateway|customer|html/)
    }
  })

  it('lets a provider\'s URL out only when it parses, is https and carries no credentials, and an id into a path only as one segment', () => {
    expect(providerUrl('polar', 'checkout', 'https://pay.example/c/1?session=2')).toBe('https://pay.example/c/1?session=2')
    for (const hostile of ['javascript:alert(1)', 'http://pay.example/c/1', 'https://buyer:hunter2@pay.example/c/1', 'https://buyer@pay.example/c/1', 'data:text/html,pay', '//pay.example/c/1', '/c/1', 'not a url', '', null, undefined, 7, { url: 'https://pay.example' }]) {
      const error = (() => {
        try {
          return providerUrl('polar', 'checkout', hostile)
        }
        catch (thrown) {
          return thrown
        }
      })()
      expect(error, String(hostile)).toBeInstanceOf(ProviderAnswerError)
      if (typeof hostile === 'string' && hostile.length > 8) expect((error as Error).message).not.toContain(hostile)
    }
    expect(pathSegment('sub_1')).toBe('sub_1')
    expect(pathSegment('a/../b?c#d')).toBe('a%2F..%2Fb%3Fc%23d')
    for (const id of ['', '.', '..']) expect(() => pathSegment(id), `"${id}"`).toThrow(TypeError)
    expect([loggableId('sub_1'), loggableId('b60e5363-5ffc-4d8b-9a1b-000000000000'), loggableId('two words'), loggableId('x'.repeat(81)), loggableId(''), loggableId(7)]).toEqual(['sub_1', 'b60e5363-5ffc-4d8b-9a1b-000000000000', undefined, undefined, undefined, undefined])
  })

  it('keeps metadata\'s scalar values as strings, and reads dates and numbers strictly', async () => {
    expect(stringMetadata({ a: 'x', b: 2, c: true, d: null, e: { f: 1 } })).toEqual({ a: 'x', b: '2', c: 'true' })
    expect(stringMetadata(null)).toEqual({})
    expect(idOf('')).toBeNull()
    expect(idOf(7)).toBeNull()
    expect(millis('not a date')).toBeNull()
    expect(millis(5)).toBeNull()
    expect(millis('x', 'seconds')).toBeNull()
    expect(await hmacSha256Hex(new TextEncoder().encode('k'), 'body')).toBe(await hmacSha256Hex('k', 'body'))
  })
})
