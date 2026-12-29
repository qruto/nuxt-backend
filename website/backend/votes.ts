import { ShardedCounter } from '@convex-dev/sharded-counter'
import { backendError, MINUTE, verifyHuman } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { action, internalMutation, query } from './_generated/server'
import { backend } from './backend'

// The writers' room's vote: which canned idea the demo should draw next.
// Anyone may vote, signed in or not, so each vote passes the bot check
// (`verifyHuman`) and an idea takes so many a minute. Only a number is kept
// for each idea, nothing about who voted: the same person can vote again.

/** The ideas to vote for, none of which the demo has drawn (CANNED_IDEAS, demo.ts). */
export const VOTE_IDEAS = [
  { id: 'late-postman', idea: 'A postman delivers yesterday\'s letters' },
  { id: 'fast-snail', idea: 'A snail wins a race by accident' },
  { id: 'library-ghost', idea: 'A ghost asks for a library card' },
  { id: 'lonely-cactus', idea: 'A cactus looks for a hug' },
] as const

/** Votes one idea takes from everyone together. It is not kept by visitor: that would mean keeping something about them. */
const PER_MINUTE = { kind: 'token bucket', rate: 60, period: MINUTE } as const

// The counter the docs demos count with (counter.ts), whose names start with
// a person's id. A few shards an idea are enough for the votes it takes.
const counter = new ShardedCounter(components.shardedCounter, { defaultShards: 4 })
const keyOf = (ideaId: string) => `vote:${ideaId}`

export const list = query({
  args: {},
  returns: v.array(v.object({ id: v.string(), idea: v.string(), votes: v.number() })),
  handler: async ctx => await Promise.all(VOTE_IDEAS.map(async ({ id, idea }) => ({ id, idea, votes: await counter.count(ctx, keyOf(id)) }))),
})

export const cast = action({
  args: { ideaId: v.string(), human: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx, { ideaId, human }): Promise<null> => {
    if (!VOTE_IDEAS.some(({ id }) => id === ideaId)) throw backendError('invalid_input', { field: 'ideaId', reason: 'unknown_idea' })
    await verifyHuman(ctx, human, { action: 'vote', subject: ideaId })
    await ctx.runMutation(internal.votes.record, { ideaId })
    return null
  },
})

export const record = internalMutation({
  args: { ideaId: v.string() },
  returns: v.null(),
  handler: async (ctx, { ideaId }) => {
    await backend.limits.limit(ctx, 'vote', { key: ideaId, config: PER_MINUTE, throws: true })
    await counter.inc(ctx, keyOf(ideaId))
    return null
  },
})
