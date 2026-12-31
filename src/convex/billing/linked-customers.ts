import type { BillingProvider } from './providers/provider.js'

// Whether a deployment's billing data is of the account `BILLING_ACCESS_TOKEN`
// names. The backend links each billing entity to its customer at the
// provider once (`billingCustomers`), so after the key moves to another
// account (a new sandbox, say) every linked customer is one the provider
// does not know, and it refuses the calls that name one. `doctor` samples
// them and warns; `billing resync` samples them first, and stops.

/** How many linked customers a check asks the provider about. */
export const LINKED_SAMPLE = 10

/** What the provider said of the linked customers it was asked about: how many, and how many of those it does not know. */
export interface LinkedCustomers {
  sampled: number
  unknown: number
}

/** Ask the provider for each linked customer. A provider that does not answer, or refuses the key, is thrown: it says nothing of the customers. */
export async function askLinkedCustomers({ customers }: Pick<BillingProvider, 'customers'>, ids: readonly string[]): Promise<LinkedCustomers> {
  const known = await Promise.all(ids.map(id => customers.known(id)))
  return { sampled: ids.length, unknown: known.filter(found => !found).length }
}

/** Whether the provider knows none of the customers it was asked about: the records are another account's. */
export const ofAnotherAccount = ({ sampled, unknown }: LinkedCustomers): boolean => sampled > 0 && unknown === sampled
