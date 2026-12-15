import type { InvariantId } from '../../src/guidance/invariants'

// What test/security/functions.test.ts lets break a guarantee, for now: the
// billing domain and its referrals, which still build their functions with
// Convex's own builders and their own admin gate. Each entry has its reason
// and the pull request of the 0.7.0 plan that removes it, and the
// guarantees it names stay `pending` on that pull request in the registry
// (src/guidance/invariants.ts) until it does.
//
// The list only shrinks: the suite fails on an entry nothing needs any more,
// on a domain whose count of exempted functions went down without the count
// here, and on a list longer than its ceiling. Never raise a count or the
// ceiling to let a new function in: put it on the builder.

/** Every function of a domain off the package's builder, by how many break each guarantee. */
export interface DomainExemption {
  /** The domain, as the manifest (src/convex/api.manifest.json) names it. */
  domain: string
  /** How many of its public functions break each guarantee today: the suite holds the count to what it finds. */
  functions: Partial<Record<InvariantId, number>>
  reason: string
  /** The pull request that puts the domain on the builder. */
  removedBy: string
}

/** One function that decides who is an administrator by a gate of its own (S5). */
export interface AdminGateExemption {
  /** `backend:<name>`, as the scaffold deploys it. */
  fn: string
  reason: string
  removedBy: string
}

/** The billing lane rewrites src/convex/billing in A3; the domain moves onto the builder after it, carried as B2c. */
const OFF_THE_BUILDER = 'Built with Convex\'s own builders in src/convex/billing: no policy rides on its functions, most have no return validator, and its writes spend the billing throttle per entity, not the `write` limit of the builder.'

export const DOMAIN_EXEMPTIONS: readonly DomainExemption[] = [
  { domain: 'billing', functions: { S2: 23, S3: 30, S12: 20 }, reason: OFF_THE_BUILDER, removedBy: 'B2c' },
  { domain: 'referrals', functions: { S2: 6, S3: 7, S12: 3 }, reason: `${OFF_THE_BUILDER} Referrals are billing's.`, removedBy: 'B2c' },
]

/** Billing's admin check (src/convex/billing/context.ts, `requireAdmin`): the `admin` role read fresh, or the app's own `billing.requireAdmin`, not the one list of administrators the builder reads. */
const BILLING_GATE = 'Billing\'s own admin check (`requireAdmin` in src/convex/billing/context.ts): it hard-codes the `admin` role, or runs `billing.requireAdmin`, instead of the one administrators list under `admin`.'

export const ADMIN_GATE_EXEMPTIONS: readonly AdminGateExemption[] = [
  { fn: 'backend:getAdminBilling', reason: BILLING_GATE, removedBy: 'B2c' },
  { fn: 'backend:getAdminRevenue', reason: BILLING_GATE, removedBy: 'B2c' },
  { fn: 'backend:refundOrder', reason: BILLING_GATE, removedBy: 'B2c' },
  { fn: 'backend:getReferralConsole', reason: `${BILLING_GATE} Through the referral rewards' context.`, removedBy: 'B2c' },
  { fn: 'backend:resolveReferral', reason: `${BILLING_GATE} Through the referral rewards' context.`, removedBy: 'B2c' },
]

/** The longest the two lists may be together. Lower it as entries go; never raise it. */
export const EXEMPTION_CEILING = 7
