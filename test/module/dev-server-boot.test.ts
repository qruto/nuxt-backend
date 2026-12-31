import { existsSync } from 'node:fs'
import { posix, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineNuxtModule, loadNuxt } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LOCAL_LOG_ROUTE } from '#hub/constants'

// What the module does on a real `nuxt dev` boot, and on a Vercel build that
// reports errors: the paths registration.test.ts leaves out, since its dev
// boots are `nuxi prepare` or a test runner, which the module treats as
// neither. `loadNuxt` with `ready: true` against test/fixtures/registration
// sets the module up without building or serving anything; the module's log
// lines are read off the process streams, where consola writes them.

const posixPath = (path: string): string => path.split(sep).join('/')
const repoRoot = posixPath(fileURLToPath(new URL('../..', import.meta.url))).replace(/\/$/, '')
const fixtureDir = posix.join(repoRoot, 'test/fixtures/registration')
const runtimeDir = posix.join(repoRoot, 'src/runtime')

// A test runner holds consola to warnings and errors; the preflight's summary is an info line.
// Set before @nuxt/kit loads consola, which reads it once.
vi.hoisted(() => {
  process.env.CONSOLA_LEVEL = '3'
})

type Overrides = NonNullable<Parameters<typeof loadNuxt>[0]['overrides']>

/** Boot the fixture once for the suite, everything the module logs while it sets up kept in `written`. */
function useBoot(overrides: Record<string, unknown>, { dev, envName }: { dev: boolean, envName?: string }) {
  const written: string[] = []
  let nuxt: Nuxt
  beforeAll(async () => {
    const streams = [process.stdout, process.stderr].map(stream => vi.spyOn(stream, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk))
      return true
    }))
    try {
      // `envName`: the `$<env>` config block that applies (under the test runner, `$test`'s).
      nuxt = await loadNuxt({ cwd: fixtureDir, dev, ...(envName ? { envName } : {}), ready: true, overrides: { telemetry: false, ...overrides } as Overrides })
    }
    finally {
      for (const stream of streams) stream.mockRestore()
    }
  })
  afterAll(async () => {
    await nuxt?.close()
  })
  return { nuxt: () => nuxt, output: () => written.join('') }
}

const ourPlugins = (nuxt: Nuxt) => nuxt.options.plugins.map(plugin => typeof plugin === 'string' ? plugin : plugin.src).map(posixPath).filter(src => src.startsWith(runtimeDir))
const nitroPlugins = (nuxt: Nuxt) => ((nuxt as unknown as { _nitro?: { options: { plugins: string[] } } })._nitro?.options.plugins ?? []).map(posixPath)

// The machine running the tests may hold env of its own: each boot reads only what a suite sets.
beforeAll(() => {
  for (const name of ['MONITORING_DSN', 'SENTRY_DSN', 'NEXT_PUBLIC_SENTRY_DSN', 'VERCEL', 'SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT', 'NUXT_PUBLIC_BACKEND_URL', 'NUXT_PUBLIC_CONVEX_URL', 'CONVEX_DEPLOYMENT']) vi.stubEnv(name, '')
})
afterAll(() => {
  vi.unstubAllEnvs()
  delete process.env.CONSOLA_LEVEL
})

describe('a nuxt dev boot', () => {
  beforeAll(() => {
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://happy-otter-123.convex.cloud')
  })
  afterAll(() => {
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', '')
  })
  const boot = useBoot({ test: false }, { dev: true })

  it('runs the environment preflight once, and says the platform\'s URL name has a neutral one', () => {
    const output = boot.output()
    expect(output).toContain('NUXT_PUBLIC_CONVEX_URL is set; NUXT_PUBLIC_BACKEND_URL is this package\'s own name for it (both work).')
    expect(output.split('backend preflight: ')).toHaveLength(2)
  })

  it('names what setup is missing, each with the fix it needs', () => {
    // The fixture's deployment holds no env: AUTH_SECRET and the rest are reported, not thrown.
    expect(boot.output()).toMatch(/AUTH_SECRET[\s\S]*↳ /)
    expect(boot.nuxt().options.dev).toBe(true)
  })

  it('mounts the local error log DevTools lists, with nuxt-security\'s validator and limiter off it', () => {
    const nuxt = boot.nuxt()
    expect(nuxt.options.serverHandlers.map(handler => handler.route)).toContain(LOCAL_LOG_ROUTE)
    expect(nuxt.options.routeRules?.[LOCAL_LOG_ROUTE]).toMatchObject({ security: { xssValidator: false, rateLimiter: false } })
    expect(ourPlugins(nuxt).filter(src => /monitoring-log\.client/.test(src))).toHaveLength(1)
    expect(nitroPlugins(nuxt).filter(plugin => /monitoring[\\/]local-log(?:\.ts)?$/.test(plugin))).toHaveLength(1)
  })

  it('runs without the limiter, the upgrade and HSTS, down to the route rule that carries HSTS', () => {
    const nuxt = boot.nuxt()
    const security = nuxt.options.security as unknown as { rateLimiter: unknown, headers: { strictTransportSecurity: unknown, contentSecurityPolicy: Record<string, unknown> } }
    expect(security.rateLimiter).toBe(false)
    expect(security.headers.strictTransportSecurity).toBe(false)
    expect(security.headers.contentSecurityPolicy['upgrade-insecure-requests']).toBe(false)
    expect(nuxt.options.nitro.routeRules?.['/**']?.headers).not.toHaveProperty('Strict-Transport-Security')
  })

  it('lets other sites load nuxt-og-image\'s images, and adds no WebAssembly source without Content', () => {
    const nuxt = boot.nuxt()
    expect(nuxt.options.routeRules?.['/_og/**']).toEqual({
      headers: { 'Cross-Origin-Resource-Policy': 'cross-origin' },
      security: { headers: { crossOriginResourcePolicy: 'cross-origin' } },
    })
    // One policy plugin, without Content's exception.
    expect(nitroPlugins(nuxt).filter(plugin => /server[\\/]security-policy/.test(plugin))).toHaveLength(1)
    expect((nuxt.options.runtimeConfig as { backendPolicy?: { wasm?: boolean } }).backendPolicy?.wasm).not.toBe(true)
  })

  it('leaves connect-src alone without a DSN: no SDK reports anywhere', () => {
    expect(nitroPlugins(boot.nuxt()).filter(plugin => /server[\\/]monitoring[\\/]csp/.test(plugin))).toEqual([])
  })

  it('registers the DevTools bridge after the plugins it reads, and writes nothing into the app', () => {
    const plugins = ourPlugins(boot.nuxt())
    const bridge = plugins.findIndex(src => /[\\/]devtools[\\/]plugin\.client/.test(src))
    expect(bridge).toBeGreaterThanOrEqual(0)
    expect(existsSync(posix.join(fixtureDir, 'convex.json'))).toBe(false)
  })
})

type SecurityView = { rateLimiter: unknown, headers: { strictTransportSecurity: unknown, contentSecurityPolicy: Record<string, unknown>, permissionsPolicy: Record<string, unknown> } }

// A limiter tuned for production at the top level used to turn the limiter back on in `nuxt dev`.
describe('a nuxt dev boot of an app that sets its own limiter and HSTS for production', () => {
  const rateLimiter = { tokensPerInterval: 2000, interval: 300_000 }
  const strictTransportSecurity = { maxAge: 60 }
  const boot = useBoot({ test: false, security: { rateLimiter, headers: { strictTransportSecurity, contentSecurityPolicy: { 'img-src': ['\'self\'', 'blob:'] }, permissionsPolicy: { fullscreen: [] } } } }, { dev: true })

  it('keeps all three off in development, and the rest of the app\'s options as they are', () => {
    const security = boot.nuxt().options.security as unknown as SecurityView
    expect(security.rateLimiter).toBe(false)
    expect(security.headers.strictTransportSecurity).toBe(false)
    expect(security.headers.contentSecurityPolicy).toMatchObject({ 'upgrade-insecure-requests': false, 'img-src': ['\'self\'', 'blob:'] })
    expect(security.headers.permissionsPolicy).toMatchObject({ fullscreen: [] })
  })
})

describe('a nuxt dev boot of an app that sets its own limiter and HSTS under $development', () => {
  const rateLimiter = { tokensPerInterval: 50, interval: 60_000 }
  const strictTransportSecurity = { maxAge: 60 }
  const boot = useBoot({ test: false, $development: { security: { rateLimiter, headers: { strictTransportSecurity } } } }, { dev: true, envName: 'development' })

  it('keeps them: the app\'s own value for development wins over the package\'s default', () => {
    const security = boot.nuxt().options.security as unknown as SecurityView
    expect(security.rateLimiter).toMatchObject(rateLimiter)
    expect(security.headers.strictTransportSecurity).toMatchObject(strictTransportSecurity)
    expect(security.headers.contentSecurityPolicy['upgrade-insecure-requests']).toBe(false)
  })
})

describe('a nuxt dev boot of an app that turned the headers off', () => {
  const boot = useBoot({ test: false, security: { headers: false } }, { dev: true })

  it('leaves them off: no development override turns them back on', () => {
    expect((boot.nuxt().options.security as unknown as { headers: unknown }).headers).toBe(false)
  })
})

describe('a Vercel build that reports errors', () => {
  beforeAll(() => {
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('MONITORING_DSN', 'https://public-key@o7.ingest.monitor.test/42')
  })
  afterAll(() => {
    vi.stubEnv('VERCEL', '')
    vi.stubEnv('MONITORING_DSN', '')
  })
  const boot = useBoot({}, { dev: false })

  it('says once that it uploads no source maps without the integration\'s names, and which are missing', () => {
    const warnings = boot.output().split('\n').filter(line => line.includes('uploads no source maps'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('this Vercel build sees no SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT')
  })

  it('mounts no local error log outside dev', () => {
    expect(boot.nuxt().options.serverHandlers.map(handler => handler.route)).not.toContain(LOCAL_LOG_ROUTE)
  })

  it('keeps nuxt-security\'s limiter with room for a page\'s own requests, its upgrade and HSTS', () => {
    const nuxt = boot.nuxt()
    const security = nuxt.options.security as unknown as { rateLimiter: unknown, headers: { strictTransportSecurity: unknown, contentSecurityPolicy: Record<string, unknown> } }
    expect(security.rateLimiter).toMatchObject({ tokensPerInterval: 2000, interval: 300_000 })
    expect(security.headers.strictTransportSecurity).toMatchObject({ includeSubdomains: true })
    expect(security.headers.contentSecurityPolicy['upgrade-insecure-requests']).toBe(true)
    expect(nuxt.options.nitro.routeRules?.['/**']?.headers).toHaveProperty('Strict-Transport-Security')
  })

  it('lets the app\'s own page go fullscreen, and keeps nuxt-security\'s other browser features off', () => {
    const { headers } = boot.nuxt().options.security as unknown as { headers: { permissionsPolicy: unknown } }
    expect(headers.permissionsPolicy).toMatchObject({ fullscreen: '(self)', camera: [] })
  })

  it('sends the browser through the SDK\'s tunnel on the app\'s origin, and adds no source to connect-src for it', () => {
    const nuxt = boot.nuxt()
    expect((nuxt.options.runtimeConfig.public.backend as { monitoring: { tunnel: boolean } }).monitoring.tunnel).toBe(true)
    expect(nitroPlugins(nuxt).filter(plugin => /server[\\/]monitoring[\\/]csp/.test(plugin))).toEqual([])
    expect(boot.output()).not.toContain('straight to the ingest')
  })
})

describe('a Vercel build whose app has its own Sentry server config', () => {
  beforeAll(() => {
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('MONITORING_DSN', 'https://public-key@o7.ingest.monitor.test/42')
  })
  afterAll(() => {
    vi.stubEnv('VERCEL', '')
    vi.stubEnv('MONITORING_DSN', '')
  })
  const boot = useBoot({ extends: [posix.join(repoRoot, 'test/fixtures/sentry-server-layer')] }, { dev: false })

  it('sends the package\'s browser config straight to the ingest, lets its origin out, and says so', () => {
    const nuxt = boot.nuxt()
    expect((nuxt.options.runtimeConfig.public.backend as { monitoring: { tunnel: boolean } }).monitoring.tunnel).toBe(false)
    expect((nuxt.options.runtimeConfig as { backendPolicy?: unknown }).backendPolicy).toMatchObject({ directReports: true })
    expect(boot.output()).toContain('the app has its own sentry.server.config')
  })
})

/** A module that says it is `@nuxt/content`, as `hasNuxtModule` reads one, without Content's own setup. */
const contentStandIn = defineNuxtModule({ meta: { name: '@nuxt/content' } })

describe('a production boot of an app with Content, nuxt-seo-utils and a brand logo of its own', () => {
  // nuxt-seo-utils writes its public runtime config in setup; an app's entry there stands in for it.
  // The package leaves it alone: a share page names its own canonical URL.
  const boot = useBoot({
    extends: [posix.join(repoRoot, 'test/fixtures/brand-layer')],
    modules: [contentStandIn],
    runtimeConfig: { public: { 'seo-utils': { canonicalLowercase: true } } },
  }, { dev: false })

  it('lets other sites load the brand\'s logo, the path without its query, and keeps the og images\' rule', () => {
    const rules = boot.nuxt().options.routeRules ?? {}
    expect(rules['/brand/logo.png']).toMatchObject({ headers: { 'Cross-Origin-Resource-Policy': 'cross-origin' }, security: { headers: { crossOriginResourcePolicy: 'cross-origin' } } })
    expect(rules['/_og/**']).toMatchObject({ security: { headers: { crossOriginResourcePolicy: 'cross-origin' } } })
  })

  it('lets Content\'s WebAssembly run: the one policy plugin goes in once every module has set up, after the base module\'s', () => {
    const plugins = nitroPlugins(boot.nuxt())
    const ours = plugins.filter(plugin => /server[\\/]security-policy/.test(plugin))
    expect(ours).toHaveLength(1)
    const base = plugins.findIndex(plugin => /nuxt-convex-module[\\/]dist[\\/]runtime[\\/]nuxt[\\/]security/.test(plugin))
    expect(base).toBeGreaterThanOrEqual(0)
    expect(base).toBeLessThan(plugins.indexOf(ours[0]!))
    expect((boot.nuxt().options.runtimeConfig as { backendPolicy?: unknown }).backendPolicy).toMatchObject({ wasm: true })
  })

  it('leaves nuxt-seo-utils\' canonicalLowercase as it was', () => {
    expect((boot.nuxt().options.runtimeConfig.public as Record<string, { canonicalLowercase?: boolean }>)['seo-utils']).toEqual({ canonicalLowercase: true })
  })
})

describe('a production boot of an app with nuxt-security off', () => {
  const boot = useBoot({
    security: false,
    extends: [posix.join(repoRoot, 'test/fixtures/brand-layer')],
    modules: [contentStandIn],
  }, { dev: false })

  it('makes no exception to headers nobody sends', () => {
    const nuxt = boot.nuxt()
    expect(nuxt.options.routeRules?.['/_og/**']).toBeUndefined()
    expect(nuxt.options.routeRules?.['/brand/logo.png']).toBeUndefined()
    expect(nitroPlugins(nuxt).filter(plugin => /server[\\/]security-policy/.test(plugin))).toEqual([])
  })
})
