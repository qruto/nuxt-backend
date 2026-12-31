import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { mutation, query, type QueryCtx } from './_generated/server.js'
import { needsAttention } from './alerts.js'
import { accountTables } from './schema/auth.tables.js'
import { ERASURE_ABANDONED, ERASURE_LATE_ROUNDS, ERASURE_OVERDUE_COUNTED, ERASURE_OVERDUE_MS } from '../../core/erasure.js'

// The app's part of an erasure that gave up on a participant (the billing
// customer, the email contact, an app's own source): its plan, kept in
// `accountErasureFailures`. The component's part deletes the account's
// workspaces and its own erasure row once it is done, so without this a
// retry would recompute a plan that erases nothing. Public component
// functions, reachable only through the parent app.

/** A kept plan as the app reads it. */
const vFailure = accountTables.accountErasureFailures.validator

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

const view = ({ _id, _creationTime, ...row }: Doc<'accountErasureFailures'>) => row

/** Keep, or bring up to date, the plan of an erasure whose app part gave up on a participant. */
export const keepFailure = mutation({
  args: vFailure.omit('failedAt'),
  returns: v.null(),
  handler: async (ctx, failure) => {
    if (!failure.userId && !failure.email && !failure.workspaceId) return null
    const kept = await failureOf(ctx, failure)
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

/**
 * The accounts still there a day past the end of their grace period, longest
 * overdue first: the call that was to erase each one never came, since
 * Convex runs a scheduled action at most once. `doctor` counts them, and the
 * app's `runErasure` erases them. A cancelled deletion has no row.
 */
export const overdueDeletions = query({
  args: {},
  returns: v.array(v.string()),
  handler: async ctx => (await ctx.db.query('accountDeletions')
    .withIndex('deletesAt', q => q.lt('deletesAt', Date.now() - ERASURE_OVERDUE_MS))
    .take(ERASURE_OVERDUE_COUNTED)).map(row => row.userId),
})

/** Every kept plan, oldest first: what a retry of the failed erasures runs again. */
export const failures = query({
  args: {},
  returns: v.array(vFailure),
  handler: async ctx => (await ctx.db.query('accountErasureFailures').withIndex('failedAt').take(100)).map(view),
})
