import { DAY } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { query } from './_generated/server'
import { admin, backend, member, user } from './backend'

// The app's own functions, built with the builders `backend.functions`
// returns: `ctx.db` is typed by this app's schema, `ctx.user` by the builder.

export const listNotes = user.query({
  args: {},
  returns: v.array(v.object({ _id: v.id('notes'), body: v.string() })),
  handler: async (ctx) => {
    const rows = await ctx.db.query('notes').withIndex('by_author', q => q.eq('authorId', ctx.user.id)).collect()
    return rows.map(({ _id, body }) => ({ _id, body }))
  },
})

export const addNote = user.mutation({
  args: { body: v.string() },
  returns: v.id('notes'),
  handler: async (ctx, { body }) => ctx.db.insert('notes', { body, authorId: ctx.user.id }),
})

export const addWorkspaceNote = member.mutation({
  args: { body: v.string() },
  returns: v.id('notes'),
  handler: async (ctx, { body }) => ctx.db.insert('notes', { body, authorId: ctx.user.id, workspaceId: ctx.workspace.id }),
})

export const countAllNotes = admin.query({
  args: {},
  returns: v.number(),
  handler: async ctx => (await ctx.db.query('notes').collect()).length,
})

// Packaged helpers called from an app function, through `backend`.

export const sharedNotesOn = user.query({
  args: {},
  returns: v.boolean(),
  handler: async ctx => backend.flags.isEnabled(ctx, 'betaNotes'),
})

export const addLimitedNote = user.mutation({
  args: { body: v.string() },
  returns: v.id('notes'),
  handler: async (ctx, { body }) => {
    await backend.limits.limit(ctx, 'noteWrite', { key: ctx.user.id, throws: true })
    return ctx.db.insert('notes', { body, authorId: ctx.user.id })
  },
})

/** What the sign-up gate answers for an address nobody invited. */
export const admission = query({
  args: { email: v.string() },
  handler: async (ctx, { email }) => backend.access.gate.admission(ctx, { email }),
})

/** A helper of a domain this app never configured. */
export const plans = user.query({
  args: {},
  returns: v.array(v.string()),
  handler: async ctx => backend.billing.activePlans(ctx),
})

/** What `backend.search` and `backend.retention` register: no builder is handed over. */
export const searchNotes = backend.search.define({ table: 'notes', index: 'search_body', field: 'body', limit: 2 })
export const searchPublicNotes = backend.search.define({ table: 'notes', index: 'search_body', field: 'body', access: 'public' })
export const pruneNotes = backend.retention.define({ fn: 'notes:pruneNotes', table: 'notes', index: 'by_creation_time', ttl: 30 * DAY })
