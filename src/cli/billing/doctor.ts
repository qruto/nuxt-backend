import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { type Catalog, type CatalogPlan, freePlanOf, packPricesByCurrency, passPurchaseKey, planPricesByCurrency, planProductKey, pricedIntervals } from '../../convex/billing/catalog'
import { finding, type PreflightFinding } from '../../diagnostics/findings'
import { resolveFunctionsDir } from '../../functions-dir'
import { importFresh } from '../../import-fresh'
import { scopedForeverDiscounts } from './discounts'
import { loadGenerated } from './generated'
import { giftablePlans, productKeys } from './passes'
import { missingOrganizationCurrency, organizationCurrencyProblem } from './plans'
import { PROVIDER_EMAILS, type ProviderEmail, type ProviderFeatureKind } from '../../convex/billing/providers/objects'
import type { PolarProvider } from '../../convex/billing/providers/polar/index'
import type { ProviderProduct } from '../../convex/billing/providers/provider'
import { type ProviderIds, isManaged, ownFirst, polarProvider } from './provider'
import type { PolarTarget } from './target'
import { emailWords } from './settings'

// --- doctor: catalog ↔ provider cross-checks ---

/** Load the app's `billing.catalog.ts` via native TS import, as it is now: an edit counts in a server that loaded it before. */
export async function loadCatalog(rootDir: string): Promise<{ catalog: Catalog, path: string } | null> {
  const functionsDir = resolveFunctionsDir(rootDir)
  const path = join(rootDir, functionsDir, 'billing.catalog.ts')
  if (!existsSync(path)) return null
  const module = await importFresh<{ default?: Catalog }>(path)
  return { catalog: module.default ?? {}, path }
}

/**
 * The provider-side state `doctor` reads once and cross-checks against the
 * catalog: the organization's subscription + customer-portal settings, plus
 * the kind of feature behind every managed catalog key. Flattened out of the
 * provider payloads so {@link collectBillingFindings} stays pure.
 */
export interface BillingOrganizationState {
  slug: string
  /** A customer may hold several subscriptions at the same time. */
  allowMultipleSubscriptions: boolean
  /** How the provider's portal settles a mid-cycle plan change (`invoice` | `prorate` | `next_period` | `auto` | …). The app's own switches name theirs. */
  prorationBehavior: string
  /** How long benefits stay granted after a subscription ends (provider units; 0 = immediately). */
  benefitRevocationGracePeriod: number
  /** One trial per customer, enforced by the provider. */
  preventTrialAbuse: boolean
  /**
   * The provider's own customer emails the organization turned off, among
   * the ones the inbox leans on to tell a person of a charge, a failed payment
   * or an ended subscription (the organization's customer email settings).
   */
  customerEmailsOff: ProviderEmail[]
  /** Customer-portal toggles. */
  portal: { updatePlan: boolean, pause: boolean }
  /** The organization's default presentment currency, lower-cased: every product the provider makes needs a price in it. */
  defaultCurrency?: string
  /** Managed catalog key → the kind of its feature (`note`: the generic custom type, not a feature flag). */
  featureKindByKey: Record<string, ProviderFeatureKind>
  /**
   * Managed catalog key → the product's visibility, its live fixed prices
   * (currency → amount; absent when it
   * has none), how many benefits it carries, for the gift product checks,
   * the catalog keys of the managed ones among them, for the plan benefit
   * check, and how many of them are credit benefits the package made, which
   * `billing sync` detaches.
   * `archived`: the provider sells it to nobody new, and holds none under
   * that key that it does.
   */
  productByKey: Record<string, { visibility?: string, archived?: true, prices?: Record<string, number>, benefits?: number, benefitKeys?: string[], creditBenefits?: number }>
  /**
   * The provider's own checkout links that sell a managed catalog product:
   * each link's label (`null` without one) and the catalog keys it sells.
   * The package never makes one. Absent when the token may not read them.
   */
  checkoutLinks?: Array<{ label: string | null, keys: string[] }>
}

/**
 * A managed product's catalog key. A plan's yearly product shares its key: it
 * goes by the generated map's `<plan>:year`. One made before plans had
 * intervals is untagged: its own interval says, as the sync finds it
 * (findPlanProduct).
 */
function managedProductKey({ key, interval, metadata }: ProviderProduct & { key: string }): string {
  const yearly = metadata?.interval === 'year' || (metadata?.interval === undefined && interval === 'year')
  return yearly ? planProductKey(key, 'year') : key
}

/** What the findings read of one managed product. */
function productFacts(product: ProviderProduct): BillingOrganizationState['productByKey'][string] {
  const features = product.features ?? []
  const managed = features.filter(feature => feature.managed)
  const creditBenefits = managed.filter(feature => feature.kind === 'credits').length
  return {
    visibility: product.private ? 'private' : 'public',
    ...(product.archived ? { archived: true as const } : {}),
    ...(product.prices.length > 0 ? { prices: Object.fromEntries(product.prices.map(price => [price.currency, price.amount])) } : {}),
    benefits: features.length,
    benefitKeys: managed.flatMap(feature => feature.key ?? []),
    ...(creditBenefits > 0 ? { creditBenefits } : {}),
  }
}

/**
 * The managed products by catalog key, the one `billing sync` takes for it
 * (`ownFirst`: another app on the organization may use the key too): each
 * one's visibility, its live fixed prices, how many features it grants and the package's credit grants
 * it still carries; and each one's catalog key by its id.
 */
async function readManagedProducts(provider: PolarProvider, previous: ProviderIds | undefined): Promise<{ productByKey: BillingOrganizationState['productByKey'], keyById: Map<string, string> }> {
  const productByKey: BillingOrganizationState['productByKey'] = {}
  const keyById = new Map<string, string>()
  for (const product of ownFirst(await provider.catalog.list(), previous).products) {
    if (!product.managed || product.key === null) continue
    const key = managedProductKey({ ...product, key: product.key })
    keyById.set(product.id, key)
    productByKey[key] ??= productFacts(product)
  }
  return { productByKey, keyById }
}

/**
 * The provider's checkout links that sell a managed product, by the catalog
 * keys they sell (an archived product sells nothing). `undefined` when the
 * links can't be read: a token without the checkout links scope.
 */
async function readCheckoutLinks(provider: PolarProvider, keyById: ReadonlyMap<string, string>): Promise<BillingOrganizationState['checkoutLinks']> {
  try {
    return (await provider.checkoutLinks.list()).flatMap(({ label, productIds }) => {
      const keys = [...new Set(productIds.flatMap(id => keyById.get(id) ?? []))]
      return keys.length > 0 ? [{ label, keys }] : []
    })
  }
  catch {
    return undefined
  }
}

/**
 * Read {@link BillingOrganizationState}. Returns `null` when the provider
 * cannot be read at all — an expired or wrong-environment token, a missing
 * scope, or no network — so every check built on it degrades to a skip
 * instead of failing the doctor run. `previous` holds the ids the last sync
 * wrote: which products are this app's.
 *
 * @internal
 */
export async function readBillingOrganizationState(target: PolarTarget, provider: PolarProvider = polarProvider(target), previous?: ProviderIds): Promise<BillingOrganizationState | null> {
  try {
    const [{ currency, settings }, organization] = await Promise.all([provider.account.read(), provider.organization.read()])
    const features = (await provider.features.list()).filter(feature => feature.managed)
    const { productByKey, keyById } = await readManagedProducts(provider, previous)
    const checkoutLinks = await readCheckoutLinks(provider, keyById)
    return {
      slug: organization.slug,
      allowMultipleSubscriptions: organization.multipleSubscriptions,
      prorationBehavior: organization.proration,
      benefitRevocationGracePeriod: organization.featureGracePeriod,
      preventTrialAbuse: settings.oneTrialPerCustomer,
      // A setting the provider does not report is not read as off.
      customerEmailsOff: PROVIDER_EMAILS.filter(name => settings.emails[name] === false),
      portal: organization.portal,
      ...(currency ? { defaultCurrency: currency } : {}),
      featureKindByKey: Object.fromEntries(features.flatMap(({ key, kind }) => key ? [[key, kind]] : [])),
      productByKey,
      ...(checkoutLinks ? { checkoutLinks } : {}),
    }
  }
  catch {
    return null
  }
}

/** What one meter at the provider took in a window: its total, and whether it counts events rather than summing a property. */
export interface MeterIngested { total: number, counts: boolean }

/**
 * The usage each of the given meters at the provider ingested from its
 * `since` (a UTC midnight, that meter's own) to `until`'s, by the name the
 * ledger has for it: the provider's side of the meter mirror's totals. That
 * is its catalog key, matched as `billing sync` matches it. A meter the
 * provider no longer has is left out. `null` when the provider cannot be
 * read.
 *
 * @internal
 */
export async function readMeterUsage(
  target: PolarTarget,
  since: Readonly<Record<string, number>>,
  until: number,
  provider: Pick<PolarProvider, 'meters'> = polarProvider(target),
): Promise<Record<string, MeterIngested> | null> {
  try {
    const ingested: Record<string, MeterIngested> = {}
    const held = await provider.meters.list()
    for (const [name, from] of Object.entries(since)) {
      const meter = held.find(item => isManaged(item, name))
      if (meter) ingested[name] = { total: await provider.meters.total(meter.id, { from, until }), counts: meter.aggregation === 'count' }
    }
    return ingested
  }
  catch {
    return null
  }
}

/**
 * The provider's own customer emails, which the app leans on. A billing,
 * gift or referral event reaches a person in the app only (the inbox), since
 * the provider emails its customers their receipts, renewals and failed
 * payments; with those emails off, a failed payment reaches no inbox at all.
 */
function customerEmailsFinding(state: BillingOrganizationState): PreflightFinding {
  if (state.customerEmailsOff.length === 0) return finding('billing-customer-emails', 'pass', 'The provider\'s customer emails for a confirmed order, a renewal, a failed payment and a cancelled or ended subscription, and its renewal and trial reminders, are on.')
  return finding(
    'billing-customer-emails',
    'warn',
    `The provider's ${state.customerEmailsOff.map(emailWords).join(', ')} customer email${state.customerEmailsOff.length === 1 ? ' is' : 's are'} off. Billing events reach people in the app only, so a renewal charge, a failed payment or an ended subscription would reach no inbox at all while the person is away, and a renewal or a trial's end would come without a reminder.`,
    'Turn the provider\'s customer emails back on in its dashboard (Settings, Customer notifications); the app never sends a copy of them.',
  )
}

/**
 * The catalog products the provider also sells through checkout links of its
 * own, made in its dashboard. A purchase there names no billing entity: the
 * provider makes a customer of the buyer's email that the app maps to
 * nobody, so the buyer pays and the app grants nothing, or a second plan
 * lands beside the free one. No finding when the links can't be read.
 */
function checkoutLinksFinding(state: BillingOrganizationState): PreflightFinding[] {
  if (!state.checkoutLinks) return []
  if (state.checkoutLinks.length === 0) return [finding('billing-checkout-links', 'pass', 'No checkout link of the provider\'s own sells a catalog product: every purchase goes through the app\'s checkout.')]
  const links = state.checkoutLinks.map(link => `${link.label ? `"${link.label}"` : 'an unlabelled link'} (${link.keys.join(', ')})`)
  return [finding(
    'billing-checkout-links',
    'warn',
    `The provider also sells catalog products through checkout links of its own: ${links.join('; ')}. A purchase there names no billing entity, so the buyer pays and the app grants nothing, or a second plan lands beside the free one.`,
    'Delete those checkout links in the provider\'s dashboard (Products, Checkout Links), and link to the app\'s pricing page, whose checkout names the billing entity, instead.',
  )]
}

/** What stacked subscriptions risk, beside the free plan when the catalog has one. */
function stackedSubscriptionsMessage(catalog: Catalog, offered: number): string {
  const free = freePlanOf(catalog)
  return free
    ? `The organization lets a customer hold several subscriptions at once beside the free plan (${free[0]}) — every billing entity holds it, so a checkout outside the package, which does not upgrade it in place, leaves the customer on two plans, and useBilling() reports only the first.`
    : `The organization lets a customer hold several subscriptions at once while the catalog offers ${offered} plan prices — someone can end up on two of them, and useBilling() reports only the first.`
}

/** The way out of stacked subscriptions: beside the free plan, one paid plan already makes two, so only the setting helps. */
function stackedSubscriptionsFix(catalog: Catalog): string {
  return freePlanOf(catalog)
    ? 'Turn multiple subscriptions off in the provider dashboard (or set `billing.multipleSubscriptions` in defineBackend on purpose).'
    : 'Turn multiple subscriptions off in the provider dashboard, or keep a single plan in billing.catalog.ts.'
}

/** What is wrong with one plan's gift products, if anything: a private one-time product per length, with no benefits. */
function giftProductProblem(key: string, months: readonly number[], state: BillingOrganizationState): string | undefined {
  for (const length of months) {
    const purchase = state.productByKey[passPurchaseKey(key, length)]
    if (!purchase) return `${key} has no ${length}-month gift product`
    if (purchase.visibility !== 'private') return `${key}'s ${length}-month gift product is not private`
    if ((purchase.benefits ?? 0) > 0) return `${key}'s ${length}-month gift product carries benefits, which its purchaser would receive`
  }
  return undefined
}

/**
 * A plan a pass holds (a gift's, a reverse trial's) with no product of its
 * own at any price: a pass of it runs on to its end date with the free
 * plan's features and no plan credits (`billing.pass_product_missing`).
 */
function passPlanProblem(key: string, plan: CatalogPlan, state: BillingOrganizationState): string | undefined {
  return pricedIntervals(plan).some(interval => state.productByKey[planProductKey(key, interval)]) ? undefined : `${key} has no plan product, so a pass of it grants none of the plan`
}

/**
 * Whether every plan offered as a gift has its gift products as `billing
 * sync` makes them: a private one-time product per length, with none of
 * the plan's benefits; and whether every plan a pass holds (a gift's, a
 * reverse trial's) has its own product. A missing gift product refuses
 * that gift; a public one shows the plan where nobody should buy it; one
 * with benefits grants its purchaser something the gift is for someone
 * else; a missing plan product leaves a running pass on the free plan.
 */
function giftProductsFinding(plans: Array<[string, CatalogPlan, readonly number[]]>, state: BillingOrganizationState): PreflightFinding {
  const problems = plans.flatMap(([key, plan, months]) => passPlanProblem(key, plan, state) ?? giftProductProblem(key, months, state) ?? [])
  return problems.length === 0
    ? finding('billing-gift-products', 'pass', 'Every plan offered as a gift has a private gift product per length, with no benefits, and every plan a pass holds has its own product.')
    : finding(
        'billing-gift-products',
        'warn',
        `${problems.join('; ')} — gifts of ${problems.length === 1 ? 'that plan' : 'those plans'} may be refused, or grant their purchaser the plan, and a pass of a plan with no product runs on the free plan.`,
        'Run `npx nuxt-backend billing sync`: it creates the missing products. Make a public one private, and detach a benefit, in the provider dashboard.',
      )
}

/**
 * What each plan product that exists lacks of the catalog's features. A
 * product not made yet is left to `billing sync`, which makes it with them.
 * Credits are no benefit: the credit ledger grants them.
 */
function planFeatureProblems(catalog: Catalog, state: BillingOrganizationState): string[] {
  return Object.entries(catalog.plans ?? {}).filter(([, plan]) => !plan.retired).flatMap(([key, plan]) => pricedIntervals(plan).flatMap((interval) => {
    const productKey = planProductKey(key, interval)
    const carried = state.productByKey[productKey]?.benefitKeys
    if (!carried) return []
    const lacks = (plan.features ?? []).filter(feature => feature in (catalog.features ?? {}) && !carried.includes(feature))
    return lacks.length > 0 ? [`product ${productKey} lacks ${lacks.join(', ')}`] : []
  }))
}

/**
 * Whether every plan product carries the features the catalog gives the
 * plan: a product found by its key keeps what it was made with, so a
 * feature the catalog added since, or one another app's catalog left off,
 * is missing from the provider's pages until it is attached. The app grants
 * it from the catalog either way.
 */
function planFeaturesFinding(catalog: Catalog, state: BillingOrganizationState): PreflightFinding[] {
  const granting = Object.values(catalog.plans ?? {}).some(plan => !plan.retired && (plan.features ?? []).length > 0)
  if (!granting) return []
  const problems = planFeatureProblems(catalog, state)
  return [problems.length === 0
    ? finding('billing-plan-features', 'pass', 'Every plan product carries the features the catalog gives its plan.')
    : finding(
        'billing-plan-features',
        'warn',
        `${problems.join('; ')}: ${problems.length === 1 ? 'its' : 'their'} subscribers do not see it in the provider's portal. The app grants it from your catalog all the same.`,
        'Run `npx nuxt-backend billing sync`: it attaches a missing feature to the product that exists, and the provider lists it to the product\'s current subscribers too.',
      )]
}

/**
 * Whether every plan and pack has a price in the organization's default
 * presentment currency: the provider makes no product without one, so
 * `billing sync` refuses the catalog before it creates anything.
 */
function currencyFinding(catalog: Catalog, state: BillingOrganizationState): PreflightFinding[] {
  const organization = state.defaultCurrency
  if (!organization || (!catalog.plans && !catalog.packs)) return []
  const missing = missingOrganizationCurrency(catalog, catalog.currency?.toLowerCase() ?? organization, organization)
  return [missing.length === 0
    ? finding('billing-currency', 'pass', `Every plan and pack has a price in ${organization}, the organization's default currency.`)
    : finding(
        'billing-currency',
        'warn',
        `${organizationCurrencyProblem(missing, organization)}. \`billing sync\` refuses the catalog until they do.`,
        `Add ${organization} to those prices in billing.catalog.ts and run \`npx nuxt-backend billing sync\`, or make the catalog's currency the organization's default in the provider dashboard.`,
      )]
}

/** What each plan and pack product the catalog sells is priced, as `billing sync` makes it, by product key. */
function catalogTerms(catalog: Catalog, currency: string | undefined): Array<{ key: string, amounts: Array<[string | undefined, number]> }> {
  const plans = Object.entries(catalog.plans ?? {}).filter(([, plan]) => !plan.retired).flatMap(([key, plan]) => pricedIntervals(plan).map((interval) => {
    const amounts = planPricesByCurrency(plan, currency).flatMap(([code, byInterval]) => {
      const amount = byInterval[interval]
      return amount === undefined ? [] : [[code, amount] as [string | undefined, number]]
    })
    return { key: planProductKey(key, interval), amounts }
  }))
  const packs = Object.entries(catalog.packs ?? {}).filter(([, pack]) => !pack.retired).map(([key, pack]) => ({ key, amounts: packPricesByCurrency(pack, currency) }))
  return [...plans, ...packs]
}

/** How one product drifted from the catalog: each price that differs, and each currency the product, priced in others, has none in. */
function termsDrift(terms: ReturnType<typeof catalogTerms>[number], live: BillingOrganizationState['productByKey'][string]): string[] {
  const prices = live.prices ?? {}
  const values = Object.values(prices)
  return terms.amounts.flatMap(([code, amount]) => {
    // A price that names no currency is in the organization's default: the one live price, when there is one.
    const current = code === undefined ? (values.length === 1 ? values[0] : undefined) : prices[code]
    const unit = code ? ` ${code}` : ''
    if (current === undefined && code !== undefined && values.length > 0) return [`${terms.key} has no price in ${code}, the catalog ${amount}${unit}`]
    return current === undefined || current === amount ? [] : [`${terms.key} is priced ${current}${unit}, the catalog ${amount}${unit}`]
  })
}

/**
 * Whether each plan and pack product is on sale, and priced as the catalog says.
 * `billing sync` makes a product once and never rewrites it (an order
 * references its price), so a price changed since, in either place, is
 * drift: customers pay what the provider has, while the pricing page reads
 * the catalog. A product not made yet is left to `billing sync`.
 */
function catalogDriftFinding(catalog: Catalog, state: BillingOrganizationState): PreflightFinding[] {
  const made = catalogTerms(catalog, catalog.currency?.toLowerCase() ?? state.defaultCurrency).flatMap((entry) => {
    const live = state.productByKey[entry.key]
    return live ? [{ entry, live }] : []
  })
  // Nothing made yet: nothing to compare, and `billing sync` makes it as the catalog says.
  if (made.length === 0) return []
  const archived = made.filter(({ live }) => live.archived).map(({ entry }) => entry.key)
  if (archived.length > 0) {
    return [finding(
      'billing-catalog-drift',
      'warn',
      `${archived.join(', ')} ${archived.length === 1 ? 'is' : 'are'} archived at the provider, and billing.catalog.ts sells ${archived.length === 1 ? 'it' : 'them'}: the pricing page offers what no checkout can open.`,
      'Run `npx nuxt-backend billing sync`: it puts them back on sale (`--dry-run` lists each one first). To stop selling a plan or a pack, mark it `retired: true` in billing.catalog.ts.',
    )]
  }
  const problems = made.flatMap(({ entry, live }) => termsDrift(entry, live))
  return [problems.length === 0
    ? finding('billing-catalog-drift', 'pass', 'Every plan and pack product is on sale, priced as billing.catalog.ts says.')
    : finding(
        'billing-catalog-drift',
        'warn',
        `${problems.join('; ')} (prices in the currency's smallest unit): customers pay what the provider has, not what billing.catalog.ts says.`,
        'Run `npx nuxt-backend billing sync` to add a missing currency. For a price that differs, put billing.catalog.ts back to what the provider sells, or rename the key to publish a new product at the catalog\'s price (the provider never rewrites a price that carries orders). `npx nuxt-backend billing sync --dry-run` lists the same drift.',
      )]
}

/**
 * The credit benefits of the package's own that a product still carries:
 * the credit ledger grants those credits, so the provider grants them a
 * second time on its meter, a balance nothing in the app reads or spends. Only the
 * products the catalog sells: another app's on the organization are its own.
 */
function creditFeaturesFinding(catalog: Catalog, state: BillingOrganizationState): PreflightFinding[] {
  const sold = new Set(productKeys(catalog).flatMap(key => [key, planProductKey(key, 'year')]))
  const carrying = Object.entries(state.productByKey).filter(([key, product]) => sold.has(key) && (product.creditBenefits ?? 0) > 0).map(([key]) => key).sort()
  if (carrying.length === 0) return []
  return [finding(
    'billing-credit-features',
    'warn',
    `${carrying.join(', ')} still ${carrying.length === 1 ? 'carries' : 'carry'} a credit benefit the package made: the provider grants those credits too, on its meter, beside the ledger's balance the app spends.`,
    'Run `npx nuxt-backend billing sync`: it detaches the package\'s credit benefits from the products this app sells (`--dry-run` lists each one first), and never a benefit of your own.',
  )]
}

/** The gift products finding, for a catalog that offers a plan as a gift or runs a reverse trial. */
function giftFindings(catalog: Catalog, state: BillingOrganizationState): PreflightFinding[] {
  const giftable: Array<[string, CatalogPlan, readonly number[]]> = giftablePlans(catalog)
  const trials = Object.entries(catalog.plans ?? {}).filter(([key, plan]) => plan.trial?.pass && !plan.retired && !giftable.some(([gifted]) => gifted === key)).map(([key, plan]): [string, CatalogPlan, readonly number[]] => [key, plan, []])
  const plans = [...giftable, ...trials]
  return plans.length > 0 ? [giftProductsFinding(plans, state)] : []
}

/**
 * Doctor's billing findings: the code-declared catalog against the provider's
 * organization settings. Pure — `state` is `null` whenever the provider could
 * not be read, and each check then degrades to a skip (no finding at all when
 * there is no token to try, one warning when a token was tried and refused).
 * The meter check needs no provider at all: it is a catalog-only truth.
 *
 * @internal
 */
/**
 * Why the provider's checks did not run, when that is worth a finding. No
 * token here is the designed degradation `billing-access` already reports —
 * a second warning would be noise. A token that was refused is worth its
 * own finding: the checks silently did not run. So is a deployment that
 * holds a token this machine does not (one kept on the deployment only, or
 * forwarded there from elsewhere): without a word, every check would pass
 * by not running.
 */
function unreadOrganizationFindings(tokenPresent: boolean, deployedToken: { prod: boolean } | null): PreflightFinding[] {
  if (tokenPresent) {
    return [finding(
      'billing-organization',
      'warn',
      'BILLING_ACCESS_TOKEN is set here but the provider would not answer with it (expired, revoked, or issued for the other environment) — the catalog cross-checks were skipped.',
      'Issue a fresh organization access token for the billing environment BACKEND_ENVIRONMENT names (the provider sandbox unless it is production), put it in .env.local, and run `npx nuxt-backend env push`.',
    )]
  }
  return deployedToken ? [skippedOrganizationFinding(deployedToken.prod)] : []
}

/** The provider's checks skipped: the deployment holds BILLING_ACCESS_TOKEN, and the env doctor reads here does not. */
function skippedOrganizationFinding(prod: boolean): PreflightFinding {
  const flag = prod ? ' --prod' : ''
  return finding(
    'billing-organization',
    'warn',
    `The ${prod ? 'production' : 'dev'} deployment holds BILLING_ACCESS_TOKEN, and the env doctor reads here does not, so the checks that read the provider were skipped: its organization's settings against the catalog (subscriptions, proration, trials, portal, emails, team customers, checkout links, gift and pass products, feature benefits), the webhook endpoint and the customer mappings.`,
    `Run them with the deployment's token in the env: \`BILLING_ACCESS_TOKEN=<the deployment's token>${prod ? ' BACKEND_ENVIRONMENT=production' : ''} npx nuxt-backend doctor${flag} --only billing\`${prod ? '' : ', or keep it in .env.local'}.`,
  )
}

/**
 * A meter nothing grants and nothing prices is dead weight: spends against
 * it draw on a balance that never gets funded and never gets invoiced. The
 * catalog's alone, so it holds on every provider.
 *
 * @internal
 */
export function meterUsageFindings(catalog: Catalog): PreflightFinding[] {
  const meters = Object.keys(catalog.meters ?? {})
  if (meters.length === 0) return []
  const plans = Object.values(catalog.plans ?? {})
  const referenced = new Set([
    ...[...plans, ...Object.values(catalog.packs ?? {})].flatMap(product => product.credits ? [product.credits.meter] : []),
    ...plans.flatMap(plan => (plan.usage ?? []).map(price => price.meter)),
  ])
  const orphans = meters.filter(meter => !referenced.has(meter))
  return [orphans.length === 0
    ? finding('billing-meter-usage', 'pass', `Every catalog meter is funded by a credit grant or billed by a usage price (${meters.join(', ')}).`)
    : finding(
        'billing-meter-usage',
        'warn',
        `No plan or pack grants credits on ${orphans.join(', ')}, and no plan prices usage against ${orphans.length === 1 ? 'it' : 'them'} — spends draw on a balance nothing funds and nothing invoices.`,
        'Give a plan or pack `credits: { meter: … }`, add a `usage` price for it, or drop the meter from billing.catalog.ts.',
      )]
}

/**
 * Whether the customer portal hands money back for a switch to a cheaper
 * plan: the setting is the portal's alone, as the app names the settlement
 * of each switch it makes. `next_period` and `auto` keep a cheaper plan for
 * the period's end, as the app does.
 */
function prorationFinding({ portal, prorationBehavior }: BillingOrganizationState, offered: number): PreflightFinding {
  if (!portal.updatePlan) return finding('billing-proration', 'pass', 'The customer portal changes no plan, and your app settles its own switches.')
  if (offered > 1 && (prorationBehavior === 'invoice' || prorationBehavior === 'prorate')) {
    return finding(
      'billing-proration',
      'warn',
      `The customer portal settles a plan change as '${prorationBehavior}': a cheaper plan starts there at once, and part of the money comes back while the period's credits stay.`,
      'In the provider\'s subscription settings, choose "Prorate upgrades, schedule downgrades", as your app does.',
    )
  }
  return finding('billing-proration', 'pass', `The customer portal settles a plan change as '${prorationBehavior}'.`)
}

export function collectBillingFindings(
  catalog: Catalog | null,
  state: BillingOrganizationState | null,
  { tokenPresent, deployedToken = null }: { tokenPresent: boolean, deployedToken?: { prod: boolean } | null },
): PreflightFinding[] {
  // No catalog declared: nothing to cross-check, and every finding would be
  // about a file the app never wrote.
  if (!catalog) return []

  const findings: PreflightFinding[] = []
  const plans = Object.entries(catalog.plans ?? {})
  // What a customer can still choose between: every price of a plan that
  // is not retired — a monthly and a yearly price switch like two plans.
  const sold = plans.filter(([, plan]) => !plan.retired)
  const offered = sold.reduce((count, [, plan]) => count + pricedIntervals(plan).length, 0)
  const features = Object.keys(catalog.features ?? {})

  findings.push(...meterUsageFindings(catalog), ...promotionLimitsFinding(catalog))

  if (!state) return [...findings, ...unreadOrganizationFindings(tokenPresent, deployedToken)]

  findings.push(state.allowMultipleSubscriptions && offered > 1
    ? finding(
        'billing-multiple-subscriptions',
        'warn',
        stackedSubscriptionsMessage(catalog, offered),
        stackedSubscriptionsFix(catalog),
      )
    : finding('billing-multiple-subscriptions', 'pass', state.allowMultipleSubscriptions
        ? 'Multiple subscriptions are allowed, and the catalog offers at most one plan.'
        : 'A customer holds one subscription at a time.'))

  findings.push(prorationFinding(state, offered))

  findings.push(state.benefitRevocationGracePeriod > 0 && features.length > 0
    ? finding(
        'billing-feature-grace',
        'warn',
        `Features stay granted for a grace period (${state.benefitRevocationGracePeriod}) after a subscription ends — the provider's customer portal keeps listing the plan's features for that long.`,
        'Set the grace period of revoked benefits to 0 in the provider dashboard if access must stop the moment a subscription ends.',
      )
    : finding('billing-feature-grace', 'pass', state.benefitRevocationGracePeriod > 0
        ? `A grace period (${state.benefitRevocationGracePeriod}) is set, and the catalog has no features.`
        : 'Features are revoked as soon as a subscription ends.'))

  const trialPlans = sold.filter(([, plan]) => plan.trial && !plan.trial.pass)
  findings.push(trialPlans.length > 0 && !state.preventTrialAbuse
    ? finding(
        'billing-trial-abuse',
        'warn',
        `${trialPlans.map(([key]) => key).join(', ')} offer${trialPlans.length === 1 ? 's' : ''} a trial but the organization does not prevent trial abuse — the same customer can start the trial again and again.`,
        'Turn on trial abuse prevention in the provider dashboard.',
      )
    : finding('billing-trial-abuse', 'pass', trialPlans.length === 0
        ? 'No plan declares a trial.'
        : 'Trials are limited to one per customer.'))

  const pause = `pause: ${state.portal.pause ? 'on' : 'off'}`
  findings.push(offered > 1 && !state.portal.updatePlan
    ? finding(
        'billing-portal',
        'warn',
        `The customer portal cannot change plan while the catalog offers ${offered} plan prices — people can switch plan only in your app (${pause}).`,
        'Enable plan updates in the provider\'s customer portal settings, or keep a page that switches plans: `<PricingTable>`, or `useBilling().changePlan`.',
      )
    : finding('billing-portal', 'pass', state.portal.updatePlan
        ? `The customer portal offers plan changes (${pause}).`
        : `The customer portal does not offer plan changes, and the catalog offers at most one plan (${pause}).`))

  findings.push(customerEmailsFinding(state))
  findings.push(...promotionPortalFinding(catalog, state))
  findings.push(...checkoutLinksFinding(state))
  findings.push(...currencyFinding(catalog, state))
  findings.push(...planFeaturesFinding(catalog, state))
  findings.push(...catalogDriftFinding(catalog, state))
  findings.push(...creditFeaturesFinding(catalog, state))
  findings.push(...giftFindings(catalog, state))

  if (features.length > 0) {
    const notes = features.filter(key => state.featureKindByKey[key] === 'note')
    findings.push(notes.length === 0
      ? finding('billing-feature-flags', 'pass', 'Every catalog feature is the provider\'s native feature flag.')
      : finding(
          'billing-feature-flags',
          'warn',
          `Feature${notes.length === 1 ? '' : 's'} ${notes.join(', ')} still ${notes.length === 1 ? 'is' : 'are'} the generic custom type — the customer portal lists ${notes.length === 1 ? 'it' : 'them'} as a note rather than a feature.`,
          'Delete them in the provider dashboard (or drop their managed tag) and re-run `npx nuxt-backend billing sync` to recreate them as feature flags — gating reads your catalog either way, so useFeatures() keeps working meanwhile.',
        ))
  }

  return findings
}

/** The catalog's promotions that still run: every discount it does not retire. */
function runningPromotions(catalog: Catalog): Array<[string, NonNullable<Catalog['discounts']>[string]]> {
  return Object.entries(catalog.discounts ?? {}).filter(([, discount]) => !discount.retired)
}

/**
 * Public promotions that can run without limit: a code with no
 * per-customer limit, no total cap or no end. Coupon sites list codes, so
 * a public one is redeemed by whoever finds it. No finding without a
 * promotion.
 */
function promotionLimitsFinding(catalog: Catalog): PreflightFinding[] {
  const promotions = runningPromotions(catalog)
  if (promotions.length === 0) return []
  const open = promotions.flatMap(([key, discount]) => {
    if (!discount.code) return []
    const missing = [discount.perCustomer === undefined && 'perCustomer', discount.maxRedemptions === undefined && 'maxRedemptions', discount.endsAt === undefined && 'endsAt'].filter(Boolean)
    return missing.length > 0 ? [`${key} (no ${missing.join(', ')})`] : []
  })
  return [open.length === 0
    ? finding('billing-promotion-limits', 'pass', 'Every public promotion has a per-customer limit, a total cap and an end date.')
    : finding(
        'billing-promotion-limits',
        'warn',
        `Public promotion${open.length === 1 ? '' : 's'} ${open.join('; ')} can run without that limit: anyone who finds the code redeems it.`,
        'Give each discount with a `code` a `perCustomer` limit, a `maxRedemptions` cap and an `endsAt` in billing.catalog.ts, then run `npx nuxt-backend billing sync`.',
      )]
}

/**
 * A forever discount scoped to some plans while the portal changes plans:
 * the provider keeps a subscription's discount across any plan change, so
 * the portal carries it onto plans it was never for. No finding without a
 * promotion.
 */
function promotionPortalFinding(catalog: Catalog, state: BillingOrganizationState): PreflightFinding[] {
  if (runningPromotions(catalog).length === 0) return []
  const scoped = scopedForeverDiscounts(catalog)
  if (scoped.length === 0 || !state.portal.updatePlan) {
    return [finding('billing-promotion-portal', 'pass', scoped.length === 0
      ? 'No forever promotion is limited to some plans.'
      : 'The customer portal does not change plans, so a forever promotion stays on the plans it is for.')]
  }
  return [finding(
    'billing-promotion-portal',
    'warn',
    `${scoped.join(', ')} ${scoped.length === 1 ? 'takes' : 'take'} money off forever on some plans only, while the customer portal changes plans: the provider keeps a subscription's discount across any plan change, so a customer moves it onto a plan it was never for.`,
    'Turn off plan changes in the provider\'s customer portal settings and change plans through your own checkout, or make the discount once or { months }.',
  )]
}

// --- doctor --prod: the catalog against its production ids ---

/**
 * The catalog keys the production ids lack: every price of a plan still
 * sold (`pro`, `pro:year`), every pack, every meter and every promotion,
 * as `billing sync --prod` writes them into
 * `billing.generated.ts`. A retired plan, pack or promotion sells nothing
 * new, so it is not asked for.
 */
export function missingProductionIds(catalog: Catalog, ids: Partial<ProviderIds> | undefined): string[] {
  const products = ids?.products ?? {}
  const plans = Object.entries(catalog.plans ?? {})
    .filter(([, plan]) => !plan.retired)
    .flatMap(([key, plan]) => pricedIntervals(plan)
      .filter(interval => !ids?.plans?.[key]?.[interval] && !products[planProductKey(key, interval)])
      .map(interval => planProductKey(key, interval)))
  const packs = Object.entries(catalog.packs ?? {}).filter(([key, pack]) => !pack.retired && !products[key]).map(([key]) => key)
  const meters = Object.keys(catalog.meters ?? {}).filter(key => !ids?.meters?.[key]).map(key => `meter ${key}`)
  const discounts = Object.entries(catalog.discounts ?? {}).filter(([key, discount]) => !discount.retired && !ids?.discounts?.[key]).map(([key]) => `discount ${key}`)
  return [...plans, ...packs, ...meters, ...discounts]
}

/**
 * Whether production can sell the catalog: every plan price, pack, meter
 * and promotion has its production id. A gap fails once production bills in the
 * production environment (checkout of it is refused there), and warns
 * while it bills elsewhere, on purpose or by default, or while billing is
 * not launched there (`launched: false`): nothing sells before the launch.
 * No finding without a catalog, or when the id map does not load (`billing
 * sync` reports that).
 */
export async function productionCatalogFindings(rootDir: string, environment: 'sandbox' | 'production' | 'unset' | 'unread', launched = true): Promise<PreflightFinding[]> {
  let catalog: Catalog | undefined
  let ids: Partial<ProviderIds> | undefined
  try {
    catalog = (await loadCatalog(rootDir))?.catalog
    if (!catalog) return []
    ids = (await loadGenerated(rootDir)).production?.polar
  }
  catch {
    return []
  }
  const missing = missingProductionIds(catalog, ids)
  if (missing.length === 0) return [finding('billing-catalog-production', 'pass', 'Every plan price, pack, meter and promotion of the catalog has its production id.')]
  const gap = `The catalog has no production id for ${missing.join(', ')}`
  const hint = 'Run npx nuxt-backend billing sync --prod --yes, and commit the billing.generated.ts it writes.'
  if (environment !== 'production') return [finding('billing-catalog-production', 'warn', `${gap}: once production bills in the production environment, their checkout is refused.`, hint)]
  // Before billing launches, production sells nothing anyway: the gap is a step of the launch.
  return [launched
    ? finding('billing-catalog-production', 'fail', `${gap}: production refuses their checkout.`, hint)
    : finding('billing-catalog-production', 'warn', `${gap}: billing is not launched on production yet, so nothing sells there until it has them.`, hint)]
}
