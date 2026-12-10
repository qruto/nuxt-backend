import type { Composable } from './shared'

// AI: model calls, jobs and chat. The index (index.ts) registers what this
// file lists, in the order the module has always registered it.

/** Model streams, jobs, labels and chat. */
export const generation: readonly Composable[] = [
  { name: 'useAiStream', from: './runtime/ai/composables/use-ai-stream' },
  { name: 'useJob', from: './runtime/ai/composables/use-job' },
  { name: 'useAiLabel', from: './runtime/ai/composables/use-ai-label' },
  { name: 'useChat', from: './runtime/ai/composables/use-chat' },
]
