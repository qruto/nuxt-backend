import type { FunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { mutation, query } from './_generated/server.js'

// An app calls the functions of the components it mounts, never those of
// their children. A child whose functions the app's own code runs on (the
// rate limiter, durable workflows) is reached through these: one function
// each, under the child's own module and name, so the child's client takes
// `components.backend.rateLimiter` as it takes a mount of its own. The child
// validates what it is sent and what it answers.

/** A nested component's query, callable by the app. */
export const forwardQuery = (reference: FunctionReference<'query', 'internal'>) => query({
  args: v.any(),
  returns: v.any(),
  handler: async (ctx, args) => await ctx.runQuery(reference, args),
})

/** A nested component's mutation, callable by the app, in the caller's transaction. */
export const forwardMutation = (reference: FunctionReference<'mutation', 'internal'>) => mutation({
  args: v.any(),
  returns: v.any(),
  handler: async (ctx, args) => await ctx.runMutation(reference, args),
})
