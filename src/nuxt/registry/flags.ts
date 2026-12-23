import type { Composable } from './shared'

// Flags: feature flags. The index (index.ts) registers what
// this file lists, in the order the module has always registered it.

/** Feature flags, read and administered. */
export const rollout: readonly Composable[] = [
  { name: 'useFlag', from: './runtime/flags/composables/use-flags' },
  { name: 'useAdminFlags', from: './runtime/flags/composables/use-flags' },
]
