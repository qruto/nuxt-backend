import type { FindingEntries } from './types'

/**
 * The growth funnel's activation: the kind `defineBackend({ events: { activation } })`
 * names is one the app records.
 */
export const ANALYTICS_FINDINGS = {
  'analytics-activation': { title: 'Activation event' },
} as const satisfies FindingEntries
