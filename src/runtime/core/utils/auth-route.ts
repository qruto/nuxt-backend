import { DEFAULT_AUTH_ROUTE } from '../../../convex/core/constants.js'

/**
 * The same-origin route the auth proxy answers on, read from the runtime
 * config the app or its server holds (`useRuntimeConfig()`): the module's
 * `pages.auth` option, else `/api/auth`. The one reader, so the page guard,
 * the bot check on both sides and the cookie path agree on a route an app
 * moved.
 */
export function authRoute(config: { public?: { backend?: unknown } }): string {
  return (config.public?.backend as { pages?: { auth?: string } } | undefined)?.pages?.auth ?? DEFAULT_AUTH_ROUTE
}
