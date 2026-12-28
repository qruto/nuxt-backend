import { type createAuthMiddleware, getSessionFromCtx } from 'better-auth/api'
import { bearer } from 'better-auth/plugins/bearer'
import { authRefusal } from './refusals.js'

// The caller of a request, read before the route runs: what every
// request-level guard keys its limits and refusals on.

/** The context Better Auth hands a before-hook. */
export type AuthHookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

/** What a hook's context carries of its request. */
export interface RequestCarrier {
  request?: Request
  headers?: Headers
  path?: string
}

/** What stands for one request in a `WeakMap`: the raw request over HTTP, else the headers of an in-process call, the same objects every hook of it is handed. */
export function requestKey(ctx: RequestCarrier): object | undefined {
  return ctx.request ?? ctx.headers
}

/** The parts of the route's session the guards read. */
export interface RequestSession {
  user: { id: string, email: string, emailVerified?: boolean }
  session: { id: string, impersonatedBy?: string | null }
}

/**
 * The bearer plugin's before-hook, which the convex plugin embeds: it moves
 * an `Authorization: Bearer` session token into the session cookie.
 */
const bearerToCookie = bearer().hooks.before[0]!

/** A before-hook as Better Auth keeps it on a plugin. */
type BeforeHook = typeof bearerToCookie

/**
 * The before-hooks that move a session token from another header into the
 * session cookie: the bearer plugin's, and the `cross-domain` plugin's when
 * the app mounts it (its client sends the cookies in `better-auth-cookie`).
 */
function credentialHooks(ctx: AuthHookCtx): BeforeHook[] {
  const plugins = ctx.context?.options?.plugins as Array<{ id: string, hooks?: { before?: BeforeHook[] } }> | undefined
  const crossDomain = plugins?.find(plugin => plugin.id === 'cross-domain')?.hooks?.before?.[0]
  return crossDomain ? [bearerToCookie, crossDomain] : [bearerToCookie]
}

/**
 * The headers the route will authenticate with, when one of those hooks
 * rewrites the cookie; `undefined` when the route reads the request's own.
 * Better Auth applies what a before-hook returns only once every before-hook
 * has run, so a hook that reads the cookie sees the request as it arrived,
 * without the token's session. Running the same hook here yields the headers
 * the route will see: a token it verifies replaces the session cookie, one
 * it rejects changes nothing.
 */
export async function rewrittenHeaders(ctx: AuthHookCtx): Promise<Headers | undefined> {
  for (const hook of credentialHooks(ctx)) {
    if (!hook.matcher(ctx as never)) continue
    const result = await hook.handler({ ...ctx, returnHeaders: false } as never) as { context?: { headers?: Headers } } | undefined
    if (result?.context?.headers) return result.context.headers
  }
  return undefined
}

/**
 * Whether the request carries a credential of its own: a Bearer token, or
 * the session cookie. The cookie is read with the context's own reader, the
 * one the route reads it with, so no spelling of the header is a session to
 * one and nothing to the other.
 */
function carriesCredential(ctx: AuthHookCtx): boolean {
  const authorization = ctx.request?.headers.get('authorization') || ctx.headers?.get('authorization') || ''
  if (/^bearer\s+\S/i.test(authorization)) return true
  const name = ctx.context?.authCookies?.sessionToken?.name
  // Any cookie counts when the context names none: fail closed.
  return name ? ctx.getCookie(name) !== null : Boolean((ctx.headers ?? ctx.request?.headers)?.get('cookie'))
}

/**
 * The session the route will run with, resolved the way the route resolves
 * it: from the session cookie, or from a Bearer token, which the bearer
 * plugin turns into that cookie. Better Auth caches it on the context, so the
 * route's own session middleware reuses it instead of reading it again, and
 * a session already cached there is the one the route will use.
 *
 * `null` when the request carries no credential, without a lookup: the
 * route answers 401 itself, or serves an anonymous caller. A credential that
 * resolves to no session is refused here with 401, so a lookup that failed
 * in this hook can never let the route run without the checks keyed on its
 * caller — unless `lenient`, where it is `null` too: a check that only
 * looks for an impersonated session leaves a stale credential to the route.
 * Any other failure of the lookup is thrown either way.
 */
export async function requestSession(ctx: AuthHookCtx, { lenient = false } = {}): Promise<RequestSession | null> {
  const rewritten = await rewrittenHeaders(ctx)
  // No credential and no session the context already holds: nobody to read.
  if (!rewritten && !carriesCredential(ctx) && !(ctx.context as { session?: unknown } | undefined)?.session) return null
  const resolved = await getSessionFromCtx({ ...ctx, headers: rewritten ?? ctx.headers } as never) as RequestSession | null
  if (resolved) return resolved
  if (!lenient) throw authRefusal('unauthenticated')
  return null
}
