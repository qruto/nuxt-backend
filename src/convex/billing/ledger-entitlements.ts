import type { BillingContext } from './context.js'
import { currentGrants } from './grants.js'
import { heldPass } from './passes.js'
import { LIVE_STATUSES } from './reads.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { Entitlements } from './types/records.js'
import type { BillingDomain } from './types/surface.js'

// The entitlement cache where the backend keeps the records (Stripe, Dodo,
// Creem): the plan is the entity's live subscriptions in
// `billingSubscriptions`, else a plan pass it holds, else the free plan; the benefits are what the
// catalog in code says those products carry; the meters are the credit
// ledger's, which the billing pipeline and the credit cycle move. Nothing
// here reads the provider. What a gate reads of a plan it takes from the
// catalog again (grants.ts), so the benefits written here serve only once
// the plan is gone from the catalog.

export function createLedgerEntitlements(context: BillingContext) {
  const { cache, freePlan, reads, components, sold } = context
  const ledger = components.backend.ledger

  /**
   * The products the entity's plan is now: its live subscriptions', else the
   * plan of a pass it holds, else the free plan's. A trial keeps its plan until it ends; a paused plan until
   * the period it paid for ends, then none until it resumes, whether the
   * provider pauses until a date or until resumed (`keepsPlan`): the wake at
   * the period's end writes the plan again.
   */
  const activeProducts = async (ctx: RunQueryCtx, userId: string): Promise<string[]> => {
    const now = Date.now()
    const live = (await reads.subscriptions(ctx, userId))
      .filter(subscription => subscription.endedAt == null && LIVE_STATUSES.has(subscription.status)
        && !(subscription.status === 'trialing' && subscription.trialEnd != null && subscription.trialEnd <= now)
        && !(subscription.status === 'paused' && (subscription.currentPeriodEnd == null || subscription.currentPeriodEnd <= now)))
      .map(subscription => subscription.productId)
    if (live.length > 0) return [...new Set(live)]
    const pass = await heldPass(ctx, context, userId)
    // A pass whose plan lost its product reads as the free plan until the product is back.
    if (pass?.productId) return [pass.productId]
    return freePlan ? [freePlan.productId] : []
  }

  /** The benefits the catalog's products carry, each once. */
  const grantedBy = (activeProductIds: string[]) => currentGrants({ activeProductIds, benefits: [] }, sold)

  const getCustomerState: BillingDomain['getCustomerState'] = async (ctx, { userId }): Promise<Entitlements> => {
    const customerId = await reads.customerId(ctx, userId)
    const activeProductIds = await activeProducts(ctx, userId)
    const meters = (await ctx.runQuery(cache.getByUser, { userId }))?.meters ?? []
    return {
      customerId,
      activeProductIds,
      // The catalog's benefits are features and credit grants only.
      benefits: (await benefitsOf(ctx, userId, activeProductIds)).map(benefit => ({ ...benefit, kind: benefit.type === 'meter_credit' ? 'credits' as const : 'feature' as const })),
      meters,
    }
  }

  /**
   * What the plan gives, for the cache. The catalog doesn't know a product
   * of a former provider's, nor one it lost: what the cache has for it stays.
   */
  const benefitsOf = async (ctx: RunQueryCtx, userId: string, activeProductIds: string[]) => {
    if (activeProductIds.every(productId => sold.has(productId))) return grantedBy(activeProductIds)
    const cached = await ctx.runQuery(cache.getByUser, { userId })
    const held = cached?.activeProductIds.some(productId => activeProductIds.includes(productId) && !sold.has(productId))
    return held ? currentGrants({ activeProductIds, benefits: cached!.benefits }, sold) : grantedBy(activeProductIds)
  }

  /** Write the entity's plan and benefits to the cache, its meters kept. */
  const refreshEntitlements = async (ctx: RunWriteCtx, userId: string): Promise<void> => {
    const activeProductIds = await activeProducts(ctx, userId)
    const customerId = await reads.customerId(ctx, userId)
    await ctx.runMutation(ledger.setPlanState, {
      userId,
      ...(customerId ? { customerId } : {}),
      activeProductIds,
      benefits: await benefitsOf(ctx, userId, activeProductIds),
    })
  }

  const forgetEntity: BillingDomain['forgetEntity'] = async (ctx, userId) => {
    // The invoice PDFs the app's file storage keeps of its orders first: the orders that name them go next.
    const storage = (ctx as { storage?: { delete: (id: string) => Promise<void> } }).storage
    if (storage) for (const file of await ctx.runQuery(components.backend.records.invoiceFilesOf, { entityId: userId })) await storage.delete(file).catch(() => {})
    await ctx.runMutation(cache.deleteByUser, { userId })
    await ctx.runMutation(ledger.forgetEntity, { entityId: userId })
  }

  return { getCustomerState, refreshEntitlements, forgetEntity }
}
