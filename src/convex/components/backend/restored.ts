import { v } from 'convex/values'
import { internal } from './_generated/api.js'
import { internalMutation, mutation, type MutationCtx } from './_generated/server.js'

// After a backup was put back. A row that calls the app, or a component
// beside this one, keeps a function handle, and a handle is good only in the
// deployment that made it. Put back anywhere else, the job queue and the
// sweeps would wake nobody, and the erasure of an account with a chat would
// fail: its thread is deleted through one. The app hands over its own
// handles here (data/restored.ts), and every row gets them.

/** The rows rewritten in one transaction. */
const PAGE = 500

/** How the Agent component deletes a chat's thread, and lists its messages. */
const vThreadHandles = v.object({ remove: v.string(), read: v.string() })
/** How the RAG component deletes a document's entry and lists its passages, and finds and deletes a workspace's namespace. */
const vDocumentHandles = v.object({ remove: v.string(), read: v.string(), namespaces: v.string(), removeNamespace: v.string() })

/** Give the one row of a table the app's handle, where the app has one. */
async function renewRow(ctx: MutationCtx, table: 'billingGiftSweep' | 'referralSweep' | 'billingEffectRunners', key: 'wake' | 'handle', handle: string): Promise<void> {
  const row = await ctx.db.query(table).first()
  if (row) await ctx.db.patch(table, row._id, { [key]: handle })
}

/**
 * Give every row that keeps a handle the app's own: the sweep of gifts and
 * plan passes, the one of referrals, the billing effects' runner, the job
 * queue, and in the background each chat, each document and each webhook
 * address. What had been scheduled is in no copy, so an erasure that was
 * under way goes on from here, and the queue and the addresses are looked at
 * now: a job nothing runs any more fails once its time is up, and what waits
 * starts. Idempotent.
 */
export const renew = mutation({
  args: {
    /** `backend:runGiftSweep`. */
    gifts: v.string(),
    /** `backend:runReferralSweep`. */
    referrals: v.string(),
    /** `backend:runBillingEffects`. */
    effects: v.string(),
    /** `backend:runHooks`, which hears of an erasure that stops. */
    hooks: v.string(),
    /** `jobs:runQueue`. Left out by an app without a job queue. */
    jobs: v.optional(v.string()),
    /** `backend:recordWebhookOff`, which tells a workspace that an address went off. */
    webhooks: v.optional(v.string()),
    /** Left out by an app that mounts no Agent component. */
    threads: v.optional(vThreadHandles),
    /** Left out by an app that mounts no RAG component. */
    documents: v.optional(vDocumentHandles),
  },
  returns: v.null(),
  handler: async (ctx, { gifts, referrals, effects, hooks, jobs, webhooks, threads, documents }) => {
    await renewRow(ctx, 'billingGiftSweep', 'wake', gifts)
    await renewRow(ctx, 'referralSweep', 'wake', referrals)
    await renewRow(ctx, 'billingEffectRunners', 'handle', effects)
    if (threads) await ctx.scheduler.runAfter(0, internal.restored.renewThreads, { handles: threads, cursor: null })
    if (documents) await ctx.scheduler.runAfter(0, internal.restored.renewDocuments, { handles: documents, cursor: null })
    await ctx.scheduler.runAfter(0, internal.outgoing.resume, { notice: webhooks, cursor: null })
    for (const { _id } of await ctx.db.query('accountErasures').withIndex('failedAt', q => q.eq('failedAt', undefined)).take(PAGE)) {
      await ctx.db.patch('accountErasures', _id, { forward: hooks })
      await ctx.scheduler.runAfter(0, internal.account.sweep, { erasureId: _id })
    }
    const queue = await ctx.db.query('jobQueue').first()
    if (queue && jobs) {
      // The sweep it says is on its way did not come along.
      await ctx.db.patch('jobQueue', queue._id, { wake: jobs, sweepAt: undefined })
      await ctx.scheduler.runAfter(0, internal.jobs.sweep, {})
    }
    return null
  },
})

/** Give a page of the chats the app's handles, then the next page. */
export const renewThreads = internalMutation({
  args: { handles: vThreadHandles, cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { handles, cursor }) => {
    const { page, isDone, continueCursor } = await ctx.db.query('aiThreads').paginate({ cursor, numItems: PAGE })
    for (const row of page) if (row.remove !== handles.remove) await ctx.db.patch('aiThreads', row._id, handles)
    if (!isDone) await ctx.scheduler.runAfter(0, internal.restored.renewThreads, { handles, cursor: continueCursor })
    return null
  },
})

/** Give a page of the knowledge documents the app's handles, then the next page. */
export const renewDocuments = internalMutation({
  args: { handles: vDocumentHandles, cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { handles, cursor }) => {
    const { page, isDone, continueCursor } = await ctx.db.query('aiDocuments').paginate({ cursor, numItems: PAGE })
    for (const row of page) if (row.remove !== handles.remove) await ctx.db.patch('aiDocuments', row._id, handles)
    if (!isDone) await ctx.scheduler.runAfter(0, internal.restored.renewDocuments, { handles, cursor: continueCursor })
    return null
  },
})
