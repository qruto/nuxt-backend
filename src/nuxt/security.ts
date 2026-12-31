import { addNitroPlugin, hasNuxtModule, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { defu } from 'defu'
import type { PolicyExceptions } from '../runtime/server/csp'
import { TRUSTED_TYPES_POLICIES } from '../runtime/core/trusted-types'
import { appBrandLogoPath } from './brand'
import { setForDevelopment } from './development'

/** How many requests one address may make in five minutes before nuxt-security answers 429. */
const REQUESTS_PER_WINDOW = 2000

/**
 * What the package asks of `nuxt-security`, under the app's own options
 * (the app's `security` config wins key by key, `false` included):
 *
 * - a nonce on every script and style the server renders (`nonce: true`,
 *   nuxt-security's own default, said here so the policy below never runs
 *   without it), which the default `script-src` trusts with
 *   `'strict-dynamic'`. A page rendered at build time has hashes in place of
 *   a nonce, and no `'strict-dynamic'` (src/runtime/server/security-policy.ts);
 * - `worker-src 'self'` and `manifest-src 'self'`: the web push worker and
 *   the web app manifest the module serves are the app's own, so
 *   registering them never depends on how a browser reads the policy's
 *   fallback;
 * - Trusted Types, in a production build: `require-trusted-types-for
 *   'script'`, with the policies the package creates (`vue`, `nuxt-backend`
 *   and the narrow `default`, src/runtime/core/trusted-types.ts). Not in
 *   development, where Vite's error overlay writes markup no policy passes;
 * - no `removeLoggers`, in a production build. It drops `console` calls
 *   through an esbuild option Vite 8 ignores: the calls stay in, and every
 *   build warns of it twice (nuxt-security 2.7.0);
 * - `fullscreen=(self)` in `Permissions-Policy`, where nuxt-security says
 *   `fullscreen=()`: that one takes the fullscreen button away from every
 *   video of the app's own;
 * - in a production build, {@link REQUESTS_PER_WINDOW} requests in five minutes
 *   from one address, where nuxt-security stops at 150. The limiter counts
 *   every request the server answers, sign-in and the auth reads of each page
 *   among them, and an office or a phone network is one address;
 * - in development, no request limiter, no `upgrade-insecure-requests` and
 *   no HSTS. Every reload, DevTools probe and test run counts against the
 *   limiter, whose 429s read as page failures, and on a plain-http dev port
 *   Safari obeys the other two for localhost, so every asset goes to
 *   https:// and fails. A production build keeps all three, and an app's
 *   own value for one of them reaches development only from `$development`
 *   ({@link securityDevOverrides}).
 *
 * An app that loads code which writes sinks itself lists that code's policy
 * in `trusted-types`, or turns the requirement off with
 * `'require-trusted-types-for': false`.
 */
export function securityDefaults(dev: boolean): Record<string, unknown> {
  const own = { 'worker-src': ['\'self\''], 'manifest-src': ['\'self\''] }
  // A string, so that an app's own list replaces it: Nuxt joins two lists.
  const permissionsPolicy = { fullscreen: '(self)' }
  if (dev) {
    return {
      nonce: true,
      rateLimiter: false,
      headers: {
        contentSecurityPolicy: { ...own, 'upgrade-insecure-requests': false },
        strictTransportSecurity: false,
        permissionsPolicy,
      },
    }
  }
  return {
    nonce: true,
    removeLoggers: false,
    rateLimiter: { tokensPerInterval: REQUESTS_PER_WINDOW, interval: 300_000 },
    headers: {
      permissionsPolicy,
      contentSecurityPolicy: {
        ...own,
        'require-trusted-types-for': '\'script\'',
        'trusted-types': [...TRUSTED_TYPES_POLICIES],
      },
    },
  }
}

/**
 * What development keeps off over the app's own `security` options, handed
 * to nuxt-security as overrides. As defaults alone, an app's
 * `security.rateLimiter: { tokensPerInterval: 2000 }`, meant for
 * production, turned the limiter back on in `nuxt dev`, and a
 * `strictTransportSecurity` of its own turned HSTS back on. Each of the
 * three (the request limiter, HSTS and `upgrade-insecure-requests`) stays
 * off in development unless the app sets it there itself, under
 * `$development` (`$development: { security: { rateLimiter: { … } } }`).
 * Headers or a policy the app turned off (`headers: false`,
 * `contentSecurityPolicy: false`) get no override: one would turn them back on.
 */
export function securityDevOverrides(nuxt: Pick<Nuxt, 'options'>): Record<string, unknown> {
  const own = (field: string[]) => setForDevelopment(nuxt, ['security', ...field])
  const headers = (nuxt.options.security as { headers?: unknown } | undefined)?.headers
  const overrides: Record<string, unknown> = own(['rateLimiter']) ? {} : { rateLimiter: false }
  if (headers === false) return overrides
  const policy = (headers as { contentSecurityPolicy?: unknown } | undefined)?.contentSecurityPolicy
  const offHeaders = {
    ...(own(['headers', 'strictTransportSecurity']) ? {} : { strictTransportSecurity: false }),
    ...(policy === false || own(['headers', 'contentSecurityPolicy', 'upgrade-insecure-requests']) ? {} : { contentSecurityPolicy: { 'upgrade-insecure-requests': false } }),
  }
  return Object.keys(offHeaders).length ? { ...overrides, headers: offHeaders } : overrides
}

/**
 * Whether the app set `security: false` (nuxt-security's own switch): the
 * package then installs no nuxt-security and adds no Trusted Types plugin.
 * Nuxt 4.6 types the resolved option as the module's options object, but the
 * value is still whatever nuxt.config wrote.
 */
export function securityDisabled(nuxt: Pick<Nuxt, 'options'>): boolean {
  return (nuxt.options.security as unknown) === false
}

/** nuxt-og-image's rendered Open Graph images, which social scrapers and link unfurls fetch from other sites. */
export const OG_IMAGE_ROUTE = '/_og/**'

/** The header that lets other sites load a resource, where the app sets none of its own for the route. */
const CROSS_ORIGIN = 'cross-origin'

type CrossOriginRule = { headers?: Record<string, string>, security?: { headers?: { crossOriginResourcePolicy?: unknown } } }

/**
 * Let other sites load the resources at `paths`: `Cross-Origin-Resource-Policy:
 * cross-origin` in place of the app-wide `same-origin`. Said twice, as the
 * Nitro header a static file is served with and as nuxt-security's own
 * route option, since the rule is added after nuxt-security turned the
 * app's rules into headers. A value of the app's own for the route, in
 * either form, wins in both.
 */
export function allowCrossOriginResources(nuxt: Pick<Nuxt, 'options'>, paths: readonly string[]): void {
  const routeRules = (nuxt.options.routeRules ??= {})
  for (const path of paths) {
    const rule = (routeRules[path] ?? {}) as CrossOriginRule
    const own = rule.headers?.['Cross-Origin-Resource-Policy'] ?? rule.security?.headers?.crossOriginResourcePolicy
    const value = own ?? CROSS_ORIGIN
    routeRules[path] = defu({ headers: { 'Cross-Origin-Resource-Policy': value }, security: { headers: { crossOriginResourcePolicy: value } } }, rule) as unknown as typeof routeRules[string]
  }
}

/**
 * The security headers' exceptions for what the app serves to other sites
 * or runs itself:
 *
 * - `Cross-Origin-Resource-Policy: cross-origin` on nuxt-og-image's
 *   `/_og/**` and on the brand's logo when the app serves it
 *   (`appConfig.backend.brand.logo`, a path), which emails and link unfurls
 *   load from other sites; nuxt-security's app-wide `same-origin` refuses
 *   them otherwise;
 * - `'wasm-unsafe-eval'` in `script-src` when `@nuxt/content` is installed,
 *   through the package's one policy plugin (src/runtime/server/security-policy.ts),
 *   which also lets in what the bot check, the photo decoder and the error
 *   reports load, and the deployment the server starts with
 *   ({@link allowPolicyException}).
 *
 * Only while nuxt-security is installed: with `security: false` there is
 * no header to make an exception to. `convex.security: false` turns off
 * the base module's Convex sources alone, so these stay.
 */
export function registerSecurityRules(resolver: Resolver, nuxt: Nuxt): void {
  if (securityDisabled(nuxt)) return
  allowCrossOriginResources(nuxt, [OG_IMAGE_ROUTE])
  nuxt.hook('modules:done', async () => {
    const logo = await appBrandLogoPath(nuxt)
    if (logo) allowCrossOriginResources(nuxt, [logo])
    if (hasNuxtModule('@nuxt/content', nuxt)) allowPolicyException(nuxt, 'wasm')
    if ((nuxt.options as { convex?: { security?: boolean } }).convex?.security !== false) allowPolicyException(nuxt, 'deployment')
    // Once every module has set up: Nitro runs the policy hook in plugin
    // order, and the base module's plugin narrows `connect-src` first.
    const plugin = resolver.resolve('./runtime/server/security-policy')
    addNitroPlugin({ nitro2: plugin, nitro3: plugin })
  })
}

/** Turn on one of the policy plugin's build-time exceptions (`runtimeConfig.backendPolicy`). */
export function allowPolicyException(nuxt: Pick<Nuxt, 'options'>, name: keyof PolicyExceptions): void {
  const runtimeConfig = nuxt.options.runtimeConfig as { backendPolicy?: PolicyExceptions }
  runtimeConfig.backendPolicy = { wasm: false, blobWorkers: false, directReports: false, deployment: false, ...runtimeConfig.backendPolicy, [name]: true }
}
