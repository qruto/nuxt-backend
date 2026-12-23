import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AUTH_ROUTE } from '#hub/constants'
import { authRoute } from '../../src/runtime/core/utils/auth-route'

// The one reader of where the auth proxy answers. The page guard, the bot
// check in the browser and on the server, and the path a sign-in cookie is
// deleted on each read it, so an app that moves the route moves all four.

const app = vi.hoisted(() => ({ nuxt: null as { $config: unknown } | null }))
vi.mock('#imports', async importOriginal => ({ ...await importOriginal<Record<string, unknown>>(), tryUseNuxtApp: () => app.nuxt }))

afterEach(() => {
  app.nuxt = null
  vi.unstubAllGlobals()
})

describe('authRoute', () => {
  it('is /api/auth, the route the auth client is created with, when the app names none', () => {
    expect(DEFAULT_AUTH_ROUTE).toBe('/api/auth')
    for (const config of [{}, { public: {} }, { public: { backend: undefined } }, { public: { backend: {} } }, { public: { backend: { pages: {} } } }, { public: { backend: { pages: { auth: undefined } } } }]) {
      expect(authRoute(config), JSON.stringify(config)).toBe('/api/auth')
    }
  })

  it('is the route the app configured', () => {
    expect(authRoute({ public: { backend: { pages: { auth: '/auth' } } } })).toBe('/auth')
    expect(authRoute({ public: { backend: { pages: { auth: '/api/v2/auth', login: '/login' } } } })).toBe('/api/v2/auth')
  })
})

describe('deleteBrowserCookie', () => {
  /** A `document` that records every cookie it is handed. */
  function stubDocument(): string[] {
    const written: string[] = []
    vi.stubGlobal('document', {
      set cookie(value: string) {
        written.push(value)
      },
    })
    return written
  }
  const paths = (written: string[]) => written.map(cookie => cookie.match(/Path=([^;]+)/)?.[1])

  it('deletes a cookie on the site and on the default auth route', async () => {
    const { deleteBrowserCookie } = await import('../../src/runtime/auth/utils/storage-choice')
    const written = stubDocument()
    deleteBrowserCookie('backend_last_sign_in')
    expect(paths(written)).toEqual(['/', '/api/auth'])
    for (const cookie of written) expect(cookie).toContain('Max-Age=0')
  })

  it('deletes it on the auth route the app configured, where the browser holds it', async () => {
    const { deleteBrowserCookie } = await import('../../src/runtime/auth/utils/storage-choice')
    app.nuxt = { $config: { public: { backend: { pages: { auth: '/auth' } } } } }
    const written = stubDocument()
    deleteBrowserCookie('backend_last_sign_in')
    expect(paths(written)).toEqual(['/', '/auth'])
  })
})
