import { v } from 'convex/values'
import { components, internal } from './_generated/api.js'
import type { Doc, TableNames } from './_generated/dataModel.js'
import { internalMutation, type MutationCtx, query } from './_generated/server.js'
import { logBackend } from '../../core/log.js'
import { vBillingProvider } from './schema.js'
import { lapseHolds, WELCOME_RETENTION_MS } from './billing.js'
import { dropStream } from './ai.js'
import { SECRET_OUTBOX_TTL_MS } from './email.js'
import { checksIn, scheduleHeartbeat } from './monitoring.js'
import { pruneJoins, retryMirrors, WAITLIST_DECLINE_RETENTION_MS, WAITLIST_JOIN_TTL_MS, WAITLIST_MIRROR_RETRY_MS } from './waitlist.js'
import { MEMBER_TICKET_RETENTION_MS } from './access.js'
import { dropPartsOf, ENDED_KEY_RETENTION_MS, noteLastUse, REPLY_RETENTION_MS } from './apiKeys.js'
import { UNCLAIMED_FILE_MS } from '../../data/files.js'
import { INBOUND_RETENTION_MS, REPLY_ADDRESS_RETENTION_MS } from '../../email/inbound/rules.js'
import { GUEST_TRIES_RETENTION_MS, JOB_RETENTION_MS } from './jobs.js'
import { ALERT_RETENTION_MS } from './alerts.js'
import { AI_COST_RETENTION_MS } from './costs.js'
import { keepSignedInBefore, KNOWN_DEVICE_RETENTION_MS } from './devices.js'
import { dropSessionDevices } from './push.js'
import { LIFTED_SUPPRESSION_RETENTION_MS } from './suppressions.js'
import { pruneExpired, sweepUnclaimed, sweepUploads } from './storage.js'
import { ANNOUNCEMENT_RETENTION_MS, pruneAnnouncements } from './announcements.js'
import { LIFECYCLE_RUN_RETENTION_MS, pruneLifecycleRuns } from './lifecycle.js'
import { NOTIFICATION_READ_RETENTION_MS, NOTIFICATION_UNREAD_RETENTION_MS } from '../../email/notifications/rules.js'
import { pruneDecisions } from './reports.js'
import { reviveRunner } from './pipeline.js'
import { dropEventDeliveries, outgoingLogEnd } from './outgoing.js'

/**
 * The component's own housekeeping. Its cron (`crons.ts`) starts a pass every
 * hour; each task deletes what it no longer needs in batches of at most
 * {@link MAINTENANCE_BATCH} rows. A pass is one chain: its sweep runs the
 * tasks one after another while its transaction has room, and hands the
 * rest to a fresh one when a task has more left or the room runs low. A
 * quiet deployment's pass is a single call, and no two of its sweeps write
 * `maintenanceTasks` at once. A pass's cutoff is fixed when it starts, so a
 * pass always ends. The app schedules nothing for it: mounting the component
 * is enough.
 *
 * Each task's latest pass is kept in `maintenanceTasks` (started, finished,
 * rows deleted, the error that stopped it), which `status` serves to
 * DevTools. A batch runs as a subtransaction: one that throws rolls back on
 * its own, is logged, and ends its task's pass, so the lock is released and
 * the next pass tries again; a row that cannot be deleted is skipped.
 *
 * The pass checks in to its monitor once its last task finishes
 * ({@link MAINTENANCE_JOB}): `ok`, or `error` when a task recorded a
 * failure. A pass that never finishes, or a cron that stops, never checks
 * in, which the monitor reports as a missed run.
 */

/** Rows one maintenance transaction deletes at most, before it hands the rest to a fresh one. */
export const MAINTENANCE_BATCH = 200

/** How often the cron starts a pass. */
export const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000

/**
 * The cron job, and the monitor it checks in to (`backend-maintenance`)
 * once every task of a pass has finished: `error` when one of them failed,
 * and nothing at all when the pass never finishes, a missed run.
 */
export const MAINTENANCE_JOB = 'backend maintenance'

/** An expired session is deleted this long after it expired. */
const EXPIRED_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000

/**
 * An expired verification (a sign-in code, an email change) is deleted this
 * long after it expired; until then a late attempt still reads as expired
 * rather than unknown.
 */
const EXPIRED_VERIFICATION_RETENTION_MS = 60 * 60 * 1000

/**
 * A rate-limit counter (Better Auth's own limiter, when an app turns it on)
 * is deleted after this long without a request. A custom rule with a longer
 * window starts afresh after a day without requests.
 */
const IDLE_RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000

/**
 * A request still `reserved` (or `streaming`) this long after it was created is
 * deleted. Its stream's release never ran. The credit reservation it stood for
 * has long expired on the billing side, and holds no balance past its TTL.
 */
const STUCK_AI_REQUEST_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/**
 * A sent email's record (status, recipients, body) is deleted this long
 * after it was finalized: delivered, bounced, failed or cancelled. An app
 * changes it with `defineBackend({ email: { retention } })`.
 */
export const EMAIL_RECORD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/**
 * An email record that never reached a final status (no delivery event
 * arrived) is deleted this long after it was created. An app changes it
 * with `defineBackend({ email: { retention } })`.
 */
export const ABANDONED_EMAIL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * An event of the audit trail is deleted this long after it was recorded:
 * a year of activity for the account it is about, its workspace and the
 * app's administrators.
 */
export const AUDIT_EVENT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000

/** An invitation is kept this long after it expired, so whoever sent it still sees it in their list. An unanswered one can still show as expired, and a settled one as accepted, rejected or canceled. */
const EXPIRED_INVITATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** Every status an invitation has. */
const INVITATION_STATUSES = ['pending', 'accepted', 'rejected', 'canceled'] as const

/** An export's record is deleted a day after it was made, its file with it if its expiry never ran; the export limit counts it until then. */
export const ACCOUNT_EXPORT_RETENTION_MS = 24 * 60 * 60 * 1000

/**
 * An erasure that stopped at a failing participant is kept this long for
 * an operator to run again, then deleted with the address it holds.
 */
export const FAILED_ERASURE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** A billing entity's deletion mark is kept this long after the erasure that set it. */
export const BILLING_DELETION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * California's automatic renewal law: the proof of a renewing
 * subscription's consent is kept three years, or one year after the
 * contract ended where that is later. A withdrawal's record is kept three,
 * and so is a cancellation from the cancel page.
 */
export const RENEWAL_CONSENT_RETENTION_MS = 3 * 365 * 24 * 60 * 60 * 1000
export const ENDED_CONTRACT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000

/** A consent proof whose checkout never started a subscription goes after two days: the checkout expired. */
const UNCONFIRMED_CONSENT_RETENTION_MS = 2 * 24 * 60 * 60 * 1000

/** Save offers and the lifecycle's once-marks are kept two years: longer than the one-offer-a-year rule and the annual reminder read them. */
export const LIFECYCLE_RECORD_RETENTION_MS = 2 * 365 * 24 * 60 * 60 * 1000

/**
 * A closed report or notice, and a decision with its appeal, are deleted this
 * long after they were closed or made. That is the 183 days a decision may be
 * appealed, then a year more. The year covers the appeal's answer, a dispute
 * settlement body and the yearly transparency report (DSA Art. 20(1), 21 and
 * 15). A decision whose appeal is still open waits for its answer.
 */
export const REPORT_RETENTION_MS = 548 * 24 * 60 * 60 * 1000

/** Decisions one batch reads at most: each also reads its appeal, its subject and the hashes it blocked. */
const DECISION_BATCH = 50

/** A pass that started this long ago without finishing is taken to have crashed, and the next one starts afresh. */
const STALE_PASS_MS = 6 * 60 * 60 * 1000

/** What a sweep keeps of its transaction before it runs another task's batch, past what the batch itself may use. */
const SWEEP_RESERVE = { bytesRead: 2 * 1024 * 1024, bytesWritten: 2 * 1024 * 1024, documentsRead: 1_000, documentsWritten: 500 }

/** One batch's outcome: rows deleted, and whether the task is done. */
interface Batch {
  pruned: number
  done: boolean
}

/**
 * What a batch leaves of the transaction's byte budget, for the pass's own
 * bookkeeping after it: a batch of large rows stops early rather than spend it.
 */
const BATCH_BYTES_RESERVE = 4 * 1024 * 1024

/**
 * The limits a batch runs under, half the platform's: whatever its rows
 * weigh, the sweep that runs it keeps room to record the pass and schedule
 * the next batch.
 */
export const BATCH_TRANSACTION_LIMITS = { bytesRead: 8 * 1024 * 1024, bytesWritten: 8 * 1024 * 1024, documentsRead: 16_000, documentsWritten: 8_000 }

/** Delete one row, unless `before` keeps it. One that cannot be deleted is logged and skipped. */
async function removeRow<Table extends TableNames>(ctx: MutationCtx, table: Table, row: Doc<Table>, before?: (row: Doc<Table>) => Promise<'kept' | undefined>): Promise<'pruned' | 'kept' | 'skipped'> {
  try {
    if (await before?.(row) === 'kept') return 'kept'
    await ctx.db.delete(table, row._id)
    return 'pruned'
  }
  catch (error) {
    logBackend('error', 'maintenance.task_failed', `Maintenance could not delete a ${table} row; it is skipped.`, error)
    return 'skipped'
  }
}

/**
 * Delete what `queries` yield from `table`, one after another, up to
 * {@link MAINTENANCE_BATCH} rows, stopping early while the transaction's
 * byte budget runs low; a row that cannot be deleted is skipped (and
 * logged). `before` runs first on each row, and answers `'kept'` for one it
 * moved out of the query's range instead. More may be left when the batch
 * stopped short, unless it got nothing out of the way: then the task stops
 * rather than read the same rows forever.
 */
async function remove<Table extends TableNames>(ctx: MutationCtx, table: Table, queries: Array<AsyncIterable<Doc<Table>>>, before?: (row: Doc<Table>) => Promise<'kept' | undefined>): Promise<Batch> {
  const rows = { pruned: 0, kept: 0, skipped: 0 }
  let seen = 0
  let cut = false
  for (const query of queries) {
    for await (const row of query) {
      rows[await removeRow(ctx, table, row, before)]++
      const metrics = await ctx.meta.getTransactionMetrics()
      cut = ++seen >= MAINTENANCE_BATCH || metrics.bytesRead.remaining < BATCH_BYTES_RESERVE || metrics.bytesWritten.remaining < BATCH_BYTES_RESERVE
      if (cut) break
    }
    if (cut) break
  }
  return { pruned: rows.pruned, done: !cut || rows.pruned + rows.kept === 0 }
}

/**
 * Whether a consent proof past its three years stays, and until when: a
 * running subscription's is looked at again in a year, an ended one's goes
 * a year after its end. A subscription no longer in the records (erased
 * with its account) ended before now, so its proof stays one year more, once.
 */
async function keepRunningConsent(ctx: MutationCtx, row: Doc<'billingRenewalConsents'>, now: number): Promise<'kept' | undefined> {
  const { subscriptionId } = row
  const found = subscriptionId === undefined
    ? []
    : await Promise.all(vBillingProvider.members.map(({ value: provider }) => ctx.db.query('billingSubscriptions').withIndex('provider_subscriptionId', q => q.eq('provider', provider).eq('subscriptionId', subscriptionId)).unique()))
  const subscription = found.find(entry => entry !== null)
  if (!subscription && row.keepUntil !== undefined) return
  const keepUntil = (subscription?.endedAt ?? now) + ENDED_CONTRACT_RETENTION_MS
  if (keepUntil <= now) return
  await ctx.db.patch('billingRenewalConsents', row._id, { keepUntil })
  return 'kept'
}

/**
 * The tasks, by name. Each deletes one batch of what is older than its
 * window, measured from `startedAt`, the pass's start.
 *
 * @internal
 */
export const MAINTENANCE_TASKS = {
  sessions: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'session', [ctx.db.query('session')
    .withIndex('expiresAt', q => q.lt('expiresAt', startedAt - EXPIRED_SESSION_RETENTION_MS))], async (row) => {
    await dropSessionDevices(ctx, row._id)
    return undefined
  }),

  verifications: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'verification', [ctx.db.query('verification')
    .withIndex('expiresAt', q => q.lt('expiresAt', startedAt - EXPIRED_VERIFICATION_RETENTION_MS))]),

  rateLimits: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'rateLimit', [ctx.db.query('rateLimit')
    .withIndex('lastRequest', q => q.lt('lastRequest', startedAt - IDLE_RATE_LIMIT_RETENTION_MS))]),

  aiRequests: async (ctx: MutationCtx, startedAt: number) => {
    const over = (['settled', 'released'] as const).map(status => ctx.db.query('aiRequests')
      .withIndex('status_deleteAt', q => q.eq('status', status).lt('deleteAt', startedAt)))
    const stuck = (['reserved', 'streaming'] as const).map(status => ctx.db.query('aiRequests')
      .withIndex('status_createdAt', q => q.eq('status', status).lt('createdAt', startedAt - STUCK_AI_REQUEST_RETENTION_MS)))
    return remove(ctx, 'aiRequests', [...over, ...stuck], row => dropStream(ctx, row))
  },

  invitations: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'invitation', INVITATION_STATUSES.map(status => ctx.db.query('invitation')
    .withIndex('status_expiresAt', q => q.eq('status', status).lt('expiresAt', startedAt - EXPIRED_INVITATION_RETENTION_MS)))),

  // A workspace's invite link, kept after its end as long, so its owner and whoever still holds it read that it ended.
  workspaceInviteLinks: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'workspaceInviteLinks', [ctx.db.query('workspaceInviteLinks')
    .withIndex('expiresAt', q => q.lt('expiresAt', startedAt - EXPIRED_INVITATION_RETENTION_MS))]),

  // A welcome grant's digest, a year on.
  welcomes: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingWelcomes', [ctx.db.query('billingWelcomes')
    .withIndex('at', q => q.lt('at', startedAt - WELCOME_RETENTION_MS))]),

  // The audit trail, a year back.
  auditEvents: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'auditEvents', [ctx.db.query('auditEvents')
    .withIndex('at', q => q.lt('at', startedAt - AUDIT_EVENT_RETENTION_MS))]),

  // Notifications: a read one 90 days after it was read, an unread one 365 days after it was recorded.
  notifications: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'notifications', [
    ctx.db.query('notifications').withIndex('readAt_at', q => q.gt('readAt', 0).lt('readAt', startedAt - NOTIFICATION_READ_RETENTION_MS)),
    ctx.db.query('notifications').withIndex('readAt_at', q => q.eq('readAt', undefined).lt('at', startedAt - NOTIFICATION_UNREAD_RETENTION_MS)),
  ]),

  // An announcement and its dismissals, 90 days after it expired.
  announcements: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => pruneAnnouncements(ctx, startedAt - ANNOUNCEMENT_RETENTION_MS, MAINTENANCE_BATCH),

  // A finished lifecycle run of a flow that may run again, 90 days on.
  lifecycleRuns: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => pruneLifecycleRuns(ctx, startedAt - LIFECYCLE_RUN_RETENTION_MS, MAINTENANCE_BATCH),

  // An export's file goes when its link expires; its record a day after it
  // was made, with the file when that expiry never ran.
  accountExports: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'accountExports', [ctx.db.query('accountExports')
    .withIndex('createdAt', q => q.lt('createdAt', startedAt - ACCOUNT_EXPORT_RETENTION_MS))], async (row) => {
    for (const part of await ctx.db.query('accountExportParts').withIndex('exportId', q => q.eq('exportId', row._id)).take(250)) {
      await ctx.storage.delete(part.storageId)
      await ctx.db.delete('accountExportParts', part._id)
    }
    if (row.storageId) await ctx.storage.delete(row.storageId)
  }),

  // An erasure that kept failing, past the window an operator has to run it again.
  failedErasures: async (ctx: MutationCtx, startedAt: number) => {
    const batch = await remove(ctx, 'accountErasures', [ctx.db.query('accountErasures')
      .withIndex('failedAt', q => q.gt('failedAt', 0).lt('failedAt', startedAt - FAILED_ERASURE_RETENTION_MS))])
    const appPart = await remove(ctx, 'accountErasureFailures', [ctx.db.query('accountErasureFailures')
      .withIndex('failedAt', q => q.lt('failedAt', startedAt - FAILED_ERASURE_RETENTION_MS))])
    batch.pruned += appPart.pruned
    batch.done &&= appPart.done
    if (batch.pruned > 0) logBackend('error', 'account.erasure_failed', `${batch.pruned} failed erasure(s) were dropped after ${FAILED_ERASURE_RETENTION_MS / 86_400_000} days without a retry.`)
    return batch
  },

  // A waitlist join whose code never checked is dropped after a day.
  waitlistJoins: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => pruneJoins(ctx, startedAt - WAITLIST_JOIN_TTL_MS),

  // A declined person's decision, a year after their entry went.
  waitlistDeclines: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'waitlistDeclines', [ctx.db.query('waitlistDeclines')
    .withIndex('by_creation_time', q => q.lt('_creationTime', startedAt - WAITLIST_DECLINE_RETENTION_MS))]),

  // A member ticket, 30 days after it ended: its link reads `unknown` from then on.
  memberTickets: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'accessInvites', [ctx.db.query('accessInvites')
    .withIndex('heldUntil', q => q.gt('heldUntil', 0).lt('heldUntil', startedAt - MEMBER_TICKET_RETENTION_MS))]),

  // An API key, 90 days after it was turned off or ran out, with its secrets.
  apiKeys: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'apiKeys', [
    ctx.db.query('apiKeys').withIndex('revokedAt', q => q.gt('revokedAt', 0).lt('revokedAt', startedAt - ENDED_KEY_RETENTION_MS)),
    ctx.db.query('apiKeys').withIndex('expiresAt', q => q.gt('expiresAt', 0).lt('expiresAt', startedAt - ENDED_KEY_RETENTION_MS)),
  ], async (row) => {
    await dropPartsOf(ctx, row._id)
    return undefined
  }),

  // A replaced API key secret once it stopped working: its last use stays on the key.
  apiKeySecrets: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'apiKeySecrets', [ctx.db.query('apiKeySecrets')
    .withIndex('expiresAt', q => q.gt('expiresAt', 0).lt('expiresAt', startedAt))], async (row) => {
    await noteLastUse(ctx, row)
    return undefined
  }),

  // The kept answer to an API write, a day after it.
  apiReplies: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'apiReplies', [ctx.db.query('apiReplies')
    .withIndex('at', q => q.lt('at', startedAt - REPLY_RETENTION_MS))]),

  // A launch-news contact left pending or drifting is written again; nothing is deleted.
  waitlistMirror: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => {
    await retryMirrors(ctx, startedAt - WAITLIST_MIRROR_RETRY_MS)
    return { pruned: 0, done: true }
  },

  // Uploads nobody claimed (a closed tab, a claim refused and rolled back),
  // a day after they arrived. Storage is walked in creation order from where
  // the last batch stopped, kept in the task's row, so a kept file is read
  // once and a backlog spreads over batches. The uploads that sent no file go
  // with them.
  files: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => {
    const row = await ctx.db.query('maintenanceTasks').withIndex('task', q => q.eq('task', 'files')).unique()
    const batch = await sweepUnclaimed(ctx, startedAt - UNCLAIMED_FILE_MS, row?.cursor ?? 0)
    if (row && batch.cursor !== row.cursor) await ctx.db.patch('maintenanceTasks', row._id, { cursor: batch.cursor })
    const uploads = await sweepUploads(ctx, startedAt - UNCLAIMED_FILE_MS)
    return { pruned: batch.pruned + uploads.pruned, done: batch.done && uploads.done }
  },

  // Files the app gave an end (`storage.expire`), once it passed: each
  // with its record, its served copy and its count.
  expiredFiles: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => pruneExpired(ctx, startedAt, MAINTENANCE_BATCH),

  // Credits a crashed run still holds, back on their balance once the hold lapsed.
  creditHolds: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => lapseHolds(ctx, startedAt, MAINTENANCE_BATCH),

  // The job queue's finished jobs, dead letters included, 30 days on. A
  // guest's done job stays counted in its browser's `guestTries`.
  jobs: async (ctx: MutationCtx, startedAt: number) => {
    const before = startedAt - JOB_RETENTION_MS
    return remove(ctx, 'jobs', (['done', 'failed', 'canceled'] as const).map(status => ctx.db.query('jobs')
      .withIndex('by_status_and_endedAt', q => q.eq('status', status).lt('endedAt', before))))
  },

  // A browser's used guest tries, a year after its last: the visitor cookie's lifetime.
  guestTries: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'guestTries', [ctx.db.query('guestTries')
    .withIndex('by_lastAt', q => q.lt('lastAt', startedAt - GUEST_TRIES_RETENTION_MS))]),

  // What AI cost per person per day, and the app's day totals, 90 days on: the Costs tab reads no further back.
  aiCosts: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'aiCosts', [ctx.db.query('aiCosts')
    .withIndex('by_day_and_who', q => q.lt('day', startedAt - AI_COST_RETENTION_MS))]),

  // What the safety classifier flagged, once the days the app keeps them (`moderation.log.ttl`) are over.
  aiFlags: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'aiFlags', [ctx.db.query('aiFlags')
    .withIndex('by_expiresAt', q => q.lt('expiresAt', startedAt))]),

  aiCostDays: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'aiCostDays', [ctx.db.query('aiCostDays')
    .withIndex('by_day_and_shard', q => q.lt('day', startedAt - AI_COST_RETENTION_MS))]),

  // The devices an account signed in from, a year after each was last seen; the last leaves a bare row.
  knownDevices: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'knownDevices', [ctx.db.query('knownDevices')
    .withIndex('lastSeenAt', q => q.lt('lastSeenAt', startedAt - KNOWN_DEVICE_RETENTION_MS))], async row => keepSignedInBefore(ctx, row)),

  // Connected apps: a request once it ran out, a connection and a pair of tokens at their end.
  agentRequests: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'agentRequests', [ctx.db.query('agentRequests')
    .withIndex('by_expiresAt', q => q.lt('expiresAt', startedAt))]),
  agentConnections: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'agentConnections', [ctx.db.query('agentConnections')
    .withIndex('by_expiresAt', q => q.lt('expiresAt', startedAt))]),
  agentTokens: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'agentTokens', [ctx.db.query('agentTokens')
    .withIndex('by_expiresAt', q => q.lt('expiresAt', startedAt))]),

  // A suppression the provider lifted, a week on: a late event from before the lift no longer comes.
  suppressions: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'suppressions', [ctx.db.query('suppressions')
    .withIndex('liftedAt_suppressedAt', q => q.gt('liftedAt', 0).lt('liftedAt', startedAt - LIFTED_SUPPRESSION_RETENTION_MS))]),

  // The alerts sent, once the month they guard is over.
  monitoringAlerts: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'monitoringAlerts', [ctx.db.query('monitoringAlerts')
    .withIndex('by_at', q => q.lt('at', startedAt - ALERT_RETENTION_MS))]),

  // The contact form's messages and the mail the app received, 90 days on; a reply address a year.
  contactMessages: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'contactMessages', [ctx.db.query('contactMessages')
    .withIndex('sentAt', q => q.lt('sentAt', startedAt - INBOUND_RETENTION_MS))]),

  inboundMessages: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'inboundMessages', [ctx.db.query('inboundMessages')
    .withIndex('receivedAt', q => q.lt('receivedAt', startedAt - INBOUND_RETENTION_MS))]),

  replyAddresses: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'replyAddresses', [ctx.db.query('replyAddresses')
    .withIndex('createdAt', q => q.lt('createdAt', startedAt - REPLY_ADDRESS_RETENTION_MS))]),

  // The content duties' records, 548 days after a report closed or a
  // decision was made; a decision whose appeal is open waits for its answer.
  reports: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'reports', [ctx.db.query('reports')
    .withIndex('status_closedAt', q => q.eq('status', 'closed').lt('closedAt', startedAt - REPORT_RETENTION_MS))]),

  reportDecisions: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => pruneDecisions(ctx, startedAt - REPORT_RETENTION_MS, DECISION_BATCH),

  // The outgoing webhooks' log, 30 days on: an event with its body, and its delivery to each address.
  outgoingEvents: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'outgoingEvents', [ctx.db.query('outgoingEvents')
    .withIndex('by_creation_time', q => q.lt('_creationTime', outgoingLogEnd(startedAt)))], async (row) => {
    await dropEventDeliveries(ctx, row._id)
    return undefined
  }),

  billingDeletions: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingDeletions', [ctx.db.query('billingDeletions')
    .withIndex('at', q => q.lt('at', startedAt - BILLING_DELETION_RETENTION_MS))]),

  // The billing lifecycle's records, each past its own window: consent
  // proofs three years after the consent or one after the contract ended,
  // the later of the two (two days for a checkout that started nothing),
  // withdrawals and cancellations three years, save offers and once-marks two.
  billingConsents: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingRenewalConsents', [
    ctx.db.query('billingRenewalConsents').withIndex('consentedAt_createdAt', q => q.eq('consentedAt', undefined).lt('createdAt', startedAt - UNCONFIRMED_CONSENT_RETENTION_MS)),
    ctx.db.query('billingRenewalConsents').withIndex('keepUntil_consentedAt', q => q.eq('keepUntil', undefined).gt('consentedAt', 0).lt('consentedAt', startedAt - RENEWAL_CONSENT_RETENTION_MS)),
    ctx.db.query('billingRenewalConsents').withIndex('keepUntil_consentedAt', q => q.gt('keepUntil', 0).lte('keepUntil', startedAt)),
  ], async row => row.consentedAt === undefined ? undefined : await keepRunningConsent(ctx, row, startedAt)),

  billingWithdrawals: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingWithdrawals', [ctx.db.query('billingWithdrawals')
    .withIndex('at', q => q.lt('at', startedAt - RENEWAL_CONSENT_RETENTION_MS))]),

  billingCancellations: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingCancellations', [ctx.db.query('billingCancellations')
    .withIndex('receivedAt', q => q.lt('receivedAt', startedAt - RENEWAL_CONSENT_RETENTION_MS))]),

  billingSaveOffers: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingSaveOffers', [ctx.db.query('billingSaveOffers')
    .withIndex('madeAt', q => q.lt('madeAt', startedAt - LIFECYCLE_RECORD_RETENTION_MS))]),

  billingLifecycleMarks: async (ctx: MutationCtx, startedAt: number) => remove(ctx, 'billingLifecycleMarks', [ctx.db.query('billingLifecycleMarks')
    .withIndex('at', q => q.lt('at', startedAt - LIFECYCLE_RECORD_RETENTION_MS))]),

  // A secret email whose own expiry never ran: its code has expired, so
  // its message is deleted, unsent.
  secretOutbox: async (ctx: MutationCtx, startedAt: number): Promise<Batch> => {
    const batch = await remove(ctx, 'secretOutbox', [ctx.db.query('secretOutbox')
      .withIndex('by_creation_time', q => q.lt('_creationTime', startedAt - SECRET_OUTBOX_TTL_MS))])
    if (batch.pruned > 0) logBackend('warn', 'email.secret_failed', `${batch.pruned} secret email(s) were not delivered: their codes expired first.`)
    return batch
  },
} satisfies Record<string, (ctx: MutationCtx, startedAt: number) => Promise<Batch>>

/** A task's name. */
type TaskName = keyof typeof MAINTENANCE_TASKS

/** The provider component's own prunes: it batches them itself and does not count what it deletes. */
const EMAIL_RECORDS_TASK = 'emailRecords'

const vTask = v.union(...(Object.keys(MAINTENANCE_TASKS) as TaskName[]).map(name => v.literal(name)))

/** Mark a task's pass started, unless one is still running or a daily task already ran today. Returns whether to start. */
async function startTask(ctx: MutationCtx, task: string, now: number): Promise<boolean> {
  const row = await ctx.db.query('maintenanceTasks').withIndex('task', q => q.eq('task', task)).unique()
  if (!row) {
    await ctx.db.insert('maintenanceTasks', { task, startedAt: now, totalPruned: 0 })
    return true
  }
  const running = (row.finishedAt === undefined || row.finishedAt < row.startedAt) && now - row.startedAt < STALE_PASS_MS
  if (running) return false
  await ctx.db.patch('maintenanceTasks', row._id, { startedAt: now })
  return true
}

/** The maintenance cron's schedule, as its monitor's config takes it. */
const MAINTENANCE_SCHEDULE = { every: { minutes: MAINTENANCE_INTERVAL_MS / 60_000 } }

/**
 * Record a finished pass, which releases its task for the next one: when,
 * how many rows it deleted (`undefined` when the task cannot count them),
 * and the error that ended it early, if one did.
 */
async function finishTask(ctx: MutationCtx, task: string, pruned: number | undefined, error?: string): Promise<void> {
  const row = await ctx.db.query('maintenanceTasks').withIndex('task', q => q.eq('task', task)).unique()
  if (!row) return
  await ctx.db.patch('maintenanceTasks', row._id, {
    finishedAt: Date.now(),
    pruned,
    totalPruned: row.totalPruned + (pruned ?? 0),
    error,
  })
}

/**
 * Check a pass in once its last task has finished: the tasks it started
 * share its start time. A pass's chain calls it once, as it ends. A
 * deployment that checks in nowhere reads none of the task rows: on a dev
 * or a preview deployment that read was most of the pass's database I/O.
 */
async function checkInWhenPassEnds(ctx: MutationCtx, startedAt: number): Promise<void> {
  if (!checksIn()) return
  const tasks = (await ctx.db.query('maintenanceTasks').withIndex('task').take(50)).filter(task => task.startedAt === startedAt)
  if (tasks.some(task => task.finishedAt === undefined || task.finishedAt < task.startedAt)) return
  await scheduleHeartbeat(ctx, MAINTENANCE_JOB, MAINTENANCE_SCHEDULE, tasks.some(task => task.error !== undefined) ? 'error' : 'ok')
}

/** Start a maintenance pass: one chain that runs every task not still busy with an earlier pass. The component's cron runs it every hour. */
export const run = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now()
    // Its own error: an app that dropped billing has no runner to start, and the housekeeping goes on.
    await reviveRunner(ctx, now).catch(error => logBackend('error', 'billing.effect_failed', 'The billing effects runner stopped, and could not be started again.', error))
    const tasks: TaskName[] = []
    for (const task of Object.keys(MAINTENANCE_TASKS) as TaskName[]) {
      if (await startTask(ctx, task, now)) tasks.push(task)
    }
    if (tasks.length > 0) await ctx.scheduler.runAfter(0, internal.maintenance.sweep, { tasks, startedAt: now, pruned: 0 })
    if (await startTask(ctx, EMAIL_RECORDS_TASK, now)) {
      // The app's retention, as its sends last carried it, else the defaults.
      const retention = await ctx.db.query('emailSettings').first()
      await ctx.scheduler.runAfter(0, components.resend.lib.cleanupOldEmails, { olderThan: retention?.finalizedMs ?? EMAIL_RECORD_RETENTION_MS })
      await ctx.scheduler.runAfter(0, components.resend.lib.cleanupAbandonedEmails, { olderThan: retention?.abandonedMs ?? ABANDONED_EMAIL_RETENTION_MS })
      await finishTask(ctx, EMAIL_RECORDS_TASK, undefined)
      // No chain to check the pass in as it ends: the email records were all of it.
      if (tasks.length === 0) await checkInWhenPassEnds(ctx, now)
    }
    return null
  },
})

const vBatch = v.object({ pruned: v.number(), done: v.boolean() })

/** One batch of one task, run by `sweep` as a subtransaction of its own. */
export const batch = internalMutation({
  args: { task: vTask, startedAt: v.number() },
  returns: vBatch,
  handler: async (ctx, { task, startedAt }) => {
    const { pruned, done } = await MAINTENANCE_TASKS[task](ctx, startedAt)
    return { pruned, done }
  },
})

/** Whether the sweep's transaction still has room for one more batch, the batch's own limits and the sweep's bookkeeping after it. */
async function roomForBatch(ctx: MutationCtx): Promise<boolean> {
  const metrics = await ctx.meta.getTransactionMetrics()
  return (Object.keys(BATCH_TRANSACTION_LIMITS) as Array<keyof typeof BATCH_TRANSACTION_LIMITS>)
    .every(limit => metrics[limit].remaining >= BATCH_TRANSACTION_LIMITS[limit] + SWEEP_RESERVE[limit])
}

/**
 * Run a pass's tasks in order, the first carrying `pruned` rows from its
 * earlier batches: one batch each, recording a task's pass once it is
 * done, while the transaction has room. A task with more left, or a
 * transaction running low, hands the rest of the list to a fresh sweep;
 * the last one checks the pass in. A batch that throws rolls back alone:
 * the error is logged and recorded, that task's pass ends, and the next
 * task runs.
 */
export const sweep = internalMutation({
  args: { tasks: v.array(vTask), startedAt: v.number(), pruned: v.number() },
  returns: v.null(),
  handler: async (ctx, { tasks, startedAt, pruned }) => {
    let total = pruned
    for (const [index, task] of tasks.entries()) {
      if (index > 0 && !(await roomForBatch(ctx))) {
        await ctx.scheduler.runAfter(0, internal.maintenance.sweep, { tasks: tasks.slice(index), startedAt, pruned: 0 })
        return null
      }
      let batch: Batch
      try {
        batch = await ctx.runMutation(internal.maintenance.batch, { task, startedAt }, { transactionLimits: BATCH_TRANSACTION_LIMITS })
      }
      catch (error) {
        logBackend('error', 'maintenance.task_failed', `Maintenance task ${task} failed; its pass ends here and the next one tries again.`, error)
        await finishTask(ctx, task, total, error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300))
        total = 0
        continue
      }
      total += batch.pruned
      if (!batch.done) {
        await ctx.scheduler.runAfter(0, internal.maintenance.sweep, { tasks: tasks.slice(index), startedAt, pruned: total })
        return null
      }
      await finishTask(ctx, task, total)
      total = 0
    }
    await checkInWhenPassEnds(ctx, startedAt)
    return null
  },
})

/**
 * Maintenance health: each task's latest pass, by task name. A task that has
 * never run is absent. `pruned` is the latest finished pass's count, absent
 * for the email records, whose prune the provider component counts itself.
 * Exposed as `components.backend.maintenance.status`; DevTools reads it.
 */
export const status = query({
  args: {},
  returns: v.array(v.object({
    task: v.string(),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    pruned: v.optional(v.number()),
    totalPruned: v.number(),
    error: v.optional(v.string()),
  })),
  handler: async (ctx) => {
    const rows = await ctx.db.query('maintenanceTasks').withIndex('task').take(50)
    return rows.map(({ task, startedAt, finishedAt, pruned, totalPruned, error }) => ({
      task,
      startedAt,
      totalPruned,
      ...(finishedAt === undefined ? {} : { finishedAt }),
      ...(pruned === undefined ? {} : { pruned }),
      ...(error === undefined ? {} : { error }),
    }))
  },
})
