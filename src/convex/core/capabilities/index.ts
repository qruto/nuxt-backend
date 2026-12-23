// The app capabilities: one registry that `doctor` (its `--only`, and the states it opens with),
// the DevTools Overview, `.env.example` and the docs' Capabilities page read.

export type { CapabilityContext, CapabilityDeployment, CapabilityName, CapabilityState, CapabilityStatus, CapabilitySwitch } from './types.js'
export { CAPABILITY_STATE_MEANING, CAPABILITY_STATES } from './types.js'
export { CAPABILITY_NAMES, CAPABILITIES } from './registry.js'
export { detectCapabilities, capabilityOfEnv, capabilityOfGroup, capabilityStatus } from './status.js'
export { healthStatus, capabilityHealth, capabilitySummary, type HealthStatus } from './health.js'
export { renderEnvExample } from './env-example.js'
