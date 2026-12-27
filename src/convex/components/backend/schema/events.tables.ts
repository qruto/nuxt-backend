import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { vEventData } from '../../../email/notifications/rules.js'

/**
 * A value an event's `data` holds: flat, never an object. Shared by the
 * audit table and the component's audit functions (`audit.ts`).
 */
export { vEventData } from '../../../email/notifications/rules.js'

/** An event as the app hands it to the trail: every id resolved, no clock. */
export const vEventRow = v.object({
  type: v.string(),
  actorId: v.optional(v.string()),
  impersonatorId: v.optional(v.string()),
  subjectId: v.optional(v.string()),
  entityId: v.optional(v.string()),
  targetId: v.optional(v.string()),
  data: v.optional(vEventData),
})

/** An event as the app's `'event:recorded'` hook receives it: the row, its id and when it happened. */
export const vRecordedEvent = vEventRow.extend({ id: v.string(), at: v.number() })

/**
 * The audit trail (see `audit.ts`): one row per event on the shared event
 * path (`recordBackendEvent`), written once and never changed, but by an
 * account's erasure. Rows carry ids, never an address or a name: who acted
 * (`actorId`), the administrator behind an impersonated session
 * (`impersonatorId`), the account it is about (`subjectId`), the workspace
 * it happened in (`entityId`) and the thing acted on (`targetId`). The
 * maintenance pass deletes a row `AUDIT_EVENT_RETENTION_MS` (365 days)
 * after its `at`.
 */
export const auditTables = {
  auditEvents: defineTable({
    /** The event's type: a kind of the catalog (`src/convex/events/catalog.ts`), or the app's own under `app.`. */
    type: v.string(),
    actorId: v.optional(v.string()),
    impersonatorId: v.optional(v.string()),
    subjectId: v.optional(v.string()),
    entityId: v.optional(v.string()),
    targetId: v.optional(v.string()),
    data: v.optional(vEventData),
    /** When it happened, epoch ms: when it was recorded, unless it was recorded late (`LateRecord`). */
    at: v.number(),
  })
    // Every event, newest first (the administrators' view), and the
    // retention sweep.
    .index('at', ['at'])
    // An account's own activity, and its erasure.
    .index('subjectId_at', ['subjectId', 'at'])
    // A workspace's activity.
    .index('entityId_at', ['entityId', 'at'])
    // The first event of a kind for an account or a workspace: what ticks a
    // task of the activation checklist off.
    .index('type_subjectId', ['type', 'subjectId'])
    .index('type_entityId', ['type', 'entityId'])
    // An erased account's rows as actor, and behind someone else's session.
    .index('actorId', ['actorId'])
    .index('impersonatorId', ['impersonatorId']),
}

/**
 * The growth funnel (see `funnel.ts`). The counts
 * themselves live in the nested `funnelCounts` aggregate, keyed by step,
 * dimension, value and sign-up week, under ids that name no account, so an
 * erasure that deletes the rows here keeps every count.
 * - `funnelPeople`: one row per account the funnel counts: its sign-up
 *   week, how it was attributed (invite, first campaign, referral code,
 *   first promotion, its answer to "How did you hear about us?" and the
 *   free text of an "Other" answer), the steps it reached and the last week
 *   it was active. Deleted with the account.
 * - `funnelValues`: each value a dimension was attributed, with how many
 *   people it was attributed to; the report lists the `FUNNEL_VALUES_MAX`
 *   with the most people and folds the rest into "Everything else".
 * - `experiments`, `experimentKinds` and `experimentExposures`: 0.6's A/B
 *   experiments, which 0.7 removed. Declared only until the 0.7.0 package
 *   migrations of the same names have deleted their rows (and the counts
 *   `funnelCounts` kept under `experiment:<key>`), so the migrations read
 *   them and a push onto a deployment that holds them passes. An account's
 *   erasure still deletes its exposures meanwhile. Kept while an app can come from 0.6.
 */
/** A campaign link's UTM values, as the first-touch claim takes them. */
export const vCampaignTouch = v.object({
  source: v.optional(v.string()),
  medium: v.optional(v.string()),
  campaign: v.optional(v.string()),
  term: v.optional(v.string()),
  content: v.optional(v.string()),
})

/** Where an account stands with "How did you hear about us?", and how it was attributed. */
export const vSourceView = v.object({
  asked: v.boolean(),
  answer: v.union(v.string(), v.null()),
  campaign: v.union(v.string(), v.null()),
})

export const funnelTables = {
  funnelPeople: defineTable({
    userId: v.string(),
    signedUpAt: v.number(),
    /** The sign-up week (Monday 00:00 UTC): every step of the account counts in it. */
    week: v.number(),
    invite: v.optional(v.string()),
    campaign: v.optional(v.string()),
    referral: v.optional(v.string()),
    promotion: v.optional(v.string()),
    answer: v.optional(v.string()),
    /** The free text of an "Other" answer. */
    detail: v.optional(v.string()),
    /** When the account answered or skipped the question: it is never asked again. */
    answeredAt: v.optional(v.number()),
    activatedAt: v.optional(v.number()),
    trialAt: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    /** The last week the account was counted active in. */
    activeWeek: v.optional(v.number()),
  })
    .index('userId', ['userId'])
    // The latest "Other" answers, for the Growth view.
    .index('answer_answeredAt', ['answer', 'answeredAt']),
  funnelValues: defineTable({
    dimension: v.string(),
    value: v.string(),
    /** How many people were attributed to it: the report's rank. Absent on a row from before it was kept. */
    people: v.optional(v.number()),
  })
    .index('dimension_value', ['dimension', 'value'])
    .index('dimension_people', ['dimension', 'people']),
  /** @deprecated Read by nothing since 0.7; emptied by a 0.7.0 package migration. Kept while an app can come from 0.6. */
  experiments: defineTable({
    key: v.string(),
    variants: v.array(v.string()),
    by: v.union(v.literal('user'), v.literal('workspace')),
    goal: v.optional(v.string()),
    guardrails: v.array(v.string()),
    startedAt: v.number(),
  }).index('key', ['key']),
  /** @deprecated Read by nothing since 0.7; emptied by a 0.7.0 package migration. Kept while an app can come from 0.6. */
  experimentKinds: defineTable({
    kind: v.string(),
    experiment: v.string(),
  })
    .index('kind', ['kind'])
    .index('experiment', ['experiment']),
  /** @deprecated Read since 0.7 by an account's export and erasure only; emptied by a 0.7.0 package migration. Kept while an app can come from 0.6. */
  experimentExposures: defineTable({
    experiment: v.string(),
    /** The account the variant belongs to, or the workspace for an experiment `by: 'workspace'`. */
    subject: v.string(),
    /** The account that saw it; dropped when that account is erased. */
    userId: v.optional(v.string()),
    variant: v.string(),
    at: v.number(),
  })
    .index('experiment_subject', ['experiment', 'subject'])
    .index('subject', ['subject'])
    .index('userId', ['userId']),
}
