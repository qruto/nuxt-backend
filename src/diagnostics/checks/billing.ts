import { collectBillingFindings, loadCatalog, readBillingOrganizationState, readMeterUsage } from '../../cli/billing'
import type { DoctorContext } from '../context'
import { billingEnvironment, parseBackendEnvironment } from '../../convex/core/environment'
import { finding, type PreflightFinding } from '../findings'
import { shellEnv } from '../../shell-env'
import type { ReadIngested } from '../../api-doctor'
import type { Catalog } from '../../convex/billing/catalog'
import { productionCatalogFindings } from '../../cli/billing/doctor'
import { effectsCounted, readFailedEffects } from '../../cli/billing/effects'
import { readUnreadableDeliveries, UNREADABLE_READ } from '../../cli/billing/unreadable'
import { adapterBillingFindings, adapterIdFindings, adapterProviderOf, adapterTokenFindings, polarIdFindings } from '../../cli/billing/adapter-doctor'
import { productionBillingLaunch } from '../../cli/billing/launch'
import type { BillingLaunch } from '../../convex/billing/launch'
import { loadGenerated } from '../../cli/billing/generated'
import { polarProvider } from '../../cli/billing/provider'
import { billingEndpointFindings, readProviderEndpoint } from '../../cli/billing/settings'
import { billingProviderTarget, type DeployedProvider, isPolarTarget, type KeyOwner, keyOwner, type PolarTarget, type ProviderTarget } from '../../cli/billing/target'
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
 * do not run, and `billing-organization` says so. It says so too when the
 * provider the token is for can't be told: no provider is sent it then.
 *
 * @internal
 */
export async function billingCatalogFindings(rootDir: string, env: Record<string, string | undefined>, { deployed, deployedProvider = async () => 'unset', prod = false }: { deployed?: Promise<readonly string[] | null>, deployedProvider?: () => Promise<DeployedProvider>, prod?: boolean } = {}): Promise<PreflightFinding[]> {
  let catalog: Catalog | null
  try {
    catalog = (await loadCatalog(rootDir))?.catalog ?? null
  }
  catch {
    // A catalog that will not import is `billing sync`'s error to report, not
    // a reason for doctor to crash.
    return []
  }
  if (!catalog) return await catalogMissing(env, deployed)
  // The sandbox, unless the env this run reads says it is production's.
  const environment = billingEnvironment(parseBackendEnvironment(env.BACKEND_ENVIRONMENT))
  // Under --prod a key in .env.local is dev's: production's checks never use it.
  const target = await billingProviderTarget(env, prod, deployedProvider)
  // Without a key there is nothing to send, so a deployment that can't be read leaves the catalog's own checks.
  const owner = target ?? (prod ? await productionOwner(env, deployedProvider) : await keyOwner({ env, production: false, deployed: async () => await deployed ? deployedProvider() : 'unset' }))
  if ('unsettled' in owner) return [...collectBillingFindings(catalog, null, { tokenPresent: false }), finding('billing-organization', 'warn', 'The checks that read the billing provider were skipped: the provider BILLING_ACCESS_TOKEN is for is not settled.', owner.unsettled)]
  const { provider } = owner
  // Stripe, Dodo or Creem: their ids are billing.generated.ts's, under their name, and Polar's organization is not theirs.
  if (provider !== 'polar') return adapterBillingFindings(rootDir, catalog, env, provider, environment, { prod })
  const state = isPolarTarget(target) ? await readBillingOrganizationState(target, undefined, await loadGenerated(rootDir).then(map => map[target.environment]?.polar, () => undefined)) : null
  const deployedToken = !target && (await deployed)?.includes('BILLING_ACCESS_TOKEN') ? { prod } : null
  return [...prod ? [] : await polarIdFindings(rootDir, environment), ...collectBillingFindings(catalog, state, { tokenPresent: target !== null, deployedToken })]
}

/** The provider production sells through where no key is at hand: its own, as {@link productionAdapter} reads it, the local env's only when production's could not be read. */
async function productionOwner(env: Record<string, string | undefined>, deployedProvider: () => Promise<DeployedProvider>): Promise<KeyOwner> {
  const read = await deployedProvider()
  return keyOwner({ env: { BILLING_PROVIDER: read === 'unread' ? env.BILLING_PROVIDER : read === 'unset' ? undefined : read }, production: false, deployed: async () => 'unset' })
}

/**
 * The deployment's webhook endpoint at the billing provider: still
 * delivering, and subscribed to every event the package handles. Nothing
 * when the deployment has no endpoint yet (`billing-webhook-secret` says so).
 */
async function billingEndpointCheck(target: PolarTarget, siteUrl: string): Promise<PreflightFinding[]> {
  const url = `${siteUrl.replace(/\/+$/, '')}/billing/events`
  return billingEndpointFindings(await readProviderEndpoint(polarProvider(target), url), url)
}

/**
 * Whether the provider knows the customers the deployment maps billing
 * entities onto, with the token `doctor` reaches it with: some of the
 * linked ids, read off the backend component, then each asked for. No
 * finding when either side cannot be read.
 */
async function customerMappingCheck(rootDir: string, target: ProviderTarget, { prod }: { prod: boolean }): Promise<PreflightFinding[]> {
  const ids = await readMappedCustomers(rootDir, target.provider, { prod })
  if (!ids) return []
  return customerMappingFindings(await checkMappedCustomers(target, ids), { prod })
}

/** The provider, reached with the token visible here; `null` without one, or with the key of a provider that can't be told. */
async function targetOf({ env, prod, deployedProvider }: Pick<DoctorContext, 'env' | 'prod' | 'deployedProvider'>): Promise<ProviderTarget | null> {
  const target = await billingProviderTarget(env, prod, deployedProvider)
  return target && 'provider' in target ? target : null
}

/** Polar's meter totals, for the meter mirror's check: none without a Polar token to read them with. */
export async function meterUsageReader(context: Pick<DoctorContext, 'env' | 'prod' | 'deployedProvider'>): Promise<{ readIngested?: ReadIngested }> {
  const target = await targetOf(context)
  return isPolarTarget(target) ? { readIngested: (since, until) => readMeterUsage(target, since, until) } : {}
}

/**
 * The deployment as the billing provider sees it: the webhook endpoint at
 * its site, on Polar, and the customers it maps billing entities onto.
 */
export async function billingProviderFindings(context: DoctorContext): Promise<PreflightFinding[]> {
  const target = await targetOf(context)
  if (!target) return []
  const siteUrl = isPolarTarget(target) ? await context.probeSiteUrl() : undefined
  const [endpoint, mappings] = await Promise.all([
    isPolarTarget(target) && siteUrl ? billingEndpointCheck(target, siteUrl) : [],
    await context.deployed() !== null ? customerMappingCheck(context.rootDir, target, context) : [],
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
  if (!catalog) return []
  // The shell speaks for production: its key is checked for the environment production bills in, once that is read.
  const key = environment === 'sandbox' || environment === 'production' ? adapterTokenFindings(adapter, shellEnv().BILLING_ACCESS_TOKEN, environment, { prod: true }) : []
  return [...key, ...await adapterIdFindings(rootDir, catalog, adapter, 'production', launched && environment === 'production')]
}

/** Whether production's billing sells yet, once production bills in its provider's production environment; `null` otherwise. Read once per run. */
export function readBillingLaunch(context: DoctorContext): Promise<BillingLaunch | null> {
  return context.once('launch', async () => {
    const read = await context.posture()
    if (!read || !context.wants('billing') || productionBillsIn(read) !== 'production') return null
    return productionBillingLaunch(context.rootDir, (await context.deployed()) ?? [], productionAdapter(read, context.env) ?? 'polar')
  })
}

/**
 * `billing-effects`: what billing deliveries owed the rest of the app that
 * ran out of tries, on every provider. The outbox keeps each as `failed`
 * until `doctor --fix` runs it again. Nothing when the deployment cannot be
 * read.
 */
export async function failedEffectFindings(rootDir: string, { prod }: { prod: boolean }): Promise<PreflightFinding[]> {
  const failed = await readFailedEffects(rootDir, prod)
  if (!failed) return []
  if (failed.count === 0) return [finding('billing-effects', 'pass', 'Everything billing deliveries owed the rest of the app was done, or is still being tried.')]
  const flag = prod ? ' --prod' : ''
  return [finding(
    'billing-effects',
    'warn',
    `${effectsCounted(failed.count)} ran out of tries${failed.kinds ? `: ${failed.kinds}` : ''}. The billing records and credits are kept, but an email, a gift, an activity entry or your \`billing:event\` hook is owed still.`,
    `Fix the cause first: the \`billing.effect_failed\` warnings in the deployment's logs (npx convex logs${flag}) name it. Then run npx nuxt-backend doctor --fix${flag}, which runs them again: each goes on at the step that failed, and what it owes goes out then.`,
  )]
}

/** How many of the objects the finding names; the count covers the rest. */
const OBJECTS_NAMED = 10

/**
 * `billing-unreadable`: the billing deliveries of the last 30 days whose
 * event could not be read, on every provider. Each was answered 2xx, so the
 * provider does not send it again. Nothing when the deployment cannot be read.
 */
export async function unreadableDeliveryFindings(rootDir: string, { prod }: { prod: boolean }): Promise<PreflightFinding[]> {
  const unread = await readUnreadableDeliveries(rootDir, prod)
  if (!unread) return []
  const { count, latestAt, objects } = unread
  if (count === 0) return [finding('billing-unreadable', 'pass', 'Every billing delivery of the last 30 days could be read.')]
  const flags = prod ? ' --prod --yes' : ''
  const named = objects.length > OBJECTS_NAMED ? `${objects.slice(0, OBJECTS_NAMED).join(', ')} and ${objects.length - OBJECTS_NAMED} more` : objects.join(', ')
  return [finding(
    'billing-unreadable',
    'warn',
    `${count >= UNREADABLE_READ ? `${UNREADABLE_READ} or more` : count} billing ${count === 1 ? 'delivery' : 'deliveries'} of the last 30 days could not be read, the last on ${new Date(latestAt).toISOString().slice(0, 10)}${named ? `: ${named}` : ''}. The provider does not send them again, so what they changed may be missing here.`,
    `Send each one again from the webhook log in the provider's dashboard: the first try did not count, so it is handled in full. A subscription can be read again instead, with npx nuxt-backend billing resync${flags}; an order or a refund cannot.`,
  )]
}
