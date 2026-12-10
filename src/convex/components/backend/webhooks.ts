import { v } from 'convex/values'
import { internal } from './_generated/api.js'
import type { Doc } from './_generated/dataModel.js'
import { internalMutation, type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import { vDeliveryOutcome } from './schema.js'

/**
 * Webhook delivery log — never a source of truth. Every request on
 * `/billing/events` and `/email/events` is recorded with its outcome, which
 * powers redelivery dedupe (`find`), the DevTools Webhooks page and the
 * playground's webhook feed (`listRecent`). How depends on whether the request
 * proved who sent it:
 *
 * - A delivery whose signature verified (`ok`, `unknown_type`,
 *   `handler_error`, `unreadable`, `refused`) gets a row of its own,
 *   kept {@link RETENTION_MS}: an `ok` row is the delivery's claim, so a
 *   provider's redelivery within those 30 days finds it (Stripe resends
 *   for up to three days, Polar's and Dodo's retries span about a day).
 *   Recording one is an insert and reads nothing, so concurrent deliveries
 *   do not contend. A cron (`webhook log prune`) deletes what is older.
 * - A request answered before any signature verified — refused for a missing
 *   secret, an oversized body or a bad signature, or answered as a
 *   `duplicate` of a processed id — is counted per service and outcome
 *   instead, keeping the latest one's id. Anyone can send one, so a flood of
 *   them neither grows the log nor holds a row a verified delivery would need
 *   (and with it the dedupe of its redelivery).
 */

/** How long a verified delivery's row, and with it a claim, is kept. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** Rows one prune deletes before it hands the rest to a fresh transaction. */
const TRIM_BATCH = 500

/** The most rows `listRecent` serves. */
const FEED_CAP = 200

/** A tally starts counting afresh after a day without a request of its kind. */
const TALLY_WINDOW_MS = 24 * 60 * 60 * 1000

/** How much of each caller-supplied string a row keeps. */
const DELIVERY_ID_LIMIT = 128
const TYPE_LIMIT = 128
const NOTE_LIMIT = 500

/** Rows `listRecent` serves when no limit is given. */
const DEFAULT_FEED_SIZE = 50

type DeliveryOutcome = Doc<'webhookDeliveries'>['outcome']
type TalliedOutcome = Doc<'webhookTallies'>['outcome']

const TALLIED_OUTCOMES: ReadonlySet<DeliveryOutcome> = new Set<TalliedOutcome>(['missing_secret', 'oversized', 'invalid_signature', 'duplicate', 'stale'])

/** Answered before any signature verified: counted, never logged one by one. */
function isTallied(outcome: DeliveryOutcome): outcome is TalliedOutcome {
  return TALLIED_OUTCOMES.has(outcome)
}

/** `value` cut to `limit` UTF-16 units, never between the halves of a surrogate pair. */
function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  const last = value.charCodeAt(limit - 1)
  return value.slice(0, last >= 0xD800 && last <= 0xDBFF ? limit - 1 : limit)
}

interface Entry {
  service: string
  deliveryId: string
  type?: string
  note?: string
}

/**
 * Count one request answered before any signature verified. Requests of one
 * kind share a row, so a flood of them contends only with itself — never with
 * a verified delivery, which never reads a tally.
 */
async function tally(ctx: MutationCtx, entry: Entry, outcome: TalliedOutcome, now: number): Promise<void> {
  const existing = await ctx.db
    .query('webhookTallies')
    .withIndex('service_outcome', q => q.eq('service', entry.service).eq('outcome', outcome))
    .first()
  if (!existing) {
    await ctx.db.insert('webhookTallies', { ...entry, outcome, count: 1, receivedAt: now })
    return
  }
  const count = now - existing.receivedAt > TALLY_WINDOW_MS ? 1 : existing.count + 1
  // `type` and `note` are the latest request's: an absent one clears the field.
  await ctx.db.patch('webhookTallies', existing._id, { ...entry, count, receivedAt: now })
}

/** An entry clipped to what a row keeps: the id and the type come off a request, so neither is trusted to be short. */
function clipped({ service, deliveryId, type, note }: Entry): Entry {
  return {
    service,
    deliveryId: clip(deliveryId, DELIVERY_ID_LIMIT),
    type: type === undefined ? undefined : clip(type, TYPE_LIMIT),
    note: note === undefined ? undefined : clip(note, NOTE_LIMIT),
  }
}

/** Log one verified delivery in the caller's transaction: an `ok` row is its claim (the billing pipeline's `applyDelivery`). */
export async function logDelivery(ctx: MutationCtx, entry: Entry & { outcome: Exclude<DeliveryOutcome, TalliedOutcome> }, now: number): Promise<void> {
  const { outcome, ...rest } = entry
  await ctx.db.insert('webhookDeliveries', { ...clipped(rest), outcome, receivedAt: now })
}

/** The claim of a delivery: its `ok` row, matched the way `record` stores the id, or `null`. */
export function claimOf(ctx: { db: QueryCtx['db'] }, service: string, deliveryId: string) {
  return ctx.db
    .query('webhookDeliveries')
    .withIndex('service_deliveryId_outcome', q => q.eq('service', service).eq('deliveryId', clip(deliveryId, DELIVERY_ID_LIMIT)).eq('outcome', 'ok'))
    .first()
}

export const record = mutation({
  args: {
    service: v.string(),
    deliveryId: v.string(),
    type: v.optional(v.string()),
    outcome: vDeliveryOutcome,
    note: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { service, deliveryId, type, outcome, note }): Promise<null> => {
    const now = Date.now()
    // The id and type come straight off the request — a header and the body
    // of a delivery not yet verified — so neither is trusted to be short.
    const entry = clipped({ service, deliveryId, type, note })
    if (isTallied(outcome)) {
      await tally(ctx, entry, outcome, now)
      return null
    }
    await ctx.db.insert('webhookDeliveries', { ...entry, outcome, receivedAt: now })
    return null
  },
})

/**
 * Delete the rows older than {@link RETENTION_MS}, oldest first, a batch
 * per transaction: it reads only rows far older than any delivery being
 * recorded, so it never conflicts with one. The cron runs it hourly; a
 * backlog carries on in a fresh transaction. Also clears the schedule row
 * the 0.6 ring trim left (`webhookTrims`).
 */
export const trim = internalMutation({
  args: {},
  returns: v.null(),
  // Annotated: the body schedules this same function, which TypeScript
  // cannot infer through.
  handler: async (ctx): Promise<null> => {
    const stale = await ctx.db
      .query('webhookDeliveries')
      .withIndex('receivedAt', q => q.lt('receivedAt', Date.now() - RETENTION_MS))
      .take(TRIM_BATCH)
    for (const row of stale) await ctx.db.delete('webhookDeliveries', row._id)
    for (const left of await ctx.db.query('webhookTrims').take(10)) await ctx.db.delete('webhookTrims', left._id)
    if (stale.length === TRIM_BATCH) await ctx.scheduler.runAfter(0, internal.webhooks.trim, {})
    return null
  },
})

/** Was this delivery id already fully processed? (Dedupe peek — `ok` only.) */
export const find = query({
  args: { service: v.string(), deliveryId: v.string() },
  returns: v.union(v.object({ outcome: vDeliveryOutcome, receivedAt: v.number() }), v.null()),
  handler: async (ctx, { service, deliveryId }) => {
    // Matched the way `record` stores it.
    const id = clip(deliveryId, DELIVERY_ID_LIMIT)
    const row = await claimOf(ctx, service, deliveryId)
      ?? await ctx.db
        .query('webhookDeliveries')
        .withIndex('service_deliveryId', q => q.eq('service', service).eq('deliveryId', id))
        .order('desc')
        .first()
    return row ? { outcome: row.outcome, receivedAt: row.receivedAt } : null
  },
})

/** A log row, or a tally standing for `count` requests. */
function feedRow(doc: Doc<'webhookDeliveries'> | Doc<'webhookTallies'>) {
  return {
    service: doc.service,
    deliveryId: doc.deliveryId,
    outcome: doc.outcome,
    receivedAt: doc.receivedAt,
    ...(doc.type === undefined ? {} : { type: doc.type }),
    ...(doc.note === undefined ? {} : { note: doc.note }),
    ...('count' in doc ? { count: doc.count } : {}),
    ...('replayedAt' in doc && doc.replayedAt !== undefined ? { replayedAt: doc.replayedAt } : {}),
  }
}

/** The feed size asked for, kept to a whole number within the feed cap. */
function feedSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_FEED_SIZE
  return Math.min(Math.max(Math.trunc(limit), 0), FEED_CAP)
}

/**
 * Recent deliveries, newest first (the DevTools / playground feed). Each
 * tally is one row, at the time of its latest request, with `count`.
 */
export const listRecent = query({
  args: { limit: v.optional(v.number()) },
  returns: v.array(v.object({
    service: v.string(),
    deliveryId: v.string(),
    type: v.optional(v.string()),
    outcome: vDeliveryOutcome,
    note: v.optional(v.string()),
    receivedAt: v.number(),
    count: v.optional(v.number()),
    replayedAt: v.optional(v.number()),
  })),
  handler: async (ctx, { limit }) => {
    const size = feedSize(limit)
    const rows = await ctx.db.query('webhookDeliveries').withIndex('receivedAt').order('desc').take(size)
    const tallies = await ctx.db.query('webhookTallies').withIndex('receivedAt').order('desc').take(size)
    // Tallies first, so a tie keeps one ahead of a row: a duplicate is always
    // answered after the delivery it repeats.
    return [...tallies, ...rows]
      .sort((a, b) => b.receivedAt - a.receivedAt)
      .slice(0, size)
      .map(feedRow)
  },
})

/** The newest verified row of one delivery: what a replay asks the provider to send again. */
async function newestRow(ctx: { db: QueryCtx['db'] }, service: string, deliveryId: string) {
  return await ctx.db
    .query('webhookDeliveries')
    .withIndex('service_deliveryId', q => q.eq('service', service).eq('deliveryId', clip(deliveryId, DELIVERY_ID_LIMIT)))
    .order('desc')
    .first()
}

/**
 * One delivery of the log, by its service and provider id: its type and
 * outcome, and when it was last replayed. `null` for an id the log does
 * not hold, a request counted before its signature verified included:
 * only a verified delivery can be replayed.
 */
export const entry = query({
  args: { service: v.string(), deliveryId: v.string() },
  returns: v.union(v.object({ type: v.optional(v.string()), outcome: vDeliveryOutcome, receivedAt: v.number(), replayedAt: v.optional(v.number()) }), v.null()),
  handler: async (ctx, { service, deliveryId }) => {
    const row = await newestRow(ctx, service, deliveryId)
    if (!row) return null
    return { ...(row.type === undefined ? {} : { type: row.type }), outcome: row.outcome, receivedAt: row.receivedAt, ...(row.replayedAt === undefined ? {} : { replayedAt: row.replayedAt }) }
  },
})

/**
 * Stamp a delivery the provider was asked to send again: its newest row
 * gets `replayedAt`. Answers the time, or `null` when the log no longer
 * holds it (trimmed between the ask and the stamp).
 */
export const markReplayed = mutation({
  args: { service: v.string(), deliveryId: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { service, deliveryId }) => {
    const row = await newestRow(ctx, service, deliveryId)
    if (!row) return null
    const at = Date.now()
    await ctx.db.patch('webhookDeliveries', row._id, { replayedAt: at })
    return at
  },
})
