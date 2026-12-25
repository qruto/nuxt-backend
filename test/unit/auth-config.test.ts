import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineAuthConfig } from 'nuxt-backend/auth.config'

const originalConvexSiteUrl = process.env.CONVEX_SITE_URL

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (originalConvexSiteUrl === undefined) {
    delete process.env.CONVEX_SITE_URL
    return
  }

  process.env.CONVEX_SITE_URL = originalConvexSiteUrl
})

describe('defineAuthConfig', () => {
  it('uses the default auth route', () => {
    process.env.CONVEX_SITE_URL = 'https://example.convex.site'

    const authConfig = defineAuthConfig()

    expect(authConfig.providers).toHaveLength(1)
    expect(authConfig.providers[0]).toMatchObject({
      type: 'customJwt',
      issuer: 'https://example.convex.site',
      applicationID: 'convex',
      algorithm: 'RS256',
      jwks: 'https://example.convex.site/api/auth/convex/jwks',
    })
  })

  it('serves the JWKS under the auth route of the generated paths', () => {
    process.env.CONVEX_SITE_URL = 'https://example.convex.site'

    const authConfig = defineAuthConfig({
      paths: { auth: '/internal/auth' },
    })

    expect(authConfig.providers[0]).toMatchObject({
      jwks: 'https://example.convex.site/internal/auth/convex/jwks',
    })
  })

  it('gives the key set another URL at every step of an AUTH_SECRET rotation, which Convex then reads afresh', () => {
    process.env.CONVEX_SITE_URL = 'https://example.convex.site'
    const urlOf = (secret: string) => {
      vi.stubEnv('AUTH_SECRET', secret)
      return (defineAuthConfig().providers[0] as { jwks: string }).jwks
    }

    const plain = urlOf('the-secret-every-app-starts-with')
    const rotating = urlOf('1798174000:the-new-secret,0:the-secret-every-app-starts-with')
    const retired = urlOf('1798174000:the-new-secret')
    expect(plain).toBe('https://example.convex.site/api/auth/convex/jwks')
    expect(rotating).toBe(`${plain}?v=1798174000.0`)
    expect(retired).toBe(`${plain}?v=1798174000`)
    // The versions alone: no secret, and nothing made from one.
    expect(`${plain}${rotating}${retired}`).not.toMatch(/secret/)
  })

  it('loads on a new deployment, where reading the unset AUTH_SECRET throws', () => {
    process.env.CONVEX_SITE_URL = 'https://example.convex.site'
    const env = new Proxy(process.env, {
      get(target, name: string) {
        if (name === 'AUTH_SECRET') throw new Error('Environment variable AUTH_SECRET is used in auth config file but its value was not set')
        return target[name]
      },
    })
    vi.stubGlobal('process', { env })
    expect((defineAuthConfig().providers[0] as { jwks: string }).jwks).toBe('https://example.convex.site/api/auth/convex/jwks')
  })

  it('leaves a static key set as it is', () => {
    vi.stubEnv('AUTH_SECRET', '1798174000:the-new-secret')
    const jwks = JSON.stringify([{ id: 'key-1', publicKey: '{"kty":"RSA"}', privateKey: '""', createdAt: 0 }])
    expect((defineAuthConfig({ jwks }).providers[0] as { jwks: string }).jwks).toMatch(/^data:text\/plain;charset=utf-8;base64,[\w+/=]+$/)
  })

  it('refuses a path that is not one', () => {
    expect(() => defineAuthConfig({ paths: { auth: 'auth' } })).toThrow(/paths\.auth is "auth"/)
  })
})
