// Registered only once the error-reporting SDK (@sentry/nuxt) is installed
// and a DSN is set (src/nuxt/monitoring.ts): an app without it never loads
// this file. It reaches the SDK through ./handoff.ts, once the SDK may be
// used, which a start at idle waits for.
import { defineNuxtPlugin } from '#imports'
import type { BackendErrorContext } from '../../core/utils/error-hook'
import { withSdk } from './handoff'

/**
 * How a failure is read (../report.ts), loaded with the first one: it reads
 * the error catalog, whose English sentences would otherwise sit in every
 * page's initial JavaScript.
 */
let reading: Promise<typeof import('../report')> | undefined
const report = () => reading ??= import('../report').catch((cause: unknown) => {
  // Offline, or a deploy replaced the file: the next failure asks again.
  reading = undefined
  throw cause
})

/**
 * The browser's reports about the backend: every event about a failed
 * backend call carries the function it ran and its error code, whoever
 * captured it, and a composable's failed action is reported even when the
 * app handles it (it reaches no global handler then). A refusal from the
 * error catalog is the app working as designed, and is not reported: the
 * event processor drops it even when a global handler caught it (a page
 * that left a rejected call unhandled).
 */
export default defineNuxtPlugin({
  name: 'nuxt-backend:monitoring',
  setup(nuxtApp) {
    // Without its reader an event goes as it is, untagged: the SDK drops one whose processor throws.
    withSdk(sdk => sdk.addEventProcessor(async (event, hint) => {
      const reader = await report().catch(() => null)
      return reader ? reader.tagBackendEvent(event, hint.originalException, 'browser') : event
    }))
    nuxtApp.hook('backend:error', async ({ cause }: BackendErrorContext) => {
      const reader = await report().catch(() => null)
      if (!reader) return withSdk(sdk => void sdk.captureException(cause))
      if (reader.isReportable(cause)) withSdk(sdk => sdk.captureException(cause, { tags: reader.monitoringTags(cause, { source: 'browser' }) }))
    })
  },
})
