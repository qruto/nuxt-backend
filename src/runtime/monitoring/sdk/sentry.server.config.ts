// The package's server init for the error-reporting SDK (@sentry/nuxt),
// bundled into the server build by the SDK's module when the app has no
// `sentry.server.config.ts` of its own: one at the app's root replaces this
// file whole. What it starts, and how, is ./start-server.ts.
import { startServerSdk } from './start-server'

startServerSdk()
