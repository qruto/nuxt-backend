import { effectScope, inject } from 'vue'
import { until } from '@vueuse/core'
import type { RouteLocationNormalized } from 'vue-router'
import { isNuxtError, type NuxtApp, type NuxtError } from '#app'
import { navigateTo } from '#imports'
import { loadAuthClient } from 'nuxt-convex-module/better-auth/client'
import { ConvexAuthStateKey, useConvex } from 'nuxt-convex-module/client'
import { type FunctionReference, makeFunctionReference } from 'convex/server'
import { getBackendError } from '../../core/utils/backend-error'
import { useApiNamespace } from '../../core/utils/namespace'
import { grantsFeature } from '../../../convex/billing/catalog.js'
import type { ConvexBetterAuthEvent } from 'nuxt-convex-module/better-auth/server'
import type { AccessDeniedData, PageAccessRules } from './access-rules'
import { accessDenial, accessDeniedError, type AccessSubject, hiddenPageError, isHidden, unavailableError } from './page-access'
import { isRecoverySession } from './recovery-session'
import { appRole, isAdministratorSession } from './roles'
import { shareablePath } from './session-end'

// The page guard's work, loaded only once a navigation reaches a page with
// `auth` rules: who the person is, then whether their rules let them in.
// The global middleware (../middleware/page-access.ts) stays a few lines on
// every other page.

/** What the middleware reads in the app's context before the guard loads. */
export interface PageGuardContext {
  /** The sign-in page's path (`pages.login`). */
  loginPath: string
  /** The same-origin auth route (`backend.pages.auth`). */
  authRoute: string
  /** The request, on a server render. */
  event?: ConvexBetterAuthEvent
  /** The request's cookies, on a server render. */
  cookie?: string
  /** `useRequestFetch()`: on the server, a fetch that forwards the request's cookies. */
  fetch: (url: string) => Promise<unknown>
}

/**
 * A token's claims, read without checking its signature: the server fetched
 * the token from the auth server for this request (`backendAuth(event)`),
 * so it is not the browser's word. `{}` for anything that is not a JWT.
 */
export function tokenClaims(token: string): Record<string, unknown> {
  const payload = token.split('.')[1]
  if (!payload) return {}
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims as Record<string, unknown> : {}
  }
  catch {
    return {}
  }
}

/** The role an active-member answer names, or `null` without an active workspace. */
function memberRole(member: unknown): string | null {
  const role = (member as { role?: unknown } | null | undefined)?.role
  return typeof role === 'string' && role ? role : null
}

/**
 * What a failed auth request says about the person: `null` for a refusal
 * (no session, no active workspace), which is an answer. No answer, a
 * failure of the server's own or a rate limit says nothing about them, so
 * it throws the 503.
 */
function refusal(error: unknown): null {
  const status = (error as { status?: unknown } | null | undefined)?.status
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) return null
  throw unavailableError(error)
}

/** What a failed features read says: `null` for the deployment's own refusal (billing is off), and the 503 for anything else. */
function featuresRefusal(error: unknown): null {
  if (getBackendError(error)) return null
  throw unavailableError(error)
}

/** Whether a request's cookies hold a session's, whatever its prefix. */
const SESSION_COOKIE = /session_token=/

/** The features read: the plan's benefits of the caller's billing entity, the active workspace by default; `null` for a caller it does not know. */
type FeaturesQuery = FunctionReference<'query', 'public', Record<string, never>, { benefits?: Array<{ metadata?: Record<string, unknown> }> } | null>

/**
 * The read where the provided `api` has no `billing` namespace (billing is
 * off in `backend.ts`, or nothing is provided yet): the packaged
 * `backend:getFeatures`, which refuses while billing is off, so a feature
 * grants nothing.
 */
const PACKAGED_FEATURES = makeFunctionReference<'query', Record<string, never>, { benefits?: Array<{ metadata?: Record<string, unknown> }> } | null>('backend:getFeatures')

/**
 * The features read `useFeatures` reads: the `billing` namespace of the
 * provided `api`, which is `api.backend` once `backend.ts` sets `billing`.
 *
 * @internal
 */
export function featuresQuery(nuxtApp: NuxtApp): FeaturesQuery {
  return nuxtApp.vueApp.runWithContext(() => useApiNamespace<{ getFeatures?: FeaturesQuery }>('billing')?.getFeatures) ?? PACKAGED_FEATURES
}

/** Whether a features answer grants `feature`; nothing read grants nothing. */
function granted(features: { benefits?: Array<{ metadata?: Record<string, unknown> }> } | null | undefined, feature: string): boolean {
  return features?.benefits?.some(benefit => grantsFeature(benefit as never, feature)) ?? false
}

/**
 * The signed-in person on a server render, or `null` when signed out or with
 * no request to read: the token the SSR plugin fetched for this request,
 * the active workspace's member row from the auth server, asked through the
 * app's auth route with the request's cookies, and the plan's features from
 * the deployment as the person. Whatever the backend does not answer throws
 * the 503; a missing setting, which waiting does not cure, its own error.
 *
 * @internal
 */
export async function serverSubject(context: PageGuardContext, features: FeaturesQuery = PACKAGED_FEATURES): Promise<AccessSubject | null> {
  if (!context.event) return null
  const { convexBetterAuthNuxt } = await import('nuxt-convex-module/better-auth/server')
  const auth = convexBetterAuthNuxt(context.event)
  const token = await auth.getToken().catch((error: unknown) => {
    throw unavailableError(error)
  })
  if (!token) {
    // A backend that answered the token read with a failure of its own reads
    // as signed out there. Only a request with a session cookie can have met
    // one, so that request alone asks once more, where the failure shows.
    if (SESSION_COOKIE.test(context.cookie ?? '')) await context.fetch(`${context.authRoute}/get-session`).catch(refusal)
    return null
  }
  const claims = tokenClaims(token)
  return {
    role: appRole(claims),
    administrator: isAdministratorSession(claims),
    banned: claims.banned === true,
    workspaceRole: async () => memberRole(await context.fetch(`${context.authRoute}/organization/get-active-member`).catch(refusal)),
    hasFeature: async feature => granted(await auth.fetchAuthQuery(features, {}).catch(featuresRefusal), feature),
  }
}

/**
 * The signed-in person in the browser, or `null` once the session settled
 * signed out: the session the auth client holds, the active workspace's
 * member row, asked fresh, and the plan's features, read once the
 * deployment knows the session (a read before that would answer for no one).
 * Whatever the backend does not answer throws the 503, as on the server.
 */
async function clientSubject(nuxtApp: NuxtApp, features: FeaturesQuery): Promise<AccessSubject | null> {
  // The auth client's own answer, as the base module's guard waits for: the
  // client loads on first use, and a visit that began signed out settles its
  // session without asking, so a sign-in made in another tab since would
  // read as signed out. Once the client has answered, the store reads at
  // once. Read once: its subscription goes with the scope, so a navigation
  // leaves no listener behind on the session. A chunk the network dropped
  // is asked for once more, as the base module's guard does.
  const client = await loadAuthClient().catch(() => loadAuthClient())
  const scope = effectScope(true)
  const session = scope.run(() => client.useSession())!
  let user: { role?: unknown, banned?: unknown, administrator?: unknown } | undefined
  try {
    await until(() => session.value.isPending).toBe(false)
    // A session a recovery code opened may only save a passkey: signed out to every page, as on the server.
    const { data, error } = session.value
    if (!data && error) refusal(error)
    user = isRecoverySession(data) ? undefined : (data as { user?: typeof user } | null | undefined)?.user
  }
  finally {
    scope.stop()
  }
  if (!user) return null
  return {
    role: appRole(user),
    administrator: isAdministratorSession(user),
    banned: user.banned === true,
    workspaceRole: async () => {
      const { data, error } = await client.organization.getActiveMember().catch((thrown: unknown) => ({ data: null, error: thrown }))
      return memberRole(error ? refusal(error) : data)
    },
    hasFeature: async (feature) => {
      const { client, state } = nuxtApp.vueApp.runWithContext(() => ({ client: useConvex(), state: inject(ConvexAuthStateKey, null) }))
      if (state) await until(state.isLoading).toBe(false)
      return granted(await client.query(features, {}).catch(featuresRefusal), feature)
    },
  }
}

/**
 * Check a navigation to a page with `auth` rules: a signed-out person goes
 * to the sign-in page with `?redirect=` back, a signed-in one who fails a
 * rule gets the 403 the app's error page renders, and anyone else passes.
 * While the backend does not answer, nobody can be told apart: the 503 says
 * so. A hidden page answers all three with the 404 of a page that does not
 * exist.
 */
export async function guardPage(nuxtApp: NuxtApp, to: RouteLocationNormalized, rules: readonly PageAccessRules[], context: PageGuardContext): Promise<NuxtError<AccessDeniedData> | NuxtError | ReturnType<typeof navigateTo> | undefined> {
  const path = shareablePath(to)
  const hidden = isHidden(rules)
  try {
    const features = featuresQuery(nuxtApp)
    const subject = import.meta.server ? await serverSubject(context, features) : await clientSubject(nuxtApp, features)
    if (!subject) {
      if (to.path === context.loginPath) return undefined
      if (hidden) return hiddenPageError(to.fullPath)
      return nuxtApp.runWithContext(() => navigateTo({ path: context.loginPath, query: { redirect: path } }))
    }
    const reason = await accessDenial(rules, subject)
    if (!reason) return undefined
    return hidden ? hiddenPageError(to.fullPath) : accessDeniedError(reason, path)
  }
  catch (error) {
    if (!isNuxtError(error) || error.status !== 503) throw error
    if (!hidden) return error
    // The 404 says nothing of the outage, so the log does.
    console.error(`[nuxt-backend] The backend didn't answer, so the hidden page ${to.path} answers 404:`, error.cause)
    return hiddenPageError(to.fullPath)
  }
}
