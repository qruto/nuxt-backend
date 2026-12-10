import { backendError } from '../../core/errors.js'
import type { BillingCapabilities } from './provider.js'
import type { BillingProviderName } from './types.js'

/**
 * What each provider's API can do, as values: the one source the runtime,
 * the doctor and the docs read. `getBillingAccess` returns the current
 * provider's column, and the server checks it before it calls the provider
 * (`requireCapability`, inside the package). A capability is `true` (or more than
 * `none`) only once its adapter does it and the conformance suite covers
 * it: `catalog` and `erasure` are `false` on Stripe, Dodo and Creem until
 * their adapters write a catalog and (Stripe) delete a customer; Dodo and
 * Creem have no endpoint that deletes one. `meters` is `false` on Dodo and
 * Creem though both have usage meters, and on Stripe, where meters under
 * Managed Payments are unverified: none was run on a sandbox. `trials` is
 * `false` on Creem until its adapter sets the product's own
 * `trial_period_days`, which no checkout can change.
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
  polar: { pause: 'until-date', refunds: 'partial', invoices: 'link', redirect: 'plain', trials: true, discounts: true, meters: true, catalog: true, currencies: true, erasure: true, checkedAt: '2026-12-10' },
  stripe: { pause: 'none', refunds: 'partial', invoices: 'link', redirect: 'plain', trials: true, discounts: true, meters: false, catalog: false, currencies: false, erasure: true, checkedAt: '2026-12-10' },
  dodo: { pause: 'until-resumed', refunds: 'partial', invoices: 'pdf', redirect: 'plain', trials: true, discounts: true, meters: false, catalog: false, currencies: false, erasure: false, checkedAt: '2026-12-10' },
  creem: { pause: 'until-resumed', refunds: 'full', invoices: 'none', redirect: 'signed', trials: false, discounts: true, meters: false, catalog: false, currencies: false, erasure: false, checkedAt: '2026-12-08' },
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
