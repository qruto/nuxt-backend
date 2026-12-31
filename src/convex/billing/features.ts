import { grantsFeature } from './catalog.js'
import { backendError } from '../core/errors.js'
import { currentGrants } from './grants.js'
import type { BillingContext } from './context.js'
import type { BillingPricing } from './pricing.js'
import type { BillingDomain } from './types/surface.js'
import type { RunQueryCtx } from './types/base.js'
import type { EntitlementBenefit } from './types/records.js'

/**
 * What an entity is granted now ({@link currentGrants}): the plan is the
 * entitlement cache's, what it gives the catalog's. Empty for an entity with
 * no plan.
 */
export async function grantsOf(ctx: RunQueryCtx, { cache, sold }: Pick<BillingContext, 'cache' | 'sold'>, entityId: string): Promise<EntitlementBenefit[]> {
  return currentGrants(await ctx.runQuery(cache.getByUser, { userId: entityId }), sold)
}

/**
 * A feature name as a gate takes it: a string, else a mistake in the app's
 * code. An empty one is no feature at all, which a function may have been
 * handed by a caller: `hasFeature` answers no for it, `requireFeature`
 * refuses it as `invalid_input`.
 */
function checkedFeature(feature: unknown, what: string): string {
  if (typeof feature === 'string') return feature
  throw new TypeError(`[nuxt-backend] ${what}: the feature is its catalog key (or a benefit id), a string, not ${JSON.stringify(feature) ?? String(feature)}.`)
}

/**
 * Feature gates on the server: whether the billing entity's plan grants a
 * feature (the plan from the entitlement cache the billing webhooks keep
 * fresh, its features from the catalog, never a live provider read), and the
 * refusal when it does not. The
 * match is the one `useFeatures().has()` makes in the browser
 * (`grantsFeature`), so the two gates agree on every benefit.
 */
export function createFeatures(
  { cache, sold, billTo, allowedEntity, requireEntity, products, catalogIds, adapter }: BillingContext,
  { readPricing }: Pick<BillingPricing, 'readPricing'>,
) {
  /** Each plan product's catalog key: a plan's monthly and yearly products are both the plan. Packs are no plan. */
  const planKeyOf = new Map<string, string>()
  const packs = new Set(catalogIds?.packs ?? [])
  for (const [key, productId] of Object.entries(products ?? {})) {
    if (!packs.has(key)) planKeyOf.set(productId, key.replace(/:(?:month|year)$/, ''))
  }
  for (const [plan, prices] of Object.entries(catalogIds?.plans ?? {})) {
    for (const productId of Object.values(prices)) if (productId) planKeyOf.set(productId, plan)
  }

  const activePlans: BillingDomain['activePlans'] = async (ctx, options = {}) => {
    const entityId = options.userId ?? (await allowedEntity(ctx, { access: 'member' }))?.id
    if (!entityId) return []
    const row = await ctx.runQuery(cache.getByUser, { userId: entityId })
    // A plan held for good counts beside a subscription to another one.
    const forGood = (row?.owned ?? []).flatMap(pack => adapter.catalog.packs?.[pack]?.plan ?? [])
    const active = [...new Set([...(row?.activeProductIds ?? []).flatMap(productId => planKeyOf.get(productId) ?? []), ...forGood])]
    // The free plan is what is held with nothing paid for.
    return forGood.length > 0 ? active.filter(plan => plan !== catalogIds?.free) : active
  }

  /** Whether the entity's plan, or a pack it owns, grants `feature` now. */
  const granted = async (ctx: RunQueryCtx, entityId: string, feature: string): Promise<boolean> =>
    (await grantsOf(ctx, { cache, sold }, entityId)).some(grant => grantsFeature(grant, feature))

  /** The plans on sale that include `feature`, and the packs that sell it for good, by catalog key, in pricing order. */
  const offersOf = async (ctx: RunQueryCtx, feature: string): Promise<{ plans: string[], packs: string[] }> => {
    const { plans, packs } = await readPricing(ctx)
    return {
      plans: plans.filter(plan => !plan.retired && plan.featureKeys.includes(feature)).map(plan => plan.key),
      packs: packs.filter(pack => pack.featureKeys.includes(feature)).map(pack => pack.key),
    }
  }

  const hasFeature: BillingDomain['hasFeature'] = async (ctx, feature, options = {}) => {
    const key = checkedFeature(feature, 'hasFeature')
    if (key === '') return false
    const entityId = options.userId ?? (await allowedEntity(ctx, { access: 'member' }))?.id
    return entityId ? granted(ctx, entityId, key) : false
  }

  const requireFeature: BillingDomain['requireFeature'] = async (ctx, feature, options = {}) => {
    const key = checkedFeature(feature, 'requireFeature')
    if (key === '') throw backendError('invalid_input', { field: 'feature' }, '[nuxt-backend] requireFeature: name the feature, by its catalog key.')
    const entityId = options.userId ?? (await requireEntity(ctx, { access: 'member' })).id
    if (await granted(ctx, entityId, key)) return
    const { plans, packs } = await offersOf(ctx, key)
    const sellers = [...plans, ...packs]
    const holder = billTo === 'workspace' ? 'workspace' : 'account'
    throw backendError(
      'feature_required',
      { feature: key, plans, packs },
      `[nuxt-backend] This ${holder}'s plan does not include "${key}"${sellers.length > 0 ? `; ${sellers.join(', ')} ${sellers.length === 1 ? 'does' : 'do'}` : ', and nothing on sale does'}.`,
    )
  }

  return { hasFeature, requireFeature, activePlans }
}
