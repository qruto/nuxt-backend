import { backendError } from '../../core/errors.js'
import type { BillingCapabilities } from './provider.js'
import type { BillingProviderName } from './types.js'

/**
 * What each provider's API can do, as values: the one source the runtime,
 * the doctor and the docs read. `getBilling` returns the current
 * provider's column, and the server checks it before it calls the provider
 * (`requireCapability`, inside the package). A capability is `true` (or more than
 * `none`) only once its adapter does it and the conformance suite covers
 * it: `erasure` is `false` on Dodo and Creem, which have no endpoint that
 * deletes a customer. `catalog` is `true` everywhere: `billing sync` writes
 * each provider's products. `meters` and `features` are
 * `true` on Polar alone, though others have such an API: Stripe has both
 * (features are its Entitlements; meters under Managed Payments are
 * unverified), Dodo has meters and feature-flag entitlements, and Creem
 * documents an endpoint for neither. A trial is the
 * checkout's on every provider, sent only for an owner whose one trial is
 * unused; `billing sync` keeps it off the products, as a product's own
 * would run for every buyer (Creem cannot take one off a checkout, Dodo's
 * checkout sets 0 days over it).
 *
 * - Stripe Managed Payments: docs.stripe.com/payments/managed-payments
 * - Dodo Payments: docs.dodopayments.com/api-reference
 * - Creem: docs.creem.io/api-reference. Its API refunds a transaction in
 *   full (`POST /v1/refunds`, checked 2026-12-08; part of one is refunded in
 *   the dashboard) and has no invoice endpoint: Creem emails every receipt.
 *
 * @experimental
 */
export const BILLING_CAPABILITIES: Readonly<Record<BillingProviderName, BillingCapabilities>> = {
  polar: { pause: 'until-date', refunds: 'partial', invoices: 'link', redirect: 'plain', scheduledChanges: true, trialChanges: true, trials: true, discounts: 'catalog', meters: true, features: true, catalog: true, currencies: true, gifts: true, prefillName: true, erasure: true, replay: true, checkedAt: '2026-12-15' },
  stripe: { pause: 'none', refunds: 'partial', invoices: 'link', redirect: 'plain', scheduledChanges: true, trialChanges: true, trials: true, discounts: 'catalog', meters: false, features: false, catalog: true, currencies: true, gifts: true, prefillName: false, erasure: true, replay: false, checkedAt: '2026-12-28' },
  dodo: { pause: 'until-resumed', refunds: 'partial', invoices: 'pdf', redirect: 'plain', scheduledChanges: true, trialChanges: true, trials: true, discounts: 'codes', meters: false, features: false, catalog: true, currencies: false, gifts: true, prefillName: true, erasure: false, replay: false, checkedAt: '2026-12-15' },
  creem: { pause: 'until-resumed', refunds: 'full', invoices: 'none', redirect: 'signed', scheduledChanges: false, trialChanges: false, trials: true, discounts: 'codes', meters: false, features: false, catalog: true, currencies: false, gifts: false, prefillName: false, erasure: false, replay: false, checkedAt: '2026-12-15' },
}

/** The values of a capability that let a call through: any but `none` (or `false`) when none are named. */
type Accepted<Name extends keyof BillingCapabilities> = ReadonlyArray<BillingCapabilities[Name]>

/** Whether `capabilities` let a call that needs `name` (one of `accepts`) through. */
function hasCapability<Name extends Exclude<keyof BillingCapabilities, 'checkedAt'>>(capabilities: BillingCapabilities, name: Name, accepts?: Accepted<Name>): boolean {
  const value = capabilities[name]
  return accepts ? accepts.includes(value) : value !== false && value !== 'none'
}

/**
 * Refuse a call the provider cannot make, before it is asked: `unavailable`,
 * reason `provider_unsupported`, naming the call and what the provider
 * offers instead.
 *
 * @example requireCapability('stripe', 'pause', 'pause a subscription')
 * @example requireCapability('creem', 'refunds', 'refund part of an order', ['partial'])
 */
export function requireCapability<Name extends Exclude<keyof BillingCapabilities, 'checkedAt'>>(provider: BillingProviderName, name: Name, operation: string, accepts?: Accepted<Name>): void {
  const capabilities = BILLING_CAPABILITIES[provider]
  if (hasCapability(capabilities, name, accepts)) return
  throw backendError('unavailable', { service: 'billing', reason: 'provider_unsupported' }, `[nuxt-backend] Billing: ${provider} cannot ${operation} (its \`${name}\` capability is ${JSON.stringify(capabilities[name])}).`)
}
