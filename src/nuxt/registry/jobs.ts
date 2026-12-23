import type { Composable } from './shared'

// Jobs: background work. The index (index.ts) registers what this file lists,
// in the order the module has always registered it.

/** A workflow's progress. */
export const workflows: readonly Composable[] = [
  { name: 'useWorkflowStatus', from: './runtime/data/composables/use-workflow' },
]
