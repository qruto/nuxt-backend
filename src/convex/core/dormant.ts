import { httpActionGeneric } from 'convex/server'
import { unconfigured } from './forward.js'
import type { OptionalDomain } from './registry.js'

// An optional domain `defineBackend` was not asked for: `backend.billing`
// and `backend.ai` in an app without the key. Its code refuses every call,
// and its routes, mounted all the same, refuse every request with 503
// before reading it, whether the managed router or an app's own mounts them.

/** The key a dormant domain answers with its name, so a router can tell it from a built one. */
const DORMANT = Symbol('nuxt-backend.dormant')

/**
 * An optional domain the options left out, as the app's code sees it. It
 * was never built, so there is nothing to read: every member is a function
 * that throws `unavailable`, reason `unconfigured`, naming the key to add.
 */
export function dormant<T extends object>(domain: OptionalDomain): T {
  return new Proxy({}, {
    get(_target, key) {
      if (key === DORMANT) return domain
      // A promise check, a serializer and an inspector ask for these of anything.
      if (typeof key !== 'string' || key === 'then' || key === 'toJSON') return undefined
      return () => {
        throw unconfigured(domain, `backend.${domain}.${key}`)
      }
    },
  }) as T
}

/** Whether a value is a domain {@link dormant} stands in for. */
export function isDormant(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[DORMANT] !== undefined
}

/** What a route of a domain the options left out answers: 503 and the refusal's fields, nothing read and nothing done. */
function unconfiguredResponse(domain: OptionalDomain, headers: Record<string, string> = {}): Response {
  return Response.json({ code: 'unavailable', service: domain, reason: 'unconfigured' }, { status: 503, headers })
}

/** The routes of a domain the options left out: mounted, and refusing every request before reading it. */
export const DORMANT_ROUTES = {
  billing: { webhookHandler: async () => unconfiguredResponse('billing') },
  ai: {
    corsOrigin: '*',
    httpHandler: httpActionGeneric(async () => unconfiguredResponse('ai', { 'Access-Control-Allow-Origin': '*', 'Vary': 'Origin' })),
  },
}
