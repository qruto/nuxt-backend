import { v } from 'convex/values'
import { internal } from './_generated/api.js'
import type { Doc } from './_generated/dataModel.js'
import { internalMutation, type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import type { WebhookNote } from '../../core/webhook-notes.js'
import { vDeliveryOutcome, vWebhookDeliveryRow, vWebhookNote } from './schema.js'

/**
 * Webhook delivery log — never a source of truth. Every request on
 * `/billing/events` and `/email/events` is recorded with its outcome, which
 * holds each delivery's claim (S7), the DevTools Webhooks page and the
 * playground's webhook feed (`listRecent`). How depends on whether the
 * request proved who sent it:
 *
 * - A delivery whose signature verified (`ok`, `unknown_type`,
 *   `handler_error`, `unreadable`, `refused`) gets a row of its own, kept
 *   past its provider's redelivery horizon ({@link MIN_RETENTION_MS}, S8): an
 *   `ok` row is the delivery's claim, so a redelivery of its id within that
 *   time is answered as a duplicate, however many deliveries came between.
 *   A billing delivery is claimed in the transaction that applies it
 *   (`pipeline.applyDelivery`); an email delivery by {@link claim}, under a
 *   lease while its handlers run, settled by {@link settle}. Recording any
 *   other row is an insert and reads nothing, so concurrent deliveries do
 *   not contend. A cron (`webhook log prune`) deletes what has expired.
 * - A request answered before any signature verified — refused for a missing
 *   secret, an oversized body or a bad signature, or answered as a
 *   `duplicate` of a processed id — is counted per service and outcome
 *   instead, keeping the latest one's id. Anyone can send one, so a flood of
 *   them neither grows the log nor holds a row a verified delivery would need
 *   (and with it the dedupe of its redelivery).
 *
 * A note is one of the package's codes, never an error's message (S9).
 */

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How many days each sender sends a delivery again, by hand or on its
 * own, so its claim must outlive that (S8). Read 2026-12-15:
 *
 * - Polar redelivers an event for 90 days, with its `webhook-id`, whether
 *   it was delivered or not (polar.sh/docs/integrate/webhooks/delivery).
 * - Stripe retries for three days, and its CLI resends an event up to 30
 *   days after it was created (docs.stripe.com/webhooks).
 * - Dodo and Resend deliver through Svix, which retries for about 27
 *   hours; neither says how late a delivery can be replayed by hand,
 *   which {@link MIN_RETENTION_MS} covers.
 * - Creem's deliveries are refused 24 hours after their signed time
 *   (`providers/creem/webhook.ts`), and a resend carries a new id.
 */
export const RETENTION_DAYS = { polar: 90, stripe: 30, dodo: 2, creem: 1, resend: 2 } as const

/** Who sends a service's deliveries: a billing provider, or the email provider. */
export type DeliverySender = keyof typeof RETENTION_DAYS

/**
 * The shortest a verified delivery's row, and with it its claim, is kept
 * after it was received: longer where its provider redelivers for longer
 * ({@link RETENTION_DAYS}, Polar's 90 days), and pruned by age alone, never
 * by a row count, so no burst pushes a claim out. Also how long a row
 * written before 0.7, with no expiry, is kept.
 */
const MIN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * How long an email delivery's claim holds while its handlers run: longer
 * than an action may run (10 minutes), so a live run is never taken over.
 */
const LEASE_MS = 15 * 60 * 1000

/** Rows one prune deletes before it hands the rest to a fresh transaction. */
const TRIM_BATCH = 500

/** The most rows `listRecent` serves. */
const FEED_CAP = 200

/** A tally starts counting afresh after a day without a request of its kind. */
const TALLY_WINDOW_MS = 24 * 60 * 60 * 1000

/** How much of each caller-supplied string a row keeps. */
const DELIVERY_ID_LIMIT = 128
const TYPE_LIMIT = 128
const OBJECTS_LIMIT = 500

/** Rows `listRecent` serves when no limit is given. */
const DEFAULT_FEED_SIZE = 50

type DeliveryOutcome = Doc<'webhookDeliveries'>['outcome']
type TalliedOutcome = Doc<'webhookTallies'>['outcome']

const TALLIED_OUTCOMES: ReadonlySet<DeliveryOutcome> = new Set<TalliedOutcome>(['missing_secret', 'oversized', 'invalid_signature', 'duplicate', 'stale', 'unverified'])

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

/**
 * When a row that arrives `now` expires: its sender's horizon. A row of a
 * service whose sender is not named (a billing row recorded outside the
 * pipeline) gets the longest, so no claim expires early.
 */
function expiryOf(service: string, sender: DeliverySender | undefined, now: number): number {
  const days = sender ? RETENTION_DAYS[sender] : service === 'email' ? RETENTION_DAYS.resend : Math.max(...Object.values(RETENTION_DAYS))
  return now + Math.max(days * DAY_MS, MIN_RETENTION_MS)
}

interface Entry {
  service: string
  deliveryId: string
  type?: string
  note?: WebhookNote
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
    note,
  }
}

/** Log one verified delivery in the caller's transaction: an `ok` row is its claim (the billing pipeline's `applyDelivery`). */
export async function logDelivery(ctx: MutationCtx, entry: Entry & { outcome: Exclude<DeliveryOutcome, TalliedOutcome>, sender: DeliverySender, objects?: string }, now: number): Promise<void> {
  const { outcome, sender, objects, ...rest } = entry
  await ctx.db.insert('webhookDeliveries', {
    ...clipped(rest),
    ...(objects === undefined ? {} : { objects: clip(objects, OBJECTS_LIMIT) }),
    outcome,
    receivedAt: now,
    expiresAt: expiryOf(rest.service, sender, now),
  })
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
    note: v.optional(vWebhookNote),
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
    await ctx.db.insert('webhookDeliveries', { ...entry, outcome, receivedAt: now, expiresAt: expiryOf(service, undefined, now) })
    return null
  },
})

/** A delivery's sender, as {@link RETENTION_DAYS} names it. */
const vSender = v.union(v.literal('polar'), v.literal('stripe'), v.literal('dodo'), v.literal('creem'), v.literal('resend'))

/**
 * What {@link claim} answers: the delivery is the caller's to run, with the
 * lease it holds, was run already, or is running now.
 */
const vClaim = v.union(
  v.object({ status: v.literal('claimed'), lease: v.number() }),
  v.object({ status: v.literal('duplicate') }),
  v.object({ status: v.literal('in_flight') }),
)

/**
 * Claim a verified delivery by its signed id, in one transaction, before
 * any of it runs (S7): an `ok` row under a lease. A delivery settled `ok`
 * is a `duplicate`; one whose lease holds is `in_flight`, so a second
 * delivery of a running id never runs beside it. A lapsed lease (its run
 * died) is taken over. The email route claims here; a billing delivery is
 * claimed by the transaction that applies it.
 */
export const claim = internalMutation({
  args: { service: v.string(), deliveryId: v.string(), type: v.optional(v.string()), sender: vSender },
  returns: vClaim,
  handler: async (ctx, { service, deliveryId, type, sender }) => {
    const now = Date.now()
    const held = await claimOf(ctx, service, deliveryId)
    const lease = now + LEASE_MS
    if (held) {
      if (held.leaseUntil === undefined) return { status: 'duplicate' as const }
      if (held.leaseUntil > now) return { status: 'in_flight' as const }
      await ctx.db.patch('webhookDeliveries', held._id, { leaseUntil: lease })
      return { status: 'claimed' as const, lease }
    }
    await ctx.db.insert('webhookDeliveries', {
      ...clipped({ service, deliveryId, type }),
      outcome: 'ok',
      receivedAt: now,
      expiresAt: expiryOf(service, sender, now),
      leaseUntil: lease,
    })
    return { status: 'claimed' as const, lease }
  },
})

/**
 * Settle a delivery {@link claim} leased, by the lease the claim answered:
 * `ok` keeps the claim, anything else gives it up, so the provider's retry
 * runs the delivery again. Its type and note are the run's. Nothing for an
 * id no lease holds, nor for a lease taken over since: a run that outlived
 * its lease no longer holds the claim, and only its taker settles it.
 */
export const settle = mutation({
  args: {
    service: v.string(),
    deliveryId: v.string(),
    lease: v.number(),
    outcome: v.union(v.literal('ok'), v.literal('unknown_type'), v.literal('handler_error')),
    type: v.optional(v.string()),
    note: v.optional(vWebhookNote),
  },
  returns: v.null(),
  handler: async (ctx, { service, deliveryId, lease, outcome, type, note }): Promise<null> => {
    const held = await claimOf(ctx, service, deliveryId)
    if (!held || held.leaseUntil !== lease) return null
    const entry = clipped({ service, deliveryId, type, note })
    await ctx.db.patch('webhookDeliveries', held._id, { outcome, type: entry.type ?? held.type, note: entry.note, leaseUntil: undefined })
    return null
  },
})

/**
 * Delete the rows whose time is up, oldest expiry first, a batch per
 * transaction: a row expires its provider's horizon after it arrived,
 * and a row written before 0.7, with no expiry, 30 days after. It reads
 * only rows far older than any delivery being recorded, so it never
 * conflicts with one. The cron runs it hourly; a backlog carries on in a
 * fresh transaction. Also clears the schedule row the 0.6 ring trim left
 * (`webhookTrims`).
 */
export const trim = internalMutation({
  args: {},
  returns: v.null(),
  // Annotated: the body schedules this same function, which TypeScript
  // cannot infer through.
  handler: async (ctx): Promise<null> => {
    const now = Date.now()
    const expired = await ctx.db
      .query('webhookDeliveries')
      .withIndex('expiresAt', q => q.gte('expiresAt', 0).lt('expiresAt', now))
      .take(TRIM_BATCH)
    const legacy = expired.length < TRIM_BATCH
      ? await ctx.db
          .query('webhookDeliveries')
          .withIndex('expiresAt', q => q.eq('expiresAt', undefined).lt('receivedAt', now - MIN_RETENTION_MS))
          .take(TRIM_BATCH - expired.length)
      : []
    for (const row of [...expired, ...legacy]) await ctx.db.delete('webhookDeliveries', row._id)
    for (const left of await ctx.db.query('webhookTrims').take(10)) await ctx.db.delete('webhookTrims', left._id)
    if (expired.length + legacy.length === TRIM_BATCH) await ctx.scheduler.runAfter(0, internal.webhooks.trim, {})
    return null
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
    ...('objects' in doc && doc.objects !== undefined ? { objects: doc.objects } : {}),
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
  returns: v.array(vWebhookDeliveryRow),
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
