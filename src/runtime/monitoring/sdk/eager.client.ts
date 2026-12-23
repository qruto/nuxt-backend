// Registered when the error-reporting SDK (@sentry/nuxt) starts with the
// app (src/nuxt/monitoring.ts): from the package's client config or the
// app's own, in the SDK's module's plugin that runs first. The SDK is in the
// page's initial JavaScript then, and this hands it over to the package's
// plugins (./handoff.ts).
import * as Sentry from '@sentry/nuxt'
import { defineNuxtPlugin } from '#imports'
import { handOver } from './handoff'

export default defineNuxtPlugin({
  name: 'nuxt-backend:monitoring-sdk',
  enforce: 'pre',
  setup() {
    handOver(Sentry)
  },
})
