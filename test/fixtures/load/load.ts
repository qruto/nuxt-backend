import { MINUTE, RateLimiter } from '@convex-dev/rate-limiter'
import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { internalAction, internalMutation, internalQuery } from './_generated/server'
// fallow-ignore-next-line unresolved-import -- templates/panels/backend/backend.ts, beside this file in the copy
import { backend } from './backend'

// What scripts/measure-load.mjs adds to its copy of templates/panels: the
// people it acts as, and functions of Convex's own to compare with.

const vPerson = v.object({ userId: v.string(), sessionId: v.string(), workspaceId: v.string(), email: v.string(), name: v.string() })
const { adapter, ledger } = components.backend

/** Accounts with a workspace of their own, a session, and more credits than a run spends. */
export const people = internalMutation({
  args: { from: v.number(), count: v.number(), role: v.optional(v.string()) },
  returns: v.array(vPerson),
  handler: async (ctx, { from, count, role }) => {
    const now = Date.now()
    const create = async (model: string, data: Record<string, unknown>) => (await ctx.runMutation(adapter.create, { input: { model: model as never, data: data as never } }) as { _id: string })._id
    const made = []
    for (let index = from; index < from + count; index++) {
      const name = `Person ${index}`
      const email = `delivered+load-${index}@resend.dev`
      const userId = await create('user', { name, email, emailVerified: true, createdAt: now, updatedAt: now, onboardedAt: now, ...(role ? { role } : {}) })
      const workspaceId = await create('organization', { name: `${name}'s workspace`, slug: `load-${index}`, createdAt: now })
      await create('member', { organizationId: workspaceId, userId, role: 'owner', createdAt: now })
      const sessionId = await create('session', { userId, token: `load-${index}`, activeOrganizationId: workspaceId, createdAt: now, updatedAt: now, expiresAt: now + 24 * 60 * 60_000 })
      await ctx.runMutation(ledger.grantCredits, { userId: workspaceId, meterId: 'credits', amount: 1_000_000, externalId: `load:${index}`, source: 'grant', rollover: true })
      made.push({ userId, sessionId, workspaceId, email, name })
    }
    return made
  },
})

/** What a finished strip does through the package: an event, and with it a notification in the app, by email and by push. */
export const notify = internalMutation({
  args: { userId: v.string(), workspaceId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, workspaceId }) => {
    await backend.events.recordBackendEvent(ctx, { type: 'app.strip_ready', subjectId: userId, entityId: workspaceId, targetId: crypto.randomUUID() })
    return null
  },
})

const limiter = new RateLimiter(components.rateLimiter, {})

/** A rate-limit check, and after it so many calls into the package's component that each look for one row: what one more boundary between components adds to a check. */
export const limited = internalMutation({
  args: { through: v.number() },
  returns: v.null(),
  handler: async (ctx, { through }) => {
    await limiter.limit(ctx, 'load', { config: { kind: 'token bucket', rate: 10_000, period: MINUTE } })
    for (let call = 0; call < through; call++) await ctx.runQuery(components.backend.flags.get, { key: `load-${call}` })
    return null
  },
})

const vNote = { userId: v.string(), workspaceId: v.string() }

/** One row written, with nothing of the package around it. */
export const plainWrite = internalMutation({
  args: vNote,
  returns: v.id('strips'),
  handler: async (ctx, { userId, workspaceId }) => await ctx.db.insert('strips', { workspaceId, authorId: userId, authorEmail: '', idea: 'A cat learns to surf', status: 'draft', panels: [] }),
})

/** A page of rows read, with nothing of the package around it. */
export const plainRead = internalQuery({
  args: vNote,
  returns: v.number(),
  handler: async (ctx, { workspaceId }) => (await ctx.db.query('strips').withIndex('by_workspace', q => q.eq('workspaceId', workspaceId)).take(10)).length,
})

/** An action of the shape a metered one has: two transactions around the work. */
export const plainAction = internalAction({
  args: vNote,
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.runMutation(internal.load.plainWrite, args)
    await ctx.runMutation(internal.load.plainWrite, args)
    return null
  },
})
