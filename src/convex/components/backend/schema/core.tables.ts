import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { WEBHOOK_NOTES } from '../../../core/webhook-notes.js'

/** How a webhook delivery ended, as the delivery log records it. */
export const vDeliveryOutcome = v.union(
  v.literal('ok'),
  v.literal('invalid_signature'),
  v.literal('unknown_type'),
  v.literal('handler_error'),
  v.literal('duplicate'),
  v.literal('oversized'),
  v.literal('missing_secret'),
  // A verified billing delivery the adapter could not read (the note holds the object id), or one whose entity was refused (S15): logged, never a claim.
  v.literal('unreadable'),
  v.literal('refused'),
  // A delivery whose signature verified and whose own signed time is outside the provider's window (Creem's `created_at`): tallied, never run.
  v.literal('stale'),
  // A request whose signature check failed to run, so nothing about it is known: tallied, never reported.
  v.literal('unverified'),
)

/** Why a delivery was answered as it was: one of the codes in `core/webhook-notes.ts`, never free text (S9). */
export const vWebhookNote = v.union(...WEBHOOK_NOTES.map(note => v.literal(note)))

/** One row of the webhook delivery log, as the log answers it: a delivery, or a tally of requests refused before any signature verified. */
export const vWebhookDeliveryRow = v.object({
  service: v.string(),
  deliveryId: v.string(),
  type: v.optional(v.string()),
  outcome: vDeliveryOutcome,
  note: v.optional(v.string()),
  /** The objects an `unreadable` billing delivery named, as `<type> <id>`, comma-separated. */
  objects: v.optional(v.string()),
  receivedAt: v.number(),
  count: v.optional(v.number()),
  replayedAt: v.optional(v.number()),
})

/**
 * The webhook delivery log (see `webhooks.ts`) — powers redelivery dedupe and
 * the DevTools Webhooks page, never a source of truth. A delivery whose
 * signature verified gets a row in `webhookDeliveries`, kept for its
 * provider's redelivery horizon (`expiresAt`; an `ok` row is the delivery's
 * claim, keyed `(service, deliveryId)`); a request
 * answered before any signature verified is counted in `webhookTallies`, one
 * row per service and outcome. `webhookTrims` held the 0.6 ring's next trim:
 * no longer written, its row deleted by the prune, the table dropped with
 * the 0.7 data migration.
 */
export const webhookTables = {
  webhookDeliveries: defineTable({
    service: v.string(),
    /** The provider delivery id (webhook-id / svix-id header), truncated. */
    deliveryId: v.string(),
    type: v.optional(v.string()),
    // The tallied outcomes stay in the union for rows written before they
    // were tallied; the trim ages them out with the rest.
    outcome: vDeliveryOutcome,
    note: v.optional(v.string()),
    /** The objects an `unreadable` billing delivery named, as `<type> <id>`, comma-separated: the doctor's finding. */
    objects: v.optional(v.string()),
    receivedAt: v.number(),
    /** When an administrator last asked the provider to send this delivery again (`replayWebhookDelivery`). */
    replayedAt: v.optional(v.number()),
    /**
     * When the prune deletes the row: its arrival plus its provider's
     * redelivery horizon. Absent on a row written before 0.7, which the
     * prune ages out 30 days after it arrived.
     */
    expiresAt: v.optional(v.number()),
    /**
     * Set while the claim's handlers run (an email delivery): until then a
     * second delivery of the id is answered `409`, and past it the claim
     * lapses and the next delivery takes it over. Cleared when it settles.
     */
    leaseUntil: v.optional(v.number()),
  })
    .index('receivedAt', ['receivedAt'])
    // The prune's order: expired rows by their expiry, and rows with none by arrival.
    .index('expiresAt', ['expiresAt', 'receivedAt'])
    .index('service_deliveryId', ['service', 'deliveryId'])
    // Dedupe's lookup: the delivery's `ok` row, whatever else it holds.
    .index('service_deliveryId_outcome', ['service', 'deliveryId', 'outcome'])
    // A service's rows of one outcome, newest last: the doctor's unreadable billing deliveries.
    .index('service_outcome_receivedAt', ['service', 'outcome', 'receivedAt']),
  webhookTallies: defineTable({
    service: v.string(),
    outcome: v.union(
      v.literal('invalid_signature'),
      v.literal('duplicate'),
      v.literal('oversized'),
      v.literal('missing_secret'),
      v.literal('stale'),
      v.literal('unverified'),
    ),
    /** The latest such request's delivery id header, truncated. */
    deliveryId: v.string(),
    type: v.optional(v.string()),
    note: v.optional(v.string()),
    /** Requests counted since the tally last went a day without one. */
    count: v.number(),
    /** When the latest one arrived. */
    receivedAt: v.number(),
  })
    .index('service_outcome', ['service', 'outcome'])
    .index('receivedAt', ['receivedAt']),
  webhookTrims: defineTable({
    /** When the 0.6 ring's trim was due. Written no more. */
    dueAt: v.number(),
  }),
}

/**
 * The component's own housekeeping (see `maintenance.ts`): one row per
 * maintenance task, with when its latest pass started and finished and how
 * many rows it deleted. Health for DevTools, never a log.
 */
export const maintenanceTables = {
  maintenanceTasks: defineTable({
    task: v.string(),
    /** When the latest pass started. */
    startedAt: v.number(),
    /** When the latest finished pass finished; absent until one has. */
    finishedAt: v.optional(v.number()),
    /** Rows the latest finished pass deleted; absent for a task that cannot count them. */
    pruned: v.optional(v.number()),
    /** Rows deleted since the task first ran. */
    totalPruned: v.number(),
    /** The error that ended the latest pass early; absent when it ran to the end. */
    error: v.optional(v.string()),
    /** Where a task that walks a table in order stopped, for the next pass to go on from (the orphan sweep's `_creationTime`). */
    cursor: v.optional(v.number()),
  })
    .index('task', ['task']),
}

/**
 * The alerts the backend raised (`alerts.ts`): one row per alert and period,
 * so each fires once a day, or once a month for a monthly quota.
 */
export const monitoringTables = {
  monitoringAlerts: defineTable({
    /** The alert and its threshold: `email_quota:80`, `ai_spend`. */
    alert: v.string(),
    /** The period it fired for: `2026-10-27`, `2026-10`. */
    period: v.string(),
    at: v.number(),
  })
    .index('by_alert_and_period', ['alert', 'period'])
    .index('by_at', ['at']),
}
