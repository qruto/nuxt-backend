import { type Infer, v } from 'convex/values'
import { internal } from './_generated/api.js'
import type { Doc, Id } from './_generated/dataModel.js'
import { internalMutation, mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { isBanned } from './people.js'
import { vKeyRefusal } from './schema.js'

/**
 * The API keys of workspaces: the component's half. A key belongs to its
 * workspace, never to the person who made it, so an integration outlives
 * whoever set it up, unless the app banned that account. The app makes the secret (in an action, whose random
 * source is no replayed seed) and hands over its hash; nothing here ever
 * holds the secret.
 *
 * `admit` finds a key by the hash of the secret a request carried, once per
 * request. `caller` reads it again, by id, in the transaction that does the
 * work, so a key turned off a moment ago does nothing more.
 *
 * Reachable only through the app (`src/convex/keys/`).
 */

/** How often a secret's last use is noted: a busy key must not write on every call. */
const LAST_USE_STEP_MS = 5 * 60 * 1000

/** How long a key stays listed after it ended, so people can see why an integration stopped. Then the maintenance sweep removes it. */
export const ENDED_KEY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

/** How long the answer to a write sent with an `Idempotency-Key` is kept. */
export const REPLY_RETENTION_MS = 24 * 60 * 60 * 1000

/** The most secrets one key has at a time: the current one, and the replaced ones still running out. */
const SECRETS_MAX = 10

/** The most ended keys a workspace's list shows, newest first. */
const ENDED_KEYS_SHOWN = 50

/** The rows one batch of a deleted workspace's keys removes. */
const DROP_BATCH = 100

const vSecret = v.object({ hash: v.string(), start: v.string(), end: v.string() })

/** Whether a key still works at `now`. */
const isLive = (key: Pick<Doc<'apiKeys'>, 'revokedAt' | 'expiresAt'>, now: number): boolean =>
  key.revokedAt === undefined && (key.expiresAt === undefined || key.expiresAt > now)

const secretsOf = (ctx: QueryCtx, keyId: Id<'apiKeys'>) =>
  ctx.db.query('apiKeySecrets').withIndex('keyId', q => q.eq('keyId', keyId)).order('desc').take(SECRETS_MAX)

/** The live keys of a workspace, newest first. At most its limit are live, so however many ended by date, none is ever missing here. */
async function liveKeys(ctx: QueryCtx, workspaceId: string, now: number): Promise<Doc<'apiKeys'>[]> {
  const standing = () => ctx.db.query('apiKeys')
  const endless = await standing().withIndex('workspaceId_revokedAt_expiresAt', q => q.eq('workspaceId', workspaceId).eq('revokedAt', undefined).eq('expiresAt', undefined)).collect()
  const dated = await standing().withIndex('workspaceId_revokedAt_expiresAt', q => q.eq('workspaceId', workspaceId).eq('revokedAt', undefined).gt('expiresAt', now)).collect()
  return [...endless, ...dated].sort((a, b) => b._creationTime - a._creationTime)
}

/** The keys of a workspace that ended lately, the last to end first. */
async function endedKeys(ctx: QueryCtx, workspaceId: string, now: number): Promise<Doc<'apiKeys'>[]> {
  const expired = await ctx.db.query('apiKeys')
    .withIndex('workspaceId_revokedAt_expiresAt', q => q.eq('workspaceId', workspaceId).eq('revokedAt', undefined).gt('expiresAt', 0).lte('expiresAt', now)).order('desc').take(ENDED_KEYS_SHOWN)
  const revoked = await ctx.db.query('apiKeys')
    .withIndex('workspaceId_revokedAt_expiresAt', q => q.eq('workspaceId', workspaceId).gt('revokedAt', 0)).order('desc').take(ENDED_KEYS_SHOWN)
  const endedAt = (key: Doc<'apiKeys'>) => key.revokedAt ?? key.expiresAt!
  return [...expired, ...revoked].sort((a, b) => endedAt(b) - endedAt(a)).slice(0, ENDED_KEYS_SHOWN)
}

/** The key an id names, if it is the workspace's; `null` for any other. */
async function keyOf(ctx: QueryCtx, workspaceId: string, id: string): Promise<Doc<'apiKeys'> | null> {
  const keyId = ctx.db.normalizeId('apiKeys', id)
  const key = keyId ? await ctx.db.get('apiKeys', keyId) : null
  return key?.workspaceId === workspaceId ? key : null
}

/** The month an instant is in, in UTC, as the spend rows name it: `2026-12`. */
const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7)

const spendOf = (ctx: QueryCtx, keyId: Id<'apiKeys'>, at: number) =>
  ctx.db.query('apiKeySpends').withIndex('keyId_month', q => q.eq('keyId', keyId).eq('month', monthOf(at))).unique()

/**
 * Whether a live key no longer works because of who made it: an account the
 * app banned knows its secret, and with `makerPays` (`billTo: 'user'`) one
 * that left the workspace would go on paying. Somebody else's replacement of
 * the secret starts it again.
 */
async function isStopped(ctx: QueryCtx, key: Doc<'apiKeys'>, makerPays: boolean, now: number): Promise<boolean> {
  const userId = ctx.db.normalizeId('user', key.createdBy)
  const maker = userId ? await ctx.db.get('user', userId) : null
  if (maker && isBanned(maker, now)) return true
  if (!makerPays) return false
  const member = maker && await ctx.db.query('member').withIndex('organizationId_userId', q => q.eq('organizationId', key.workspaceId).eq('userId', maker._id)).first()
  return !member
}

const latest = (times: Array<number | undefined>): number | null => {
  const known = times.filter(time => time !== undefined)
  return known.length > 0 ? Math.max(...known) : null
}

const vKeyRow = v.object({
  id: v.string(),
  name: v.string(),
  permissions: v.array(v.string()),
  createdBy: v.string(),
  creator: v.union(v.string(), v.null()),
  createdAt: v.number(),
  expiresAt: v.union(v.number(), v.null()),
  monthlyCredits: v.union(v.number(), v.null()),
  lastUsedAt: v.union(v.number(), v.null()),
  revokedAt: v.union(v.number(), v.null()),
  /** Whether it stopped working because of its maker: banned, or gone from the workspace where the maker pays. */
  stopped: v.boolean(),
  /** The credits it spent this calendar month (UTC). */
  spent: v.number(),
  start: v.string(),
  end: v.string(),
  replaced: v.union(v.object({ end: v.string(), expiresAt: v.number(), lastUsedAt: v.union(v.number(), v.null()) }), v.null()),
})

/** One key as its workspace's managers read it. */
async function rowOf(ctx: QueryCtx, key: Doc<'apiKeys'>, makerPays: boolean, now: number): Promise<Infer<typeof vKeyRow>> {
  const secrets = await secretsOf(ctx, key._id)
  const current = secrets.find(secret => secret.expiresAt === undefined) ?? secrets[0]
  const replaced = secrets.find(secret => secret.expiresAt !== undefined && secret.expiresAt > now)
  const userId = ctx.db.normalizeId('user', key.createdBy)
  const creator = userId ? await ctx.db.get('user', userId) : null
  return {
    id: key._id,
    name: key.name,
    permissions: key.permissions,
    createdBy: key.createdBy,
    creator: creator?.name || null,
    createdAt: key.createdAt,
    expiresAt: key.expiresAt ?? null,
    monthlyCredits: key.monthlyCredits ?? null,
    lastUsedAt: latest([key.lastUsedAt, ...secrets.map(secret => secret.lastUsedAt)]),
    revokedAt: key.revokedAt ?? null,
    stopped: isLive(key, now) && await isStopped(ctx, key, makerPays, now),
    spent: (await spendOf(ctx, key._id, now))?.credits ?? 0,
    start: current?.start ?? '',
    end: current?.end ?? '',
    replaced: replaced ? { end: replaced.end, expiresAt: replaced.expiresAt!, lastUsedAt: replaced.lastUsedAt ?? null } : null,
  }
}

/** A workspace's keys: the live ones, newest first, then the ones that ended lately. */
export const list = query({
  args: { workspaceId: v.string(), makerPays: v.boolean() },
  returns: v.array(vKeyRow),
  handler: async (ctx, { workspaceId, makerPays }) => {
    const now = Date.now()
    const keys = [...await liveKeys(ctx, workspaceId, now), ...await endedKeys(ctx, workspaceId, now)]
    return await Promise.all(keys.map(key => rowOf(ctx, key, makerPays, now)))
  },
})

/** The live keys whose secret a member made, by name: what the removal of that member is told about. */
export const madeBy = query({
  args: { workspaceId: v.string(), userId: v.string() },
  returns: v.array(v.object({ id: v.string(), name: v.string() })),
  handler: async (ctx, { workspaceId, userId }) => {
    const live = await liveKeys(ctx, workspaceId, Date.now())
    return live.filter(key => key.createdBy === userId).map(key => ({ id: key._id, name: key.name }))
  },
})

/** Keep a new key with the hash of its secret. `null` when the workspace already has its most live keys. */
export const create = mutation({
  args: {
    workspaceId: v.string(),
    name: v.string(),
    permissions: v.array(v.string()),
    createdBy: v.string(),
    expiresAt: v.optional(v.number()),
    monthlyCredits: v.optional(v.number()),
    secret: vSecret,
    maxLive: v.number(),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { secret, maxLive, ...key }) => {
    const now = Date.now()
    if ((await liveKeys(ctx, key.workspaceId, now)).length >= maxLive) return null
    const keyId = await ctx.db.insert('apiKeys', { ...key, createdAt: now })
    await ctx.db.insert('apiKeySecrets', { keyId, ...secret, createdAt: now })
    return keyId
  },
})

/**
 * Give a live key a new secret. The old one works on for `overlap`
 * milliseconds, so a running integration can be moved over; one already
 * running out keeps its own end, or gets this one if that is sooner. A key
 * that stopped because of its maker has no overlap: the old secret is the
 * one that person knows, and the new maker must not bring it back. The key
 * itself gets a new end with its new secret (`expiresAt`, or none), and a new
 * maker: whoever replaced it is the one person who has read what works now.
 *
 * That person is handed all the key may do, so a key that may do something
 * in `withheld`, what their own role doesn't hold, stays as it is
 * (`beyond`).
 */
export const replace = mutation({
  args: { workspaceId: v.string(), id: v.string(), secret: vSecret, overlap: v.number(), by: v.string(), expiresAt: v.optional(v.number()), makerPays: v.boolean(), withheld: v.array(v.string()) },
  returns: v.union(v.object({ name: v.string() }), v.object({ refused: v.literal('beyond') }), v.null()),
  handler: async (ctx, { workspaceId, id, secret, overlap, by, expiresAt, makerPays, withheld }) => {
    const now = Date.now()
    const key = await keyOf(ctx, workspaceId, id)
    if (!key || !isLive(key, now)) return null
    if (key.permissions.some(permission => withheld.includes(permission))) return { refused: 'beyond' as const }
    // Never past the end the key had: the new end is for the new secret alone.
    const until = await isStopped(ctx, key, makerPays, now) ? now : Math.min(now + overlap, key.expiresAt ?? Infinity)
    const secrets = await secretsOf(ctx, key._id)
    for (const old of secrets) {
      if (old.expiresAt === undefined || old.expiresAt > until) await ctx.db.patch('apiKeySecrets', old._id, { expiresAt: until })
    }
    // The oldest go first, so a key replaced over and over never has more secrets than a read takes.
    for (const old of secrets.slice(SECRETS_MAX - 1)) {
      await noteLastUse(ctx, old)
      await ctx.db.delete('apiKeySecrets', old._id)
    }
    await ctx.db.insert('apiKeySecrets', { keyId: key._id, ...secret, createdAt: now })
    await ctx.db.patch('apiKeys', key._id, { createdBy: by, expiresAt })
    return { name: key.name }
  },
})

/** Change a live key's name, permissions or monthly cap (`null` for none). Answers its name and permissions as they were, or `null` for one that is not the workspace's or has ended. */
export const update = mutation({
  args: { workspaceId: v.string(), id: v.string(), name: v.optional(v.string()), permissions: v.optional(v.array(v.string())), monthlyCredits: v.optional(v.union(v.number(), v.null())) },
  returns: v.union(v.object({ name: v.string(), permissions: v.array(v.string()) }), v.null()),
  handler: async (ctx, { workspaceId, id, name, permissions, monthlyCredits }) => {
    const key = await keyOf(ctx, workspaceId, id)
    if (!key || !isLive(key, Date.now())) return null
    await ctx.db.patch('apiKeys', key._id, {
      ...(name === undefined ? {} : { name }),
      ...(permissions === undefined ? {} : { permissions }),
      ...(monthlyCredits === undefined ? {} : { monthlyCredits: monthlyCredits ?? undefined }),
    })
    return { name: key.name, permissions: key.permissions }
  },
})

/** Turn a key off, for good. Answers its name, or `null` for one that is not the workspace's or had ended already. */
export const revoke = mutation({
  args: { workspaceId: v.string(), id: v.string(), by: v.string() },
  returns: v.union(v.object({ name: v.string() }), v.null()),
  handler: async (ctx, { workspaceId, id, by }) => {
    const now = Date.now()
    const key = await keyOf(ctx, workspaceId, id)
    if (!key || !isLive(key, now)) return null
    await ctx.db.patch('apiKeys', key._id, { revokedAt: now, revokedBy: by })
    return { name: key.name }
  },
})

/**
 * The key behind the secret a request carried, found by the secret's hash,
 * or why it opens nothing: `unknown`, `revoked` or `expired`. Notes the
 * secret's last use.
 */
export const admit = mutation({
  args: { hash: v.string() },
  returns: v.union(v.object({ id: v.string(), workspaceId: v.string() }), vKeyRefusal),
  handler: async (ctx, { hash }) => {
    const now = Date.now()
    const secret = await ctx.db.query('apiKeySecrets').withIndex('hash', q => q.eq('hash', hash)).first()
    const key = secret ? await ctx.db.get('apiKeys', secret.keyId) : null
    if (!secret || !key) return { refused: 'unknown' as const }
    if (key.revokedAt !== undefined) return { refused: 'revoked' as const }
    if (!isLive(key, now) || (secret.expiresAt !== undefined && secret.expiresAt <= now)) return { refused: 'expired' as const }
    if (now - (secret.lastUsedAt ?? 0) >= LAST_USE_STEP_MS) await ctx.db.patch('apiKeySecrets', secret._id, { lastUsedAt: now })
    return { id: key._id, workspaceId: key.workspaceId }
  },
})

/** A working key and its workspace, as both are now: what a call made with it runs as. `null` once either has ended, or the key stopped. */
export const caller = query({
  args: { id: v.string(), makerPays: v.boolean() },
  returns: v.union(v.object({
    id: v.string(),
    name: v.string(),
    permissions: v.array(v.string()),
    createdBy: v.string(),
    workspace: v.object({ id: v.string(), slug: v.string(), name: v.string() }),
  }), v.null()),
  handler: async (ctx, { id, makerPays }) => {
    const now = Date.now()
    const keyId = ctx.db.normalizeId('apiKeys', id)
    const key = keyId ? await ctx.db.get('apiKeys', keyId) : null
    if (!key || !isLive(key, now) || await isStopped(ctx, key, makerPays, now)) return null
    const workspaceId = ctx.db.normalizeId('organization', key.workspaceId)
    const workspace = workspaceId ? await ctx.db.get('organization', workspaceId) : null
    if (!workspace) return null
    return {
      id: key._id,
      name: key.name,
      permissions: key.permissions,
      createdBy: key.createdBy,
      workspace: { id: workspace._id, slug: workspace.slug, name: workspace.name },
    }
  },
})

/** What the reminder scheduled for a key's end says. `null` once the key was turned off, or got another end. */
export const ending = query({
  args: { id: v.string(), expiresAt: v.number() },
  returns: v.union(v.object({ name: v.string(), workspaceId: v.string() }), v.null()),
  handler: async (ctx, { id, expiresAt }) => {
    const keyId = ctx.db.normalizeId('apiKeys', id)
    const key = keyId ? await ctx.db.get('apiKeys', keyId) : null
    if (!key || key.expiresAt !== expiresAt || !isLive(key, Date.now())) return null
    return { name: key.name, workspaceId: key.workspaceId }
  },
})

// ── What a key spends ─────────────────────────────────────────────────────

/**
 * A key's cap and what it has used of it this month, `held` credits of calls
 * under way included, when `amount` more would pass the cap; `null` when it
 * fits, there is no cap, or no key spends. A key gone by now has nothing to
 * spend: its cap reads as zero.
 */
export async function overKeyCap(ctx: QueryCtx, id: string | undefined, { amount, held }: { amount: number, held: number }, now: number): Promise<{ limit: number, used: number } | null> {
  if (id === undefined) return null
  const keyId = ctx.db.normalizeId('apiKeys', id)
  const key = keyId ? await ctx.db.get('apiKeys', keyId) : null
  if (!key) return { limit: 0, used: held }
  if (key.monthlyCredits === undefined) return null
  const used = ((await spendOf(ctx, key._id, now))?.credits ?? 0) + held
  return used + amount > key.monthlyCredits ? { limit: key.monthlyCredits, used } : null
}

/** Count credits a key spent, in the transaction that charged them. A spend no key made counts nowhere. */
export async function countKeySpend(ctx: MutationCtx, id: string | undefined, credits: number, now: number): Promise<void> {
  const keyId = id === undefined ? null : ctx.db.normalizeId('apiKeys', id)
  if (!keyId || !await ctx.db.get('apiKeys', keyId)) return
  const spend = await spendOf(ctx, keyId, now)
  if (spend) await ctx.db.patch('apiKeySpends', spend._id, { credits: spend.credits + credits })
  else await ctx.db.insert('apiKeySpends', { keyId, month: monthOf(now), credits })
}

// ── The answers to repeated writes ────────────────────────────────────────

/** What a write with this `Idempotency-Key` answered, within its 24 hours. */
export const reply = query({
  args: { caller: v.string(), token: v.string() },
  returns: v.union(v.object({ request: v.string(), reply: v.string() }), v.null()),
  handler: async (ctx, { caller, token }) => {
    const kept = await ctx.db.query('apiReplies').withIndex('caller_token', q => q.eq('caller', caller).eq('token', token)).first()
    return kept && kept.at > Date.now() - REPLY_RETENTION_MS ? { request: kept.request, reply: kept.reply } : null
  },
})

/** Keep a write's answer, in the write's own transaction: two repeats at once conflict here, and the second then finds the first's answer. */
export const keepReply = mutation({
  args: { caller: v.string(), token: v.string(), request: v.string(), reply: v.string() },
  returns: v.null(),
  handler: async (ctx, row) => {
    const old = await ctx.db.query('apiReplies').withIndex('caller_token', q => q.eq('caller', row.caller).eq('token', row.token)).first()
    if (old) await ctx.db.replace('apiReplies', old._id, { ...row, at: Date.now() })
    else await ctx.db.insert('apiReplies', { ...row, at: Date.now() })
    return null
  },
})

// ── Leaving nothing behind ────────────────────────────────────────────────

/** Keep a secret's last use on its key, before the secret goes. */
export async function noteLastUse(ctx: MutationCtx, secret: Doc<'apiKeySecrets'>): Promise<void> {
  const key = await ctx.db.get('apiKeys', secret.keyId)
  if (key && secret.lastUsedAt !== undefined && secret.lastUsedAt > (key.lastUsedAt ?? 0)) await ctx.db.patch('apiKeys', key._id, { lastUsedAt: secret.lastUsedAt })
}

/** Remove a key's secrets and what it counted, before the key itself goes. */
export async function dropPartsOf(ctx: MutationCtx, keyId: Id<'apiKeys'>): Promise<void> {
  for (const spend of await ctx.db.query('apiKeySpends').withIndex('keyId_month', q => q.eq('keyId', keyId)).collect()) await ctx.db.delete('apiKeySpends', spend._id)
  for (const secret of await ctx.db.query('apiKeySecrets').withIndex('keyId', q => q.eq('keyId', keyId)).collect()) await ctx.db.delete('apiKeySecrets', secret._id)
}

/**
 * An erased account's part in the keys: the ones it made or turned off for a
 * workspace that stays name its pseudonym, and keep working, since they are
 * the workspace's; those of a workspace that goes with it go too. One
 * batch; `true` while more may be left.
 */
export async function eraseKeys(ctx: MutationCtx, { userId, alias, deleted }: { userId?: string, alias: string, deleted: readonly string[] }, budget: number): Promise<boolean> {
  let left = budget
  for (const workspaceId of deleted) {
    if (left <= 0) return true
    left -= await dropKeysOf(ctx, workspaceId, left)
  }
  if (!userId) return left <= 0
  for (const field of ['createdBy', 'revokedBy'] as const) {
    if (left <= 0) return true
    const keys = await ctx.db.query('apiKeys').withIndex(field, q => q.eq(field, userId)).take(left)
    for (const key of keys) await ctx.db.patch('apiKeys', key._id, { [field]: alias })
    left -= keys.length
  }
  return left <= 0
}

/** Remove a deleted workspace's keys, up to `limit`. Answers how many went. */
export async function dropKeysOf(ctx: MutationCtx, workspaceId: string, limit: number): Promise<number> {
  const keys = await ctx.db.query('apiKeys').withIndex('workspaceId_revokedAt_expiresAt', q => q.eq('workspaceId', workspaceId)).take(limit)
  for (const key of keys) {
    await dropPartsOf(ctx, key._id)
    await ctx.db.delete('apiKeys', key._id)
  }
  return keys.length
}

/** Remove a deleted workspace's keys, in batches. They stopped working with the workspace. */
export const dropWorkspace = internalMutation({
  args: { workspaceId: v.string() },
  returns: v.null(),
  handler: async (ctx, { workspaceId }) => {
    if (await dropKeysOf(ctx, workspaceId, DROP_BATCH) === DROP_BATCH) await ctx.scheduler.runAfter(0, internal.apiKeys.dropWorkspace, { workspaceId })
    return null
  },
})
