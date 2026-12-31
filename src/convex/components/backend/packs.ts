import { type ObjectType, v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import { retierOwner } from './jobs.js'
import { entitlementRow, lapseOwnedMonths, reversedOf } from './ledger.js'
import { vBillingProvider } from './schema.js'

// The packs an entity owns: what one payment bought for good, a feature or a
// plan (`billingOwnedPacks`), by the pack's catalog key. A row is written in
// the transaction that records its order, ends in the one that records a
// refund in full or a dispute, and stands again when either fails. The
// entitlement cache lists the keys (`owned`), so a gate reads one row.

/** The rows an entity owns packs by now, the first one first. */
export async function ownedRows(ctx: { db: QueryCtx['db'] }, entityId: string): Promise<Array<Doc<'billingOwnedPacks'>>> {
  return ctx.db.query('billingOwnedPacks').withIndex('entityId_endedAt', q => q.eq('entityId', entityId).eq('endedAt', undefined)).collect()
}

/** The packs of an order that are owned, or were. */
function rowsOfOrder(ctx: { db: QueryCtx['db'] }, { provider, orderId }: Pick<Doc<'billingOrders'>, 'provider' | 'orderId'>): Promise<Array<Doc<'billingOwnedPacks'>>> {
  return ctx.db.query('billingOwnedPacks').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
}

/** Write what the entity owns now to the row its gates read. */
async function cacheOwned(ctx: MutationCtx, entityId: string): Promise<void> {
  const row = await entitlementRow(ctx, entityId)
  const owned = [...new Set((await ownedRows(ctx, entityId)).map(({ pack }) => pack))]
  if (owned.join() === (row.owned ?? []).join()) return
  await ctx.db.patch('billingEntitlements', row._id, { owned, updatedAt: Date.now() })
  // A feature bought moves the owner's waiting jobs up a tier, as a plan does.
  await retierOwner(ctx, entityId)
}

const vOwnPack = {
  entityId: v.string(),
  pack: v.string(),
  /** Since when: its payment or its claim. */
  at: v.number(),
  /** The order that paid for it. */
  provider: v.optional(vBillingProvider),
  orderId: v.optional(v.string()),
  /** The gift it was claimed from. */
  giftId: v.optional(v.string()),
}

/**
 * Give an entity a pack for good, once per order or gift. One whose order
 * was refunded in full or disputed before it landed is recorded as over.
 * Answers the entity it is for: another one's, where a claim racing this one
 * came first.
 */
export async function ownPackIn(ctx: MutationCtx, { entityId, pack, at, provider, orderId, giftId }: ObjectType<typeof vOwnPack>): Promise<string> {
  const order = provider !== undefined && orderId !== undefined ? await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique() : null
  const made = order
    ? await rowsOfOrder(ctx, order)
    : giftId === undefined ? [] : await ctx.db.query('billingOwnedPacks').withIndex('giftId', q => q.eq('giftId', giftId)).collect()
  const before = made.find(row => row.pack === pack)
  if (before) return before.entityId
  const over = order !== null && (await reversedOf(ctx, order)).whole
  await ctx.db.insert('billingOwnedPacks', { entityId, pack, at, ...(provider === undefined ? {} : { provider }), ...(orderId === undefined ? {} : { orderId }), ...(giftId === undefined ? {} : { giftId }), ...(over ? { endedAt: Date.now() } : {}) })
  await cacheOwned(ctx, entityId)
  return entityId
}

/** End a row, or give the pack back: the credits of a plan it held end with it, and begin with a month of their own once it is back. */
async function moveOwned(ctx: MutationCtx, row: Doc<'billingOwnedPacks'>, over: boolean, withdrawn = false): Promise<void> {
  if (row.withdrawn || over === (row.endedAt !== undefined)) return
  const now = Date.now()
  await ctx.db.patch('billingOwnedPacks', row._id, over ? { endedAt: now, ...(withdrawn ? { withdrawn } : {}) } : { endedAt: undefined, restoredAt: now })
  if (over) await lapseOwnedMonths(ctx, row.entityId, row._id)
  await cacheOwned(ctx, row.entityId)
}

/**
 * Bring what an order's packs are to what its refunds and disputes hold now
 * ({@link reversedOf}): over once all of it went back or while a dispute
 * holds it, and owned otherwise. A refund in part takes nothing back.
 */
export async function settleOwnedPacks(ctx: MutationCtx, order: Doc<'billingOrders'>): Promise<void> {
  const rows = await rowsOfOrder(ctx, order)
  if (rows.length === 0) return
  const { whole } = await reversedOf(ctx, order)
  for (const row of rows) await moveOwned(ctx, row, whole)
}

/** End the packs of an order its buyer withdrew from, at once and for good: whatever its refund does, they are not theirs any more. */
export async function withdrawOwnedPacks(ctx: MutationCtx, order: Doc<'billingOrders'>): Promise<void> {
  for (const row of await rowsOfOrder(ctx, order)) await moveOwned(ctx, row, true, true)
}

/** Whether an order's packs are owned now. */
export const ownsOfOrder = async (ctx: { db: QueryCtx['db'] }, order: Doc<'billingOrders'>): Promise<boolean> =>
  (await rowsOfOrder(ctx, order)).some(row => row.endedAt === undefined)

/** The packs an entity owns now, the first one first: twice the same one while a second payment for it is on its way back. */
export const owned = query({
  args: { entityId: v.string() },
  returns: v.array(v.object({
    id: v.string(),
    pack: v.string(),
    at: v.number(),
    restoredAt: v.optional(v.number()),
    provider: v.optional(vBillingProvider),
    orderId: v.optional(v.string()),
    giftId: v.optional(v.string()),
  })),
  handler: async (ctx, { entityId }) =>
    (await ownedRows(ctx, entityId)).map(({ _id, pack, at, restoredAt, provider, orderId, giftId }) => ({ id: _id as string, pack, at, restoredAt, provider, orderId, giftId })),
})

/** {@link ownPackIn}, for the app: a pack claimed from a gift, or bought by an order that turned out to buy no gift. */
export const own = mutation({
  args: vOwnPack,
  returns: v.string(),
  handler: (ctx, args) => ownPackIn(ctx, args),
})
