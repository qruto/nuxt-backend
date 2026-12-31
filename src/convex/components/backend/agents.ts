import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel.js'
import { mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { accountOf, isBanned } from './people.js'
import { madeOf } from './roles.js'
import {
  AGENT_ACCESS_TTL_MS,
  AGENT_CODE_MEMORY_MS,
  AGENT_CODE_TTL_MS,
  AGENT_CONNECTION_TTL_MS,
  AGENT_CONNECTIONS_MAX,
  AGENT_IDLE_TTL_MS,
  AGENT_LAST_USED_GRANULARITY_MS,
  AGENT_REQUEST_TTL_MS,
  AGENT_ROTATION_GRACE_MS,
  AGENT_RENEWALS_PER_HOUR,
} from '../../agents/rules.js'
import { type AgentAnswer, type AgentApproval, type AgentCheck, type AgentConnection, type AgentTokens, type AgentWorkspace, vAgentAnswer, vAgentApp, vAgentApproval, vAgentCheck, vAgentConnection, vAgentTokens, vAgentWorkspace, vConnectedApp } from '../../agents/validators.js'

/**
 * The AI assistants people connect over MCP: the component's half of the
 * OAuth flow. Each step is one transaction, so a code is exchanged once and
 * a refresh token has one outcome however the requests race. The routes hash
 * every code and token before they call here: nothing in these tables can be
 * used by whoever reads them.
 *
 * A connection is the person's approval, for one workspace. Its tokens say
 * nothing by themselves: every call reads the connection, the account, the
 * ban and the membership as they are now ({@link check}), so ending any of
 * them ends the access at once.
 *
 * Refresh tokens rotate. One that comes back after the pair made from it was
 * used is a copy, so the whole connection ends. Two cases are not a copy: an
 * app that renews twice in the same moment, and one that never received the
 * answer ({@link refresh}).
 *
 * Reachable only through the app (`src/convex/agents/`).
 */

/** The pending requests one person keeps: opening the page again and again leaves no pile. */
const PENDING_REQUESTS_MAX = 20

/** Token rows deleted with their connection in one transaction. Any left name a connection that is gone, and expire by themselves. */
const TOKENS_PER_END = 200

/** The most workspaces the consent page offers. */
const WORKSPACES_MAX = 100

/** The most connections one call ends when a workspace goes; the rest can't be used either, and expire. */
const CONNECTIONS_PER_SWEEP = 100

/** The workspace, the person's role there and what it holds where the workspace made it, while they are a member of it now; `null` when they are not, or it is gone. */
async function memberWorkspace(ctx: QueryCtx, userId: string, workspaceId: string): Promise<Doc<'organization'> & Pick<AgentWorkspace, 'role' | 'made'> | null> {
  const id = ctx.db.normalizeId('organization', workspaceId)
  const [workspace, member] = await Promise.all([
    id ? ctx.db.get('organization', id) : null,
    ctx.db.query('member').withIndex('organizationId_userId', q => q.eq('organizationId', workspaceId).eq('userId', userId)).first(),
  ])
  return member && workspace && { ...workspace, role: member.role, made: await madeOf(ctx, workspaceId, member.role) }
}

const connectionOf = ({ _id, userId, workspaceId, app, permissions }: Doc<'agentConnections'>): AgentConnection =>
  ({ id: _id, userId, workspaceId, app, permissions })

/** Delete a connection with its tokens. */
async function removeConnection(ctx: MutationCtx, connection: Doc<'agentConnections'>): Promise<void> {
  for (const token of await ctx.db.query('agentTokens').withIndex('by_connectionId', q => q.eq('connectionId', connection._id)).take(TOKENS_PER_END)) {
    await ctx.db.delete('agentTokens', token._id)
  }
  await ctx.db.delete('agentConnections', connection._id)
}

// ── The consent page ────────────────────────────────────────────────────

/** The workspaces a person can connect an app to: the ones they are a member of. */
export const workspaces = query({
  args: { userId: v.string() },
  returns: v.array(vAgentWorkspace),
  handler: async (ctx, { userId }) => {
    const members = await ctx.db.query('member').withIndex('userId', q => q.eq('userId', userId)).take(WORKSPACES_MAX)
    const rows = await Promise.all(members.map(async ({ organizationId, role }) => {
      const id = ctx.db.normalizeId('organization', organizationId)
      const workspace = id && await ctx.db.get('organization', id)
      return workspace && { id: workspace._id, name: workspace.name, role, made: await madeOf(ctx, organizationId, role) }
    }))
    return rows.filter(row => row !== null)
  },
})

/** Keep a request an app sent a person here with, already checked, until they answer. Returns its id. */
export const request = mutation({
  args: {
    userId: v.string(),
    app: vAgentApp,
    redirectUri: v.string(),
    state: v.optional(v.string()),
    codeChallenge: v.string(),
    permissions: v.array(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const now = Date.now()
    const pending = (await ctx.db.query('agentRequests').withIndex('by_userId', q => q.eq('userId', args.userId)).take(PENDING_REQUESTS_MAX * 2)).filter(row => !row.approval)
    for (const row of pending.slice(0, Math.max(0, pending.length - PENDING_REQUESTS_MAX + 1))) await ctx.db.delete('agentRequests', row._id)
    return await ctx.db.insert('agentRequests', { ...args, createdAt: now, expiresAt: now + AGENT_REQUEST_TTL_MS })
  },
})

/** The person's own request while it waits for an answer. */
async function pendingRequest(ctx: QueryCtx, userId: string, requestId: string): Promise<Doc<'agentRequests'> | null> {
  const id = ctx.db.normalizeId('agentRequests', requestId)
  const row = id ? await ctx.db.get('agentRequests', id) : null
  return row && row.userId === userId && !row.approval && row.expiresAt > Date.now() ? row : null
}

const answered = ({ redirectUri, state }: Doc<'agentRequests'>): AgentAnswer => ({ redirectUri, ...(state === undefined ? {} : { state }) })

/**
 * The person allowed it: keep what they allowed, with the hash of the code
 * the app exchanges next. Only what the app asked for can be allowed.
 */
export const approve = mutation({
  args: { userId: v.string(), requestId: v.string(), workspaceId: v.string(), permissions: v.array(v.string()), codeHash: v.string() },
  returns: vAgentApproval,
  handler: async (ctx, { userId, requestId, workspaceId, permissions, codeHash }): Promise<AgentApproval> => {
    const row = await pendingRequest(ctx, userId, requestId)
    if (!row) return { ok: false, reason: 'expired' }
    if (!await memberWorkspace(ctx, userId, workspaceId)) return { ok: false, reason: 'not_a_member' }
    if (await isFull(ctx, userId)) return { ok: false, reason: 'too_many' }
    const expiresAt = Date.now() + AGENT_CODE_TTL_MS
    await ctx.db.patch('agentRequests', row._id, {
      expiresAt,
      approval: { codeHash, workspaceId, permissions: row.permissions.filter(name => permissions.includes(name)), expiresAt },
    })
    return { ok: true, ...answered(row) }
  },
})

/** The person said no: the request goes. `null` when it was answered or ran out. */
export const decline = mutation({
  args: { userId: v.string(), requestId: v.string() },
  returns: v.union(v.null(), vAgentAnswer),
  handler: async (ctx, { userId, requestId }) => {
    const row = await pendingRequest(ctx, userId, requestId)
    if (!row) return null
    await ctx.db.delete('agentRequests', row._id)
    return answered(row)
  },
})

/** Whether the person has as many connected apps as one person may. */
async function isFull(ctx: QueryCtx, userId: string): Promise<boolean> {
  return (await ctx.db.query('agentConnections').withIndex('by_userId', q => q.eq('userId', userId)).take(AGENT_CONNECTIONS_MAX)).length >= AGENT_CONNECTIONS_MAX
}

// ── Tokens ──────────────────────────────────────────────────────────────

/** The hashes of a new pair of tokens. */
const vPair = { accessHash: v.string(), refreshHash: v.string() }

const refused = (reason: Extract<AgentTokens, { ok: false }>['reason']): AgentTokens => ({ ok: false, reason })

/** End a connection whose code or token turned up twice. */
async function endReused(ctx: MutationCtx, connection: Doc<'agentConnections'> | null): Promise<AgentTokens> {
  if (!connection) return refused('unknown')
  await removeConnection(ctx, connection)
  return { ok: false, reason: 'reused', ended: connectionOf(connection) }
}

/** Keep a new pair, and move the connection's end on. */
async function issue(ctx: MutationCtx, connection: Doc<'agentConnections'>, pair: { accessHash: string, refreshHash: string }, now: number, parentId?: Id<'agentTokens'>): Promise<AgentTokens> {
  const expiresAt = Math.min(now + AGENT_IDLE_TTL_MS, connection.createdAt + AGENT_CONNECTION_TTL_MS)
  const accessExpiresAt = Math.min(now + AGENT_ACCESS_TTL_MS, expiresAt)
  await ctx.db.patch('agentConnections', connection._id, { expiresAt, lastUsedAt: now })
  await ctx.db.insert('agentTokens', { ...pair, connectionId: connection._id, accessExpiresAt, expiresAt, ...(parentId ? { parentId } : {}) })
  return { ok: true, connection: connectionOf(connection), expiresIn: Math.floor((accessExpiresAt - now) / 1000) }
}

/**
 * Exchange an allowed request's code for the connection and its first pair
 * of tokens. `codeChallenge` is made from the verifier the app sent: only
 * the app that started the request has it. A code that comes back with the
 * right one was used by two holders, so the connection it started ends.
 */
export const exchange = mutation({
  args: { codeHash: v.string(), appId: v.string(), redirectUri: v.optional(v.string()), codeChallenge: v.string(), ...vPair },
  returns: vAgentTokens,
  handler: async (ctx, { codeHash, appId, redirectUri, codeChallenge, ...pair }): Promise<AgentTokens> => {
    const now = Date.now()
    const row = await ctx.db.query('agentRequests').withIndex('by_codeHash', q => q.eq('approval.codeHash', codeHash)).first()
    const approval = row?.approval
    if (!row || !approval) return refused('unknown')
    if (row.app.id !== appId || row.codeChallenge !== codeChallenge || (redirectUri !== undefined && redirectUri !== row.redirectUri)) return refused('mismatch')
    if (approval.connectionId) return await endReused(ctx, await ctx.db.get('agentConnections', approval.connectionId))
    if (approval.expiresAt <= now) return refused('expired')
    const user = await accountOf(ctx, row.userId)
    if (!user || isBanned(user, now) || !await memberWorkspace(ctx, row.userId, approval.workspaceId) || await isFull(ctx, row.userId)) return refused('access_lost')
    const connectionId = await ctx.db.insert('agentConnections', {
      userId: row.userId,
      workspaceId: approval.workspaceId,
      app: row.app,
      permissions: approval.permissions,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + AGENT_IDLE_TTL_MS,
    })
    await ctx.db.patch('agentRequests', row._id, { expiresAt: now + AGENT_CODE_MEMORY_MS, approval: { ...approval, connectionId } })
    return await issue(ctx, (await ctx.db.get('agentConnections', connectionId))!, pair, now)
  },
})

/**
 * Whether an exchanged refresh token may be exchanged again. Within a minute
 * it may: the app renewed twice at once, and each answer works. Later it may
 * only while nobody used what it was exchanged for, so the answer was lost
 * on its way: those pairs are dropped, and one that turns up after all ends
 * the connection.
 */
async function mayExchangeAgain(ctx: MutationCtx, token: Doc<'agentTokens'>, replacedAt: number, now: number): Promise<boolean> {
  if (now - replacedAt <= AGENT_ROTATION_GRACE_MS) return true
  const issued = await ctx.db.query('agentTokens').withIndex('by_parentId', q => q.eq('parentId', token._id)).take(TOKENS_PER_END)
  if (issued.some(row => row.usedAt !== undefined)) return false
  for (const row of issued) await ctx.db.patch('agentTokens', row._id, { dropped: true })
  return true
}

/** Whether a connection renewed as often as one may within the hour: an app that renews in a loop fills no table. */
async function renewsTooOften(ctx: QueryCtx, connectionId: Id<'agentConnections'>, now: number): Promise<boolean> {
  const recent = await ctx.db.query('agentTokens').withIndex('by_connectionId', q => q.eq('connectionId', connectionId).gt('_creationTime', now - 60 * 60 * 1000)).take(AGENT_RENEWALS_PER_HOUR)
  return recent.length >= AGENT_RENEWALS_PER_HOUR
}

/** Exchange a refresh token for a new pair. */
export const refresh = mutation({
  args: { token: v.string(), appId: v.string(), ...vPair },
  returns: vAgentTokens,
  handler: async (ctx, { token: hash, appId, ...pair }): Promise<AgentTokens> => {
    const now = Date.now()
    const token = await ctx.db.query('agentTokens').withIndex('by_refreshHash', q => q.eq('refreshHash', hash)).first()
    const connection = token && await ctx.db.get('agentConnections', token.connectionId)
    if (!token || !connection) return refused('unknown')
    if (connection.app.id !== appId) return refused('mismatch')
    if (token.expiresAt <= now) return refused('expired')
    if (token.dropped || (token.replacedAt !== undefined && !await mayExchangeAgain(ctx, token, token.replacedAt, now))) return await endReused(ctx, connection)
    const user = await accountOf(ctx, connection.userId)
    if (!user || isBanned(user, now) || !await memberWorkspace(ctx, connection.userId, connection.workspaceId)) return refused('access_lost')
    if (await renewsTooOften(ctx, connection._id, now)) return refused('too_many')
    // The grace runs from the first exchange: later ones in the same minute do not stretch it.
    const replacedAt = token.replacedAt !== undefined && now - token.replacedAt <= AGENT_ROTATION_GRACE_MS ? token.replacedAt : now
    await ctx.db.patch('agentTokens', token._id, { replacedAt, usedAt: token.usedAt ?? now })
    return await issue(ctx, connection, pair, now, token._id)
  },
})

// ── Calls ───────────────────────────────────────────────────────────────

/** Who a connection acts for, and where, everything read as it is now. */
async function standing(ctx: QueryCtx, connection: Doc<'agentConnections'>, now: number): Promise<AgentCheck> {
  if (connection.expiresAt <= now) return { ok: false, reason: 'expired' }
  const [user, workspace] = await Promise.all([accountOf(ctx, connection.userId), memberWorkspace(ctx, connection.userId, connection.workspaceId)])
  if (user && isBanned(user, now)) return { ok: false, reason: 'banned' }
  if (!user || !workspace) return { ok: false, reason: 'access_lost', end: connection._id }
  return {
    ok: true,
    connection: connectionOf(connection),
    user: { id: user._id, name: user.name },
    workspace: { id: workspace._id, slug: workspace.slug, name: workspace.name, role: workspace.role, made: workspace.made },
    touch: now - connection.lastUsedAt >= AGENT_LAST_USED_GRANULARITY_MS,
  }
}

/** Who a connection acts for, by its id: for a function that runs what an access token was checked for, in its own transaction. */
export const connection = query({
  args: { connectionId: v.string() },
  returns: vAgentCheck,
  handler: async (ctx, { connectionId }): Promise<AgentCheck> => {
    const id = ctx.db.normalizeId('agentConnections', connectionId)
    const row = id ? await ctx.db.get('agentConnections', id) : null
    return row ? await standing(ctx, row, Date.now()) : { ok: false, reason: 'unknown' }
  },
})

/** Who an access token acts for, and where. */
export const check = query({
  args: { accessHash: v.string() },
  returns: vAgentCheck,
  handler: async (ctx, { accessHash }): Promise<AgentCheck> => {
    const now = Date.now()
    const token = await ctx.db.query('agentTokens').withIndex('by_accessHash', q => q.eq('accessHash', accessHash)).first()
    const connection = token && await ctx.db.get('agentConnections', token.connectionId)
    if (!token || !connection) return { ok: false, reason: 'unknown' }
    if (token.dropped) return { ok: false, reason: 'reused', end: connection._id }
    if (token.accessExpiresAt <= now) return { ok: false, reason: 'expired' }
    const found = await standing(ctx, connection, now)
    return found.ok && token.usedAt === undefined ? { ...found, touch: true } : found
  },
})

/** Write down that a token was used, and when its connection last was. */
export const touch = mutation({
  args: { accessHash: v.string() },
  returns: v.null(),
  handler: async (ctx, { accessHash }) => {
    const now = Date.now()
    const token = await ctx.db.query('agentTokens').withIndex('by_accessHash', q => q.eq('accessHash', accessHash)).first()
    if (!token) return null
    if (token.usedAt === undefined) await ctx.db.patch('agentTokens', token._id, { usedAt: now })
    const connection = await ctx.db.get('agentConnections', token.connectionId)
    if (connection && now - connection.lastUsedAt >= AGENT_LAST_USED_GRANULARITY_MS) await ctx.db.patch('agentConnections', connection._id, { lastUsedAt: now })
    return null
  },
})

// ── Ending one ──────────────────────────────────────────────────────────

/** The person's connected apps, the newest first. */
export const list = query({
  args: { userId: v.string() },
  returns: v.array(vConnectedApp),
  handler: async (ctx, { userId }) => {
    const now = Date.now()
    const rows = await ctx.db.query('agentConnections').withIndex('by_userId', q => q.eq('userId', userId)).order('desc').take(AGENT_CONNECTIONS_MAX)
    const listed = await Promise.all(rows.map(async ({ _id, app, workspaceId, permissions, createdAt, lastUsedAt, expiresAt }) => {
      const workspace = expiresAt > now ? await memberWorkspace(ctx, userId, workspaceId) : null
      // One whose workspace the person left can do nothing: it is not connected any more.
      return workspace && { id: _id, app, workspace: { id: workspaceId, name: workspace.name, role: workspace.role, made: workspace.made }, permissions, createdAt, lastUsedAt, expiresAt }
    }))
    return listed.filter(row => row !== null)
  },
})

/** End a connection, the person's own when `userId` is given. Returns what ended, `null` when nothing did. */
export const end = mutation({
  args: { connectionId: v.string(), userId: v.optional(v.string()) },
  returns: v.union(v.null(), vAgentConnection),
  handler: async (ctx, { connectionId, userId }) => {
    const id = ctx.db.normalizeId('agentConnections', connectionId)
    const connection = id ? await ctx.db.get('agentConnections', id) : null
    if (!connection || (userId !== undefined && connection.userId !== userId)) return null
    await removeConnection(ctx, connection)
    return connectionOf(connection)
  },
})

/** End the connection either of its tokens names: the app signed itself out. */
export const revoke = mutation({
  args: { tokenHash: v.string() },
  returns: v.union(v.null(), vAgentConnection),
  handler: async (ctx, { tokenHash }) => {
    const token = await ctx.db.query('agentTokens').withIndex('by_refreshHash', q => q.eq('refreshHash', tokenHash)).first()
      ?? await ctx.db.query('agentTokens').withIndex('by_accessHash', q => q.eq('accessHash', tokenHash)).first()
    const connection = token && await ctx.db.get('agentConnections', token.connectionId)
    if (!connection) return null
    await removeConnection(ctx, connection)
    return connectionOf(connection)
  },
})

/** End the connections of a workspace that was deleted, or of one person who left it. They stopped working already: this removes their rows. */
export const endIn = mutation({
  args: { workspaceId: v.string(), userId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { workspaceId, userId }) => {
    const rows = await ctx.db.query('agentConnections')
      .withIndex('by_workspaceId_and_userId', q => userId === undefined ? q.eq('workspaceId', workspaceId) : q.eq('workspaceId', workspaceId).eq('userId', userId))
      .take(CONNECTIONS_PER_SWEEP)
    // The tokens name a connection that is gone, and expire by themselves.
    for (const row of rows) await ctx.db.delete('agentConnections', row._id)
    return null
  },
})

/**
 * An erasure's part: every request and connection of the account, and every
 * connection to a workspace that goes with it, its tokens first. Answers
 * whether more is left after `batch` rows.
 */
export async function forgetAgents(ctx: MutationCtx, { userId, deleted }: { userId?: string, deleted: readonly string[] }, batch: number): Promise<boolean> {
  let left = batch
  if (userId) {
    for (const row of await ctx.db.query('agentRequests').withIndex('by_userId', q => q.eq('userId', userId)).take(left)) {
      await ctx.db.delete('agentRequests', row._id)
      left--
    }
  }
  const sources = [
    ...(userId ? [() => ctx.db.query('agentConnections').withIndex('by_userId', q => q.eq('userId', userId)).first()] : []),
    ...deleted.map(workspaceId => () => ctx.db.query('agentConnections').withIndex('by_workspaceId_and_userId', q => q.eq('workspaceId', workspaceId)).first()),
  ]
  for (const next of sources) {
    for (let connection = await next(); connection; connection = await next()) {
      left = await forgetConnection(ctx, connection._id, left)
      if (left <= 0) return true
    }
  }
  return left <= 0
}

/** Delete a connection after its tokens, `left` rows at the most; answers how many more this batch may take. */
async function forgetConnection(ctx: MutationCtx, connectionId: Id<'agentConnections'>, left: number): Promise<number> {
  if (left <= 0) return 0
  const tokens = await ctx.db.query('agentTokens').withIndex('by_connectionId', q => q.eq('connectionId', connectionId)).take(left)
  for (const token of tokens) await ctx.db.delete('agentTokens', token._id)
  if (tokens.length >= left) return 0
  await ctx.db.delete('agentConnections', connectionId)
  return left - tokens.length - 1
}
