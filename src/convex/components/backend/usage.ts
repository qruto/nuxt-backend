import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import type { MutationCtx, QueryCtx } from './_generated/server.js'
import { scheduleRunner } from './pipeline.js'
import { vBillingProvider } from './schema.js'

/** Where a spend's overage is mirrored: the provider whose meter takes it, and the handle of the outbox runner that sends it. */
export const vUsageMirror = v.object({ provider: vBillingProvider, runner: v.string() })

/** The usage row of a spend, by its reservation's key: there once the spend is charged. */
export function usageOf(ctx: { db: QueryCtx['db'] }, userId: string, externalId: string): Promise<Doc<'billingUsage'> | null> {
  return ctx.db.query('billingUsage').withIndex('userId_externalId', q => q.eq('userId', userId).eq('externalId', externalId)).first()
}

/** The entity's customer at a provider, `null` with none. */
export async function customerIdOf(ctx: { db: QueryCtx['db'] }, entityId: string, provider: typeof vBillingProvider.type): Promise<string | null> {
  const rows = await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId).eq('provider', provider)).take(10)
  return rows.find(row => row.deletedAt === undefined)?.customerId ?? null
}

/**
 * Record a settled spend in the usage history, and queue the mirror of its
 * overage, the part credits did not cover, where the provider has meters and
 * the entity a customer there. A spend credits covered is never mirrored: the
 * provider's usage price would bill it again. `at` is when it happened: now
 * without one, and never later.
 */
export async function recordUsage(ctx: MutationCtx, { mirror, overage, at, ...spend }: Pick<Doc<'billingUsage'>, 'userId' | 'externalId' | 'meterId' | 'name' | 'amount' | 'metadata'> & { at?: number, overage: number, mirror?: typeof vUsageMirror.type }): Promise<void> {
  const now = Date.now()
  const customerId = mirror && overage > 0 ? await customerIdOf(ctx, spend.userId, mirror.provider) : null
  await ctx.db.insert('billingUsage', { ...spend, at: Math.min(at ?? now, now), ...(overage > 0 ? { overage } : {}), ...(customerId ? { mirror: 'pending' as const, customerId } : {}) })
  if (mirror && customerId) await scheduleRunner(ctx, mirror.runner, now)
}
