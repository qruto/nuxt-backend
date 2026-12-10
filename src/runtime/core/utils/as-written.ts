import type { DeepReadonly } from 'vue'

/**
 * A value read from `useBackendConfig()`, typed as the app wrote it, for the
 * one place a component hands it on: a slot or a prop typed as the app's own
 * shape (`PricingPlan[]`), which the config's read-only type does not fit.
 * The value is the config's own: read it, never change it.
 */
export const asWritten = <T>(value: DeepReadonly<T>): T => value as T
