import { defineNuxtRouteMiddleware, useNuxtApp, useRequestEvent, useRequestFetch, useRequestHeaders, useRuntimeConfig } from '#imports'
import { pageAccessRules, samePagePath, signInPath } from '../auth/utils/page-rules'
import { authRoute } from '../core/utils/auth-route'

/**
 * The page guard: `definePageMeta({ auth: true })`, or
 * `definePageMeta({ auth: { role, workspace, permission, feature, hidden } })`.
 * Global, so a page's rules guard it without naming a middleware, and a
 * page without rules costs one look at its meta. The check itself loads
 * with the first page that has rules.
 *
 * On a server render it decides from the request, so a signed-in person
 * without access gets a 403 response; hydrating that render does not ask
 * again. A navigation in the browser decides from the session there. While
 * the backend does not answer, both give a 503.
 */
export default defineNuxtRouteMiddleware(async (to) => {
  const rules = pageAccessRules(to)
  if (rules.length === 0) return
  const nuxtApp = useNuxtApp()
  // The server decided already, for the page it rendered, and only that
  // one: a redirect a client-only plugin makes while the page hydrates
  // reaches a page the server never decided on, and a prerendered payload
  // was rendered for no one.
  const { serverRendered, prerenderedAt, path: rendered } = nuxtApp.payload
  if (import.meta.client && nuxtApp.isHydrating && serverRendered && !prerenderedAt && samePagePath(to.path, rendered)) return
  const runtimeConfig = useRuntimeConfig()
  const backend = runtimeConfig.public.backend as { pages?: { login?: string | false } } | undefined
  const context = {
    loginPath: signInPath(backend?.pages),
    authRoute: authRoute(runtimeConfig),
    event: import.meta.server ? useRequestEvent() : undefined,
    cookie: import.meta.server ? useRequestHeaders(['cookie']).cookie : undefined,
    fetch: useRequestFetch() as (url: string) => Promise<unknown>,
  }
  const { guardPage } = await import('../auth/utils/page-guard')
  return guardPage(nuxtApp, to, rules, context)
})
