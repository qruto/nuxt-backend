import { createLedgerEntitlements } from './ledger-entitlements.js'
import type { BillingContext } from './context.js'
import type { BenefitKind } from './types/records.js'

/** The provider's benefit types, by what each gives (see {@link BenefitKind}). */
const BENEFIT_KINDS: Readonly<Record<string, BenefitKind>> = {
  license_keys: 'license_key',
  downloadables: 'download',
  discord: 'community',
  github_repository: 'repository',
  slack_shared_channel: 'shared_channel',
  custom: 'custom',
  meter_credit: 'credits',
  feature_flag: 'feature',
}

/** What a benefit of the provider's `type` gives, in neutral words: `other` for a type newer than the package. */
export function benefitKindOf(type: string): BenefitKind {
  return Object.hasOwn(BENEFIT_KINDS, type) ? BENEFIT_KINDS[type]! : 'other'
}

/** The entitlement state: the records the billing pipeline keeps, read and forgotten on erasure. */
export function createEntitlements(context: BillingContext) {
  return createLedgerEntitlements(context, context.adapter)
}

export type BillingEntitlements = ReturnType<typeof createEntitlements>
