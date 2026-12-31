import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** What a secret that opens nothing is answered: no key has it, or its key was turned off or has ended. */
export const vKeyRefusal = v.object({ refused: v.union(v.literal('unknown'), v.literal('revoked'), v.literal('expired')) })

/**
 * The API keys of workspaces (see `apiKeys.ts`). A key and its secret are
 * separate rows: a replaced secret keeps the key's name, permissions, cap
 * and history, and two secrets of one key live side by side only while the
 * old one runs out. Of a secret only its SHA-256 is kept, which is enough
 * for 256 random bits.
 */
export const apiKeyTables = {
  apiKeys: defineTable({
    workspaceId: v.string(),
    name: v.string(),
    /** What it may do, each a name of the app's `permissions`. */
    permissions: v.array(v.string()),
    /** The account that made it, or replaced its secret last, so the one person who has read the secret that works. Its stand-in once that account is erased. */
    createdBy: v.string(),
    createdAt: v.number(),
    /** When it stops by itself. Absent only where the app allows a key with no end. */
    expiresAt: v.optional(v.number()),
    /** The most credits it may spend in a calendar month (UTC). Absent for no cap. */
    monthlyCredits: v.optional(v.number()),
    /** The last use of a secret whose row is gone: the live ones carry their own. */
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    revokedBy: v.optional(v.string()),
  })
    .index('workspaceId_revokedAt_expiresAt', ['workspaceId', 'revokedAt', 'expiresAt'])
    .index('createdBy', ['createdBy'])
    .index('revokedBy', ['revokedBy'])
    .index('revokedAt', ['revokedAt'])
    .index('expiresAt', ['expiresAt']),
  apiKeySecrets: defineTable({
    keyId: v.id('apiKeys'),
    /** SHA-256 of the whole secret, hex. */
    hash: v.string(),
    /** Its first and last characters, which a person tells it apart by: `panels_live_…x4Tq`. */
    start: v.string(),
    end: v.string(),
    createdAt: v.number(),
    /** When a replaced secret stops working. Absent on the current one. */
    expiresAt: v.optional(v.number()),
    /** Noted at most every five minutes, so a busy key does not write on every call. */
    lastUsedAt: v.optional(v.number()),
  })
    .index('hash', ['hash'])
    .index('keyId', ['keyId'])
    .index('expiresAt', ['expiresAt']),
  /**
   * The credits a key has spent in a calendar month (UTC): what its cap
   * counts. A row of its own, so a key at work never rewrites the row every
   * call reads.
   */
  apiKeySpends: defineTable({
    keyId: v.id('apiKeys'),
    /** The month, `2026-12`. */
    month: v.string(),
    credits: v.number(),
  })
    .index('keyId_month', ['keyId', 'month']),
  /**
   * What a write sent with an `Idempotency-Key` answered, so its repeat is
   * answered the same and nothing happens twice. Written in the
   * transaction of the write itself. Kept 24 hours.
   */
  apiReplies: defineTable({
    /** Whose write: the caller's kind and id, such as `key:<id>`. */
    caller: v.string(),
    /** The `Idempotency-Key` the request carried. */
    token: v.string(),
    /** SHA-256 of the request: another request under the same token is refused. */
    request: v.string(),
    /** The answer, as JSON. */
    reply: v.string(),
    at: v.number(),
  })
    .index('caller_token', ['caller', 'token'])
    .index('at', ['at']),
}
