import { backendError } from '../core/errors.js'
import { adapterCall } from './adapter.js'
import { type Catalog, coversPlan, isFreePlan, isOwnedPack } from './catalog.js'
import { passProductOf } from './catalog-keys.js'
import type { BillingContext } from './context.js'
import { isHeld } from './reads.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { CatalogIds, OwnedPack } from './types/records.js'

// Packs owned for good: a feature or a plan bought with one payment. The
// backend component keeps who owns what, by the pack's catalog key
// (components/backend/packs.ts), and the catalog says what each gives, so an
// owner has what the pack sells today on whatever provider the app bills.

/** A pack an entity owns, as the component keeps it. */
export interface OwnedRow { id: string, pack: string, at: number, restoredAt?: number, provider?: string, orderId?: string, giftId?: string }

/** A plan held for good, with the pack that holds it. */
export interface OwnedPlan extends OwnedRow {
  /** The plan's catalog key. */
  plan: string
  /** The plan's product, which its features and credits are read by; `null` for one the catalog has no product for. */
  productId: string | null
}

type OwnedContext = Pick<BillingContext, 'components' | 'adapter' | 'catalogIds'>

/** The packs the entity owns now, the first one first. */
export function ownedRows(ctx: RunQueryCtx, { components }: Pick<BillingContext, 'components'>, entityId: string): Promise<OwnedRow[]> {
  return ctx.runQuery(components.backend.packs.owned, { entityId })
}

/** The plans among packs owned, each once, the first one that holds it. */
export function plansOf(rows: OwnedRow[], catalog: Catalog, catalogIds: CatalogIds | undefined): OwnedPlan[] {
  const plans = new Map<string, OwnedPlan>()
  for (const row of rows) {
    const plan = catalog.packs?.[row.pack]?.plan
    if (plan !== undefined && catalog.plans?.[plan] && !plans.has(plan)) plans.set(plan, { ...row, plan, productId: passProductOf(catalogIds, plan) ?? null })
  }
  return [...plans.values()]
}

/** The plans the entity holds for good, each once, the first one first. */
export async function ownedPlans(ctx: RunQueryCtx, { components, adapter, catalogIds }: OwnedContext, entityId: string): Promise<OwnedPlan[]> {
  // No pack of the catalog holds a plan: nothing to read.
  if (!Object.values(adapter.catalog.packs ?? {}).some(pack => pack.plan !== undefined)) return []
  return plansOf(await ownedRows(ctx, { components }, entityId), adapter.catalog, catalogIds)
}

/** The packs owned, each once, as `getBilling` answers them. */
export function ownedPacks(rows: OwnedRow[], catalog: Catalog): OwnedPack[] {
  const packs = new Map<string, OwnedPack>()
  for (const { pack, at } of rows) {
    const sold = catalog.packs?.[pack]
    if (!packs.has(pack)) packs.set(pack, { pack, name: sold?.name ?? pack, since: at, ...(sold?.plan === undefined ? {} : { plan: sold.plan }) })
  }
  return [...packs.values()]
}

/**
 * Whether buying a pack again would give nothing: it is owned, or the packs
 * owned give all it sells for good. One that sells credits alone is never
 * owned, and one with credits beside what is owned still sells those.
 */
export function ownsPack(catalog: Catalog, rows: OwnedRow[], pack: string): boolean {
  const sold = catalog.packs?.[pack]
  if (!sold || !isOwnedPack(sold)) return false
  if (rows.some(row => row.pack === pack)) return true
  if (sold.credits) return false
  const held = rows.flatMap(row => catalog.packs?.[row.pack] ?? [])
  const plans = held.flatMap(({ plan }) => plan ?? [])
  const features = new Set([...held.flatMap(each => each.features ?? []), ...plans.flatMap(plan => catalog.plans?.[plan]?.features ?? [])])
  return (sold.features ?? []).every(feature => features.has(feature)) && (sold.plan === undefined || plans.some(plan => coversPlan(catalog, plan, sold.plan!)))
}

/** The plans and packs a checkout refuses the owner of these packs, by catalog key: each would give them nothing more. */
export function coveredBy(rows: OwnedRow[], catalog: Catalog): { plans: string[], packs: string[] } {
  if (rows.length === 0) return { plans: [], packs: [] }
  const held = rows.flatMap(row => catalog.packs?.[row.pack]?.plan ?? [])
  return {
    plans: Object.entries(catalog.plans ?? {}).filter(([key, plan]) => !isFreePlan(plan) && held.some(each => coversPlan(catalog, each, key))).map(([key]) => key),
    packs: Object.keys(catalog.packs ?? {}).filter(pack => ownsPack(catalog, rows, pack)),
  }
}

/** Why a purchase is refused, in the buyer's words. */
const ALREADY_OWNED = 'You already own this. You paid for it once, and it doesn\'t end.'

/** The refusal of a purchase that would give its buyer nothing they do not own for good. */
const alreadyOwned = (operation: string) =>
  backendError('forbidden', { reason: 'already_owned', message: ALREADY_OWNED }, `[nuxt-backend] ${operation}: this billing account owns that for good already, so paying for it again would give it nothing. Offer what it does not own (\`owned\` of getBilling lists it).`)

/** Whether the entity holds for good a plan that gives all `plan` does. */
export async function holdsForGood(ctx: RunQueryCtx, context: OwnedContext, entityId: string, plan: string): Promise<boolean> {
  return (await ownedPlans(ctx, context, entityId)).some(held => coversPlan(context.adapter.catalog, held.plan, plan))
}

/** Refuse a plan the entity holds for good, or holds a better one than. */
export async function requireUnheldPlan(ctx: RunQueryCtx, context: OwnedContext, entityId: string, plan: string, operation: string): Promise<void> {
  if (await holdsForGood(ctx, context, entityId, plan)) throw alreadyOwned(operation)
}

/** Refuse a pack that would give the entity nothing it does not own. */
export async function requireUnownedPack(ctx: RunQueryCtx, context: OwnedContext, entityId: string, pack: string, operation: string): Promise<void> {
  const { catalog } = context.adapter
  const sold = catalog.packs?.[pack]
  if (sold && isOwnedPack(sold) && ownsPack(catalog, await ownedRows(ctx, context, entityId), pack)) throw alreadyOwned(operation)
}

/** What follows a pack bought for good, for one billing instance. */
export function createOwnedPacks(
  context: BillingContext,
  { start }: { start: (ctx: RunWriteCtx, entityId: string) => Promise<unknown> },
  { planOwned }: { planOwned: (ctx: RunWriteCtx, entityId: string, covers: (plan: string) => boolean) => Promise<void> },
) {
  const { adapter, reads } = context
  const { catalog } = adapter

  /**
   * Set every subscription whose plan the entity now holds for good to end
   * with the period it paid for, so nobody goes on paying for what they own.
   * One set to end already, one of a plan that gives more, and the free
   * plan's are left.
   */
  const endCovered = async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    const held = await ownedPlans(ctx, context, entityId)
    if (held.length === 0) return
    for (const subscription of await reads.ownSubscriptions(ctx, entityId)) {
      if (!isHeld(subscription) || subscription.cancelAtPeriodEnd) continue
      const plan = adapter.planAt(adapter.name, subscription.productId)
      if (plan === null || plan === context.catalogIds?.free || !held.some(each => coversPlan(catalog, each.plan, plan))) continue
      await adapterCall('cancellation', () => adapter.client().cancelSubscription(subscription.id))
    }
  }

  /**
   * What an entity owns changed: a pass of a plan it now holds is over, a
   * subscription to one ends with its paid period, and its plan and credits
   * are written again, the month of a plan held for good among them.
   */
  const settle = async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    const held = await ownedPlans(ctx, context, entityId)
    if (held.length > 0) await planOwned(ctx, entityId, plan => held.some(each => coversPlan(catalog, each.plan, plan)))
    await start(ctx, entityId)
    await endCovered(ctx, entityId)
  }

  return { endCovered, settle }
}

/** The packs owned for good of one billing instance. */
export type BillingOwnedPacks = ReturnType<typeof createOwnedPacks>
