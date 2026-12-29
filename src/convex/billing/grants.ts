import { featureKeyOf, type FeatureBenefit } from './catalog.js'
import { MANAGED_BY } from './providers/provider.js'

// What an entity is granted now. The plan it holds is the cache's, which
// the billing pipeline writes; what the plan gives is the catalog's, in
// code, so a deploy that changes a plan's features or limits holds for
// everyone on it at once. No Convex runtime here: the gates on the app's
// side and the job queue in the component read one rule.

/** The prefix of an id the app made rather than the provider: the free plan's product, a catalog benefit. */
export const LOCAL_ID_PREFIX = 'local:'

/** What an entity holds, as the entitlement cache keeps it. */
interface HeldGrants<Cached extends FeatureBenefit> {
  activeProductIds: readonly string[]
  benefits: readonly Cached[]
}

/** Whether a cached benefit came from the catalog: one the app made from it, or one cached from the provider that `billing sync` made there. */
const fromCatalog = ({ benefitId, metadata }: FeatureBenefit): boolean =>
  benefitId.startsWith(LOCAL_ID_PREFIX) || metadata?.managedBy === MANAGED_BY

/**
 * The benefits an entity has now: what the catalog says each plan it holds
 * gives (`sold`, by product id), then the cached ones no plan in the catalog
 * accounts for. Those are a benefit that is not the catalog's, kept always,
 * and one of a plan the catalog no longer has, kept as it was cached.
 */
export function currentGrants<Cached extends FeatureBenefit, Sold extends FeatureBenefit>(
  held: HeldGrants<Cached> | null,
  sold: ReadonlyMap<string, readonly Sold[]>,
): Array<Cached | Sold> {
  if (!held) return []
  const granted = new Map<string, Sold>()
  for (const productId of held.activeProductIds) {
    for (const benefit of sold.get(productId) ?? []) if (!granted.has(benefit.benefitId)) granted.set(benefit.benefitId, benefit)
  }
  const keys = new Set([...granted.values()].map(featureKeyOf))
  // With every plan in the catalog, a catalog benefit none of them gives is one a plan dropped.
  const accounted = held.activeProductIds.length > 0 && held.activeProductIds.every(productId => sold.has(productId))
  const kept = held.benefits.filter(benefit => !fromCatalog(benefit) || !(accounted || keys.has(featureKeyOf(benefit))))
  return [...granted.values(), ...kept]
}
