import { ShardedCounter } from '@convex-dev/sharded-counter'
import { ConvexError, v } from 'convex/values'
import { components } from './_generated/api'
import { internalMutation, internalQuery, mutation, query } from './_generated/server'

// Each visitor's counters, kept by the sharded counter the scaffold mounts:
// a count is spread over several documents, so increments from many tabs at
// once never conflict. A counter's name is the visitor's id and the counter
// they asked for.
const counter = new ShardedCounter(components.shardedCounter)

/**
 * The counters a visitor has: `demo` on the client pages, `server` on the
 * server-rendering page. A fixed list, so clearing an account can reset
 * every one of them.
 */
const COUNTER_NAMES = ['demo', 'server'] as const

// The arguments accept exactly these names, so none can be written that
// clearing an account would miss.
const counterName = v.union(...COUNTER_NAMES.map(name => v.literal(name)))

/** Bounds on what a visitor writes: a modest step. */
const MAX_STEP = 1000

const keyOf = (userId: string, name: string) => `${userId}:${name}`

// A visitor's counters join their account's export and its erasure (the
// `account` key of backend.ts, which scripts/sync-panels.mjs adds them to).
export const exportFor = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) =>
    Object.fromEntries(await Promise.all(COUNTER_NAMES.map(async name => [name, await counter.count(ctx, keyOf(userId, name))] as const))),
})

export const forgetFor = internalMutation({
  args: { userId: v.optional(v.string()), email: v.optional(v.string()) },
  handler: async (ctx, { userId }) => {
    // A counter has an account: an address alone has none.
    if (userId !== undefined) for (const name of COUNTER_NAMES) await counter.reset(ctx, keyOf(userId, name))
    return { done: true }
  },
})

export const get = query({
  args: { name: v.optional(counterName) },
  handler: async (ctx, { name = 'demo' }) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { value: 0, name }
    return { name, value: await counter.count(ctx, keyOf(identity.subject, name)) }
  },
})

export const increment = mutation({
  args: { name: v.optional(counterName), by: v.optional(v.number()) },
  handler: async (ctx, { name = 'demo', by = 1 }) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error('Not authenticated')
    if (!Number.isInteger(by) || Math.abs(by) > MAX_STEP) throw new ConvexError(`Steps are whole numbers up to ±${MAX_STEP}.`)
    await counter.add(ctx, keyOf(identity.subject, name), by)
  },
})

export const reset = mutation({
  args: { name: v.optional(counterName) },
  handler: async (ctx, { name = 'demo' }) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error('Not authenticated')
    await counter.reset(ctx, keyOf(identity.subject, name))
  },
})
