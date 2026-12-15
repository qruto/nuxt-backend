/**
 * Feature flags: the names of `nuxt-backend/flags`. The flags are the `flags` key of `defineBackend` (`nuxt-backend/server`).
 *
 * @module
 */
export { BACKEND_FLAGS, defineFlags, MAX_FLAG_TARGETS, flagBucket, ROLLOUT_BUCKETS } from '../flags/index.js'
export type { AdminFlag, BackendFlag, FlagDefinition, FlagOverride, FlagSubject, FlagValues } from '../flags/index.js'
