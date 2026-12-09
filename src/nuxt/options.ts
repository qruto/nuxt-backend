import { installableProblems } from '../installable'
import { pagesOptionProblems } from '../pages'
import { authOptionProblems } from './auth-provider'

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
 * Refuse module options the module cannot use: a `redirects` value off this
 * site, an `installable` it cannot make a manifest from, an `auth` naming
 * neither provider, and a page value that is neither a path nor `false`.
 * Ignored, a page value would mount the page an app meant to turn off, or
 * send signed-out visitors to `/login` rather than the app's own sign-in
 * path. One error names every page problem and links the Module options
 * section on the page keys. `moduleDependencies` calls it first, before the
 * login path is read; setup calls it again for options passed inline in
 * `modules`.
 */
export function assertModuleOptions(options: unknown): void {
  if (!options || typeof options !== 'object') return
  const values = options as Record<string, unknown>
  assertRedirects(values.redirects)
  const installable = installableProblems(values.installable)
  if (installable.length > 0) {
    const error = new Error(`nuxt-backend: \`backend.installable\` cannot make a manifest:\n${installable.map(problem => `  - ${problem}`).join('\n')}\nSee https://nuxt-backend.dev/docs/build/email/notifications/installable#colours-maskable-icons-and-other-paths`)
    error.name = 'BackendOptionsError'
    throw error
  }
  const auth = authOptionProblems(values.auth)
  if (auth.length > 0) {
    const error = new Error(`nuxt-backend: ${auth.join(' ')}`)
    error.name = 'BackendOptionsError'
    throw error
  }
  const problems = pagesOptionProblems(values.pages)
  if (problems.length === 0) return
  const error = new Error(`nuxt-backend: \`backend.pages\` takes a path or \`false\` per page key:\n${problems.map(problem => `  - ${problem}`).join('\n')}\nSee ${PAGES_SECTION}`)
  error.name = 'BackendOptionsError'
  throw error
}
