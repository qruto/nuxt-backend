import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { logger } from '../../src/nuxt/logger'
import { registerAgents } from '../../src/nuxt/agents'
import { registerProgramPaths } from '../../src/nuxt/program-paths'

// The paths programs call on the app's own address: which ones the module
// hands on to the backend, and what nuxt-security leaves alone there.

const kit = vi.hoisted(() => ({ handlers: [] as Array<{ route?: string, handler: unknown }>, rules: {} as Record<string, unknown> }))
vi.mock('@nuxt/kit', async original => ({
  ...await original<typeof import('@nuxt/kit')>(),
  addServerHandler: (handler: { route?: string, handler: unknown }) => void kit.handlers.push(handler),
  extendRouteRules: (route: string, rules: unknown) => void (kit.rules[route] = rules),
}))

const resolver = { resolve: (path: string) => `/src/${path}`, resolvePath: async (path: string) => path } as Parameters<typeof registerProgramPaths>[1]
const FORWARD = { nuxt: '/src/./runtime/server/forward' }
const OPEN_TO_PROGRAMS = { security: { rateLimiter: false, xssValidator: false, corsHandler: false } }
const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

beforeEach(() => {
  kit.handlers = []
  kit.rules = {}
  warn.mockClear()
})

describe('registerProgramPaths', () => {
  it('hands each path on to the backend, out of the browser rules of nuxt-security', () => {
    registerProgramPaths(['/api/v1/**', '/mcp'], resolver)
    expect(kit.handlers).toEqual([{ route: '/api/v1/**', handler: FORWARD }, { route: '/mcp', handler: FORWARD }])
    expect(kit.rules).toEqual({ '/api/v1/**': OPEN_TO_PROGRAMS, '/mcp': OPEN_TO_PROGRAMS })
  })
})

describe('registerAgents', () => {
  const nuxt = (options: { static?: boolean, baseURL?: string } = {}) => ({ options: { app: { baseURL: options.baseURL ?? '/' }, nitro: { static: options.static }, _generate: options.static } }) as unknown as Nuxt
  const paths = () => kit.handlers.map(({ route }) => route)

  it('mounts the endpoint, its sign-in and the documents an assistant looks for', () => {
    registerAgents({}, resolver, nuxt())
    expect(paths()).toEqual(['/mcp', '/oauth/register', '/oauth/token', '/oauth/revoke', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])
    expect(warn).not.toHaveBeenCalled()
  })

  it('lets an assistant\'s pop-up through the two pages on the way, at their own paths', () => {
    const popup = { security: { headers: { crossOriginOpenerPolicy: 'unsafe-none' } } }
    registerAgents({ pages: { login: '/sign-in' } }, resolver, nuxt())
    expect(kit.rules).toMatchObject({ '/connect': popup, '/sign-in': popup })
    kit.rules = {}
    registerAgents({ pages: { connect: false, login: false } }, resolver, nuxt())
    expect(Object.values(kit.rules)).not.toContainEqual(popup)
  })

  it('mounts nothing in a static build, which has no server, and says so', () => {
    registerAgents({}, resolver, nuxt({ static: true }))
    expect(paths()).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('nuxt generate'))
  })

  it('warns in an app served below a path: assistants look at the root of the domain', () => {
    registerAgents({}, resolver, nuxt({ baseURL: '/app/' }))
    expect(paths()).toContain('/mcp')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('/app/'))
  })
})
