import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NUXT_DEVTOOLS_GROUP_ID } from '@nuxt/devtools-kit'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevtoolsServerInfo } from '../../src/devtools/rpc-types'
import { DEVTOOLS_UI_ROUTE, RPC_NAMESPACE } from '../../src/devtools/rpc-types'
import { logger } from '../../src/nuxt/logger'

/** The portable dev-server handler the panel is served by, as kit receives it. */
type PanelHandler = { route: string, handler: { nuxt: (event: { req: Request }) => Promise<Response> } }
const addDevServerHandler = vi.hoisted(() => vi.fn<(input: PanelHandler) => void>())
vi.mock('@nuxt/kit', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  addDevServerHandler,
  runWithNuxtContext: (_nuxt: unknown, fn: () => unknown) => fn(),
}))

const { setupDevtools } = await import('../../src/devtools/index')

const base = mkdtempSync(join(tmpdir(), 'nuxt-backend-devtools-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))
beforeEach(() => addDevServerHandler.mockClear())

/** A Nuxt with just what the wiring touches: its hooks, called by name below the way @nuxt/devtools calls them. */
function fakeEnv(resolverBase: string) {
  const hooks = new Map<string, (...args: unknown[]) => unknown>()
  const nuxt = { hook: vi.fn((name: string, fn: (...args: unknown[]) => unknown) => hooks.set(name, fn)) }
  const resolver = { resolve: (path: string) => join(resolverBase, path) }
  return { hooks, nuxt, resolver }
}

/** The context DevTools 4 hands `devtools:ready`: its docks, and an RPC per namespace. */
function fakeDevtools() {
  const functions: Record<string, (...args: never[]) => unknown> = {}
  const broadcast = vi.fn()
  const docks = { register: vi.fn() }
  const scope = vi.fn(() => ({
    rpc: { broadcast, register: ({ name, handler }: { name: string, handler: () => unknown }) => { functions[name] = handler } },
  }))
  return { context: { docks, scope }, functions, broadcast }
}

// Placeholder info object — nothing connects to it; the tests only assert it
// flows through `getInfo()` by identity.
const info: DevtoolsServerInfo = {
  functionsDir: 'backend',
  setUserRole: 'backend:setUserRole',
  options: {
    authRoute: '/api/auth',
  },
  deployment: { kind: 'none' },
  pages: [],
  findings: [],
  capabilities: [],
  doctorRanAt: null,
  env: { visible: { required: {}, optional: {} }, deployment: null },
  versions: {},
}

function contextFor(rootDir: string) {
  return { rootDir, functionsDir: 'backend', getInfo: () => info }
}

describe('setupDevtools', () => {
  it('serves the prebuilt panel from a dev-server handler, uncached, and nothing outside it', async () => {
    const withClient = join(base, 'with-client')
    mkdirSync(join(withClient, 'devtools-client', '_nuxt'), { recursive: true })
    writeFileSync(join(withClient, 'devtools-client', 'index.html'), '<!doctype html><div id="panel"></div>')
    writeFileSync(join(withClient, 'devtools-client', '_nuxt', 'entry.js'), 'export {}')
    writeFileSync(join(withClient, 'secret.txt'), 'not for the panel')
    const { hooks, nuxt, resolver } = fakeEnv(withClient)

    setupDevtools(resolver as never, nuxt as never, contextFor(base))

    expect(hooks.has('vite:serverCreated')).toBe(false)
    expect(addDevServerHandler).toHaveBeenCalledTimes(1)
    const { route, handler } = addDevServerHandler.mock.calls[0]![0]
    expect(route).toBe(`${DEVTOOLS_UI_ROUTE}/**`)
    // The request as every server builder hands it over: the full URL.
    const get = (path: string, method = 'GET') =>
      handler.nuxt({ req: new Request(`http://localhost:3000${DEVTOOLS_UI_ROUTE}${path}`, { method }) })

    const page = await get('/')
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('cache-control')).toBe('no-store')
    expect(await page.text()).toContain('id="panel"')

    const script = await get('/_nuxt/entry.js')
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')

    expect((await get('/missing.js')).status).toBe(404)
    expect((await get('/', 'POST')).status).toBe(405)
    // A path that climbs out of the panel folder is refused, not read. The URL
    // parser folds a plain `..`, so it arrives with an encoded slash.
    const escape = await get('/..%2fsecret.txt')
    expect(escape.status).toBe(404)
    expect(await escape.text()).not.toContain('not for the panel')
  })

  it('proxies the panel to the local dev server when the built client is absent', () => {
    const { hooks, nuxt, resolver } = fakeEnv(join(base, 'stub-build'))

    setupDevtools(resolver as never, nuxt as never, contextFor(base))

    expect(addDevServerHandler).not.toHaveBeenCalled()
    expect(hooks.has('vite:extendConfig')).toBe(true)
    const viteConfig: { server?: { proxy?: Record<string, { rewrite?: (path: string) => string }> } } = {}
    hooks.get('vite:extendConfig')!(viteConfig)
    expect(viteConfig.server?.proxy?.[DEVTOOLS_UI_ROUTE]).toMatchObject({ changeOrigin: true })
    expect(viteConfig.server!.proxy![DEVTOOLS_UI_ROUTE]!.rewrite!(`${DEVTOOLS_UI_ROUTE}/foo`)).toBe('/foo')
  })

  it('registers its dock in Nuxt\'s group, under Server', () => {
    const { hooks, nuxt, resolver } = fakeEnv(join(base, 'stub-build'))
    const { context } = fakeDevtools()

    setupDevtools(resolver as never, nuxt as never, contextFor(base))
    hooks.get('devtools:ready')!(context)

    expect(context.docks.register).toHaveBeenCalledExactlyOnceWith({
      id: 'nuxt-backend',
      title: 'Backend',
      icon: `${DEVTOOLS_UI_ROUTE}/icon.svg`,
      type: 'iframe',
      url: DEVTOOLS_UI_ROUTE,
      groupId: NUXT_DEVTOOLS_GROUP_ID,
      category: 'server',
    })
  })

  it('says which DevTools the tab needs on an older one, and nothing on DevTools 4', () => {
    const { hooks, nuxt, resolver } = fakeEnv(join(base, 'stub-build'))
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    setupDevtools(resolver as never, nuxt as never, contextFor(base))
    hooks.get('devtools:initialized')!({ version: '4.4.0' })
    expect(warn).not.toHaveBeenCalled()
    hooks.get('devtools:initialized')!({ version: '3.4.5' })
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/needs Nuxt DevTools 4, and this app has 3\.4\.5/))
    warn.mockRestore()
  })

  it('answers the panel\'s calls once DevTools is ready', () => {
    const projectRoot = join(base, 'rpc-project')
    mkdirSync(join(projectRoot, 'backend'), { recursive: true })
    writeFileSync(join(projectRoot, 'backend', 'billing.ts'), '')
    const { hooks, nuxt, resolver } = fakeEnv(join(base, 'stub-build'))
    const { context, functions } = fakeDevtools()

    setupDevtools(resolver as never, nuxt as never, contextFor(projectRoot))
    hooks.get('devtools:ready')!(context)

    expect(context.scope).toHaveBeenCalledExactlyOnceWith(RPC_NAMESPACE)
    const rpc = functions as unknown as {
      getInfo: () => DevtoolsServerInfo
      resolveBackendSource: (file: string) => { filepath?: string }
    }
    expect(rpc.getInfo()).toBe(info)
    expect(rpc.resolveBackendSource('billing.ts')).toEqual({ filepath: join(projectRoot, 'backend', 'billing.ts') })
    expect(rpc.resolveBackendSource('missing.ts')).toEqual({})
  })

  it.each(['.env.local', 'backend/_generated/api.d.ts'])('tells an open panel when %s changes, once per burst', async (file) => {
    const projectRoot = mkdtempSync(join(base, 'live-'))
    mkdirSync(join(projectRoot, 'backend', '_generated'), { recursive: true })
    const { hooks, nuxt, resolver } = fakeEnv(join(base, 'stub-build'))
    const { context, broadcast } = fakeDevtools()

    setupDevtools(resolver as never, nuxt as never, contextFor(projectRoot))
    hooks.get('devtools:ready')!(context)
    const settle = () => new Promise(resolve => setTimeout(resolve, 500))
    // The system starts watching a moment after `watch` returns, so write until the first change arrives.
    await vi.waitFor(() => {
      writeFileSync(join(projectRoot, file), 'first')
      expect(broadcast).toHaveBeenCalled()
    }, { timeout: 8000, interval: 600 })
    await settle()
    broadcast.mockClear()

    writeFileSync(join(projectRoot, 'README.md'), 'Not the panel\'s business')
    await settle()
    expect(broadcast).not.toHaveBeenCalled()

    writeFileSync(join(projectRoot, file), 'second')
    writeFileSync(join(projectRoot, file), 'third')
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalledWith({ method: 'onInfo', args: [info], event: true, optional: true }), 5000)
    await settle()
    expect(broadcast).toHaveBeenCalledOnce()
  }, 20_000)
})
