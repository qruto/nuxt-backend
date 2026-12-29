import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { mutation, query, type QueryCtx } from './_generated/server.js'
import { needsAttention } from './alerts.js'
import { accountTables } from './schema/auth.tables.js'
import { ERASURE_ABANDONED, ERASURE_LATE_ROUNDS, ERASURE_LOST_COUNTED, ERASURE_OVERDUE_MS, ERASURE_RETIMED_MS } from '../../core/erasure.js'

// The app's part of an erasure that gave up on a participant (the billing
// customer, the email contact, an app's own source): its plan, kept in
// `accountErasureFailures`. The component's part deletes the account's
// workspaces and its own erasure row once it is done, so without this a
// retry would recompute a plan that erases nothing. Public component
// functions, reachable only through the parent app.

/** A kept plan as the app reads it: its row, without the name its next call was scheduled under. */
const vFailure = accountTables.accountErasureFailures.validator.omit('timer')

/** Whose erasure: an account's, an address's or a workspace's. */
const vTarget = vFailure.pick('userId', 'email', 'workspaceId')

/** The kept failure of one account's, address's or workspace's erasure, or `null`. An address alone never finds an account's: that plan is the account's to finish. */
async function failureOf(ctx: QueryCtx, { userId, email, workspaceId }: typeof vTarget.type): Promise<Doc<'accountErasureFailures'> | null> {
  if (userId) return ctx.db.query('accountErasureFailures').withIndex('userId', q => q.eq('userId', userId)).first()
  // eslint-disable-next-line @convex-dev/no-filter-in-query -- the index leaves one address's rows, a handful at most
  if (email) return ctx.db.query('accountErasureFailures').withIndex('email', q => q.eq('email', email)).filter(q => q.eq(q.field('userId'), undefined)).first()
  if (workspaceId) return ctx.db.query('accountErasureFailures').withIndex('workspaceId', q => q.eq('workspaceId', workspaceId)).first()
  return null
}

const view = ({ _id, _creationTime, timer: _timer, ...row }: Doc<'accountErasureFailures'>) => row

/** Keep, or bring up to date, the plan of an erasure whose app part gave up on a participant. */
export const keepFailure = mutation({
  args: vFailure.omit('failedAt'),
  returns: v.null(),
  handler: async (ctx, failure) => {
    if (!failure.userId && !failure.email && !failure.workspaceId) return null
    const kept = await failureOf(ctx, failure)
    // A new round, so without a call of its own until `timePlan` names one.
    const row = { ...failure, failedAt: Date.now() }
    if (kept) await ctx.db.replace('accountErasureFailures', kept._id, row)
    else await ctx.db.insert('accountErasureFailures', row)
    // No round is left to try it.
    if (failure.rounds > ERASURE_LATE_ROUNDS) await needsAttention(ctx, 'erasure', ERASURE_ABANDONED)
    return null
  },
})

/** Forget the kept plan once every participant of it finished. */
export const clearFailure = mutation({
  args: vTarget,
  returns: v.null(),
  handler: async (ctx, target) => {
    const kept = await failureOf(ctx, target)
    if (kept) await ctx.db.delete('accountErasureFailures', kept._id)
    return null
  },
})

/** The kept plan of one account's, address's or workspace's erasure, or `null`. */
export const failure = query({
  args: vTarget,
  returns: v.union(vFailure, v.null()),
  handler: async (ctx, target) => {
    const kept = await failureOf(ctx, target)
    return kept ? view(kept) : null
  },
})

// ── The calls of the app's an erasure waits on ────────────────────────────
//
// The end of a grace period and a kept plan's next round are calls scheduled
// on the app's `runErasure`, under the name it has then. A release
// that moves the function leaves them on a name nothing answers, and Convex
// runs no such call again: the account would never be erased. So each row
// carries the name its call was scheduled under, and `nuxt-backend upgrade`
// and `doctor --fix` have the app schedule again what `lostDeletions` and
// `lostPlans` list. Both list a page; a row leaves it once its call is noted.

/** How many rows one page lists. */
const LOST_PAGE = 100

/**
 * The scheduled deletions whose call is lost: scheduled under another name
 * than `timer`, or under none, or a day past their date all the same. A
 * cancelled deletion has no row, so it is never among them.
 */
const deletionsLost = (ctx: QueryCtx, timer: string, count: number) => {
  const now = Date.now()
  // eslint-disable-next-line @convex-dev/no-filter-in-query -- no index answers "another name than", and the table holds only the deletions still to come
  return ctx.db.query('accountDeletions').filter(q => q.or(
    q.neq(q.field('timer.name'), timer),
    q.and(q.lt(q.field('deletesAt'), now - ERASURE_OVERDUE_MS), q.lt(q.field('timer.setAt'), now - ERASURE_RETIMED_MS)),
  )).take(count)
}

/** The kept plans with a round still to run whose call was scheduled under another name than `timer`, or under none. */
const plansLost = (ctx: QueryCtx, timer: string, count: number) => ctx.db.query('accountErasureFailures')
  // eslint-disable-next-line @convex-dev/no-filter-in-query -- no index answers "another name than", and the table holds only the erasures that failed
  .filter(q => q.and(q.lte(q.field('rounds'), ERASURE_LATE_ROUNDS), q.neq(q.field('timer.name'), timer)))
  .take(count)

/** How many erasures lost their call, as far as they are counted: what `upgrade` and `doctor --fix` say before they schedule them. */
export const lost = query({
  args: { timer: v.string() },
  returns: v.object({
    deletions: v.number(),
    /** The deletions among them whose date has passed. */
    due: v.number(),
    /** The kept plans. */
    retries: v.number(),
  }),
  handler: async (ctx, { timer }) => {
    const now = Date.now()
    const [deletions, plans] = [await deletionsLost(ctx, timer, ERASURE_LOST_COUNTED), await plansLost(ctx, timer, ERASURE_LOST_COUNTED)]
    return { deletions: deletions.length, due: deletions.filter(row => row.deletesAt <= now).length, retries: plans.length }
  },
})

/** The scheduled deletions whose call is lost. */
export const lostDeletions = query({
  args: { timer: v.string() },
  returns: v.array(v.object({ userId: v.string(), deletesAt: v.number() })),
  handler: async (ctx, { timer }) => (await deletionsLost(ctx, timer, LOST_PAGE)).map(({ userId, deletesAt }) => ({ userId, deletesAt })),
})

/** Note the call scheduled for the end of an account's grace period. */
export const timeDeletion = mutation({
  args: { userId: v.string(), timer: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, timer }) => {
    const row = await ctx.db.query('accountDeletions').withIndex('userId', q => q.eq('userId', userId)).first()
    if (row) await ctx.db.patch('accountDeletions', row._id, { timer: { name: timer, setAt: Date.now() } })
    return null
  },
})

/** The kept plans whose next round lost its call. */
export const lostPlans = query({
  args: { timer: v.string() },
  returns: v.array(vFailure),
  handler: async (ctx, { timer }) => (await plansLost(ctx, timer, LOST_PAGE)).map(view),
})

/** Note the call scheduled for a kept plan's next round. */
export const timePlan = mutation({
  args: { ...vTarget.fields, timer: v.string() },
  returns: v.null(),
  handler: async (ctx, { timer, ...target }) => {
    const kept = await failureOf(ctx, target)
    if (kept) await ctx.db.patch('accountErasureFailures', kept._id, { timer: { name: timer, setAt: Date.now() } })
    return null
  },
})

/** Every kept plan, oldest first: what a retry of the failed erasures runs again. */
export const failures = query({
  args: {},
  returns: v.array(vFailure),
  handler: async ctx => (await ctx.db.query('accountErasureFailures').withIndex('failedAt').take(100)).map(view),
})
