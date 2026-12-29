/**
 * Plans, checkout, credits, quotas, gifts and referrals: the names of `nuxt-backend/billing`. The domain is wired by `defineBackend({ billing, referrals })` (`nuxt-backend/server`).
 *
 * @module
 */
// The types live in billing/types/, one file per concern. TypeDoc lists a
// page's symbols by declaring file, then position.
export type { Proration, CancellationReason, RefundReason } from '../billing/types/base.js'
export type { ChangePlanOptions, CancelSubscriptionOptions, PauseSubscriptionOptions, OrdersOptions, Order, BillingPage, UsageOptions, UsageEvent, RefundOrderOptions, DiscountListOptions, ApplyDiscountOptions, CheckoutOptions, FeatureCheckOptions } from '../billing/types/options.js'
export type { Entitlements, CatalogIds, Discount, SpendCreditsOptions, Reservation, RefundCreditsOptions, Gift, Price, Plan, Pack, Pricing, Quota, Billing, Subscription, PlanChange, PlanPass, CreditBalance, OpenCheckout } from '../billing/types/records.js'
export type { BillingEntity, BillingEvent } from '../billing/types/setup.js'
export type { CancelFlow, AdminBilling, SaveOffer, Withdrawal } from '../billing/types/lifecycle.js'
export type { RevenueMetric, RevenueOptions, AdminRevenue } from '../billing/types/revenue.js'

// Catalog-as-code authoring surface (billing.catalog.ts / `billing sync`).
export { type Catalog, type CatalogDiscount, type CatalogFeature, type CatalogInterval, type CatalogMeter, type CatalogPack, type CatalogPlan, type CatalogQuota, defineCatalog } from '../billing/catalog.js'
export { BILLING_EVENTS } from '../billing/events.js'

// The merchants of record billing sells through, and the checkboxes of a
// checkout with `digitalConsent`.
export { DIGITAL_CONSENT, DIGITAL_CONTENT_CONSENT, PLAN_CONSENT } from '../billing/consent.js'
export { BILLING_CAPABILITIES, BillingHttpError, BillingUnsupportedError } from '../billing/providers/index.js'
export type { BillingCapabilities, BillingProvider, BillingProviderName } from '../billing/providers/index.js'
// The records the billing pipeline keeps on every provider, as the `billing:event` hook hears them.
export type { Checkout, Invoice, OrderReason, OrderStatus, ProviderOrder, ProviderSubscription, Refund, SubscriptionStatus, VerifiedDelivery } from '../billing/providers/records.js'
export type { BillingLaunch } from '../billing/launch.js'

// The referral program, set up in its own backend file beside billing.
export type { ReferralCode, AdminReferrals, Referral, ReferralPreview, ReferralProgram, Referrals, ReferralOffer } from '../billing/referrals/index.js'
export type { BillingOptions, ReferralsOptions } from '../core/options.js'
