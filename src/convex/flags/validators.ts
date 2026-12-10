import { v } from 'convex/values'
import { vFlagOverride } from '../components/backend/schema.js'

// The shapes the flag functions answer.

/** Who a percentage rollout picks. */
const vRolloutSubject = v.union(v.literal('user'), v.literal('workspace'))

/** Every flag's value for the caller, as `getFlags` answers it. */
export const vFlagValues = v.object({
  flags: v.record(v.string(), v.boolean()),
  maintenance: v.union(v.object({ message: v.string() }), v.null()),
  variants: v.record(v.string(), v.string()),
  running: v.array(v.string()),
  discounts: v.record(v.string(), v.string()),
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

/** A rate with its 95% interval. */
const vRateInterval = { rate: v.number(), low: v.number(), high: v.number() }

/** One variant of an experiment, as the Experiments view reads it. */
const vExperimentVariantResult = v.object({
  name: v.string(),
  share: v.number(),
  exposed: v.number(),
  goal: v.union(v.object({ count: v.number(), ...vRateInterval }), v.null()),
  guardrails: v.array(v.object({ kind: v.string(), count: v.number(), worse: v.boolean(), ...vRateInterval })),
  discount: v.union(v.string(), v.null()),
})

/** One experiment's results. */
export const vExperimentResult = v.object({
  key: v.string(),
  description: v.string(),
  goal: v.union(v.string(), v.null()),
  guardrails: v.array(v.string()),
  by: vRolloutSubject,
  running: v.boolean(),
  winner: v.union(v.string(), v.null()),
  override: v.union(vFlagOverride, v.null()),
  startedAt: v.union(v.number(), v.null()),
  variants: v.array(vExperimentVariantResult),
  verdict: v.union(
    v.object({ kind: v.literal('too_few') }),
    v.object({ kind: v.literal('no_difference') }),
    v.object({ kind: v.literal('leading'), leader: v.string() }),
  ),
})
