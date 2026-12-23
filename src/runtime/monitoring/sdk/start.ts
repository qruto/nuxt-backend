// The package's start of the error-reporting SDK (@sentry/nuxt): with the
// app from ./sentry.client.config.ts when the build keeps the SDK's tracing,
// at idle from ./idle.client.ts, in a chunk of its own, when it drops it. The DSN comes
// from runtime config, where the module puts the app's `MONITORING_DSN` (or
// the `NEXT_PUBLIC_SENTRY_DSN` Sentry's Vercel integration sets). The preset
// (./preset.ts) scrubs what leaves, sends console warnings and errors as log
// lines, and sets replay's sampling; replay itself and the feedback widget
// are added by the package's plugin (./observe.client.ts), replay only once
// the visitor allowed it. Reports go through the managed tunnel (`tunnel:
// true`) when the module says the package's server config answers it
// (`monitoring.tunnel`): to a path on the app's own origin derived from the
// DSN, which the server's `serveTunnelIntegration` forwards to the ingest, so
// an ad blocker can't drop them and `connect-src 'self'` lets them out.
// Otherwise (an SDK before 11.10, or an app's own server config) they go
// straight to the ingest, whose origin the module adds to `connect-src`.
import * as Sentry from '@sentry/nuxt'
import { DATA_COLLECTION, LOG_LEVELS, REPLAY, SCRUBBING, scrubbingIntegration, tracesSampleRate } from './preset'

/** What the start reads of `runtimeConfig.public.backend.monitoring`. */
export interface MonitoringStart {
  dsn: string
  environment: string
  tunnel: boolean
}

/** Start the SDK, and return it. */
export function startSdk({ dsn, environment, tunnel }: MonitoringStart): typeof Sentry {
  Sentry.init({
    dsn,
    environment: import.meta.dev ? 'development' : environment,
    tracesSampleRate: tracesSampleRate(import.meta.dev),
    dataCollection: DATA_COLLECTION,
    ...SCRUBBING,
    ...REPLAY.sampling,
    ...(tunnel ? { tunnel: true as const } : {}),
    integrations: [Sentry.consoleLoggingIntegration({ levels: [...LOG_LEVELS] }), scrubbingIntegration()],
  })
  return Sentry
}

/**
 * Report an error the app or a component threw, as the SDK's own client
 * plugin does when the SDK starts with the app: with Vue's `info`, as
 * unhandled.
 */
export function reportAppError(error: unknown, info?: string, fromComponent = false): void {
  Sentry.captureException(error, {
    captureContext: { contexts: { nuxt: { info } } },
    mechanism: { handled: false, type: `auto.function.nuxt.${fromComponent ? 'vue' : 'app'}-error` },
  })
}

/** Report an error the page threw before the SDK's global handlers ran. */
export function reportPageError(error: unknown): void {
  Sentry.captureException(error, { mechanism: { handled: false, type: 'auto.browser.global_handlers.before_start' } })
}
