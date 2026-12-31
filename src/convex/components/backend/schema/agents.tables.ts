import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { vAgentApp } from '../../../agents/validators.js'

/**
 * The AI assistants people connected (see `agents.ts`). `agentRequests` holds
 * one run of the consent page, from the moment it opened to a few minutes
 * after its code was used, so a code used twice is noticed.
 * `agentConnections` holds what a person allowed: one row per approval, for
 * one workspace. `agentTokens` holds the hashes of its tokens, never a
 * token: a row is an access token and the refresh token handed out with it.
 */
export const agentTables = {
  agentRequests: defineTable({
    userId: v.string(),
    app: vAgentApp,
    /** Where the answer goes, checked against the app's own list. */
    redirectUri: v.string(),
    /** The app's own value, handed back as it came. */
    state: v.optional(v.string()),
    /** PKCE's S256 challenge: only whoever made it can use the code. */
    codeChallenge: v.string(),
    /** The permissions the app asked for. */
    permissions: v.array(v.string()),
    createdAt: v.number(),
    /** The page's time to answer, then the code's time to be used, then how long a second use is noticed. */
    expiresAt: v.number(),
    /** What the person allowed, once they did, with the code's hash. */
    approval: v.optional(v.object({
      codeHash: v.string(),
      workspaceId: v.string(),
      permissions: v.array(v.string()),
      /** The code's own end. */
      expiresAt: v.number(),
      /** The connection the code started, once it was used. */
      connectionId: v.optional(v.id('agentConnections')),
    })),
  })
    .index('by_userId', ['userId'])
    .index('by_codeHash', ['approval.codeHash'])
    .index('by_expiresAt', ['expiresAt']),

  agentConnections: defineTable({
    userId: v.string(),
    /** The one workspace it acts in. */
    workspaceId: v.string(),
    app: vAgentApp,
    /** The permissions the person allowed, by name. */
    permissions: v.array(v.string()),
    createdAt: v.number(),
    /** When it last did something, written at most hourly. */
    lastUsedAt: v.number(),
    /** Moves on with every refresh, never past a year from `createdAt`. */
    expiresAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_workspaceId_and_userId', ['workspaceId', 'userId'])
    .index('by_expiresAt', ['expiresAt']),

  agentTokens: defineTable({
    connectionId: v.id('agentConnections'),
    /** SHA-256 of each token. */
    accessHash: v.string(),
    refreshHash: v.string(),
    accessExpiresAt: v.number(),
    /** The refresh token's end: the row goes with it. */
    expiresAt: v.number(),
    /** The pair this one replaced. */
    parentId: v.optional(v.id('agentTokens')),
    /** When either token was first used: the app received the pair. */
    usedAt: v.optional(v.number()),
    /** When its refresh token was last exchanged for a new pair. */
    replacedAt: v.optional(v.number()),
    /** Nobody used it and the pair before it was exchanged again: whoever turns up with it has a copy. */
    dropped: v.optional(v.boolean()),
  })
    .index('by_accessHash', ['accessHash'])
    .index('by_refreshHash', ['refreshHash'])
    .index('by_connectionId', ['connectionId'])
    .index('by_parentId', ['parentId'])
    .index('by_expiresAt', ['expiresAt']),
}
