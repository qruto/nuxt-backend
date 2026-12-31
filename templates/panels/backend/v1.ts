import { v } from 'convex/values'
import { backendError, HOUR } from 'nuxt-backend/server'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { backend, key } from './backend'
import { jobs } from './jobs'
import { emailOf } from './members'
import schema from './schema'

// What a workspace's own programs can call, at /api/v1, with an API key an
// owner or an administrator makes on the settings page. A key reads the
// strips of its workspace, and has a draft drawn for the workspace's credits,
// up to the key's own monthly cap. The file's name is the version: a change
// that would break a program goes into a v2.ts beside it.
//
// An endpoint with `tool` is also a tool of the AI assistants people connect
// at /mcp. The assistant's model picks one by its summary, its description
// and its fields.

/** A strip as a program reads it: what it may know, field by field, never the stored row. */
const strip = v.object({
  id: v.id('strips'),
  idea: v.string(),
  status: schema.tables.strips.validator.fields.status,
  // Drawn, the panels in order, each with an address its image can be fetched from for two hours.
  panels: v.array(v.object({ caption: v.string(), url: v.union(v.string(), v.null()) })),
})

/** The strip of the caller's workspace, or `not_found`: another workspace's reads as none, and so does a hidden one. */
async function ownStrip(ctx: Pick<QueryCtx, 'db'> & { workspace: { id: string } }, id: Id<'strips'>): Promise<Doc<'strips'>> {
  const row = await ctx.db.get('strips', id)
  if (row?.workspaceId !== ctx.workspace.id || row.hidden) throw backendError('not_found')
  return row
}

async function view(ctx: QueryCtx, { _id: id, idea, status, panels }: Doc<'strips'>) {
  const drawn = status === 'ready' ? panels : []
  return { id, idea, status, panels: await Promise.all(drawn.map(async ({ caption, imageId }) => ({ caption, url: await backend.storage.signedUrl(ctx, imageId, { ttl: 2 * HOUR }) }))) }
}

/** Put a draft in line to be drawn. */
async function draw(ctx: MutationCtx, id: Id<'strips'>): Promise<void> {
  const { jobId } = await jobs.enqueue(ctx, internal.strips.draw, { stripId: id })
  await ctx.db.patch('strips', id, { jobId, status: 'queued' })
}

export const { read, write, describe } = backend.defineApi({
  'GET /strips': key.query({
    permission: 'strips:read',
    summary: 'The newest strips',
    description: 'The 50 newest strips of the workspace, the newest first.',
    tool: true,
    args: {},
    returns: v.array(strip),
    handler: async (ctx) => {
      const rows = await ctx.db
        .query('strips')
        .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
        .order('desc')
        .take(50)
      return await Promise.all(rows.filter(row => !row.hidden).map(row => view(ctx, row)))
    },
  }),

  'GET /strips/{id}': key.query({
    permission: 'strips:read',
    summary: 'One strip',
    description: 'Ask again until `status` is `ready`: the panels are there then.',
    tool: true,
    args: { id: v.id('strips') },
    returns: strip,
    handler: async (ctx, { id }) => await view(ctx, await ownStrip(ctx, id)),
  }),

  'POST /strips': key.mutation({
    permission: 'strips:draw',
    summary: 'Draw a new strip from an idea',
    description: 'Costs the workspace 30 credits, given back if the drawing fails. It takes a minute or two: ask for the strip by its id until `status` is `ready`. For an AI assistant only, since a strip has an author.',
    tool: { destructive: false },
    args: { idea: v.string() },
    fields: { idea: 'What happens in the strip, in 3 to 200 characters.' },
    returns: strip,
    handler: async (ctx, { idea }) => {
      // An assistant acts for a person, who becomes the author. An API key is nobody.
      if (ctx.caller.kind !== 'agent') throw backendError('forbidden', { reason: 'permission' })
      const { userId } = ctx.caller
      const text = idea.trim()
      if (text.length < 3 || text.length > 200) throw backendError('invalid_input', { field: 'idea', reason: 'idea_length' })
      const id = await ctx.db.insert('strips', {
        workspaceId: ctx.workspace.id,
        authorId: userId,
        authorEmail: await emailOf(ctx, userId),
        idea: text,
        status: 'draft',
        panels: [],
      })
      await backend.events.recordBackendEvent(ctx, { type: 'app.strip_started', subjectId: userId, entityId: ctx.workspace.id, targetId: id })
      await draw(ctx, id)
      return { id, idea: text, status: 'queued' as const, panels: [] }
    },
  }),

  'POST /strips/{id}/drawing': key.mutation({
    permission: 'strips:draw',
    summary: 'Draw a strip',
    description: 'Puts a draft in line to be drawn. It costs 30 credits, given back if the drawing fails.',
    tool: { destructive: false },
    args: { id: v.id('strips') },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      const { status } = await ownStrip(ctx, id)
      if (status !== 'draft') throw backendError('invalid_input', { field: 'id', reason: 'already_generated' })
      await draw(ctx, id)
      return null
    },
  }),
})
