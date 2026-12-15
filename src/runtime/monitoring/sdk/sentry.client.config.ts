// The package's client init for the error-reporting SDK (@sentry/nuxt),
// loaded by the SDK's module when the app has no `sentry.client.config.ts`
// of its own: one at the app's root replaces this file whole. What it starts
// is ./start.ts. A build that drops the SDK's tracing never loads this file:
// the browser starts the SDK at idle instead (./idle.client.ts).
import { useRuntimeConfig } from '#imports'
import { startSdk } from './start'

startSdk(useRuntimeConfig().public.backend.monitoring)
