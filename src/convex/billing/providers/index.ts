import { createCreemProvider } from './creem/index.js'
import { createDodoProvider } from './dodo/index.js'
import type { BillingProvider, BillingProviderOptions } from './provider.js'
import { createStripeProvider } from './stripe/index.js'
import { BILLING_PROVIDER_NAMES, type BillingProviderName } from './types.js'

export { BILLING_CAPABILITIES } from './capabilities.js'
export type { BillingCapabilities } from './provider.js'
export * from './consent.js'
export * from './types.js'

/** The adapters of the providers whose records the backend keeps. Polar is served by its Convex component (context.ts) until it moves onto the pipeline. */
const FACTORIES: Readonly<Record<Exclude<BillingProviderName, 'polar'>, (options: BillingProviderOptions) => BillingProvider>> = {
  stripe: createStripeProvider,
  dodo: options => createDodoProvider(options),
  creem: createCreemProvider,
}

/**
 * The provider `BILLING_PROVIDER` names, `polar` when it is unset. A name
 * the package does not know is refused, so a typo never sells through the
 * wrong provider.
 *
 * @experimental
 */
export function billingProviderName(value: string | undefined): BillingProviderName {
  const name = (value ?? '').trim().toLowerCase() || 'polar'
  if ((BILLING_PROVIDER_NAMES as readonly string[]).includes(name)) return name as BillingProviderName
  throw new Error(`[nuxt-backend] BILLING_PROVIDER is "${value}": set it to one of ${BILLING_PROVIDER_NAMES.join(', ')}.`)
}

/** Whether the backend keeps a provider's records (every one but Polar, for now). */
export function isAdapterProvider(name: BillingProviderName): name is Exclude<BillingProviderName, 'polar'> {
  return name !== 'polar'
}

/** The adapter for `name`, with the provider's secret API key. */
export function createBillingProvider(name: Exclude<BillingProviderName, 'polar'>, options: BillingProviderOptions): BillingProvider {
  if (!options.apiKey) throw new Error(`[nuxt-backend] ${name} billing needs BILLING_ACCESS_TOKEN: the provider's secret API key.`)
  return FACTORIES[name](options)
}
