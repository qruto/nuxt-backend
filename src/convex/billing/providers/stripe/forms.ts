import { claimFor, idOf, num, str, stringMetadata, TRIAL_CHECKOUT_MS } from '../http.js'
import type { ChangePlanInput, CheckoutInput } from '../provider.js'
import { stripeListed, stripeObject } from './read.js'

// What the adapter writes to Stripe as forms: a Checkout Session, and the
// phases of a subscription schedule that holds a plan change for the
// period's end.

type Raw = Record<string, unknown>

/** The languages Checkout is shown in: https://docs.stripe.com/api/checkout/sessions/create#create_checkout_session-locale (read 2026-12-29). */
const LOCALES = ['ar', 'bg', 'cs', 'da', 'de', 'el', 'en', 'en-GB', 'es', 'es-419', 'et', 'fi', 'fil', 'fr', 'fr-CA', 'he', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'ms', 'mt', 'nb', 'nl', 'pl', 'pt', 'pt-BR', 'ro', 'ru', 'sk', 'sl', 'sv', 'th', 'tr', 'vi', 'zh', 'zh-HK', 'zh-TW']

/** A language tag as Checkout takes one: itself, else its language without the region, else the browser's (`auto`). */
function stripeLocale(tag: string | undefined): string | undefined {
  if (!tag) return undefined
  const known = (wanted: string | undefined) => LOCALES.find(locale => locale.toLowerCase() === wanted)
  const wanted = tag.toLowerCase().replaceAll('_', '-')
  return known(wanted) ?? known(wanted.split('-')[0]) ?? 'auto'
}

/**
 * A Checkout Session under Managed Payments. The entity rides in the
 * metadata of the session and of what it makes (the subscription, or the
 * PaymentIntent), written after the caller's keys so none of them can
 * replace it. Nothing Managed Payments refuses is sent (tax, payment
 * methods, invoice creation, statement descriptors: Stripe decides those).
 * https://docs.stripe.com/payments/managed-payments/update-checkout (read 2026-12-10)
 */
export function stripeCheckoutForm(input: CheckoutInput, discount: Raw | undefined): Raw {
  const subscription = input.kind === 'subscription'
  const metadata = { ...input.metadata, ...claimFor('stripe', input), entity_kind: input.entity.kind, product_id: input.productId }
  return {
    mode: subscription ? 'subscription' : 'payment',
    managed_payments: { enabled: true },
    line_items: [{ price: input.productId, quantity: 1 }],
    success_url: input.successUrl,
    client_reference_id: input.entity.id,
    // A one-time buyer needs a customer too, for the portal and for a refund's receipt later.
    ...(input.customerId ? { customer: input.customerId } : { customer_email: input.entity.email, customer_creation: subscription ? undefined : 'always' }),
    locale: stripeLocale(input.locale),
    metadata,
    // Stripe's own is a day: a trial's page ends while the trial is held for it.
    expires_at: subscription && input.trialDays ? Math.floor((Date.now() + TRIAL_CHECKOUT_MS) / 1000) : undefined,
    discounts: discount ? [discount] : undefined,
    // Stripe takes a discount or a code field, never both: a checkout that carries one shows no field.
    allow_promotion_codes: !discount && input.allowDiscountCodes !== false ? true : undefined,
    ...(subscription ? { subscription_data: { metadata, trial_period_days: input.trialDays || undefined } } : { payment_intent_data: { metadata } }),
  }
}

/** What a plan change made now says of a trial that runs: its end as it is, or now, with the new price's first invoice. Nothing for a subscription in none. */
export function stripeTrialEnd(subscription: Raw | null | undefined, trial: ChangePlanInput['trial']): Raw {
  if (!trial || subscription?.status !== 'trialing') return {}
  return { trial_end: trial === 'end' ? 'now' : num(subscription.trial_end) ?? undefined }
}

/** What both phases of a scheduled change carry from the subscription: its currency, its metadata and its discounts. */
function sharedPhase(subscription: Raw, running: Raw | undefined): Raw {
  const discounts = (Array.isArray(subscription.discounts) ? subscription.discounts : []).flatMap((discount: unknown) => idOf(discount) ?? [])
  return {
    currency: str(running?.currency) ?? str(subscription.currency) ?? undefined,
    metadata: stringMetadata(subscription.metadata),
    ...(discounts.length > 0 ? { discounts: discounts.map(discount => ({ discount })) } : {}),
  }
}

/** The phase of a schedule running now (the one `current_phase` starts, else the first), when it started, and when the subscription's period ends. */
function runningPhase(subscription: Raw, schedule: Raw, item: Raw | undefined): { running: Raw | undefined, start: number | null, end: number | null } {
  const phases = (Array.isArray(schedule.phases) ? schedule.phases as unknown[] : []).map(stripeObject).filter((phase): phase is Raw => phase !== null)
  const current = stripeObject(schedule.current_phase)
  const running = phases.find(phase => phase.start_date === current?.start_date) ?? phases[0]
  return {
    running,
    start: num(current?.start_date) ?? num(running?.start_date),
    end: num(item?.current_period_end) ?? num(subscription.current_period_end) ?? num(current?.end_date),
  }
}

/**
 * A schedule's phases for a change at the period's end: the price running
 * now until the period ends, then `price` for a period of its own
 * interval, after which the schedule lets the subscription go. The
 * subscription's metadata (its billing entity), currency and discounts
 * ride on both, and a trial runs on to its end: Stripe unsets what a phase
 * leaves out. `null` when the subscription, its schedule or the price
 * cannot be read that far.
 */
export function stripeChangePhases(subscription: Raw, schedule: Raw, price: Raw): Raw[] | null {
  const item = stripeListed(subscription.items)[0]
  const { running, start, end } = runningPhase(subscription, schedule, item)
  const from = idOf(item?.price)
  const to = str(price.id)
  if (!from || !to || start === null || end === null) return null
  const quantity = num(item?.quantity) ?? 1
  const shared = sharedPhase(subscription, running)
  const trialEnd = subscription.status === 'trialing' ? num(subscription.trial_end) : null
  const recurring = stripeObject(price.recurring)
  return [
    { items: [{ price: from, quantity }], start_date: start, end_date: end, ...(trialEnd === null ? {} : { trial_end: trialEnd }), ...shared },
    { items: [{ price: to, quantity }], duration: { interval: str(recurring?.interval) ?? 'month', interval_count: num(recurring?.interval_count) ?? 1 }, proration_behavior: 'none', ...shared },
  ]
}

/** Stripe's own words for why a customer cancels; any other reason rides in the comment. */
const FEEDBACK = new Set(['customer_service', 'low_quality', 'missing_features', 'other', 'switched_service', 'too_complex', 'too_expensive', 'unused'])

/** A cancellation's reason and comment as Stripe's `cancellation_details`; nothing for neither. */
export function stripeCancellationDetails(options: { reason?: string, comment?: string } | undefined): Raw | undefined {
  const known = options?.reason !== undefined && FEEDBACK.has(options.reason)
  const comment = [known ? undefined : options?.reason, options?.comment].filter(Boolean).join(': ')
  if (!options?.reason && !comment) return undefined
  return { feedback: known ? options?.reason : 'other', comment: comment || undefined }
}
