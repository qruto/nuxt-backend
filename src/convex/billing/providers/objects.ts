// What the catalog half of an adapter reads and writes besides products
// (provider.ts): meters, features, discounts, the merchant's account, and
// the objects only Polar has. Times are Unix milliseconds, amounts the
// currency's minor unit.

/** What an object carries at the provider, as it holds it: the package's own tags beside the merchant's. */
export type ProviderMetadata = Record<string, string | number | boolean>

/** What every object of the catalog answers: whose it is, and under which key. */
interface CatalogObject {
  id: string
  /** The catalog key in its metadata, `null` without one. Only an object that is `managed` is the catalog's. */
  key: string | null
  /** Whether `billing sync` made it (`metadata.managedBy`). */
  managed: boolean
}

/** A usage meter as the provider holds it. */
export interface ProviderMeter extends CatalogObject {
  /** The event name its filter selects, `null` where its filter is not one the package writes. */
  eventName: string | null
  /** `sum` of a property, `count` of events, the provider's own word for another; `null` where it does not say. */
  aggregation: string | null
  /** The metadata property a sum reads. */
  property: string | null
}

/** A meter of the catalog: it sums `property`, or counts events without one. */
export interface MeterWrite {
  key: string
  eventName: string
  property?: string
}

/**
 * What a feature is at the provider. `flag`: a feature flag. `note`: the
 * generic kind an organization without feature flags gets instead.
 * `credits`: credits the provider itself grants. `other`: any other
 * benefit of the merchant's (a download, a license key).
 */
export type ProviderFeatureKind = 'flag' | 'note' | 'credits' | 'other'

/** A feature as the provider holds it: what a product grants its customers. */
export interface ProviderFeature extends CatalogObject {
  kind: ProviderFeatureKind
  metadata: ProviderMetadata
}

/** A feature of the catalog: made without an `id`, its metadata replaced with one. */
export interface FeatureWrite {
  id?: string
  key: string
  /** What the customer reads. Needed to make one. */
  description?: string
  /** The kind it has, for an update: the provider asks for it. A new one is a `flag`, or a `note` where the provider refuses flags. */
  kind?: 'flag' | 'note'
  /** Beside the package's own tags. */
  metadata?: ProviderMetadata
}

/** A discount's terms, as the catalog and the provider both say them. */
export interface DiscountTerms {
  name: string
  /** `null` for a discount only the server applies. */
  code: string | null
  /** 0 to 100, where it is a percentage. */
  percentOff: number | null
  /** The amount per currency, where it is a fixed one. */
  amountOff: Record<string, number> | null
  /** A new one that names `months` alone repeats, and one that names neither applies once. */
  duration: 'once' | 'forever' | 'repeating'
  /** How many months a repeating one lasts. */
  months: number | null
  startsAt: number | null
  endsAt: number | null
  maxRedemptions: number | null
  /** How often one customer may redeem it. */
  perCustomer: number | null
  productIds: string[]
}

/** A discount as the provider holds it. */
export interface HeldDiscount extends CatalogObject, DiscountTerms {
  /** How often it was redeemed. */
  redemptions: number
  createdAt: number
  metadata: ProviderMetadata
}

/** A discount of the catalog: a new one takes its whole terms; with an `id`, only the fields named change. */
export interface DiscountWrite extends Partial<DiscountTerms> {
  id?: string
  key: string
  /** Beside the package's own tags. Left out on an update, the provider's stays. */
  metadata?: ProviderMetadata
}

/** The customer emails the package leaves to the provider: the app tells of these events in the inbox alone. */
export const PROVIDER_EMAILS = [
  'orderConfirmation',
  'subscriptionConfirmation',
  'subscriptionRenewal',
  'subscriptionPastDue',
  'subscriptionCancellation',
  'subscriptionEnded',
  'renewalReminder',
  'trialReminder',
] as const

/** One of {@link PROVIDER_EMAILS}. */
export type ProviderEmail = typeof PROVIDER_EMAILS[number]

/** The settings of the merchant's account `doctor` checks and `doctor --fix` turns on. */
export interface ProviderAccountSettings {
  /** The provider refuses a customer a second trial. */
  oneTrialPerCustomer: boolean
  /** Which customer emails are on; one the provider does not report is left out. */
  emails: Partial<Record<ProviderEmail, boolean>>
}

/** The merchant's account, as the token sees it. */
export interface ProviderAccount {
  id: string
  /** The currency a price that names none is in, lower-case; `null` where the provider does not say. */
  currency: string | null
  settings: ProviderAccountSettings
}

/** Polar's organization, beyond what every merchant's account has. */
export interface ProviderOrganization {
  slug: string
  /** A customer may hold several subscriptions at the same time. */
  multipleSubscriptions: boolean
  /** How the customer portal settles a change of plan in the middle of a cycle: `invoice`, `prorate`, `next_period`, `auto`. The adapter names its own on each change. */
  proration: string
  /** How long features stay granted after a subscription ends, in the provider's unit; 0 is not at all. */
  featureGracePeriod: number
  /** What the customer portal offers. */
  portal: { updatePlan: boolean, pause: boolean }
}

/** A field Polar's checkout asks the buyer, made once and attached to products. */
export interface CheckoutFieldWrite {
  key: string
  type: 'text' | 'number' | 'date' | 'checkbox' | 'select'
  /** The name the answer is kept under on the order. */
  slug: string
  /** What the buyer reads. */
  name: string
  /** The choices of a `select`. */
  options?: Array<{ value: string, label: string }>
}

/** A checkout link made in the provider's dashboard. */
export interface CheckoutLink {
  label: string | null
  /** The products it still sells, archived ones left out. */
  productIds: string[]
}
