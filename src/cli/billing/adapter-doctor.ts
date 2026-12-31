import { type Catalog, isFreePlan, planProductKey, pricedIntervals } from '../../convex/billing/catalog'
import { meterUsageFindings } from './doctor'
import { BILLING_CAPABILITIES } from '../../convex/billing/providers/capabilities'
import { billingProviderName } from '../../convex/billing/providers/index'
import { keyMismatch } from '../../convex/billing/providers/keys'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import { finding, type PreflightFinding } from '../../diagnostics/findings'
import { loadGenerated } from './generated'

// --- doctor on Stripe, Dodo and Creem: the catalog against billing.generated.ts ---

/** A provider the neutral adapters serve. */
type AdapterName = Exclude<BillingProviderName, 'polar'>

/** The adapter provider `BILLING_PROVIDER` names here, or `null` on Polar or a name the package does not know (the deployment refuses that one). */
export function adapterProviderOf(env: Record<string, string | undefined>): AdapterName | null {
  try {
    const name = billingProviderName(env.BILLING_PROVIDER)
    return name === 'polar' ? null : name
  }
  catch {
    return null
  }
}

const PROVIDER_LABEL: Record<AdapterName, string> = { stripe: 'Stripe Managed Payments', dodo: 'Dodo Payments', creem: 'Creem' }

/** Where the provider's failed-payment emails are turned on: no API says whether they are. */
const FAILED_PAYMENT_EMAILS: Record<AdapterName, string> = {
  stripe: 'Turn on "Send emails when card payments fail" in Stripe\'s dashboard, under Billing, Revenue recovery, Emails.',
  dodo: 'Turn on Subscription Dunning in Dodo\'s dashboard, under Settings, Recovery: it is off until you do.',
  creem: 'Ask Creem\'s support whether it sends them for your store: its documentation names no switch. If not, send your own from the `billing:event` hook.',
}

/** What an id at each provider looks like: a Stripe price, a Dodo or a Creem product. */
export const ID_SHAPE: Record<BillingProviderName, { shaped: (id: string) => boolean, what: string }> = {
  polar: { shaped: id => /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id), what: 'a product id (a UUID)' },
  stripe: { shaped: id => id.startsWith('price_'), what: 'a price id (price_…), not the product\'s (prod_…)' },
  dodo: { shaped: id => id.startsWith('pdt_'), what: 'a product id (pdt_…)' },
  creem: { shaped: id => id.startsWith('prod_'), what: 'a product id (prod_…)' },
}

/** The catalog keys whose id is not shaped as the provider's, each with its id. */
const misshapenIds = (name: BillingProviderName, ids: Record<string, string>): string[] =>
  Object.entries(ids).filter(([, id]) => typeof id === 'string' && id !== '' && !ID_SHAPE[name].shaped(id)).map(([key, id]) => `${key} (${id})`)

/**
 * Polar's ids in the environment billed, shaped as Polar's: an id of
 * another provider's under `polar` (an id map edited by hand, or copied
 * from an app on another provider) fails every checkout of its product.
 * No finding when every id is a UUID: the organization's checks say the rest.
 */
export async function polarIdFindings(rootDir: string, environment: 'sandbox' | 'production'): Promise<PreflightFinding[]> {
  const ids = await loadGenerated(rootDir).then(map => map[environment]?.polar?.products ?? {}, () => ({}))
  const misshapen = misshapenIds('polar', ids)
  if (misshapen.length === 0) return []
  return [finding('billing-adapter-ids', 'fail', `billing.generated.ts names ${misshapen.join(', ')} for Polar in ${environment}: Polar takes ${ID_SHAPE.polar.what}, so their checkout fails.`, `Run \`npx nuxt-backend billing sync${environment === 'production' ? ' --prod' : ''}\` with BILLING_PROVIDER unset (Polar): it writes Polar's own ids.`)]
}

/** The catalog keys an adapter provider needs an id for: every price of a paid plan and every pack still sold. */
export function adapterProductKeys(catalog: Catalog): string[] {
  const plans = Object.entries(catalog.plans ?? {})
    .filter(([, plan]) => !plan.retired && !isFreePlan(plan))
    .flatMap(([key, plan]) => pricedIntervals(plan).map(interval => planProductKey(key, interval)))
  return [...plans, ...Object.entries(catalog.packs ?? {}).filter(([, pack]) => !pack.retired).map(([key]) => key)]
}

/** What a provider's key looks like: Dodo's have no shape of their own. */
const KEY_SHAPE: Partial<Record<AdapterName, { valid: RegExp, what: string }>> = {
  stripe: { valid: /^(?:sk|rk)_(?:test|live)_/, what: 'a Stripe secret or restricted key (sk_… or rk_…)' },
  creem: { valid: /^creem_/, what: 'a Creem API key (creem_…)' },
}

/** What is wrong with the token for the environment billed, if anything: `.env.local`'s in development, the shell's under --prod. */
export function adapterTokenFindings(name: AdapterName, token: string | undefined, environment: 'sandbox' | 'production', { prod = false }: { prod?: boolean } = {}): PreflightFinding[] {
  if (!token) return []
  const shape = KEY_SHAPE[name]
  const problem = shape && !shape.valid.test(token) ? `is not ${shape.what}` : keyMismatch(name, token, environment)
  if (!problem) return []
  const key = `${environment === 'production' ? 'live' : 'test-mode'} ${PROVIDER_LABEL[name]} key`
  return [finding('billing-adapter-token', 'fail', `BILLING_ACCESS_TOKEN ${problem}.`, prod
    ? `Put the ${key} in this shell, and set it on production too if this one is there: \`npx convex env set --prod BILLING_ACCESS_TOKEN\`.`
    : `Put the ${key} in .env.local and run \`npx nuxt-backend env push --force BILLING_ACCESS_TOKEN\`.`)]
}

/** The catalog's running promotions a checkout could not apply: not synced yet where the provider takes them, not sold where it takes none. */
async function promotionFindings(rootDir: string, catalog: Catalog, name: AdapterName, environment: 'sandbox' | 'production'): Promise<PreflightFinding[]> {
  const label = PROVIDER_LABEL[name]
  const promotions = Object.entries(catalog.discounts ?? {}).filter(([, discount]) => !discount.retired).map(([key]) => key)
  if (promotions.length === 0) return []
  if (BILLING_CAPABILITIES[name].discounts !== 'catalog') {
    return [finding(
      'billing-adapter-promotions',
      'warn',
      `${label} takes no promotion from the catalog (${promotions.join(', ')}): a checkout that names one is refused, and the pricing page offers none.`,
      `Create the codes in ${label}'s dashboard instead: a checkout takes one as \`discountCode\`.`,
    )]
  }
  const synced = await loadGenerated(rootDir).then(map => map[environment]?.[name]?.discounts ?? {}, () => ({}))
  // One that ended before it was made is left out by the sync too.
  const ended = (key: string) => new Date(catalog.discounts?.[key]?.endsAt ?? Number.NaN).getTime() <= Date.now()
  const missing = promotions.filter(key => !Object.hasOwn(synced, key) && !ended(key))
  if (missing.length === 0) return []
  return [finding(
    'billing-adapter-promotions',
    'warn',
    `billing.generated.ts has no ${environment} id for the catalog's ${missing.length === 1 ? 'promotion' : 'promotions'} ${missing.join(', ')}: a checkout that names one is refused.`,
    `Run \`npx nuxt-backend billing sync${environment === 'production' ? ' --prod' : ''}\`: it makes them on ${label}.`,
  )]
}

/**
 * Doctor's billing checks when `BILLING_PROVIDER` names Stripe, Dodo or
 * Creem: Polar's organization checks do not apply, and what decides a sale
 * is the catalog with the ids `billing sync` wrote to `billing.generated.ts`. Each paid plan price and pack
 * has an id in the environment billed, shaped as the provider's; the token
 * is the environment's; the catalog's promotions have their ids where the
 * provider takes them (Stripe), and are named as not sold where it does not,
 * as a plan's usage prices, which are Polar's, are. Under --prod neither local check runs: the
 * production checks read production's ids, and the shell's key.
 *
 * @internal
 */
export async function adapterBillingFindings(rootDir: string, catalog: Catalog, env: Record<string, string | undefined>, name: AdapterName, environment: 'sandbox' | 'production', { prod = false }: { prod?: boolean } = {}): Promise<PreflightFinding[]> {
  const label = PROVIDER_LABEL[name]
  const findings = [...meterUsageFindings(catalog), ...prod ? [] : await adapterIdFindings(rootDir, catalog, name, environment)]
  if (!prod) findings.push(...adapterTokenFindings(name, env.BILLING_ACCESS_TOKEN, environment))
  findings.push(...await promotionFindings(rootDir, catalog, name, environment))
  const metered = Object.entries(catalog.plans ?? {}).filter(([, plan]) => !plan.retired && (plan.usage ?? []).length > 0).map(([key]) => key)
  if (metered.length > 0) {
    findings.push(finding(
      'billing-adapter-usage',
      'warn',
      `${metered.join(', ')} ${metered.length === 1 ? 'prices' : 'price'} usage past the credits (\`usage\`), which only Polar bills: on ${label} a spend with \`allowOverage\` takes the balance below zero for free.`,
      'Sell more credits as packs, and spend without `allowOverage`, so a spend past the balance is refused (`insufficient_credits`); or bill on Polar.',
    ))
  }
  // Production only: a sandbox renewal reaches nobody's customer.
  return prod ? [...findings, ...failedPaymentEmails(catalog, name)] : findings
}

/** A reminder, where a plan renews: people hear of a failed payment by email from the provider or from nobody. */
function failedPaymentEmails(catalog: Catalog, name: AdapterName): PreflightFinding[] {
  const renews = Object.values(catalog.plans ?? {}).some(plan => Object.values(plan.prices).some(Boolean))
  if (!renews) return []
  return [finding('billing-customer-emails', 'warn', `Doctor can't read whether ${PROVIDER_LABEL[name]} emails people when a renewal payment fails. The app shows them a notice, and never emails them about it.`, FAILED_PAYMENT_EMAILS[name])]
}

/** Every product the provider sells has its id in the environment billed, shaped as the provider's. */
export async function adapterIdFindings(rootDir: string, catalog: Catalog, name: AdapterName, environment: 'sandbox' | 'production', launched = true): Promise<PreflightFinding[]> {
  const label = PROVIDER_LABEL[name]
  let ids: Record<string, string>
  try {
    ids = (await loadGenerated(rootDir))[environment]?.[name]?.products ?? {}
  }
  catch (error) {
    return [finding('billing-adapter-ids', 'fail', `${error instanceof Error ? error.message : String(error)}`, 'Fix billing.generated.ts, or delete it and run `npx nuxt-backend billing sync` again.')]
  }
  const shape = ID_SHAPE[name]
  const hint = `Run \`npx nuxt-backend billing sync${environment === 'production' ? ' --prod' : ''}\`: it creates the products in ${label}'s ${environment === 'production' ? 'live mode' : 'test mode'} and writes their ids to billing.generated.ts.`
  const misshapen = misshapenIds(name, ids)
  if (misshapen.length > 0) {
    return [finding('billing-adapter-ids', 'fail', `billing.generated.ts names ${misshapen.join(', ')} in ${environment}: ${label} takes ${shape.what}, so their checkout fails.`, hint)]
  }
  const missing = adapterProductKeys(catalog).filter(key => !ids[key])
  if (missing.length === 0) return [finding('billing-adapter-ids', 'pass', `BILLING_PROVIDER is ${name}: every paid plan price and pack has its ${label} id in ${environment} (billing.generated.ts). The checks that read Polar's organization do not apply.`)]
  const gap = `billing.generated.ts has no ${environment} id for ${missing.join(', ')}`
  // Nothing sells before the launch, and a sandbox gap is a product left out on purpose as often as not.
  return [finding('billing-adapter-ids', environment === 'production' && launched ? 'fail' : 'warn', `${gap}: they are not for sale${environment === 'production' && launched ? ' in production' : ''}.`, hint)]
}
