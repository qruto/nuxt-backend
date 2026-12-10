/**
 * Feature flags: the names of `nuxt-backend/flags`. The flags are the `flags` key of `defineBackend` (`nuxt-backend/server`).
 *
 * @module
 */
export { BACKEND_FLAGS, defineFlags, FLAG_TARGETS_MAX, flagBucket, MAINTENANCE_MESSAGE_MAX, ROLLOUT_BUCKETS } from '../flags/index.js'
export type { AdminFlag, BackendFlag, ExperimentResult, ExperimentVariantResult, ExperimentVerdict, FlagCtx, FlagDefinition, FlagDefinitions, FlagOverride, FlagRolloutSubject, Flags, FlagsApi, FlagSubject, FlagValues, FlagWriteCtx, RateInterval } from '../flags/index.js'
