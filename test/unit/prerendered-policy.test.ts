import { describe, expect, it, vi } from 'vitest'

// The Content Security Policy of a page rendered at build time: it has
// hashes and no nonce, and under 'strict-dynamic' Chrome refuses what a
// hashed script imports. scripts/check-website-browser.mjs opens such pages
// in a browser.

const runtimeConfig = { app: { cdnURL: '' }, public: {} }
vi.mock('nuxt/server', () => ({ useRuntimeConfig: () => runtimeConfig }))

const { prerenderedPolicy } = await import('../../src/runtime/server/csp')
const { default: securityPolicyPlugin, trustPrerenderedScripts } = await import('../../src/runtime/server/security-policy')

const DEFAULT = ['\'self\'', 'https:', '\'unsafe-inline\'', '\'strict-dynamic\'', '\'nonce-{{nonce}}\'']

/** The hooks a plugin registers, by name. */
function hooksOf(plugin: (app: never) => void) {
  const hooks = new Map<string, (...args: unknown[]) => void>()
  plugin({ hooks: { hook: (name: string, run: (...args: unknown[]) => void) => hooks.set(name, run) } } as never)
  return hooks
}

/** The policy nuxt-security writes a prerendered page's headers from, after the plugin ran. */
function afterRender(contentSecurityPolicy: unknown, ssg: unknown = { hashScripts: true }) {
  const rules = { headers: { contentSecurityPolicy }, ssg }
  hooksOf(trustPrerenderedScripts).get('render:html')!({}, { event: { context: { security: { rules } } } })
  return rules.headers.contentSecurityPolicy
}

describe('the policy of a page rendered at build time', () => {
  it('drops \'strict-dynamic\' and every source that names no site', () => {
    expect(prerenderedPolicy({ 'script-src': DEFAULT })).toEqual({ 'script-src': ['\'self\'', '\'nonce-{{nonce}}\''] })
    expect(prerenderedPolicy({ 'script-src-elem': '\'self\' http: * blob: \'strict-dynamic\'' })).toEqual({ 'script-src-elem': ['\'self\''] })
  })

  it('keeps WebAssembly, the hashes and every host the policy names: the bot check\'s and the app\'s', () => {
    const kept = ['\'wasm-unsafe-eval\'', '\'sha256-abc=\'', 'https://challenges.cloudflare.com', 'https://*.example.com', 'cdn.example.com:8443']
    expect(prerenderedPolicy({ 'script-src': [...DEFAULT, ...kept] })['script-src']).toEqual(['\'self\'', '\'nonce-{{nonce}}\'', ...kept])
  })

  it('adds the origin the app\'s files come from, with a CDN', () => {
    expect(prerenderedPolicy({ 'script-src': DEFAULT }, 'https://cdn.acme.test')['script-src']).toContain('https://cdn.acme.test')
  })

  it('leaves the other directives, and a list without \'strict-dynamic\', as they are', () => {
    const policy = { 'script-src': ['\'self\'', 'https:'], 'script-src-attr': ['\'none\''], 'style-src': ['https:', '\'unsafe-inline\''], 'trusted-types': ['vue'], 'upgrade-insecure-requests': true }
    expect(prerenderedPolicy(policy, 'https://cdn.acme.test')).toEqual(policy)
  })
})

describe('the policy plugin while the build prerenders', () => {
  it('changes the rules nuxt-security writes the header, the <meta> and the headers file from', () => {
    expect(afterRender({ 'script-src': DEFAULT })).toEqual({ 'script-src': ['\'self\'', '\'nonce-{{nonce}}\''] })
  })

  it('reads the CDN from the runtime config', () => {
    runtimeConfig.app.cdnURL = 'https://cdn.acme.test/assets/'
    expect(afterRender({ 'script-src': DEFAULT })).toEqual({ 'script-src': ['\'self\'', '\'nonce-{{nonce}}\'', 'https://cdn.acme.test'] })
    runtimeConfig.app.cdnURL = ''
  })

  it('leaves a page without hashes, and a policy that is off, alone', () => {
    expect(afterRender({ 'script-src': DEFAULT }, { hashScripts: false })).toEqual({ 'script-src': DEFAULT })
    expect(afterRender({ 'script-src': DEFAULT }, false)).toEqual({ 'script-src': DEFAULT })
    expect(afterRender(false)).toBe(false)
  })

  it('never touches a page rendered on request', () => {
    expect([...hooksOf(securityPolicyPlugin).keys()]).toEqual(['nuxt-security:routeRules'])
  })
})
