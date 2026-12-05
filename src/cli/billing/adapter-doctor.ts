import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type BillingCatalog, isFreePlan, planProductKey, pricedIntervals } from '../../convex/catalog'
import { meterUsageFindings } from './doctor'
import { billingProviderName, isAdapterProvider } from '../../convex/integrations/billing/providers/index'
import type { BillingProviderName } from '../../convex/integrations/billing/providers/types'
import { finding, type PreflightFinding } from '../../findings'
import { resolveFunctionsDir } from '../../scaffold'

// --- doctor on Stripe, Dodo and Creem: the catalog against billing.products.ts ---

/** A provider the neutral adapters serve. */
type AdapterName = Exclude<BillingProviderName, 'polar'>

/** The adapter provider `BILLING_PROVIDER` names here, or `null` on Polar or a name the package does not know (the deployment refuses that one). */
export function adapterProviderOf(env: Record<string, string | undefined>): AdapterName | null {
  try {
    const name = billingProviderName(env.BILLING_PROVIDER)
    return isAdapterProvider(name) ? name : null
  }
  catch {
    return null
  }
}

const PROVIDER_LABEL: Record<AdapterName, string> = { stripe: 'Stripe Managed Payments', dodo: 'Dodo Payments', creem: 'Creem' }

/** What an id at each provider looks like: a Stripe price, a Dodo or a Creem product. */
const ID_SHAPE: Record<AdapterName, { prefix: string, what: string }> = {
  stripe: { prefix: 'price_', what: 'a price id (price_…), not the product\'s (prod_…)' },
  dodo: { prefix: 'pdt_', what: 'a product id (pdt_…)' },
  creem: { prefix: 'prod_', what: 'a product id (prod_…)' },
}

/** The ids `billing.products.ts` names, by environment. */
type AdapterProducts = { sandbox?: Record<string, string>, production?: Record<string, string> }

/** The app's `billing.products.ts` (`products`, by environment), or `null` when there is none; a file that does not import throws. */
export async function loadAdapterProducts(rootDir: string): Promise<AdapterProducts | null> {
  const path = join(rootDir, resolveFunctionsDir(rootDir), 'billing.products.ts')
  if (!existsSync(path)) return null
  const module = await import(pathToFileURL(path).href) as { products?: AdapterProducts }
  return module.products ?? null
}

/** The catalog keys an adapter provider needs an id for: every price of a paid plan still sold, and every pack. */
export function adapterProductKeys(catalog: BillingCatalog): string[] {
  const plans = Object.entries(catalog.plans ?? {})
    .filter(([, plan]) => !plan.retired && !isFreePlan(plan))
    .flatMap(([key, plan]) => pricedIntervals(plan).map(interval => planProductKey(key, interval)))
  return [...plans, ...Object.keys(catalog.packs ?? {})]
}

/** How a provider's key says its environment: Stripe's and Creem's say test or live; Dodo's say nothing. */
const KEY_SHAPE: Partial<Record<AdapterName, { valid: RegExp, what: string, test: (token: string) => boolean }>> = {
  stripe: { valid: /^(?:sk|rk)_(?:test|live)_/, what: 'a Stripe secret or restricted key (sk_… or rk_…)', test: token => token.includes('_test_') },
  creem: { valid: /^creem_/, what: 'a Creem API key (creem_…)', test: token => token.startsWith('creem_test_') },
}

/** What is wrong with the token for the environment billed, if anything. */
function tokenProblem(name: AdapterName, token: string, environment: 'sandbox' | 'production'): string | undefined {
  const shape = KEY_SHAPE[name]
  if (!shape) return undefined
  if (!shape.valid.test(token)) return `is not ${shape.what}`
  const test = shape.test(token)
  if (test === (environment === 'production')) return `is a ${test ? 'test' : 'live'} key, but this deployment bills in ${environment === 'production' ? 'production' : 'the sandbox'}`
  return undefined
}

/**
 * Doctor's billing checks when `BILLING_PROVIDER` names Stripe, Dodo or
 * Creem: Polar's organization checks do not apply, and what decides a sale
 * is the catalog with `billing.products.ts`. Each paid plan price and pack
 * has an id in the environment billed, shaped as the provider's; the token
 * is the environment's; the catalog's promotions and a plan's usage
 * prices, which are Polar's, are named as not sold there. Under --prod neither local check runs: the
 * production checks read production's ids, and production's key is not
 * read at all.
 *
 * @internal
 */
export async function adapterBillingFindings(rootDir: string, catalog: BillingCatalog, env: Record<string, string | undefined>, name: AdapterName, environment: 'sandbox' | 'production', { prod = false }: { prod?: boolean } = {}): Promise<PreflightFinding[]> {
  const label = PROVIDER_LABEL[name]
  const findings = [...meterUsageFindings(catalog), ...prod ? [] : await adapterIdFindings(rootDir, catalog, name, environment)]
  const token = env.BILLING_ACCESS_TOKEN
  const problem = token && !prod ? tokenProblem(name, token, environment) : undefined
  if (problem) findings.push(finding('billing-adapter-token', 'fail', `BILLING_ACCESS_TOKEN ${problem}.`, `Put the ${environment === 'production' ? 'live' : 'test-mode'} ${label} key in .env.local and run \`npx nuxt-backend env push${environment === 'production' ? ' --prod --force BILLING_ACCESS_TOKEN' : ''}\`.`))
  const promotions = Object.entries(catalog.discounts ?? {}).filter(([, discount]) => !discount.retired).map(([key]) => key)
  if (promotions.length > 0) {
    findings.push(finding(
      'billing-adapter-promotions',
      'warn',
      `The catalog's promotions (${promotions.join(', ')}) are Polar's: on ${label} a checkout that names one is refused, and the pricing page offers none.`,
      `Create the codes in ${label}'s dashboard instead: a checkout takes one as \`discountCode\`.`,
    ))
  }
  const metered = Object.entries(catalog.plans ?? {}).filter(([, plan]) => !plan.retired && (plan.usage ?? []).length > 0).map(([key]) => key)
  if (metered.length > 0) {
    findings.push(finding(
      'billing-adapter-usage',
      'warn',
      `${metered.join(', ')} ${metered.length === 1 ? 'prices' : 'price'} usage past the credits (\`usage\`), which only Polar bills: on ${label} a spend with \`allowOverage\` takes the balance below zero for free.`,
      'Sell more credits as packs, and spend without `allowOverage`, so a spend past the balance is refused (`insufficient_credits`); or bill on Polar.',
    ))
  }
  return findings
}

/** Every product the provider sells has its id in the environment billed, shaped as the provider's. */
export async function adapterIdFindings(rootDir: string, catalog: BillingCatalog, name: AdapterName, environment: 'sandbox' | 'production', launched = true): Promise<PreflightFinding[]> {
  const label = PROVIDER_LABEL[name]
  let products: AdapterProducts | null
  try {
    products = await loadAdapterProducts(rootDir)
  }
  catch (error) {
    return [finding('billing-adapter-ids', 'fail', `billing.products.ts does not load (${error instanceof Error ? error.message : String(error)}): the backend that imports it does not deploy, and nothing is for sale on ${label}.`, 'Fix the file so it exports `products`: { sandbox, production }, each an id by catalog key.')]
  }
  const ids = products?.[environment] ?? {}
  const shape = ID_SHAPE[name]
  const hint = `Create the products in ${label}'s ${environment === 'production' ? 'live mode' : 'test mode'}, and put each id in billing.products.ts under \`${environment}\`, by catalog key: https://nuxt-backend.dev/docs/services/merchants`
  const misshapen = Object.entries(ids).filter(([, id]) => typeof id === 'string' && id !== '' && !id.startsWith(shape.prefix)).map(([key, id]) => `${key} (${id})`)
  if (misshapen.length > 0) {
    return [finding('billing-adapter-ids', 'fail', `billing.products.ts names ${misshapen.join(', ')} in ${environment}: ${label} takes ${shape.what}, so their checkout fails.`, hint)]
  }
  const missing = adapterProductKeys(catalog).filter(key => !ids[key])
  if (missing.length === 0) return [finding('billing-adapter-ids', 'pass', `BILLING_PROVIDER is ${name}: every paid plan price and pack has its ${label} id in ${environment} (billing.products.ts). The checks that read Polar's organization do not apply.`)]
  const gap = `billing.products.ts has no ${environment} id for ${missing.join(', ')}`
  // Nothing sells before the launch, and a sandbox gap is a product left out on purpose as often as not.
  return [finding('billing-adapter-ids', environment === 'production' && launched ? 'fail' : 'warn', `${gap}: they are not for sale${environment === 'production' && launched ? ' in production' : ''}.`, hint)]
}
