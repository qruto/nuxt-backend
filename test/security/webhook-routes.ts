import { defineSchema } from 'convex/server'
import { backendTest } from 'nuxt-backend/test'
import { ownModules, readScaffoldFunctions, SCAFFOLD, scaffoldModules } from '../helpers/scaffold-world'

// The scaffold's HTTP routes, for the two suites that hold its webhooks to
// S6: test/security/webhook-routes.test.ts without their secrets, and
// test/security/webhook-routes-oversized.test.ts with them. Billing reads
// its secret once, when backend.ts loads, so each state is a file of its own.

/**
 * Every route the scaffold's router mounts, `METHOD path`, and what it is.
 * A `webhook` takes a provider's signed deliveries through the one edge
 * (src/convex/core/webhook-guard.ts) and is held to S6 here; each other kind
 * says why it is not one. A route missing here fails: decide what it is.
 */
export const ROUTES: Record<string, 'webhook' | string> = {
  'POST /billing/events': 'webhook',
  'POST /email/events': 'webhook',
  'GET /api/auth/*': 'Better Auth: every write route is a row of the sensitive-action table (src/convex/core/sensitive-actions.ts)',
  'POST /api/auth/*': 'Better Auth: every write route is a row of the sensitive-action table (src/convex/core/sensitive-actions.ts)',
  'GET /.well-known/openid-configuration': 'Better Auth\'s discovery document for Convex: public by design',
  'POST /ai/stream': 'the AI stream: the caller\'s own token, checked by the stream\'s policy',
  'OPTIONS /ai/stream': 'the AI stream\'s CORS preflight',
  'GET /backend/health': 'the health route: its detail for an administrator only',
  'GET /email/unsubscribe': 'the one-click unsubscribe page: a signed link is its authorization',
  'POST /email/unsubscribe': 'the one-click unsubscribe (RFC 8058): a signed link is its authorization',
  'GET /storage/*': 'the file route: a signed share link or the owner\'s session',
  'POST /mcp': 'the AI assistants\' endpoint: a connection\'s access token, read on each call',
  'GET /mcp': 'an older assistant asking for a stream: always 405',
  'DELETE /mcp': 'an older assistant ending a session: always 405',
  'POST /oauth/register': 'an AI assistant naming itself: nothing is kept, its id carries what it said, signed',
  'POST /oauth/token': 'an AI assistant\'s tokens: a code with its PKCE verifier, or a refresh token, is its authorization',
  'POST /oauth/revoke': 'an AI assistant signing itself out: the token is its authorization',
  'GET /.well-known/oauth-authorization-server': 'where an AI assistant signs its person in: public by design',
  'GET /.well-known/oauth-protected-resource': 'what the endpoint is: public by design',
  'GET /.well-known/oauth-protected-resource/mcp': 'what the endpoint is: public by design',
  ...Object.fromEntries(['/mcp', '/oauth/register', '/oauth/token', '/oauth/revoke', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].map(path => [`OPTIONS ${path}`, 'an AI assistant in a browser: the CORS preflight'])),
  ...Object.fromEntries(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => [`${method} /api/*`, 'the app\'s API: a workspace\'s API key, checked before anything else of the request is read (src/convex/keys/http.ts)'])),
}

/** The webhook routes of {@link ROUTES}: method and path. */
export const WEBHOOKS = Object.entries(ROUTES).filter(([, kind]) => kind === 'webhook').map(([route]) => {
  const [method, path] = route.split(' ') as [string, string]
  return { method, path }
})

/** The routes the scaffold's router mounts, `METHOD path`, once backend.ts has loaded. */
export async function mountedRoutes(): Promise<string[]> {
  await readScaffoldFunctions()
  const http = await scaffoldModules[`${SCAFFOLD}http.ts`]!() as { default: { getRoutes: () => ReadonlyArray<readonly [string, string, unknown]> } }
  return http.default.getRoutes().map(([path, method]) => `${method} ${path}`).sort()
}

/** The scaffold as convex-test runs it, its router included. */
export const scaffoldApp = backendTest(defineSchema({}), {
  ...scaffoldModules,
  ...ownModules,
  // convex-test finds the functions' root by its `_generated` directory.
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})
