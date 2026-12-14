import { v } from 'convex/values'
import { vFlagOverride } from '../components/backend/schema.js'

// The shapes the flag functions answer.

/** Who a percentage rollout picks. */
const vRolloutSubject = v.union(v.literal('user'), v.literal('workspace'))

/** Every flag's value for the caller, as `getFlags` answers it. */
export const vFlagValues = v.object({
  flags: v.record(v.string(), v.boolean()),
  maintenance: v.union(v.object({ message: v.string() }), v.null()),
})

/** One flag as the admin console lists it. */
export const vAdminFlag = v.object({
  key: v.string(),
  description: v.string(),
  builtIn: v.boolean(),
  default: v.boolean(),
  by: vRolloutSubject,
  declared: v.boolean(),
  override: v.union(vFlagOverride, v.null()),
  updatedAt: v.union(v.number(), v.null()),
})
