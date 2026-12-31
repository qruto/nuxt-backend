import { millis, num, str, stringMetadata } from '../http.js'
import type { CheckoutLink, ProviderOrganization, ProviderAccount, HeldDiscount, ProviderEmail, ProviderFeature, ProviderFeatureKind, ProviderMetadata, ProviderMeter } from '../objects.js'
import { PROVIDER_EMAILS } from '../objects.js'
import { MANAGED_BY, type ProviderProduct } from '../provider.js'
import type { Raw } from './pages.js'

// Polar's catalog objects, read: products, benefits (the catalog's
// features), meters, discounts, the organization and its checkout. An
// object the merchant made by hand is read too, so a reader asks only for
// what every one has.

const raw = (value: unknown): Raw | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Raw : null
const raws = (value: unknown): Raw[] => Array.isArray(value) ? value.map(raw).filter(item => item !== null) : []

/** An object's metadata, its values as the provider holds them: a quota's limit stays a number. */
function metadataOf(value: unknown): ProviderMetadata {
  return Object.fromEntries(Object.entries(raw(value) ?? {}).filter((entry): entry is [string, string | number | boolean] => ['string', 'number', 'boolean'].includes(typeof entry[1])))
}

/** The catalog key an object carries, and whether `billing sync` made it. */
const tagsOf = (metadata: unknown): { key: string | null, managed: boolean } => {
  const { key, managedBy } = stringMetadata(metadata)
  return { key: str(key), managed: managedBy === MANAGED_BY }
}

const FEATURE_KINDS: Readonly<Record<string, ProviderFeatureKind>> = { feature_flag: 'flag', custom: 'note', meter_credit: 'credits' }

/** A benefit, as a feature of the catalog. */
export function polarFeature(value: unknown): ProviderFeature | null {
  const data = raw(value)
  const id = str(data?.id)
  if (!data || !id) return null
  return { id, ...tagsOf(data.metadata), kind: FEATURE_KINDS[String(data.type)] ?? 'other', metadata: metadataOf(data.metadata) }
}

const TRIAL_INTERVALS = ['day', 'week', 'month', 'year'] as const

/** A product's trial, `null` for none. */
function trialOf(data: Raw): NonNullable<ProviderProduct['trial']> | null {
  const interval = TRIAL_INTERVALS.find(known => known === data.trial_interval)
  return interval ? { interval, count: num(data.trial_interval_count) ?? 1 } : null
}

/** A product, as far as `billing sync` compares it with the catalog. */
export function polarProduct(value: unknown): ProviderProduct | null {
  const data = raw(value)
  const id = str(data?.id)
  const name = str(data?.name)
  if (!data || !id || !name) return null
  const prices = raws(data.prices).flatMap((price) => {
    const amount = num(price.price_amount)
    const currency = str(price.price_currency)
    return price.is_archived !== true && amount !== null && currency ? [{ currency: currency.toLowerCase(), amount }] : []
  })
  const trial = trialOf(data)
  return {
    id,
    ...tagsOf(data.metadata),
    name,
    archived: data.is_archived === true,
    interval: data.recurring_interval === 'month' || data.recurring_interval === 'year' ? data.recurring_interval : null,
    prices,
    trialDays: trial?.interval === 'day' ? trial.count : null,
    trial,
    private: data.visibility === 'private',
    // Left out where Polar does not say: an absent cycle is not a missing one.
    ...('meter_interval' in data ? { meterCycle: str(data.meter_interval) } : {}),
    features: raws(data.benefits).flatMap(benefit => polarFeature(benefit) ?? []),
    metadata: metadataOf(data.metadata),
  }
}

/** A meter; its event is what the package's own filter names, `name eq <event>`. */
export function polarMeter(value: unknown): ProviderMeter | null {
  const data = raw(value)
  const id = str(data?.id)
  if (!data || !id) return null
  const aggregation = raw(data.aggregation)
  const clause = raws(raw(data.filter)?.clauses).find(item => item.property === 'name')
  return { id, ...tagsOf(data.metadata), eventName: str(clause?.value), aggregation: str(aggregation?.func), property: str(aggregation?.property) }
}

/** A discount, with its whole terms. */
export function polarDiscount(value: unknown): HeldDiscount | null {
  const data = raw(value)
  const id = str(data?.id)
  if (!data || !id) return null
  const percentage = data.type === 'percentage'
  const amounts = Object.entries(raw(data.amounts) ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
  return {
    id,
    ...tagsOf(data.metadata),
    name: str(data.name) ?? '',
    code: str(data.code),
    percentOff: percentage ? (num(data.basis_points) ?? 0) / 100 : null,
    amountOff: percentage ? null : Object.fromEntries(amounts),
    duration: data.duration === 'forever' || data.duration === 'repeating' ? data.duration : 'once',
    months: num(data.duration_in_months),
    startsAt: millis(data.starts_at),
    endsAt: millis(data.ends_at),
    maxRedemptions: num(data.max_redemptions),
    perCustomer: num(data.max_redemptions_per_customer),
    productIds: raws(data.products).flatMap(product => str(product.id) ?? []),
    redemptions: num(data.redemptions_count) ?? 0,
    createdAt: millis(data.created_at) ?? 0,
    metadata: metadataOf(data.metadata),
  }
}

/** Polar's name for each customer email. */
export const POLAR_EMAILS: Readonly<Record<ProviderEmail, string>> = {
  orderConfirmation: 'order_confirmation',
  subscriptionConfirmation: 'subscription_confirmation',
  subscriptionRenewal: 'subscription_cycled',
  subscriptionPastDue: 'subscription_past_due',
  subscriptionCancellation: 'subscription_cancellation',
  subscriptionEnded: 'subscription_revoked',
  renewalReminder: 'subscription_renewal_reminder',
  trialReminder: 'subscription_trial_conversion_reminder',
}

/** The organization, as any merchant's account. */
export function polarAccount(data: Raw): ProviderAccount | null {
  const id = str(data.id)
  if (!id) return null
  const emails = raw(data.customer_email_settings)
  return {
    id,
    currency: str(data.default_presentment_currency)?.toLowerCase() ?? null,
    settings: {
      oneTrialPerCustomer: raw(data.subscription_settings)?.prevent_trial_abuse === true,
      emails: Object.fromEntries(PROVIDER_EMAILS.flatMap((name) => {
        const on = emails?.[POLAR_EMAILS[name]]
        return typeof on === 'boolean' ? [[name, on]] : []
      })),
    },
  }
}

/** What of the organization only Polar has. */
export function polarOrganization(data: Raw): ProviderOrganization | null {
  const slug = str(data.slug)
  const subscriptions = raw(data.subscription_settings)
  if (!slug || !subscriptions) return null
  const portal = raw(raw(data.customer_portal_settings)?.subscription)
  return {
    slug,
    multipleSubscriptions: subscriptions.allow_multiple_subscriptions === true,
    proration: str(subscriptions.proration_behavior) ?? '',
    featureGracePeriod: num(subscriptions.benefit_revocation_grace_period) ?? 0,
    portal: { updatePlan: portal?.update_plan === true, pause: portal?.pause === true },
  }
}

/** A checkout field: Polar's custom field. */
export function polarCheckoutField(value: unknown): { id: string, key: string | null, managed: boolean } | null {
  const data = raw(value)
  const id = str(data?.id)
  return data && id ? { id, ...tagsOf(data.metadata) } : null
}

/** A checkout link, with the products it still sells. */
export function polarCheckoutLink(value: unknown): CheckoutLink | null {
  const data = raw(value)
  return data ? { label: str(data.label), productIds: raws(data.products).filter(product => product.is_archived !== true).flatMap(product => str(product.id) ?? []) } : null
}
