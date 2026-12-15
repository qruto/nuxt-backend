import type { Nuxt } from '@nuxt/schema'
import { defu } from 'defu'
import { installableProblems, type InstallableOptions } from '../installable'
import { pagesOptionProblems, type ModulePagesOptions } from '../pages'

/** Where the ready-made pages send a person once they are done. */
export interface ModuleRedirectsOptions {
  /**
   * Where the sign-in page sends a person after they sign in, when the
   * `?redirect=` the page guard added names no page of this site.
   * A path of this site, such as `/app`. Default `/`.
   */
  afterSignIn?: string
}

export interface ModuleOptions {
  /**
   * The deployment's URL (the `.convex.cloud` origin). Else
   * `NUXT_PUBLIC_BACKEND_URL`, else derived from `CONVEX_DEPLOYMENT`. The
   * HTTP-routes origin (`.convex.site`) derives from it; a custom domain in
   * front of them goes in `NUXT_PUBLIC_BACKEND_SITE_URL`.
   */
  url?: string
  /**
   * Where the ready-made pages mount (sign-in, pricing, settings, profile,
   * security and the invitation pages), and `auth`, the auth route. Every
   * page is on; give a key a path to move it, or `false` to turn it off.
   * To replace a page, put an app page at its path: an app page always wins
   * over the module's. `auth` takes a path only.
   */
  pages?: ModulePagesOptions
  /** Where the ready-made pages send a person once they are done. See {@link ModuleRedirectsOptions}. */
  redirects?: ModuleRedirectsOptions
  /**
   * The Backend tab in Nuxt DevTools (dev only): the deployment and its env
   * names, live checks and doctor on demand, the signed-in account, billing,
   * email and the webhook delivery log. Enabled by
   * default whenever Nuxt DevTools is; set `false` to disable just the
   * Backend tab.
   */
  devtools?: boolean
  /**
   * The package's stylesheets (default `true`): the `--bk-*` tokens and
   * the shared rules on every page, and each component's own styles in its
   * chunk, for the capabilities the build detects; all inside
   * `@layer nuxt-backend`, so any rule of the app's wins. `false` drops
   * every package stylesheet from the client and server builds, but for the
   * rules that hide words meant for screen readers: the components keep
   * their markup, `data-*` hooks and accessibility attributes, unstyled.
   */
  css?: boolean
  /**
   * The web app manifest the module serves once `public/` holds two icons
   * and app config names the brand: its theme and background colours, a
   * description, the icons' paths and maskable icons. `false` serves none.
   * See {@link InstallableOptions}.
   */
  installable?: InstallableOptions | false
  /**
   * Reload a page once when its code fails to load before the app has
   * started, its first page rendered in full, hydration included (default
   * `true`): a module script or stylesheet from `app.buildAssetsDir` that
   * fails before the page has loaded, or a dynamic import that fails before
   * the first render resolves, as a flaky connection or a deploy that
   * replaced the chunks under an open page leaves it. An inline script
   * first in the head of a production build, with the request's nonce, and
   * a guard of its own in `sessionStorage`, so a page reloads once, never
   * in a loop. `false` leaves it out.
   *
   * With `security: false` the package sends no Content-Security-Policy, and
   * the script carries no nonce. A policy of the app's own must then allow
   * it, with `'unsafe-inline'` in `script-src` or a nonce of its own put on
   * every script in the head, or the browser blocks it and reports a
   * violation on every page; such an app sets `chunkRecovery: false`
   * otherwise.
   */
  chunkRecovery?: boolean
}

/** The module's name and config key, as `modules` and `nuxt.config` name it. */
const MODULE_NAME = 'nuxt-backend'

/** The Module options section on the removed options. */
const REMOVED_SECTION = 'https://nuxt-backend.dev/docs/reference/configuration/module-options#removed-options'

/** Each removed option, with the release that removed it and what replaces it. */
const REMOVED_OPTIONS: Record<string, { release: string, instead: string }> = {
  auth: { release: '0.7.0', instead: 'nothing: Better Auth is the package\'s one auth. An app on \'convex-auth\' uses nuxt-convex-module\'s Convex Auth directly' },
  authRoute: { release: '0.7.0', instead: '`backend.pages.auth`, with the same default, \'/api/auth\'' },
  siteUrl: { release: '0.2.0', instead: 'the origin derived from `url`. A custom domain sets NUXT_PUBLIC_BACKEND_SITE_URL' },
  autoEnv: { release: '0.2.0', instead: '`npx nuxt-backend dev` and `npx nuxt-backend env push`' },
  scaffold: { release: '0.2.0', instead: '`npx nuxt-backend init`' },
  mcp: { release: '0.2.0', instead: 'nothing yet' },
  loginPath: { release: '0.2.0', instead: '`backend.pages.login`' },
}

/** One sentence per removed option the options still set. */
function removedOptionProblems(values: Record<string, unknown>): string[] {
  return Object.entries(REMOVED_OPTIONS)
    .filter(([key]) => values[key] !== undefined)
    .map(([key, { release, instead }]) => `\`backend.${key}\` was removed in ${release}. Use ${instead}.`)
}

/** The Module options section on the page keys: what each takes. */
const PAGES_SECTION = 'https://nuxt-backend.dev/docs/reference/configuration/module-options#page-keys'

/**
 * Whether a value is a path of this site: one leading `/`, never `//` or
 * `/\` (which a browser reads as another origin), and nothing a URL would
 * reinterpret (a control character, a backslash), and still on this site
 * once a URL normalizes it (`/.//evil` is `//evil`).
 */
function isSitePath(value: unknown): value is string {
  const site = 'http://site.invalid'
  // eslint-disable-next-line no-control-regex -- a control character in a path is the thing refused
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value) || /[\\\u0000-\u001F\u007F]/.test(value)) return false
  const url = new URL(value, site)
  return url.origin === site && new URL(url.pathname, site).origin === site
}

/**
 * Refuse a `redirects` option that is not a path of this site: the sign-in
 * page sends every person without a usable `?redirect=` there, so an
 * absolute or protocol-relative value would send them off-site.
 */
function assertRedirects(redirects: unknown): void {
  if (redirects === undefined) return
  const isObject = typeof redirects === 'object' && redirects !== null && !Array.isArray(redirects)
  const value = isObject ? (redirects as Record<string, unknown>).afterSignIn : redirects
  if (isObject && (value === undefined || isSitePath(value))) return
  const what = isObject ? 'backend.redirects.afterSignIn' : 'backend.redirects'
  const error = new Error(`nuxt-backend: \`${what}\` is ${JSON.stringify(value) ?? String(value)}. \`redirects\` takes \`{ afterSignIn }\`, a path of this site, such as '/app': one leading '/', never another origin.`)
  error.name = 'BackendOptionsError'
  throw error
}

/**
 * Refuse module options the module cannot use: a removed option, a
 * `redirects` value off this site, an `installable` it cannot make a
 * manifest from, and a page value that is neither a path nor `false`.
 * Ignored, a page value would mount the page an app meant to turn off, or
 * send signed-out visitors to `/login` rather than the app's own sign-in
 * path. One error names every page problem and links the Module options
 * section on the page keys. {@link readModuleOptions} calls it, once.
 */
export function assertModuleOptions(options: unknown): void {
  if (!options || typeof options !== 'object') return
  const values = options as Record<string, unknown>
  const removed = removedOptionProblems(values)
  if (removed.length > 0) {
    const error = new Error(`nuxt-backend: ${removed.join(' ')}\nSee ${REMOVED_SECTION}`)
    error.name = 'BackendOptionsError'
    throw error
  }
  assertRedirects(values.redirects)
  const installable = installableProblems(values.installable)
  if (installable.length > 0) {
    const error = new Error(`nuxt-backend: \`backend.installable\` cannot make a manifest:\n${installable.map(problem => `  - ${problem}`).join('\n')}\nSee https://nuxt-backend.dev/docs/build/email/notifications/installable#colours-maskable-icons-and-other-paths`)
    error.name = 'BackendOptionsError'
    throw error
  }
  const problems = pagesOptionProblems(values.pages)
  if (problems.length === 0) return
  const error = new Error(`nuxt-backend: \`backend.pages\` takes a path or \`false\` per page key:\n${problems.map(problem => `  - ${problem}`).join('\n')}\nSee ${PAGES_SECTION}`)
  error.name = 'BackendOptionsError'
  throw error
}

/** The options each Nuxt instance resolved, read once. */
const resolved = new WeakMap<Nuxt, ModuleOptions>()

/**
 * The module's options, read once per Nuxt instance: the ones passed inline
 * (`modules: [['nuxt-backend', { … }]]`) over the `backend` key, as Nuxt
 * merges them for setup, checked by {@link assertModuleOptions}. Nuxt
 * resolves the module's dependencies before it merges the inline ones, so
 * the dependency phase reads them here, and setup reads the same object.
 */
export function readModuleOptions(nuxt: Nuxt): ModuleOptions {
  const known = resolved.get(nuxt)
  if (known) return known
  const raw = nuxt.options as unknown as { backend?: unknown, modules?: unknown }
  const modules = Array.isArray(raw.modules) ? raw.modules : []
  const inline = modules.flatMap(entry => Array.isArray(entry) && entry[0] === MODULE_NAME && entry[1] && typeof entry[1] === 'object' ? [entry[1] as Record<string, unknown>] : [])
  const configured = raw.backend && typeof raw.backend === 'object' ? raw.backend as Record<string, unknown> : {}
  const options = defu({}, ...inline, configured, { devtools: true }) as ModuleOptions
  assertModuleOptions(options)
  resolved.set(nuxt, options)
  return options
}

/**
 * The options setup runs with: what Nuxt hands it, merged from the inline
 * options, the `backend` key and those of an `installModule('nuxt-backend',
 * …)` call, which the dependency phase cannot see. Checked once more, and
 * kept as the instance's options for every later reader.
 */
export function settleModuleOptions(nuxt: Nuxt, given: Partial<ModuleOptions>): ModuleOptions {
  const options = { devtools: true, ...given } as ModuleOptions
  assertModuleOptions(options)
  resolved.set(nuxt, options)
  return options
}
