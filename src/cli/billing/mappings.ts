import { runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'
import { askLinkedCustomers, LINKED_SAMPLE, type LinkedCustomers, ofAnotherAccount } from '../../convex/billing/linked-customers'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import { finding, type PreflightFinding } from '../../diagnostics/findings'
import { billingClient } from './provider'
import type { ProviderTarget } from './target'

// Whether the deployment's billing data is the account's that
// BILLING_ACCESS_TOKEN names (../../convex/billing/linked-customers):
// doctor samples the linked customers and asks the provider for each;
// `billing reset` clears them on a dev deployment, and `billing resync`
// stops at a key that knows none of them.

/** Some of the customer ids the backend links billing entities to at `provider`; `null` when the deployment can't be read. */
export async function readMappedCustomers(rootDir: string, provider: BillingProviderName, { prod }: { prod: boolean }): Promise<string[] | null> {
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'records:linkedCustomers', JSON.stringify({ provider, limit: LINKED_SAMPLE })])
    const ids = JSON.parse(stdout) as unknown
    return Array.isArray(ids) && ids.every(id => typeof id === 'string') ? ids : null
  }
  catch {
    return null
  }
}

/**
 * Ask the provider for each mapped customer. `null` when any answer is
 * neither the customer nor a "not found" (a refused token, no network), or
 * the key is of the provider's other mode: the checks of the token report
 * those.
 */
export async function checkMappedCustomers(target: ProviderTarget, ids: readonly string[]): Promise<LinkedCustomers | null> {
  try {
    return await askLinkedCustomers(billingClient(target), ids)
  }
  catch {
    return null
  }
}

/** The `billing-customer-mapping` finding for what the provider said; none when it could not tell. */
export function customerMappingFindings(read: LinkedCustomers | null, { prod }: { prod: boolean }): PreflightFinding[] {
  if (!read) return []
  const sampled = read.sampled === 1 ? 'customer' : `${read.sampled} customers`
  if (read.sampled === 0) return [finding('billing-customer-mapping', 'pass', 'No billing entity is mapped onto a provider customer yet.')]
  if (read.unknown === 0) return [finding('billing-customer-mapping', 'pass', `The provider knows the ${sampled} the deployment maps billing entities onto (a sample).`)]
  const message = ofAnotherAccount(read)
    ? `The provider knows none of the ${sampled} the deployment maps billing entities onto: the deployment's billing data belongs to another account than the one BILLING_ACCESS_TOKEN names (a new sandbox, say).`
    : `The provider does not know ${read.unknown} of the ${read.sampled} customers the deployment maps billing entities onto (a sample): billing data from another account than the one BILLING_ACCESS_TOKEN names, or customers deleted at the provider.`
  return [finding(
    'billing-customer-mapping',
    'warn',
    `${message} The provider refuses the portal and plan changes for ${read.unknown === 1 ? 'that entity' : 'those entities'}.`,
    prod
      ? 'Point production\'s BILLING_ACCESS_TOKEN back at the account its billing data came from (`npx convex env set --prod BILLING_ACCESS_TOKEN` asks for it). `billing reset` clears a dev deployment only.'
      : 'Run `npx nuxt-backend billing reset`: it syncs the catalog to the account, clears the deployment\'s billing data and puts every billing entity back on the free plan. Or point BILLING_ACCESS_TOKEN back at the account the data came from.',
  )]
}
