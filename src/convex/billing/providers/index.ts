import { createCreemProvider } from './creem/index.js'
import { createDodoProvider } from './dodo/index.js'
import { keyMismatch } from './keys.js'
import { createPolarProvider } from './polar/index.js'
import type { BillingProvider, BillingProviderOptions } from './provider.js'
import { createStripeProvider } from './stripe/index.js'
import { BILLING_PROVIDER_NAMES, type BillingProviderName } from './types.js'

export { BILLING_CAPABILITIES } from './capabilities.js'
export type { BillingCapabilities, BillingProvider } from './provider.js'
export * from './types.js'

/** Every provider's adapter: the backend keeps the records of each. */
const FACTORIES: Readonly<Record<BillingProviderName, (options: BillingProviderOptions) => BillingProvider>> = {
  polar: createPolarProvider,
  stripe: createStripeProvider,
  dodo: options => createDodoProvider(options),
  creem: createCreemProvider,
}

/**
 * The provider `BILLING_PROVIDER` names, `polar` when it is unset. A name
 * the package does not know is refused, so a typo never sells through the
 * wrong provider.
 */
export function billingProviderName(value: string | undefined): BillingProviderName {
  const name = (value ?? '').trim().toLowerCase() || 'polar'
  if ((BILLING_PROVIDER_NAMES as readonly string[]).includes(name)) return name as BillingProviderName
  throw new Error(`[nuxt-backend] BILLING_PROVIDER is "${value}": set it to one of ${BILLING_PROVIDER_NAMES.join(', ')}.`)
}

/** The adapter for `name`, with the provider's secret API key; refused with a key of the provider's other mode. */
export function createBillingProvider(name: BillingProviderName, options: BillingProviderOptions): BillingProvider {
  if (!options.apiKey) throw new Error(`[nuxt-backend] ${name} billing needs BILLING_ACCESS_TOKEN: the provider's secret API key.`)
  const mismatch = keyMismatch(name, options.apiKey, options.environment)
  if (mismatch) throw new Error(`[nuxt-backend] BILLING_ACCESS_TOKEN ${mismatch}: set ${name}'s ${options.environment === 'production' ? 'live' : 'test-mode'} key on the deployment. BACKEND_ENVIRONMENT decides where billing runs: live only on production.`)
  return FACTORIES[name](options)
}
