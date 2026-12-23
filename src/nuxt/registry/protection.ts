import type { Composable } from './shared'

// Protection: content reports and the bot check. The index (index.ts)
// registers what this file lists, in the order the module has always
// registered it.

/** Content reports and their appeals. */
export const reports: readonly Composable[] = [
  { name: 'useReportForm', from: './runtime/ai/composables/use-report-form' },
  { name: 'useReportAppeal', from: './runtime/ai/composables/use-report-appeal' },
]

/** The bot check. */
export const humanCheck: readonly Composable[] = [
  { name: 'useHumanCheck', from: './runtime/protection/composables/use-human-check' },
]
