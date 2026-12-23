import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

// The app's own table: the packaged functions never read it, the app's do.
export default defineSchema({
  notes: defineTable({
    body: v.string(),
    authorId: v.string(),
    workspaceId: v.optional(v.string()),
  }).index('by_author', ['authorId']).searchIndex('search_body', { searchField: 'body' }),
})
