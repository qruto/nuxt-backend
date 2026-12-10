import { describe, expect, it } from 'vitest'
import { renderConfigFile } from '../../src/config-file'
import { BACKEND_PATH_KEYS, DEFAULT_BACKEND_PATHS } from '../../src/convex/core/paths'
import { BACKEND_PAGE_DEFS } from '../../src/pages'
import { backendPathsOf, pathOption, pathsSourceOf } from '../../src/paths-file'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'

// One path source: nuxt.config declares every path, and the module carries
// the ones the backend needs into the functions directory: config.generated.ts,
// which backend.ts and auth.config.ts pass on; paths.generated.ts in an app
// laid out as 0.6 scaffolded it, which its files pass to the backend's helpers.

describe('the paths nuxt.config declares', () => {
  it('are each page\'s default path, and the default auth route, when it moves none', () => {
    expect(backendPathsOf(undefined)).toEqual(DEFAULT_BACKEND_PATHS)
    expect(backendPathsOf({})).toEqual({ authRoute: '/api/auth', acceptInvitation: '/accept-invitation', keepAccount: '/account/keep', security: '/security', waitlist: '/waitlist', login: '/login', unsubscribe: '/unsubscribe', report: '/report', settings: '/settings', privacy: '/legal/privacy' })
  })

  it('default each page to the path the module mounts it at', () => {
    for (const key of BACKEND_PATH_KEYS.filter(key => key !== 'authRoute')) {
      const page = pathOption(key).replace('backend.pages.', '')
      expect(DEFAULT_BACKEND_PATHS[key], key).toBe(BACKEND_PAGE_DEFS.find(def => def.key === page)!.defaultPath)
    }
  })

  // The module mounts the proxy at '/api/auth' with a warning: the backend must serve the same route, not refuse it.
  it('read an auth route as the module mounts it, with a leading slash and none trailing', () => {
    expect(backendPathsOf({ authRoute: 'api/auth' }).authRoute).toBe('/api/auth')
    expect(backendPathsOf({ authRoute: ' auth// ' }).authRoute).toBe('/auth')
    expect(backendPathsOf({ authRoute: '/' }).authRoute).toBe('/')
  })

  it('follow a moved page and auth route, and keep a page turned off at its default path', () => {
    expect(backendPathsOf({ authRoute: '/auth/', pages: { acceptInvitation: '/join', security: '/account/security', keepAccount: false, login: '/sign-in' } })).toEqual({
      ...DEFAULT_BACKEND_PATHS,
      authRoute: '/auth',
      acceptInvitation: '/join',
      security: '/account/security',
      login: '/sign-in',
    })
  })
})

// doctor and doctor --fix read nuxt.config as the module does: --fix once rewrote an inline authRoute back to the default.
describe('the options nuxt.config gives the module', () => {
  it('are the inline ones over the backend key, merged as Nuxt merges them', () => {
    expect(pathsSourceOf({ modules: [['nuxt-backend', { authRoute: '/auth' }]] })).toEqual({ authRoute: '/auth' })
    expect(pathsSourceOf({
      backend: { authRoute: '/a', pages: { login: '/sign-in', security: '/s' } },
      modules: ['@nuxtjs/i18n', ['nuxt-backend', { authRoute: '/b', pages: { security: '/account/security' } }]],
    })).toEqual({ authRoute: '/b', pages: { login: '/sign-in', security: '/account/security' } })
    expect(pathsSourceOf({ backend: { authRoute: '/a' }, modules: ['nuxt-backend'] })).toEqual({ authRoute: '/a' })
    expect(pathsSourceOf({})).toEqual({})
  })
})

describe('the generated file', () => {
  it('is what the scaffold writes before the module has run: the defaults, in config.generated.ts', () => {
    expect(BACKEND_FILE_TEMPLATES['paths.generated.ts']).toBeUndefined()
    expect(BACKEND_FILE_TEMPLATES['config.generated.ts']).toBe(renderConfigFile({ paths: DEFAULT_BACKEND_PATHS, brand: {}, labels: {} }))
  })

  it('is read by every scaffold file that needs a path', () => {
    for (const file of ['auth.config.ts', 'backend.ts']) {
      expect(BACKEND_FILE_TEMPLATES[file], file).toContain('import { config } from \'./config.generated\'')
    }
    expect(BACKEND_FILE_TEMPLATES['auth.config.ts']).toContain('defineAuthConfig(config)')
    expect(BACKEND_FILE_TEMPLATES['backend.ts']).toContain('defineBackend(config)')
  })
})
