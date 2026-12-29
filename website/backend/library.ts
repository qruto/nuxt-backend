import { backendError } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { backend, user } from './backend'
import './tryModels'
import { requireDemoPasskey, runPackaged } from './writersRoom'

// The writers' room's library: a workspace's notes about its characters and
// places, found by meaning (`backend.ai.knowledge`). The story helper reads
// the closest ones before it answers (helper.ts).
//
// Notes cost no credits: the plan says how many a workspace keeps, its
// `notes` quota (billing.catalog.ts), and each one is short. The `ai` rate
// limit and the spend limit of backend.ts hold here as for any model call.

/** The longest note, in characters. */
const NOTE_MAX = 5_000

const model = 'openai/text-embedding-3-small'
const dimension = 1536

/** The store itself, for the helper to search. */
export const notes = backend.ai.knowledge({ model, dimension, meter: false })

/** The name the package keeps the store's documents under, which the try kit lists them by (personas.ts). */
export const NOTES_STORE = `${model}@${dimension}`

export const { documents, embed } = notes

// The quota counts the notes a workspace holds, whatever their state: `add`
// takes one and `remove` gives it back, each in one transaction with the note
// it is for, so the count is always the length of the list. A note that could
// not be embedded reads `failed` and keeps its place until someone removes
// it. The store's own `add` also takes a `key`, which replaces a note without
// removing one, and an upload, whose length nobody knows yet: neither is
// offered here.
export const add = user.mutation({
  args: { title: v.string(), text: v.string() },
  returns: v.string(),
  sensitive: true,
  limit: false, // the store's own function spends `ai`
  handler: async (ctx, { title, text }): Promise<string> => {
    requireDemoPasskey(ctx)
    const note = text.trim()
    if (note.length < 1 || note.length > NOTE_MAX) throw backendError('invalid_input', { field: 'text', reason: 'note_length' })
    // Two adds at once: the one that comes second counts again, and is refused when no place is left.
    await backend.billing.requireQuota(ctx, 'notes')
    return await runPackaged(notes.add, ctx, { title, text: note })
  },
})

export const remove = user.mutation({
  args: { documentId: v.string() },
  returns: v.null(),
  sensitive: true,
  limit: false, // the store's own function spends `write`
  handler: async (ctx, args): Promise<null> => {
    // Refused for a note that is gone or is another workspace's, so no place is given back for it.
    await runPackaged(notes.remove, ctx, args)
    await backend.billing.releaseQuota(ctx, 'notes')
    return null
  },
})

export const search = user.action({
  args: { query: v.string(), limit: v.optional(v.number()) },
  returns: v.object({
    passages: v.array(v.object({
      text: v.string(),
      score: v.number(),
      document: v.object({ id: v.string(), title: v.string() }),
    })),
  }),
  sensitive: true,
  limit: false, // the store's own function spends `ai`
  handler: async (ctx, args): Promise<{ passages: { text: string, score: number, document: { id: string, title: string } }[] }> => {
    requireDemoPasskey(ctx)
    return await runPackaged(notes.search, ctx, args)
  },
})
