import { addServerHandler, extendRouteRules, type Resolver } from '@nuxt/kit'

// Paths that programs call on the app's own address, and the backend
// answers: people's AI assistants, and whoever holds an API key.

/**
 * What nuxt-security must leave alone on a path programs call. Its limiter
 * counts by address, and many people's programs come from the few addresses
 * of the company that runs them; the backend has limits of its own, by key
 * and by connection. Its XSS validator refuses a body that holds markup,
 * which a program's text may. Its CORS handler answers a preflight for the
 * app's own pages only. Inert without nuxt-security.
 */
const PROGRAM_RULES = { security: { rateLimiter: false, xssValidator: false, corsHandler: false } } as const

/** Hand these paths on to the backend (src/runtime/server/forward.ts): `/mcp`, or a whole tree as `/api/v1/**`. */
export function registerProgramPaths(paths: readonly string[], resolver: Resolver): void {
  for (const route of paths) {
    addServerHandler({ route, handler: { nuxt: resolver.resolve('./runtime/server/forward') } })
    extendRouteRules(route, PROGRAM_RULES as Parameters<typeof extendRouteRules>[1])
  }
}
