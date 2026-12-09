import type { Composable } from './shared'

// Flags: feature flags and experiments. The index (index.ts) registers what
// this file lists, in the order the module has always registered it.

/** Feature flags, read and administered. */
export const rollout: readonly Composable[] = [
  { name: 'useFlag', from: './runtime/vue/composables/use-flags' },
  { name: 'useFlagAdmin', from: './runtime/vue/composables/use-flags' },
]

/** An experiment's variant. */
export const experiments: readonly Composable[] = [
  { name: 'useExperiment', from: './runtime/vue/composables/use-experiment' },
]
