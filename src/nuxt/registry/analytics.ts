import type { Composable } from './shared'

// Analytics: the first run and activation. The index (index.ts) registers
// what this file lists, in the order the module has always registered it.

/** The first run and the activation checklist. */
export const activation: readonly Composable[] = [
  { name: 'useOnboarding', from: './runtime/auth/composables/use-onboarding' },
  { name: 'useActivation', from: './runtime/events/composables/use-activation' },
  { name: 'useHowDidYouHear', from: './runtime/events/composables/use-how-did-you-hear' },
]
