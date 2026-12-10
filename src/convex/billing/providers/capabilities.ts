import type { BillingCapabilities } from './provider.js'
import type { BillingProviderName, ProviderCapabilities } from './types.js'

/**
 * What each provider's API offers, checked against its docs on 2026-11-24.
 * The doctor and the docs read this table; a call a provider lacks throws
 * `ProviderUnsupportedError` and the app sends the customer to the portal
 * (or the seller to the dashboard) instead.
 *
 * - Stripe Managed Payments: docs.stripe.com/payments/managed-payments
 * - Dodo Payments: docs.dodopayments.com/api-reference
 * - Creem: docs.creem.io/api-reference. Its API refunds a transaction in
 *   full (`POST /v1/refunds`, checked 2026-12-08; part of one is refunded in
 *   the dashboard) and has no invoice endpoint: Creem emails every receipt.
 *
 * @experimental
 */
export const PROVIDER_CAPABILITIES: Readonly<Record<BillingProviderName, ProviderCapabilities>> = {
  polar: {
    oneTime: true,
    subscriptions: true,
    customerPortal: true,
    changePlan: true,
    cancelAtPeriodEnd: true,
    uncancel: true,
    pause: false,
    refundApi: true,
    invoices: true,
    discountCodes: true,
    signedRedirect: false,
    merchantOfRecord: true,
    sendsReceipts: true,
  },
  stripe: {
    oneTime: true,
    subscriptions: true,
    customerPortal: true,
    changePlan: true,
    cancelAtPeriodEnd: true,
    uncancel: true,
    pause: false,
    refundApi: true,
    invoices: true,
    discountCodes: true,
    signedRedirect: false,
    merchantOfRecord: true,
    sendsReceipts: true,
  },
  dodo: {
    oneTime: true,
    subscriptions: true,
    customerPortal: true,
    changePlan: true,
    cancelAtPeriodEnd: true,
    uncancel: true,
    pause: true,
    refundApi: true,
    invoices: true,
    discountCodes: true,
    signedRedirect: false,
    merchantOfRecord: true,
    sendsReceipts: true,
  },
  creem: {
    oneTime: true,
    subscriptions: true,
    customerPortal: true,
    changePlan: true,
    cancelAtPeriodEnd: true,
    uncancel: true,
    pause: true,
    refundApi: true,
    invoices: false,
    discountCodes: true,
    signedRedirect: true,
    merchantOfRecord: true,
    sendsReceipts: true,
  },
}

/**
 * What each provider's API can do, as values: the one source the runtime,
 * the doctor and the docs read. A capability is `true` (or more than
 * `none`) only once its adapter does it and the conformance suite covers
 * it: `catalog` and `erasure` are `false` on Stripe, Dodo and Creem
 * until their adapters write a catalog and (Stripe) delete a customer;
 * Dodo and Creem have no endpoint that deletes one. `meters` is `false`
 * on Dodo and Creem though both have usage meters, and on Stripe, where
 * meters under Managed Payments are unverified: none was run on a sandbox.
 */
export const BILLING_CAPABILITIES: Readonly<Record<BillingProviderName, BillingCapabilities>> = {
  polar: { pause: 'until-date', refunds: 'partial', invoices: 'link', redirect: 'plain', trials: 'checkout', discounts: true, meters: true, catalog: true, currencies: true, erasure: true, checkedAt: '2026-12-10' },
  stripe: { pause: 'none', refunds: 'partial', invoices: 'link', redirect: 'plain', trials: 'checkout', discounts: true, meters: false, catalog: false, currencies: false, erasure: false, checkedAt: '2026-11-24' },
  dodo: { pause: 'until-resumed', refunds: 'partial', invoices: 'pdf', redirect: 'plain', trials: 'checkout', discounts: true, meters: false, catalog: false, currencies: false, erasure: false, checkedAt: '2026-11-24' },
  creem: { pause: 'until-resumed', refunds: 'full', invoices: 'none', redirect: 'signed', trials: 'product', discounts: true, meters: false, catalog: false, currencies: false, erasure: false, checkedAt: '2026-12-08' },
}
