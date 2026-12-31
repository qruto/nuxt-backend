import type { BillingContext } from './context.js'
import { currentGrants, ownedProductId } from './grants.js'
import { type OwnedRow, ownedRows, plansOf } from './owned.js'
import { heldPass } from './passes.js'
import { isHeld } from './reads.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { Entitlements } from './types/records.js'
import type { BillingDomain } from './types/surface.js'

// The entitlement cache where the backend keeps the records (Stripe, Dodo,
// Creem): the plan is the entity's live subscriptions in
// `billingSubscriptions`, else a plan pass it holds, else a plan it holds
// for good, else the free plan; the benefits are what the catalog in code
// says those products and the packs it owns carry; the meters are the credit
// ledger's, which the billing pipeline and the credit cycle move. Nothing
// here reads the provider. What a gate reads of a plan it takes from the
// catalog again (grants.ts), so the benefits written here serve only once
// the plan is gone from the catalog.

export function createLedgerEntitlements(context: BillingContext) {
  const { cache, freePlan, reads, components, sold } = context
  const ledger = components.backend.ledger

  /**
   * The products the entity's plan is now: its live subscriptions', else the
   * plan of a pass it holds, else the plans it holds for good, else the free plan's. A trial keeps its plan until the provider says that it ended; a paused plan until
   * the period it paid for ends, then none until it resumes, whether the
   * provider pauses until a date or until resumed (`keepsPlan`): the wake at
   * the period's end writes the plan again.
   */
  const activeProducts = async (ctx: RunQueryCtx, userId: string, owned: OwnedRow[]): Promise<string[]> => {
    const now = Date.now()
    const live = (await reads.subscriptions(ctx, userId))
      .filter(subscription => isHeld(subscription)
        && !(subscription.status === 'paused' && (subscription.currentPeriodEnd == null || subscription.currentPeriodEnd <= now)))
      .map(subscription => subscription.productId)
    if (live.length > 0) return [...new Set(live)]
    const pass = await heldPass(ctx, context, userId)
    // A pass whose plan lost its product reads as the free plan until the product is back.
    if (pass?.productId) return [pass.productId]
    const forGood = plansOf(owned, context.adapter.catalog, context.catalogIds).flatMap(({ productId }) => productId ?? [])
    if (forGood.length > 0) return forGood
    return freePlan ? [freePlan.productId] : []
  }

  /** What the entity holds now: the products its plan is, and the keys of the packs it owns. */
  const heldBy = async (ctx: RunQueryCtx, userId: string): Promise<{ activeProductIds: string[], owned: string[] }> => {
    const rows = await ownedRows(ctx, context, userId)
    return { activeProductIds: await activeProducts(ctx, userId, rows), owned: [...new Set(rows.map(({ pack }) => pack))] }
  }

  const getCustomerState: BillingDomain['getCustomerState'] = async (ctx, { userId }): Promise<Entitlements> => {
    const customerId = await reads.customerId(ctx, userId)
    const held = await heldBy(ctx, userId)
    const meters = (await ctx.runQuery(cache.getByUser, { userId }))?.meters ?? []
    return {
      customerId,
      ...held,
      // The catalog's benefits are features and credit grants only.
      benefits: (await benefitsOf(ctx, userId, held)).map(benefit => ({ ...benefit, kind: benefit.type === 'meter_credit' ? 'credits' as const : 'feature' as const })),
      meters,
    }
  }

  /**
   * What the plan and the packs owned give, for the cache. The catalog
   * doesn't know a product of a former provider's, nor a plan or a pack it
   * lost: what the cache has for it stays.
   */
  const benefitsOf = async (ctx: RunQueryCtx, userId: string, held: { activeProductIds: string[], owned: string[] }) => {
    const lost = (of: typeof held) => [...of.activeProductIds, ...of.owned.map(ownedProductId)].filter(productId => !sold.has(productId))
    const now = lost(held)
    const cached = now.length > 0 ? await ctx.runQuery(cache.getByUser, { userId }) : null
    const kept = cached !== null && lost(cached).some(productId => now.includes(productId))
    return currentGrants({ ...held, benefits: kept ? cached.benefits : [] }, sold)
  }

  /** Write the entity's plan and benefits to the cache, its meters kept. */
  const refreshEntitlements = async (ctx: RunWriteCtx, userId: string): Promise<void> => {
    const held = await heldBy(ctx, userId)
    const customerId = await reads.customerId(ctx, userId)
    await ctx.runMutation(ledger.setPlanState, {
      userId,
      ...(customerId ? { customerId } : {}),
      activeProductIds: held.activeProductIds,
      benefits: await benefitsOf(ctx, userId, held),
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
