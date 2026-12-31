import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyConvexSecurityDefaults, convexConnectSrc, convexResourceSrc } from '../../node_modules/nuxt-convex-module/dist/runtime/nuxt/csp.js'

// A server started with another deployment than its build knew (an image
// promoted between environments, a build that knew none). Nitro reads the
// config it answers without a request before any plugin runs, so that one
// keeps the build's URLs, as `built` does here: the security headers, the
// health route and the signatures must go by the env instead, as the page
// and the auth proxy do.

const built = { public: { convex: {} as { url?: string, siteUrl?: string } }, backendPolicy: { deployment: true } }
vi.mock('nuxt/server', () => ({ useRuntimeConfig: () => built }))

const NAMES = ['NUXT_PUBLIC_BACKEND_URL', 'NUXT_PUBLIC_BACKEND_SITE_URL', 'NUXT_PUBLIC_CONVEX_URL', 'NUXT_PUBLIC_CONVEX_SITE_URL']
const OLD = { url: 'https://calm-fox-9.convex.cloud', siteUrl: 'https://calm-fox-9.convex.site' }
const NEW = ['https://happy-otter-123.convex.cloud', 'https://happy-otter-123.convex.site']
const SOCKETS = ['https://happy-otter-123.convex.cloud', 'wss://happy-otter-123.convex.cloud', 'https://happy-otter-123.convex.site', 'wss://happy-otter-123.convex.site']

/** The policy the server sends: the base module's plugin first, on the build's config, then the package's. */
async function policyOf(own: Record<string, unknown> | false = {}) {
  const { default: backendUrlPlugin } = await import('../../src/runtime/server/backend-url')
  const { default: securityPolicyPlugin } = await import('../../src/runtime/server/security-policy')
  backendUrlPlugin()
  const rules = { '/**': { headers: { contentSecurityPolicy: own } } }
  const { url, siteUrl } = built.public.convex
  if (built.backendPolicy.deployment) applyConvexSecurityDefaults(rules['/**'], convexConnectSrc(url, siteUrl), convexResourceSrc(url, siteUrl))
  securityPolicyPlugin({ hooks: { hook: (name, run) => name === 'nuxt-security:routeRules' && run(rules) } })
  return rules['/**'].headers.contentSecurityPolicy
}

beforeEach(() => {
  for (const name of NAMES) vi.stubEnv(name, undefined)
  built.public.convex = { ...OLD }
  built.backendPolicy.deployment = true
})

afterEach(() => vi.unstubAllEnvs())

describe('a server started with another deployment than its build\'s', () => {
  beforeEach(() => vi.stubEnv('NUXT_PUBLIC_BACKEND_URL', NEW[0]))

  it('lets the browser reach that one, and no longer the build\'s, beside what the app wrote', async () => {
    expect(await policyOf({ 'connect-src': '\'self\' https://analytics.example.com', 'script-src': ['\'self\''] })).toEqual({
      'connect-src': ['\'self\'', 'https://analytics.example.com', ...SOCKETS],
      'img-src': ['\'self\'', 'data:', ...NEW],
      'media-src': ['\'self\'', ...NEW],
      'script-src': ['\'self\''],
    })
  })

  it('writes the same policy when the build knew no deployment, which is left open otherwise', async () => {
    built.public.convex = { url: '', siteUrl: '' }
    expect(await policyOf({ 'default-src': ['\'none\'', 'https://cdn.example.com'] })).toEqual({
      'default-src': ['\'none\'', 'https://cdn.example.com'],
      'connect-src': ['\'self\'', 'https://cdn.example.com', ...SOCKETS],
      'img-src': ['\'self\'', 'data:', 'https://cdn.example.com', ...NEW],
      'media-src': ['\'self\'', 'https://cdn.example.com', ...NEW],
    })
  })

  it('leaves a directive or a policy the app turned off, and one it writes itself (`convex.security: false`)', async () => {
    expect(await policyOf({ 'img-src': false, 'media-src': false })).toMatchObject({ 'img-src': false, 'media-src': false })
    expect(await policyOf(false)).toBe(false)
    built.backendPolicy.deployment = false
    expect(await policyOf({ 'img-src': ['\'self\''] })).toEqual({ 'img-src': ['\'self\''] })
  })

  it('names that one\'s HTTP routes to the health route and the signatures', async () => {
    const { default: backendUrlPlugin } = await import('../../src/runtime/server/backend-url')
    const { readSiteUrl } = await import('../../src/runtime/server/site-url')
    backendUrlPlugin()
    expect(readSiteUrl()).toBe(NEW[1])
  })
})

it('keeps the build\'s deployment where the server\'s env names none', async () => {
  const { readSiteUrl } = await import('../../src/runtime/server/site-url')
  expect(await policyOf()).toMatchObject({ 'img-src': ['\'self\'', 'data:', OLD.url, OLD.siteUrl] })
  expect(readSiteUrl()).toBe(OLD.siteUrl)
  built.public.convex = {}
  expect(readSiteUrl()).toBeNull()
})
