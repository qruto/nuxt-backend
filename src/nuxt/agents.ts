import { extendRouteRules, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import type { ModuleOptions } from './options'
import { isPageOff, resolvePagePath } from '../pages'
import { logger } from './logger'
import { staticBuild } from './monitoring'
import { registerProgramPaths } from './program-paths'

// AI assistants of the app's people reach it at the app's own address
// (`{SITE_URL}/mcp`), and the backend answers: the module hands those paths
// on in an app whose backend has `agents`.

/** What an assistant asks the app's address for: its endpoint, its sign-in, and the documents that describe them. */
const AGENT_ROUTES = [
  '/mcp',
  '/oauth/register',
  '/oauth/token',
  '/oauth/revoke',
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
] as const

/**
 * The pages an assistant's pop-up passes on its way back to the app that
 * opened it: with the same-origin opener policy the browser cuts the two
 * apart, and the assistant never hears that it was allowed.
 */
const POPUP_RULES = { security: { headers: { crossOriginOpenerPolicy: 'unsafe-none' } } } as const

/** Mount the paths people's AI assistants call, and let their pop-ups through the two pages on the way. */
export function registerAgents(options: Pick<ModuleOptions, 'pages'>, resolver: Resolver, nuxt: Nuxt): void {
  if (staticBuild(nuxt)) {
    logger.warn('`agents` is on in backend/backend.ts, and this build has no server: AI assistants can\'t reach `/mcp`. Build the app with `nuxt build` rather than `nuxt generate`, or take the `agents` key out.')
    return
  }
  const { baseURL } = nuxt.options.app
  if (baseURL !== '/') logger.warn(`\`agents\` is on in backend/backend.ts, and the app is served below \`${baseURL}\`: AI assistants look for it at the root of the domain (\`/mcp\`, \`/.well-known/oauth-protected-resource\`), so point those paths at the app too.`)
  registerProgramPaths(AGENT_ROUTES, resolver)
  for (const page of ['connect', 'login'] as const) {
    if (!isPageOff(options.pages, page)) extendRouteRules(resolvePagePath(options.pages, page), POPUP_RULES as Parameters<typeof extendRouteRules>[1])
  }
}
