import { type Infer, v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { mutation, query, type QueryCtx } from './_generated/server.js'
import { needsAttention } from './alerts.js'
import { scheduleRunner } from './pipeline.js'
import { cancellationFields, cancellationOutcomeFields, vBillingProvider } from './schema.js'

// The cancellations declared on the cancel page (`billing.lifecycle.cancelPage`,
// § 312k BGB): each is kept the moment it comes, with the effect that deals
// with it in the same transaction, so a declaration that was received is
// never lost and its answer goes through the outbox's tries. What to do with
// one is the billing domain's (src/convex/billing/cancellation.ts).

/** How many the admin console lists. */
const CONSOLE_ROWS = 50

const vCancellation = v.object({
  ...cancellationFields,
  ...cancellationOutcomeFields,
  id: v.string(),
  receivedAt: v.number(),
  settledAt: v.optional(v.number()),
})

const cancellationView = ({ _id, _creationTime, ...row }: Doc<'billingCancellations'>): Infer<typeof vCancellation> => ({ ...row, id: _id })

/** The row an id from outside names, if there is one. */
async function find(ctx: QueryCtx, id: string): Promise<Doc<'billingCancellations'> | null> {
  const rowId = ctx.db.normalizeId('billingCancellations', id)
  return rowId && await ctx.db.get('billingCancellations', rowId)
}

/** Keep a cancellation, and have the outbox runner (`runEffects`) deal with it at once. Answers when it came. */
export const receive = mutation({
  args: { ...cancellationFields, provider: vBillingProvider, runEffects: v.optional(v.string()) },
  returns: v.number(),
  handler: async (ctx, { provider, runEffects, ...declared }) => {
    const receivedAt = Date.now()
    const id = await ctx.db.insert('billingCancellations', { ...declared, receivedAt })
    // Whose plan it is about is found out by the effect: until then it stands for itself.
    await ctx.db.insert('billingEffects', { effectId: `cancellation:${id}`, kind: 'cancellation.received', provider, entityId: id, data: { cancellationId: id }, status: 'pending', attempts: 0, nextAttemptAt: receivedAt, createdAt: receivedAt })
    if (runEffects) await scheduleRunner(ctx, runEffects, receivedAt)
    return receivedAt
  },
})

/** One cancellation, by the id its effect carries; `null` once it is gone. */
export const get = query({
  args: { id: v.string() },
  returns: v.union(vCancellation, v.null()),
  handler: async (ctx, { id }) => {
    const row = await find(ctx, id)
    return row && cancellationView(row)
  },
})

/** Note what became of a cancellation. Settled once: a second answer changes nothing. */
export const settle = mutation({
  args: { id: v.string(), ...cancellationOutcomeFields },
  returns: v.null(),
  handler: async (ctx, { id, ...outcome }) => {
    const row = await find(ctx, id)
    if (row && row.settledAt === undefined) await ctx.db.patch('billingCancellations', row._id, { ...outcome, settledAt: Date.now() })
    return null
  },
})

/** Raise the alert that a cancellation waits for a person. */
export const leftToTeam = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await needsAttention(ctx, 'cancellation', 'Someone cancelled a contract on the cancel page, and part of it is yours to do: the Billing tab of the admin console says what. Answer them, with the day their contract ends.')
    return null
  },
})

/** The latest cancellations for the admin console, all of them or one billing entity's, newest first. */
export const latest = query({
  args: { entityId: v.optional(v.string()) },
  returns: v.array(vCancellation),
  handler: async (ctx, { entityId }) => {
    const rows = entityId === undefined
      ? ctx.db.query('billingCancellations').withIndex('receivedAt')
      : ctx.db.query('billingCancellations').withIndex('entityId_receivedAt', q => q.eq('entityId', entityId))
    return (await rows.order('desc').take(CONSOLE_ROWS)).map(cancellationView)
  },
})
