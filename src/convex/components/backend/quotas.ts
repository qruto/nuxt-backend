import { v } from 'convex/values'
import { mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'

// The plan quotas' counts (`billing.getQuota`, `requireQuota`,
// `releaseQuota`), in one table, `billingQuotaKeys`: a row with a `userId`
// holds what a billing entity claimed of a quota, and a row without one
// registers a quota key the storage module counts a holder's files or bytes
// under. A read adds the two, so a quota shows one number whoever counts it.
// A check and a claim read and write the one row in the same transaction, so
// two claims at once conflict and one retries against the count the other
// left, and a limit is never overshot.

/** What storage counts for a quota key it registered. */
type Source = 'files' | 'bytes'

/** The quota keys storage's file counts answer to, as the storage domain names them. */
export type QuotaCounters = { files?: string, bytes?: string }

/** The storage registrations: the rows without a `userId`. */
async function registrations(ctx: QueryCtx): Promise<Array<{ key: string, source: Source }>> {
  // An app declares a handful of quotas; the bound only keeps the read finite.
  const rows = await ctx.db.query('billingQuotaKeys').withIndex('userId_key', q => q.eq('userId', undefined)).take(100)
  return rows.flatMap(row => ('source' in row ? [{ key: row.key, source: row.source }] : []))
}

/** What storage keeps of a holder, by the quota key each count was registered under. */
async function storedOf(ctx: QueryCtx, holder: string): Promise<Record<string, number>> {
  const registered = await registrations(ctx)
  if (registered.length === 0) return {}
  const usage = await ctx.db.query('fileUsage').withIndex('holder', q => q.eq('holder', holder)).unique()
  return Object.fromEntries(registered.map(({ key, source }) => [key, usage?.[source] ?? 0]))
}

/** An entity's claims row of one quota, if it ever claimed one. */
async function claimsRow(ctx: QueryCtx, userId: string, key: string) {
  const row = await ctx.db.query('billingQuotaKeys').withIndex('userId_key', q => q.eq('userId', userId).eq('key', key)).first()
  return row && 'userId' in row ? row : null
}

/**
 * Register the quota keys storage's counts answer to, once per key and
 * source: the count is zero until a file is stored, so a key registers with
 * its first store. A key that answered another source is now this one's: a
 * key counts one thing.
 */
export async function registerQuotaCounters(ctx: MutationCtx, counters: QuotaCounters | undefined): Promise<void> {
  for (const source of ['files', 'bytes'] as const) {
    const key = counters?.[source]
    if (key === undefined) continue
    const row = await ctx.db.query('billingQuotaKeys').withIndex('userId_key', q => q.eq('userId', undefined).eq('key', key)).first()
    if (row && 'source' in row && row.source === source) continue
    if (row) await ctx.db.delete('billingQuotaKeys', row._id)
    await ctx.db.insert('billingQuotaKeys', { key, source })
  }
}

/**
 * What a billing entity holds of each quota: what it claimed, by key, and
 * what storage keeps of it under each key storage registered (a key nobody
 * stored under is not listed).
 */
export const usage = query({
  args: { userId: v.string() },
  returns: v.object({ claimed: v.record(v.string(), v.number()), stored: v.record(v.string(), v.number()) }),
  handler: async (ctx, { userId }) => {
    const rows = await ctx.db.query('billingQuotaKeys').withIndex('userId_key', q => q.eq('userId', userId)).take(1000)
    const claimed = Object.fromEntries(rows.flatMap(row => ('userId' in row ? [[row.key, row.count ?? 0]] : [])))
    return { claimed, stored: await storedOf(ctx, userId) }
  },
})

/**
 * Claim `amount` of a quota for a billing entity when it fits under `limit`,
 * in the caller's transaction: `used` is what it held before, its claims and
 * what storage keeps under the key; `claimed` is whether the amount was
 * added. The entity's first claim of a key writes its row, kept at zero
 * after a release, so an erasure finds every key it counted.
 */
export const claim = mutation({
  args: { userId: v.string(), key: v.string(), amount: v.number(), limit: v.number() },
  returns: v.object({ used: v.number(), claimed: v.boolean() }),
  handler: async (ctx, { userId, key, amount, limit }) => {
    const row = await claimsRow(ctx, userId, key)
    const count = row?.count ?? 0
    const used = count + ((await storedOf(ctx, userId))[key] ?? 0)
    if (used + amount > limit) return { used, claimed: false }
    if (row) await ctx.db.patch('billingQuotaKeys', row._id, { count: count + amount })
    else await ctx.db.insert('billingQuotaKeys', { userId, key, count: amount })
    return { used, claimed: true }
  },
})

/**
 * Release `amount` of a billing entity's claims of a quota, never below
 * zero: a count released twice must not open room the plan never gave.
 * Returns what it holds after, its claims and what storage keeps.
 */
export const release = mutation({
  args: { userId: v.string(), key: v.string(), amount: v.number() },
  returns: v.number(),
  handler: async (ctx, { userId, key, amount }) => {
    const row = await claimsRow(ctx, userId, key)
    const count = row?.count ?? 0
    const left = Math.max(0, count - amount)
    if (row && left !== count) await ctx.db.patch('billingQuotaKeys', row._id, { count: left })
    return left + ((await storedOf(ctx, userId))[key] ?? 0)
  },
})
