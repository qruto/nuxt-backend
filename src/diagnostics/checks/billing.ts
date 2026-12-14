import { collectBillingFindings, loadCatalog, readBillingOrganizationState, readMeterUsage } from '../../cli/billing'
import type { DoctorContext } from '../context'
import { billingEnvironment, parseBackendEnvironment } from '../../convex/core/environment'
import { finding, type PreflightFinding } from '../findings'
import type { ReadIngested } from '../../api-doctor'
import type { BillingCatalog } from '../../convex/billing/catalog'
import { productionCatalogFindings } from '../../cli/billing/doctor'
import { adapterBillingFindings, adapterIdFindings, adapterProviderOf, polarIdFindings } from '../../cli/billing/adapter-doctor'
import { productionBillingLaunch } from '../../cli/billing/launch'
import type { BillingLaunch } from '../../convex/billing/launch'
import { billingEndpointFindings, billingProviderTarget, providerClient, readProviderEndpoint } from '../../cli/billing/settings'
import { checkMappedCustomers, customerMappingFindings, readMappedCustomers } from '../../cli/billing/mappings'
import type { ProductionPosture } from '../../cli/posture'

/**
 * Billing set up (a provider's key here or on the deployment, or a
 * provider named) with no billing.catalog.ts: the deployment runs, and
 * nothing is for sale. No finding for an app that bills nothing.
 */
async function catalogMissing(env: Record<string, string | undefined>, deployed: Promise<readonly string[] | null> | undefined): Promise<PreflightFinding[]> {
  const configured = Boolean(env.BILLING_ACCESS_TOKEN || env.BILLING_PROVIDER) || Boolean((await deployed)?.includes('BILLING_ACCESS_TOKEN'))
  if (!configured) return []
  return [finding('billing-catalog-missing', 'warn', 'Billing is set up, but backend/billing.catalog.ts declares no catalog: nothing is for sale, and the pricing page is empty.', 'Declare the plans and packs in backend/billing.catalog.ts, then run `npx nuxt-backend billing sync`.')]
}

/**
 * Doctor's billing half: load the declared catalog, read the provider's
 * organization settings with whatever token is visible here, and cross-check
 * the two. Local env only: when the deployment holds a token this machine
 * does not (`deployed`, its env names, read only then), the provider checks
 * do not run, and `billing-organization` says so.
 *
 * @internal
 */
export async function billingCatalogFindings(rootDir: string, env: Record<string, string | undefined>, { deployed, prod = false }: { deployed?: Promise<readonly string[] | null>, prod?: boolean } = {}): Promise<PreflightFinding[]> {
  let catalog: BillingCatalog | null
  try {
    catalog = (await loadCatalog(rootDir))?.catalog ?? null
  }
  catch {
    // A catalog that will not import is `billing sync`'s error to report, not
    // a reason for doctor to crash.
    return []
  }
  const accessToken = env.BILLING_ACCESS_TOKEN
  if (!catalog) return await catalogMissing(env, deployed)
  // The sandbox, unless the env this run reads says it is production's.
  const environment = billingEnvironment(parseBackendEnvironment(env.BACKEND_ENVIRONMENT))
  // Stripe, Dodo or Creem: their ids are billing.generated.ts's, under their name, and Polar's organization is not theirs.
  const adapter = adapterProviderOf(env)
  if (adapter) return adapterBillingFindings(rootDir, catalog, env, adapter, environment, { prod })
  const state = accessToken ? await readBillingOrganizationState({ accessToken, environment }) : null
  const deployedToken = !accessToken && (await deployed)?.includes('BILLING_ACCESS_TOKEN') ? { prod } : null
  return [...prod ? [] : await polarIdFindings(rootDir, environment), ...collectBillingFindings(catalog, state, { tokenPresent: Boolean(accessToken), deployedToken })]
}

/**
 * The deployment's webhook endpoint at the billing provider: still
 * delivering, and subscribed to every event the package handles. Read with
 * the token visible here; nothing without one, or when the deployment has
 * no endpoint yet (`billing-webhook-secret` says so).
 */
async function billingEndpointCheck(env: Record<string, string | undefined>, { prod, siteUrl }: { prod: boolean, siteUrl: string }): Promise<PreflightFinding[]> {
  const target = billingProviderTarget(env, prod)
  if (!target) return []
  const url = `${siteUrl.replace(/\/+$/, '')}/billing/events`
  return billingEndpointFindings(await readProviderEndpoint(providerClient(target.accessToken, target.environment), url), url)
}

/**
 * Whether the provider knows the customers the deployment maps billing
 * entities onto, with the token `doctor` reaches it with: a page of the
 * mapped ids, read off the provider's component, then each asked for. No
 * finding without a token, or when either side cannot be read.
 */
async function customerMappingCheck(rootDir: string, env: Record<string, string | undefined>, { prod }: { prod: boolean }): Promise<PreflightFinding[]> {
  const target = billingProviderTarget(env, prod)
  if (!target) return []
  const ids = await readMappedCustomers(rootDir, { prod })
  if (!ids) return []
  return customerMappingFindings(await checkMappedCustomers(providerClient(target.accessToken, target.environment), ids), { prod })
}

/** Polar's meter totals, for the meter mirror's check: none on Stripe, Dodo or Creem, or without a token to read them with. */
export function meterUsageReader(env: Record<string, string | undefined>, prod: boolean): { readIngested?: ReadIngested } {
  const target = adapterProviderOf(env) ? null : billingProviderTarget(env, prod)
  return target ? { readIngested: (since, until) => readMeterUsage(target, since, until) } : {}
}

/**
 * The deployment as the billing provider sees it: the webhook endpoint at
 * its site, and the customers it maps billing entities onto.
 */
export async function billingProviderFindings(rootDir: string, env: Record<string, string | undefined>, { prod, reachable, siteUrl }: { prod: boolean, reachable: boolean, siteUrl: string | undefined }): Promise<PreflightFinding[]> {
  // Polar's endpoint and customers: Stripe, Dodo and Creem keep neither where these read.
  if (adapterProviderOf(env)) return []
  const [endpoint, mappings] = await Promise.all([
    siteUrl ? billingEndpointCheck(env, { prod, siteUrl }) : [],
    reachable ? customerMappingCheck(rootDir, env, { prod }) : [],
  ])
  return [...endpoint, ...mappings]
}

/** Where production bills, as its posture read it: the provider's production only on `production`, its sandbox for every other kind. */
export function productionBillsIn({ environment }: ProductionPosture): 'sandbox' | 'production' | 'unset' | 'unread' {
  return environment === 'unset' || environment === 'unread' ? environment : billingEnvironment(environment)
}

/**
 * The adapter production sells through, by its own `BILLING_PROVIDER`
 * (Polar when it names none); the local value only when production's could
 * not be read.
 */
export function productionAdapter(posture: ProductionPosture | null, env: Record<string, string | undefined>): ReturnType<typeof adapterProviderOf> {
  const read = posture?.billingProvider
  if (read === 'unset') return null
  return adapterProviderOf({ BILLING_PROVIDER: read && read !== 'unread' ? read : env.BILLING_PROVIDER })
}

/** Production's catalog against the ids billing.generated.ts holds for it. */
export async function productionCatalogCheck(rootDir: string, adapter: ReturnType<typeof adapterProviderOf>, environment: 'sandbox' | 'production' | 'unset' | 'unread', launched: boolean): Promise<PreflightFinding[]> {
  if (!adapter) return [...await polarIdFindings(rootDir, 'production'), ...await productionCatalogFindings(rootDir, environment, launched)]
  const catalog = await loadCatalog(rootDir).then(loaded => loaded?.catalog, () => undefined)
  return catalog ? adapterIdFindings(rootDir, catalog, adapter, 'production', launched && environment === 'production') : []
}

/** Whether production's billing sells yet, once production bills in its provider's production environment; `null` otherwise. Read once per run. */
export function readBillingLaunch(context: DoctorContext): Promise<BillingLaunch | null> {
  return context.once('launch', async () => {
    const read = await context.posture()
    if (!read || !context.wants('billing') || productionBillsIn(read) !== 'production') return null
    return productionBillingLaunch(context.rootDir, (await context.deployed()) ?? [], productionAdapter(read, context.env) ?? 'polar')
  })
}
