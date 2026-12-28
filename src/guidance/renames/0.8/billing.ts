import type { Rename } from '../index'
import { CUSTOMER_ADDRESS, KEY_MODE } from './sections'

/** What 0.8.0 refuses in billing that 0.7 took: a key of the provider's other mode, and an address nobody confirmed. */
export const BILLING_KEY_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'prefill.email', to: 'the account\'s confirmed address', change: 'reshaped', section: CUSTOMER_ADDRESS, note: 'on Dodo and Creem, which find a customer by the address: the checkout starts with the account\'s own, and `prefill.email` is not sent. Polar and Stripe take it as before' },
  { release: '0.8.0', kind: 'env', from: 'BILLING_ACCESS_TOKEN', to: 'BILLING_ACCESS_TOKEN of the mode billed', change: 'reshaped', section: KEY_MODE, note: 'on Stripe and Creem: a live key is refused unless `BACKEND_ENVIRONMENT` is `production`, and a test key is refused where it is', scope: ['.env', '.env.local', '.env.production', '.github/workflows/*.yml'], match: 'BILLING_ACCESS_TOKEN' },
]
