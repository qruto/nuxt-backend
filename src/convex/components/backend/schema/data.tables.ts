import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** A file's owner, as `storage.store` and `storage.claim` record it: an account, and the workspace whose members read it. */
export const vFileOwner = v.object({ userId: v.string(), workspaceId: v.optional(v.string()) })

/**
 * Files (see `storage.ts`). `files` holds one owner record per file the
 * app keeps: who owns it, whose quota counts it, its size and the type read
 * from its bytes, and, while a claimed upload is still being checked, what
 * the check looks for. `uploads` holds one row per upload started and not
 * yet claimed: the account it belongs to, and its file once it arrived. `fileUsage` counts each quota holder's files and
 * bytes in one row, so a check and a claim read and write the same document.
 * `shareLinks` holds one link per shared row of the app's: the SHA-256 of
 * its token, never the token.
 */
export const storageTables = {
  files: defineTable({
    /** The id the app holds and passes back. */
    storageId: v.id('_storage'),
    /** The copy served in its place once its metadata was stripped; absent while it is the file itself. */
    servedId: v.optional(v.id('_storage')),
    /** Where its bytes are in the storage bucket, for a large file: `storageId` then holds a stand-in. */
    objectKey: v.optional(v.string()),
    userId: v.string(),
    workspaceId: v.optional(v.string()),
    /** Whose quota counts it: the billing entity, or the workspace (else the account) the owner names. */
    holder: v.string(),
    /** Its size in bytes, after stripping once the check ran. */
    size: v.number(),
    /** The type read from its bytes; absent while a claimed upload waits for its check. */
    contentType: v.optional(v.string()),
    /** `checking` from a claim until the type check and stripping ran; `ready` once its URL may be served. */
    status: v.union(v.literal('checking'), v.literal('ready')),
    /** What the check of a claimed upload looks for. */
    check: v.optional(v.object({ accept: v.array(v.string()), strip: v.boolean() })),
    /** The SHA-256 of the file without an image's metadata, hex, once known: what a removed intimate image's identical copies are found by. */
    sha256: v.optional(v.string()),
    /** Set when an intimate-image removal named it while it was checked: the check blocks its stripped bytes and removes it with their copies. */
    removal: v.optional(v.object({ decision: v.optional(v.id('reportDecisions')) })),
    createdAt: v.number(),
    /** When it goes, epoch ms: the component's maintenance deletes it within the hour after. The app's word (`storage.expire`), or a day after its claim while it waits for its check. */
    expiresAt: v.optional(v.number()),
  })
    .index('storageId', ['storageId'])
    .index('expiresAt', ['expiresAt'])
    .index('servedId', ['servedId'])
    .index('sha256', ['sha256'])
    .index('userId_workspaceId', ['userId', 'workspaceId'])
    .index('workspaceId', ['workspaceId']),
  uploads: defineTable({
    /** The account that started it: the only one a claim keeps it for. */
    userId: v.string(),
    /** The file it sent, once it arrived. */
    storageId: v.optional(v.id('_storage')),
    /** Where its file goes in the storage bucket, and the only size the bucket takes there; absent for one sent to storage. */
    objectKey: v.optional(v.string()),
    size: v.optional(v.number()),
  })
    .index('storageId', ['storageId'])
    .index('userId', ['userId']),
  fileUsage: defineTable({
    holder: v.string(),
    files: v.number(),
    bytes: v.number(),
  })
    .index('holder', ['holder']),
  /**
   * The URL clock: one row its cron moves every half hour. A query that
   * signs a URL shorter than a day reads it and counts the expiry from it,
   * so a live query runs again and its page holds fresh URLs before the old
   * ones expire, and answers the same URL between steps.
   */
  urlClock: defineTable({
    tickedAt: v.number(),
  }),
  shareLinks: defineTable({
    /** The app's table the shared row is in. */
    table: v.string(),
    /** The shared row's id. */
    rowId: v.string(),
    /** The SHA-256 of the link's token, hex. */
    tokenHash: v.string(),
    /** Who turned it on. */
    sharedBy: v.string(),
    sharedAt: v.number(),
  })
    .index('table_rowId', ['table', 'rowId'])
    .index('tokenHash', ['tokenHash'])
    .index('sharedBy', ['sharedBy']),
}
