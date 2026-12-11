import { v } from 'convex/values'
import { vAiFlag } from '../components/backend/schema.js'

// The shapes AI's console functions answer, shared by the component that
// reads the rows and the functions that hand them on.

/** One person's costs over the window, as the Costs tab lists them. */
const vPersonCost = v.object({
  /** An account id, `guest` for visitors, or the billing entity a run was paid by without a member (`app` for the app's own). */
  who: v.string(),
  /** The account's name and address while it exists; absent for guests, workspaces and deleted accounts. */
  name: v.optional(v.string()),
  email: v.optional(v.string()),
  usd: v.number(),
  input: v.number(),
  output: v.number(),
  runs: v.number(),
})

/** What AI cost over a window (`getCosts`): the admin console's Costs tab. */
export const vAiCosts = v.object({
  since: v.number(),
  usd: v.number(),
  runs: v.number(),
  /** Day by day, oldest first: what the whole app's AI cost. A day without any is absent. */
  days: v.array(v.object({ day: v.number(), usd: v.number(), runs: v.number() })),
  people: v.array(vPersonCost),
  /** `true` when the window held more person rows than one read takes: the people cover its newest days. The totals are whole. */
  truncated: v.boolean(),
})

/** A flag as the Moderation tab lists it. */
export const vModerationFlag = v.object({ id: v.string(), at: v.number(), ...vAiFlag })

/** A page of the Moderation tab, newest first. */
export const vModerationPage = v.object({ page: v.array(vModerationFlag), isDone: v.boolean(), continueCursor: v.string() })

/** A decision's statement of reasons (DSA Art. 17). */
export const vModerationStatement = v.object({
  id: v.string(),
  at: v.number(),
  decision: v.union(v.literal('blocked'), v.literal('flagged')),
  automated: v.boolean(),
  categories: v.array(v.string()),
  providers: v.array(v.string()),
  policyVersion: v.optional(v.string()),
  subject: v.optional(v.string()),
  stage: v.optional(v.string()),
})
