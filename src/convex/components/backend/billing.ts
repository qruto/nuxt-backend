import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import { PENDING_CREDIT_TTL_MS } from '../../core/constants.js'
import { retierOwner } from './jobs.js'
import { recordUsage, usageOf, vUsageMirror } from './usage.js'
import type { vPendingCredit } from './schema.js'
import { vEntitlementBenefit, vEntitlementMeter } from './schema.js'

/**
 * How long a credit hold lasts when its spend asks for no longer: the longest
 * a Convex action runs, so one past it belongs to a run that is over. It
 * lapses then, its credits back on the balance ({@link lapsed}).
 */
const PENDING_SPEND_TTL_MS = 10 * 60 * 1000

type PendingSpend = {
  meterId: string
  amount: number
  overage?: number
  externalId: string
  at: number
  until?: number
  releaseJobId?: string
}

/** The longest a reservation may be held: a week, the longest a queued job waits for its slot. */
const MAX_HOLD_MS = 7 * 24 * 60 * 60 * 1000

/** A user's row in the entitlement cache, if there is one. */
function entitlementOf(ctx: QueryCtx, userId: string) {
  return ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', userId)).unique()
}

/** The credits the cache added within {@link PENDING_CREDIT_TTL_MS}. */
function activeCredits(credits: Array<typeof vPendingCredit.type> | undefined, now: number): Array<typeof vPendingCredit.type> {
  return (credits ?? []).filter(credit => now - credit.at < PENDING_CREDIT_TTL_MS)
}

/**
 * A provider read's meters with the credits the cache added ahead of it: within
 * a credit's window, a meter never reads below what the cache holds, and one
 * the provider does not list yet stays as the cache has it.
 */
function keepPendingCredits(meters: Array<typeof vEntitlementMeter.type>, cached: ReadonlyArray<typeof vEntitlementMeter.type>, credits: Array<typeof vPendingCredit.type>): Array<typeof vEntitlementMeter.type> {
  const kept = [...meters]
  for (const meterId of new Set(credits.map(credit => credit.meterId))) {
    const own = cached.find(meter => meter.meterId === meterId)
    if (!own) continue
    const index = kept.findIndex(meter => meter.meterId === meterId)
    if (index < 0) kept.push(own)
    else if (kept[index]!.balance < own.balance) kept[index] = { ...kept[index]!, balance: own.balance, consumedUnits: Math.max(0, kept[index]!.creditedUnits - own.balance) }
  }
  return kept
}

/** When a hold lapses: at its own time, else ten minutes after it was taken. */
const lapseOf = (hold: PendingSpend): number => hold.until ?? hold.at + PENDING_SPEND_TTL_MS

/** The meters with `amount` of a hold's credits back on the balance. */
function giveBack(meters: Array<typeof vEntitlementMeter.type>, meterId: string, amount: number): Array<typeof vEntitlementMeter.type> {
  if (amount === 0) return meters
  return meters.map(meter => meter.meterId === meterId ? { ...meter, balance: meter.balance + amount, consumedUnits: Math.max(0, meter.consumedUnits - amount) } : meter)
}

/** A row's holds as it stores them, with the time the first one lapses, which the sweep reads. */
function holdFields(holds: PendingSpend[]): { pendingSpends: PendingSpend[], holdsLapseAt: number | undefined } {
  return { pendingSpends: holds, holdsLapseAt: holds.length > 0 ? Math.min(...holds.map(lapseOf)) : undefined }
}

/**
 * A row with the holds that lapsed by `now` let go: a run that died between
 * its reserve and its settle never spends a person's credits, so they are
 * back on the balance. The hold named `except` stays, whatever its time: its
 * own settle or release is closing it now.
 */
function lapsed(row: Pick<Doc<'billingEntitlements'>, 'meters' | 'pendingSpends'>, now: number, except?: string): { meters: Array<typeof vEntitlementMeter.type>, holds: PendingSpend[] } {
  let meters = [...row.meters]
  const holds: PendingSpend[] = []
  for (const hold of row.pendingSpends ?? []) {
    if (now < lapseOf(hold) || hold.externalId === except) holds.push(hold)
    else meters = giveBack(meters, hold.meterId, hold.amount)
  }
  return { meters, holds }
}

/** What an entitlement row stores once its lapsed holds are let go. */
export function datedHolds(row: Pick<Doc<'billingEntitlements'>, 'meters' | 'pendingSpends'>, now: number) {
  const { meters, holds } = lapsed(row, now)
  return { meters, ...holdFields(holds) }
}

/** Let the lapsed holds of up to `batch` entities go: the hourly sweep, for balances nothing touches. */
export async function lapseHolds(ctx: MutationCtx, now: number, batch: number): Promise<{ pruned: number, done: boolean }> {
  const rows = await ctx.db.query('billingEntitlements').withIndex('holdsLapseAt', q => q.gt('holdsLapseAt', 0).lte('holdsLapseAt', now)).take(batch)
  let pruned = 0
  for (const row of rows) {
    const left = datedHolds(row, now)
    pruned += (row.pendingSpends?.length ?? 0) - left.pendingSpends.length
    await ctx.db.patch('billingEntitlements', row._id, { ...left, updatedAt: Date.now() })
  }
  return { pruned, done: rows.length < batch }
}

/**
 * Refuse an amount the cache must never move: anything but a finite number
 * above zero — or, for a settle's `finalAmount`, zero or more. `v.number()`
 * admits `NaN` and the infinities, a negative debit is a credit, and a balance
 * that once turns `NaN` compares false against every amount. The app layer
 * checks first (the billing domain's spends); this holds the same line for any
 * other caller, before anything is written.
 */
function assertAmount(value: number, label: string, { orZero = false } = {}): void {
  if (Number.isFinite(value) && (orZero ? value >= 0 : value > 0)) return
  throw new Error(`[nuxt-backend] billing.${label} must be a finite number ${orZero ? 'of zero or more' : 'above zero'} (got ${value}).`)
}

/**
 * Reactive billing-entitlement cache served by the `backend` component itself
 * (the `billingEntitlements` table lives in this component's schema). Consumers
 * get feature-gating + credit balances out of the box without adding anything to
 * their own schema — the app-level billing domain (see
 * `src/convex/billing/index.ts`) syncs Polar's customer state into this
 * cache and reads it back reactively.
 *
 * These are `public` component functions so the parent app can call them via
 * `components.backend.billing.*`. Component functions are only reachable through
 * the parent — never directly by browser clients — so a public cache mutation is
 * safe here (the same pattern as `email.send`).
 */

/** The current user's cached entitlement state, or `null` if never synced. */
export const getByUser = query({
  args: { userId: v.string() },
  returns: v.union(
    v.object({
      customerId: v.union(v.string(), v.null()),
      activeProductIds: v.array(v.string()),
      benefits: v.array(vEntitlementBenefit),
      meters: v.array(vEntitlementMeter),
    }),
    v.null(),
  ),
  handler: async (ctx, { userId }) => {
    const row = await entitlementOf(ctx, userId)
    if (!row) return null
    return {
      customerId: row.customerId ?? null,
      activeProductIds: row.activeProductIds,
      benefits: row.benefits,
      meters: row.meters,
    }
  },
})

/**
 * Upsert a user's entitlement cache (called after a Polar sync). Freshly
 * synced provider state does not know about in-flight local reservations, so
 * still-active `pendingSpends` are re-subtracted — otherwise a webhook-driven
 * refresh landing between `debit` and the event's ingestion would resurrect
 * balance that is being spent. Invariant: cache = last provider state − active
 * reservations. A credit the cache added ahead of the provider (`credit` with
 * an `externalId`) is kept the same way for a few minutes: the read may not
 * count its event yet.
 */
export const upsert = mutation({
  args: {
    userId: v.string(),
    customerId: v.optional(v.string()),
    activeProductIds: v.array(v.string()),
    benefits: v.array(vEntitlementBenefit),
    meters: v.array(vEntitlementMeter),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await entitlementOf(ctx, args.userId)
    const now = Date.now()
    // A lapsed hold is left out: the provider's read never knew of it.
    const pending = existing ? lapsed(existing, now).holds : []
    const meters = args.meters.map((meter) => {
      const reserved = pending
        .filter(entry => entry.meterId === meter.meterId)
        .reduce((sum, entry) => sum + entry.amount, 0)
      if (reserved === 0) return meter
      return {
        ...meter,
        balance: meter.balance - reserved,
        consumedUnits: meter.consumedUnits + reserved,
      }
    })
    const credits = activeCredits(existing?.pendingCredits, now)
    const doc = { ...args, meters: keepPendingCredits(meters, existing?.meters ?? [], credits), ...holdFields(pending), pendingCredits: credits, updatedAt: now }
    if (existing) await ctx.db.patch('billingEntitlements', existing._id, doc)
    else await ctx.db.insert('billingEntitlements', doc)
    // A plan that changed moves the owner's waiting jobs up a tier, never down.
    await retierOwner(ctx, args.userId)
    return null
  },
})

/**
 * Atomically reserve credits against the cached balance (reserve → run →
 * settle). Convex mutations are serializable, so two concurrent spends of the
 * same entity serialize here — the second sees the decremented balance.
 * Re-reserving a pending `externalId` takes nothing more, and renews a long
 * hold; one that settled already takes nothing at all.
 *
 * `reason` distinguishes a genuinely insufficient balance from a cache that
 * has never synced (`no-row`) or lacks the meter (`no-meter`) — callers
 * refresh-and-retry those instead of failing the spend. `allowOverage` opts a
 * spend out of the balance guard entirely (see the arg).
 */
export const debit = mutation({
  args: {
    userId: v.string(),
    meterId: v.string(),
    amount: v.number(),
    externalId: v.string(),
    /**
     * Let the balance go negative instead of refusing the spend — the
     * pay-as-you-go case: a meter with no credit benefit has nothing prepaid
     * to draw down, so every unit is overage the provider invoices at the end
     * of the cycle. Off by default: credits stay strictly prepaid unless the
     * app opts a spend in.
     */
    allowOverage: v.optional(v.boolean()),
    /**
     * Keep the reservation this long, in ms, instead of ten minutes: a
     * queued job's credits, held until it starts. At most a week.
     */
    hold: v.optional(v.number()),
  },
  returns: v.object({
    ok: v.boolean(),
    balance: v.number(),
    reason: v.optional(v.union(v.literal('no-row'), v.literal('no-meter'), v.literal('insufficient'))),
  }),
  handler: async (ctx, { userId, meterId, amount, externalId, allowOverage, hold }) => {
    assertAmount(amount, 'debit: `amount`')
    if (hold !== undefined) assertAmount(hold, 'debit: `hold`')
    const row = await entitlementOf(ctx, userId)
    if (!row) return { ok: false, balance: 0, reason: 'no-row' as const }
    const now = Date.now()
    const { meters, holds } = lapsed(row, now)
    const index = meters.findIndex(meter => meter.meterId === meterId)
    if (index === -1) return { ok: false, balance: 0, reason: 'no-meter' as const }
    const meter = meters[index]!
    const until = hold === undefined ? undefined : now + Math.min(hold, MAX_HOLD_MS)
    const held = holds.find(entry => entry.externalId === externalId)
    if (held) {
      // Reserved already: a job that starts renews its hold here, so it never lapses while it runs.
      if (until !== undefined && until > lapseOf(held)) {
        await ctx.db.patch('billingEntitlements', row._id, { meters, ...holdFields(holds.map(entry => entry === held ? { ...entry, until } : entry)), updatedAt: now })
      }
      return { ok: true, balance: meter.balance }
    }
    // Settled already: a run that died after its settle and is tried again takes nothing twice.
    if (await usageOf(ctx, userId, externalId)) return { ok: true, balance: meter.balance }
    // Written to fail closed: a balance that is not a number at all refuses
    // the spend, where `balance < amount` would be false and let it through.
    if (!(meter.balance >= amount) && !allowOverage) {
      return { ok: false, balance: meter.balance, reason: 'insufficient' as const }
    }
    meters[index] = {
      ...meter,
      balance: meter.balance - amount,
      consumedUnits: meter.consumedUnits + amount,
    }
    await ctx.db.patch('billingEntitlements', row._id, {
      meters,
      // What the balance could not cover now: the overage, counted once even when spends reserve side by side.
      ...holdFields([...holds, { meterId, amount, externalId, at: now, ...(amount > Math.max(0, meter.balance) ? { overage: amount - Math.max(0, meter.balance) } : {}), ...(until === undefined ? {} : { until }) }]),
      updatedAt: now,
    })
    return { ok: true, balance: meters[index]!.balance }
  },
})

/** What closing a reservation did to the meter. */
export interface SettleOutcome {
  /** `false` when there was nothing to settle: the spend settled before, or nothing of it was left to charge. */
  settled: boolean
  /** Reserved minus actual: the credits handed back to the balance. */
  released: number
  /** The meter's balance after settling. */
  balance: number
  /** The meter's balance as it was before this spend reserved. */
  balanceBefore: number
  /** The scheduled auto-release `attachReleaseJob` recorded, if any. */
  releaseJobId?: string
}

const NOTHING_SETTLED: SettleOutcome = { settled: false, released: 0, balance: 0, balanceBefore: 0 }

/**
 * Close a reservation at its final amount, once: hand back what it did not
 * spend, and record the spend in the usage history, in one transaction. A
 * crash comes before both or after both, so the history always says whether a
 * spend was charged.
 *
 * A token-priced call can only reserve an *estimate*, so the amount that
 * settles is usually lower than the amount that was debited. `finalAmount` is
 * clamped to the reservation: more would be a second, unguarded debit.
 *
 * With `spend`, a settle that comes after its hold lapsed or was released
 * takes the amount from the balance then, below zero if it must: the work was
 * done, and the credits had gone back. One the history already has takes
 * nothing.
 *
 * `balanceBefore` is what the balance would be *without* this spend, so a
 * caller can tell whether the spend crossed a low-balance threshold: the
 * crossing, not the level, is what a notification hook fires on. Other
 * in-flight reservations are not added back: each spend's crossing is judged
 * against the balance its own siblings have already committed to.
 */
export const finalize = mutation({
  args: {
    userId: v.string(),
    externalId: v.string(),
    finalAmount: v.optional(v.number()),
    /** What the usage history records, and where the spend's overage is mirrored. Left out, nothing is recorded, and a hold that is gone is not charged. */
    spend: v.optional(v.object({ meterId: v.string(), name: v.string(), amount: v.number(), mirror: v.optional(vUsageMirror) })),
  },
  returns: v.object({
    settled: v.boolean(),
    released: v.number(),
    balance: v.number(),
    balanceBefore: v.number(),
    releaseJobId: v.optional(v.string()),
  }),
  handler: async (ctx, { userId, externalId, finalAmount, spend }) => {
    if (finalAmount !== undefined) assertAmount(finalAmount, 'finalize: `finalAmount`', { orZero: true })
    if (spend) assertAmount(spend.amount, 'finalize: `spend.amount`')
    const row = await entitlementOf(ctx, userId)
    // No row: the entity's data was erased, and a late settle brings none of it back.
    if (!row) return NOTHING_SETTLED
    const now = Date.now()
    const { meters, holds } = lapsed(row, now, externalId)
    const hold = holds.find(entry => entry.externalId === externalId)
    const write = (after: Array<typeof vEntitlementMeter.type>) => ctx.db.patch('billingEntitlements', row._id, { meters: after, ...holdFields(holds.filter(entry => entry !== hold)), updatedAt: now })
    const balanceOf = (of: Array<typeof vEntitlementMeter.type>, meterId: string) => of.find(meter => meter.meterId === meterId)?.balance ?? 0
    if (!hold) {
      const amount = Math.min(finalAmount ?? spend?.amount ?? 0, spend?.amount ?? 0)
      if (!spend || amount === 0 || await usageOf(ctx, userId, externalId)) {
        await write(meters)
        return NOTHING_SETTLED
      }
      const balanceBefore = balanceOf(meters, spend.meterId)
      await write(giveBack(meters, spend.meterId, -amount))
      await recordUsage(ctx, { userId, externalId, meterId: spend.meterId, name: spend.name, amount, overage: Math.max(0, amount - Math.max(0, balanceBefore)), mirror: spend.mirror })
      return { settled: true, released: 0, balance: balanceBefore - amount, balanceBefore }
    }
    const final = Math.min(finalAmount ?? hold.amount, hold.amount)
    const released = hold.amount - final
    const after = giveBack(meters, hold.meterId, released)
    await write(after)
    // What was handed back comes off the overage first: the credits covered the rest.
    if (spend && final > 0) await recordUsage(ctx, { userId, externalId, meterId: hold.meterId, name: spend.name, amount: final, overage: Math.max(0, (hold.overage ?? 0) - released), mirror: spend.mirror })
    const balance = balanceOf(after, hold.meterId)
    return { settled: true, released, balance, balanceBefore: balance + final, ...(hold.releaseJobId === undefined ? {} : { releaseJobId: hold.releaseJobId }) }
  },
})

/**
 * Record the scheduled auto-release guarding a reservation, so settling it can
 * cancel the job. A no-op when the reservation is already gone — the job it
 * points at is itself a no-op then (see `release`).
 */
export const attachReleaseJob = mutation({
  args: { userId: v.string(), externalId: v.string(), jobId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, externalId, jobId }) => {
    const row = await entitlementOf(ctx, userId)
    if (!row) return null
    const now = Date.now()
    const { meters, holds } = lapsed(row, now)
    if (!holds.some(entry => entry.externalId === externalId)) return null
    await ctx.db.patch('billingEntitlements', row._id, {
      meters,
      ...holdFields(holds.map(entry => entry.externalId === externalId ? { ...entry, releaseJobId: jobId } : entry)),
      updatedAt: now,
    })
    return null
  },
})

/**
 * Undo a reservation whose flow failed before ingestion: re-credit the meter
 * and drop the entry. A failed run never consumes credits.
 *
 * Also the target of the scheduled auto-release an abandoned stream leaves
 * behind ({@link attachReleaseJob}) — hence the deliberate no-op when the
 * reservation is already settled or released: whichever happens first wins.
 *
 * With `keep`, it releases only what the reservation holds above `keep`,
 * and the rest stays held under the same id until the same time, in this
 * one transaction: a settle the provider refused, which its caller tries
 * again, keeps what it would charge without a moment in which another
 * spend could take it.
 */
/**
 * Hand a reservation's credits back to the balance, all but `keep` of
 * them: nothing when the entity or the reservation is gone. What
 * {@link release} does, and the 0.7 migration of a 0.6 job's owed charge.
 */
export async function releaseReservation(ctx: MutationCtx, userId: string, externalId: string, keep?: number): Promise<void> {
  const row = await entitlementOf(ctx, userId)
  if (!row) return
  const now = Date.now()
  const { meters, holds } = lapsed(row, now, externalId)
  const hold = holds.find(candidate => candidate.externalId === externalId)
  if (!hold) return
  const kept = Math.min(keep ?? 0, hold.amount)
  await ctx.db.patch('billingEntitlements', row._id, {
    meters: giveBack(meters, hold.meterId, hold.amount - kept),
    ...holdFields(holds.flatMap(candidate => candidate !== hold ? [candidate] : kept > 0 ? [{ ...candidate, amount: kept }] : [])),
    updatedAt: now,
  })
}

export const release = mutation({
  args: {
    userId: v.string(),
    externalId: v.string(),
    /** Credits that stay held: the reservation drops to this much, never above what it held. Absent or zero: it is released whole. */
    keep: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, externalId, keep }) => {
    if (keep !== undefined) assertAmount(keep, 'release: `keep`', { orZero: true })
    await releaseReservation(ctx, userId, externalId, keep)
    return null
  },
})

/**
 * Optimistically re-credit a meter after a refund event ingested (sum meters
 * only — see `refundCredits`). The next provider sync overwrites with truth.
 */
/**
 * Credit a meter ahead of the provider (a refund, welcome credits), once per
 * `externalId`: a meter the cache does not list yet is added with the
 * credit, and the credit is kept from a provider read for a few minutes
 * ({@link PENDING_CREDIT_TTL_MS}). Nothing for an entity never synced.
 */
export const credit = mutation({
  args: { userId: v.string(), meterId: v.string(), amount: v.number(), externalId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, meterId, amount, externalId }) => {
    assertAmount(amount, 'credit: `amount`')
    const row = await entitlementOf(ctx, userId)
    if (!row) return null
    const now = Date.now()
    const credits = activeCredits(row.pendingCredits, now)
    if (externalId !== undefined && credits.some(entry => entry.externalId === externalId)) return null
    const known = row.meters.some(meter => meter.meterId === meterId)
    const meters = known
      ? row.meters.map(meter => meter.meterId === meterId
          ? {
              ...meter,
              balance: meter.balance + amount,
              consumedUnits: Math.max(0, meter.consumedUnits - amount),
            }
          : meter)
      : [...row.meters, { meterId, consumedUnits: 0, creditedUnits: 0, balance: amount }]
    await ctx.db.patch('billingEntitlements', row._id, {
      meters,
      ...(externalId === undefined ? {} : { pendingCredits: [...credits, { meterId, amount, externalId, at: now }] }),
      updatedAt: now,
    })
    return null
  },
})

/**
 * Take a person's one welcome grant for a billing entity: `true` when the
 * address (its hash) has none yet, or this entity already holds it (a retry,
 * a second start of the same entity); `false` once another entity has it,
 * and for an entity an account's erasure is deleting: its mark is set
 * before the erasure runs, so no row it already cleared can name the entity
 * again.
 */
export const claimWelcome = mutation({
  args: { address: v.string(), entityId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { address, entityId }) => {
    if (await ctx.db.query('billingDeletions').withIndex('entityId', q => q.eq('entityId', entityId)).first()) return false
    const taken = await ctx.db.query('billingWelcomes').withIndex('address', q => q.eq('address', address)).first()
    if (taken) return taken.entityId === entityId
    await ctx.db.insert('billingWelcomes', { address, entityId, at: Date.now() })
    return true
  },
})

/** Read the live-metadata snapshot (and the name) for a set of benefits (feature gating join). */
export const getBenefitMetadata = query({
  args: { benefitIds: v.array(v.string()) },
  returns: v.array(v.object({
    benefitId: v.string(),
    metadata: v.record(v.string(), v.union(v.string(), v.number(), v.boolean())),
    description: v.optional(v.string()),
    updatedAt: v.number(),
  })),
  handler: async (ctx, { benefitIds }) => {
    const rows = await Promise.all(benefitIds.map(benefitId =>
      ctx.db
        .query('billingBenefitMetadata')
        .withIndex('benefitId', q => q.eq('benefitId', benefitId))
        .unique(),
    ))
    return rows
      .filter(row => row !== null)
      .map(row => ({
        benefitId: row.benefitId,
        metadata: row.metadata,
        ...(row.description === undefined ? {} : { description: row.description }),
        updatedAt: row.updatedAt,
      }))
  },
})

/**
 * Upsert benefit-metadata snapshots (post-sync, or from a benefit.updated
 * webhook). An entry without a description keeps the one the row has.
 */
export const upsertBenefitMetadata = mutation({
  args: {
    entries: v.array(v.object({
      benefitId: v.string(),
      metadata: v.record(v.string(), v.union(v.string(), v.number(), v.boolean())),
      description: v.optional(v.string()),
    })),
  },
  returns: v.null(),
  handler: async (ctx, { entries }) => {
    const now = Date.now()
    for (const entry of entries) {
      const existing = await ctx.db
        .query('billingBenefitMetadata')
        .withIndex('benefitId', q => q.eq('benefitId', entry.benefitId))
        .unique()
      const description = entry.description === undefined ? {} : { description: entry.description }
      if (existing) await ctx.db.patch('billingBenefitMetadata', existing._id, { metadata: entry.metadata, ...description, updatedAt: now })
      else await ctx.db.insert('billingBenefitMetadata', { ...entry, updatedAt: now })
    }
    return null
  },
})

/**
 * Wipe the entitlement cache — derived data that resyncs from the billing
 * provider, so this is safe for test and dev resets and never loses source
 * truth. Reachable as `components.backend.billing.clear`.
 */
export const clear = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    for await (const row of ctx.db.query('billingEntitlements')) {
      await ctx.db.delete('billingEntitlements', row._id)
    }
    return null
  },
})

/**
 * Forget one billing entity: delete its entitlement cache row(s). The
 * erasure half of account deletion (`billing.forgetEntity`, typically from
 * the `user:deleted` hook) — the provider keeps its own customer
 * record; this only drops the cache derived from it. A no-op for an unknown
 * entity.
 */
export const deleteByUser = mutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    // `getByUser` reads the row with `.unique()`, so this loop is bounded to
    // one row in practice; the loop only guards against a historical duplicate.
    for await (const row of ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', userId))) {
      await ctx.db.delete('billingEntitlements', row._id)
    }
    for await (const row of ctx.db.query('billingDiscountAttempts').withIndex('userId', q => q.eq('userId', userId))) {
      await ctx.db.delete('billingDiscountAttempts', row._id)
    }
    // A deleted account's trial record, kept by its user id.
    for await (const row of ctx.db.query('billingTrials').withIndex('ownerUserId', q => q.eq('ownerUserId', userId))) {
      await ctx.db.delete('billingTrials', row._id)
    }
    for await (const row of ctx.db.query('billingSubscriptionChanges').withIndex('userId', q => q.eq('userId', userId))) {
      await ctx.db.delete('billingSubscriptionChanges', row._id)
    }
    for await (const row of ctx.db.query('billingQuotaKeys').withIndex('userId_key', q => q.eq('userId', userId))) {
      await ctx.db.delete('billingQuotaKeys', row._id)
    }
    return null
  },
})

const vPendingChange = v.union(v.null(), v.object({ productId: v.string(), appliesAt: v.number() }))

/**
 * Record what a subscription's provider state says about its scheduled plan
 * change and its resume date. A state older than the stored one (by the
 * provider's `modifiedAt`) is ignored, so webhook deliveries and lifecycle
 * responses may land in any order.
 */
export const recordSubscriptionChange = mutation({
  args: {
    subscriptionId: v.string(),
    userId: v.string(),
    pendingChange: vPendingChange,
    resumesAt: v.union(v.null(), v.number()),
    modifiedAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('billingSubscriptionChanges')
      .withIndex('subscriptionId', q => q.eq('subscriptionId', args.subscriptionId))
      .first()
    if (!existing) await ctx.db.insert('billingSubscriptionChanges', args)
    else if (args.modifiedAt >= existing.modifiedAt) await ctx.db.patch('billingSubscriptionChanges', existing._id, args)
    return null
  },
})
/**
 * The recorded plan changes and resume dates of these subscriptions, with
 * the provider time each was recorded at: one indexed read per id, so an
 * entity with any number of subscriptions reads exactly the ones it shows.
 * A subscription nothing was recorded for is left out.
 */
export const subscriptionChanges = query({
  args: { subscriptionIds: v.array(v.string()) },
  returns: v.array(v.object({
    subscriptionId: v.string(),
    pendingChange: vPendingChange,
    resumesAt: v.union(v.null(), v.number()),
    modifiedAt: v.number(),
  })),
  handler: async (ctx, { subscriptionIds }) => {
    const rows = await Promise.all([...new Set(subscriptionIds)].map(subscriptionId => ctx.db
      .query('billingSubscriptionChanges')
      .withIndex('subscriptionId', q => q.eq('subscriptionId', subscriptionId))
      .first()))
    return rows
      .filter(row => row !== null)
      .map(row => ({ subscriptionId: row.subscriptionId, pendingChange: row.pendingChange, resumesAt: row.resumesAt, modifiedAt: row.modifiedAt }))
  },
})

/**
 * Reserve one discount-code attempt for a billing entity before its checkout
 * asks the provider, in one transaction: the check and the count can't be
 * split by a parallel checkout. Inside the window (`windowMs` from its
 * first attempt) at most `max` attempts count; a reserved one counts until
 * the caller releases it (the provider accepted the code, or never got to
 * try it), so a code the provider refuses stays counted. Answers the
 * window's start, which a release names, or the milliseconds left in the
 * window once `max` are counted.
 */
export const reserveDiscountCode = mutation({
  args: { userId: v.string(), max: v.number(), windowMs: v.number() },
  returns: v.union(
    v.object({ reserved: v.literal(true), windowStart: v.number() }),
    v.object({ reserved: v.literal(false), retryAfter: v.number() }),
  ),
  handler: async (ctx, { userId, max, windowMs }) => {
    const now = Date.now()
    const row = await ctx.db.query('billingDiscountAttempts').withIndex('userId', q => q.eq('userId', userId)).first()
    if (!row) {
      await ctx.db.insert('billingDiscountAttempts', { userId, refused: 1, windowStart: now })
      return { reserved: true as const, windowStart: now }
    }
    const left = row.windowStart + windowMs - now
    if (left <= 0) {
      await ctx.db.patch('billingDiscountAttempts', row._id, { refused: 1, windowStart: now })
      return { reserved: true as const, windowStart: now }
    }
    if (row.refused >= max) return { reserved: false as const, retryAfter: left }
    await ctx.db.patch('billingDiscountAttempts', row._id, { refused: row.refused + 1 })
    return { reserved: true as const, windowStart: row.windowStart }
  },
})

/**
 * Give back an attempt `reserveDiscountCode` counted: the provider accepted
 * the code, or the checkout failed before the code was tried. A no-op once
 * the window it was reserved in has ended (a new window counts from zero).
 */
export const releaseDiscountCode = mutation({
  args: { userId: v.string(), windowStart: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, windowStart }) => {
    const row = await ctx.db.query('billingDiscountAttempts').withIndex('userId', q => q.eq('userId', userId)).first()
    if (row && row.windowStart === windowStart && row.refused > 0) {
      await ctx.db.patch('billingDiscountAttempts', row._id, { refused: row.refused - 1 })
    }
    return null
  },
})

/** Resolve a billing-provider customer id back to its auth user id (used by webhooks). */
export const userByCustomer = query({
  args: { customerId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { customerId }) => {
    const row = await ctx.db
      .query('billingEntitlements')
      .withIndex('customerId', q => q.eq('customerId', customerId))
      .first()
    return row?.userId ?? null
  },
})

/** Whether a member row's role — comma-separated when it holds several — names the owner. */
export function isOwnerRole(role: string): boolean {
  return role.split(',').some(entry => entry.trim() === 'owner')
}

/** The most workspaces of one owner a trial check reads: one owner with more is an operator, not a person. */
const OWNED_ENTITIES_CAP = 100

/**
 * Who stands behind a billing entity when it is a workspace, for the
 * provider customer it bills through: its name, whether it is a personal
 * workspace (the `personal-` slug the sign-in hook gives it, and no member
 * but its owner), its owner, and every workspace that owner owns — one trial
 * counts across them. `null` when the id is no workspace: a user entity
 * (`billTo: 'user'`), or whatever an app's own `resolveEntity` returns.
 */
export const entityProfile = query({
  args: { entityId: v.string() },
  returns: v.union(v.null(), v.object({
    name: v.string(),
    personal: v.boolean(),
    owner: v.union(v.null(), v.object({
      userId: v.string(),
      email: v.string(),
      name: v.string(),
      emailVerified: v.boolean(),
    })),
    ownedEntityIds: v.array(v.string()),
  })),
  handler: async (ctx, { entityId }) => {
    const id = ctx.db.normalizeId('organization', entityId)
    const workspace = id ? await ctx.db.get('organization', id) : null
    if (!workspace) return null
    // Two rows answer "only the owner": a personal workspace someone joined is shared.
    const members = await ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', entityId)).take(2)
    let ownerId: string | null = null
    for await (const member of ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', entityId))) {
      if (!isOwnerRole(member.role)) continue
      ownerId = member.userId
      break
    }
    const userId = ownerId ? ctx.db.normalizeId('user', ownerId) : null
    const user = userId ? await ctx.db.get('user', userId) : null
    const owned = ownerId
      ? (await ctx.db.query('member').withIndex('userId', q => q.eq('userId', ownerId)).take(OWNED_ENTITIES_CAP))
          .filter(member => isOwnerRole(member.role))
          .map(member => member.organizationId)
      : []
    return {
      name: workspace.name,
      personal: workspace.slug.startsWith('personal-') && members.length === 1 && ownerId !== null,
      owner: user ? { userId: ownerId!, email: user.email, name: user.name, emailVerified: user.emailVerified } : null,
      ownedEntityIds: owned.includes(entityId) ? owned : [entityId, ...owned],
    }
  },
})

/** The trial rows of one owner: a bounded read, since an owner holds few workspaces. */
function ownerTrials(ctx: MutationCtx, ownerUserId: string) {
  return ctx.db.query('billingTrials').withIndex('ownerUserId', q => q.eq('ownerUserId', ownerUserId)).take(OWNED_ENTITIES_CAP)
}

/**
 * Whether a checkout for this entity may offer its owner a trial, decided
 * and held in one transaction so two first checkouts of the same owner at
 * once can't both start one: no for an owner whose trial ran on any entity,
 * or who holds a trial checkout for another entity opened less than
 * `holdMs` ago. A yes holds the trial for this entity until a subscription
 * of it starts one (`markTrialUsed`) or the hold runs out.
 */
export const claimTrial = mutation({
  args: { ownerUserId: v.string(), entityId: v.string(), holdMs: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { ownerUserId, entityId, holdMs }) => {
    const now = Date.now()
    const rows = await ownerTrials(ctx, ownerUserId)
    if (rows.some(row => row.used || (row.entityId !== entityId && now - row.at < holdMs))) return false
    const own = rows.find(row => row.entityId === entityId)
    if (own) await ctx.db.patch('billingTrials', own._id, { at: now })
    else await ctx.db.insert('billingTrials', { ownerUserId, entityId, used: false, at: now })
    return true
  },
})

/** Record that an entity's subscription started its owner's one trial. Idempotent. */
export const markTrialUsed = mutation({
  args: { ownerUserId: v.string(), entityId: v.string() },
  returns: v.null(),
  handler: async (ctx, { ownerUserId, entityId }) => {
    const own = (await ownerTrials(ctx, ownerUserId)).find(row => row.entityId === entityId)
    if (own) await ctx.db.patch('billingTrials', own._id, { used: true, at: Date.now() })
    else await ctx.db.insert('billingTrials', { ownerUserId, entityId, used: true, at: Date.now() })
    return null
  },
})
