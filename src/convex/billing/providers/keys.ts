import type { BillingProviderName } from './types.js'

/** The environment a billing provider is used in: its test mode, or live. */
type Environment = 'sandbox' | 'production'

/** The key shapes that say which mode they are for: Stripe's and Creem's do; Polar's and Dodo's say nothing, and their two hosts refuse each other's. */
const KEY_MODES: Partial<Record<BillingProviderName, (key: string) => Environment | null>> = {
  stripe: key => /^(?:sk|rk)_test_/.test(key) ? 'sandbox' : /^(?:sk|rk)_live_/.test(key) ? 'production' : null,
  creem: key => key.startsWith('creem_test_') ? 'sandbox' : key.startsWith('creem_') ? 'production' : null,
}

/** Whether a key is Stripe's or Creem's for their test mode, whichever provider it is meant for. */
export function isTestModeKey(key: string): boolean {
  return Object.values(KEY_MODES).some(mode => mode(key.trim()) === 'sandbox')
}

/**
 * Why a provider's key is not one for the environment billed, `null` when
 * it is or does not say. Stripe answers both modes on one host, so nothing
 * else would refuse a live key in development, or a test key that lets
 * Stripe's published test card buy in production.
 */
export function keyMismatch(name: BillingProviderName, key: string, environment: Environment): string | null {
  const mode = KEY_MODES[name]?.(key) ?? null
  if (mode === null || mode === environment) return null
  return `is a ${mode === 'sandbox' ? 'test' : 'live'} key, but billing runs in ${environment === 'production' ? 'production' : 'the sandbox'} here`
}

/** What an id at each provider looks like: a Stripe price, a Dodo or a Creem product. */
export const ID_SHAPE: Record<BillingProviderName, { shaped: (id: string) => boolean, what: string }> = {
  polar: { shaped: id => /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id), what: 'a product id (a UUID)' },
  stripe: { shaped: id => id.startsWith('price_'), what: 'a price id (price_…), not the product\'s (prod_…)' },
  dodo: { shaped: id => id.startsWith('pdt_'), what: 'a product id (pdt_…)' },
  creem: { shaped: id => id.startsWith('prod_'), what: 'a product id (prod_…)' },
}
