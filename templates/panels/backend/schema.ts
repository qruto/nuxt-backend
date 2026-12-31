import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

/** A drawn panel: its image, in the package's storage (ctx.storeImage), by its id as a string. */
const panel = v.object({ imageId: v.string(), caption: v.string() })

// Panels' tables. The package keeps its tables in its own component, so this
// schema holds only the app's: a strip belongs to the workspace it was made
// in.
export default defineSchema({
  strips: defineTable({
    workspaceId: v.string(),
    authorId: v.string(),
    authorEmail: v.string(),
    idea: v.string(),
    status: v.union(v.literal('draft'), v.literal('queued'), v.literal('ready')),
    // An upload the package's storage keeps (the `storage` key of backend.ts): its id, as a string.
    photoId: v.optional(v.string()),
    jobId: v.optional(v.string()),
    // The drawn panels, each image its workspace's file, stored by the job.
    panels: v.array(panel),
    hidden: v.optional(v.boolean()),
  })
    .index('by_workspace', ['workspaceId'])
    // The words of an idea, within one workspace, hidden strips apart (strips.find).
    .searchIndex('search_idea', { searchField: 'idea', filterFields: ['workspaceId', 'hidden'] })
    // An account's strips, for its export and its erasure (the `account` key of backend.ts).
    .index('by_author', ['authorId']),
})
