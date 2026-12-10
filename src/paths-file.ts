/**
 * The one path source. nuxt.config is the only place an app writes a path
 * (`backend.authRoute`, `backend.pages`); the backend needs some of them too
 * (the auth routes' base path, and the pages its emails link to). The module
 * carries them across in `config.generated.ts` (src/config-file.ts): no env
 * var, and the paths deploy with the code that reads them. This file reads
 * them from nuxt.config.
 */
import { defu } from 'defu'
import { DEFAULT_AUTH_ROUTE } from './convex/core/constants'
import type { BackendPaths } from './convex/core/paths'
import { normalizePagePath, resolvePagePath, type ModulePagesOptions } from './pages'

/** What of nuxt.config's `backend` key the paths come from. */
export interface PathsSource {
  authRoute?: string
  pages?: ModulePagesOptions
}

/**
 * The paths source nuxt.config gives the module: the options written inline
 * in `modules` (`['nuxt-backend', { … }]`), over its `backend` key, merged
 * as Nuxt merges them. What `doctor` and `doctor --fix` read, so they agree
 * with the file the module writes.
 */
export function pathsSourceOf(config: { backend?: PathsSource, modules?: unknown[] }): PathsSource {
  const inline = (config.modules ?? []).flatMap(entry => Array.isArray(entry) && entry[0] === 'nuxt-backend' && entry[1] && typeof entry[1] === 'object' ? [entry[1] as PathsSource] : [])
  return defu({}, ...inline, config.backend ?? {})
}

/** The page key each path follows; `authRoute` follows the option of that name. */
const PAGE_OF = {
  acceptInvitation: 'acceptInvitation',
  keepAccount: 'keepAccount',
  security: 'security',
  waitlist: 'waitlist',
  login: 'login',
  unsubscribe: 'unsubscribe',
  report: 'report',
  settings: 'settings',
  privacy: 'privacy',
} as const satisfies Record<Exclude<keyof BackendPaths, 'authRoute'>, string>

/** Where nuxt.config writes each path, for a message: `backend.authRoute`, `backend.pages.security`. */
export function pathOption(key: keyof BackendPaths): string {
  return key === 'authRoute' ? 'backend.authRoute' : `backend.pages.${PAGE_OF[key]}`
}

/**
 * The paths nuxt.config's `backend` key declares, each page at its default
 * path unless moved. The auth route is read as the proxy mounts it: a
 * missing leading slash added, trailing ones dropped.
 */
export function backendPathsOf(source: PathsSource | undefined): BackendPaths {
  const route = typeof source?.authRoute === 'string' && source.authRoute.trim() ? source.authRoute.trim() : DEFAULT_AUTH_ROUTE
  return {
    authRoute: normalizePagePath(route),
    acceptInvitation: resolvePagePath(source?.pages, PAGE_OF.acceptInvitation),
    keepAccount: resolvePagePath(source?.pages, PAGE_OF.keepAccount),
    security: resolvePagePath(source?.pages, PAGE_OF.security),
    waitlist: resolvePagePath(source?.pages, PAGE_OF.waitlist),
    login: resolvePagePath(source?.pages, PAGE_OF.login),
    unsubscribe: resolvePagePath(source?.pages, PAGE_OF.unsubscribe),
    report: resolvePagePath(source?.pages, PAGE_OF.report),
    settings: resolvePagePath(source?.pages, PAGE_OF.settings),
    privacy: resolvePagePath(source?.pages, PAGE_OF.privacy),
  }
}
