import { afterEach, describe, expect, it, vi } from 'vitest'

// The package's own config files for the error-reporting SDK, loaded as the
// SDK's module loads them, with the SDK mocked: what each passes to `init`.
// The module's choice of `monitoring.tunnel`, and the boots that make it, are
// in test/unit/monitoring-app.test.ts and test/module/dev-server-boot.test.ts.

const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  captured: [] as Array<{ error: unknown, hint: unknown }>,
  /** The callback `onNuxtReady` was given: the page is ready and idle when it runs. */
  ready: undefined as undefined | (() => void),
  hooks: new Map<string, (error: unknown, instance?: unknown, info?: string) => void>(),
  /** `serveTunnelIntegration`, or `undefined` as an SDK before 11.10 has it. */
  serveTunnel: undefined as undefined | ((options?: { allowedDsns?: string[], intercept?: boolean }) => unknown),
  /** `handleTunnelRequestIfMatched`, or `undefined` as an SDK before 11.10 has it. */
  answerTunnel: undefined as undefined | ((request: Request) => Promise<Response> | undefined),
  monitoring: { dsn: 'https://key@o7.ingest.monitor.test/42', environment: 'production', tunnel: true } as Record<string, unknown>,
}))

vi.mock('@sentry/nuxt', () => ({
  init: sdk.init,
  captureException: (error: unknown, hint: unknown) => void sdk.captured.push({ error, hint }),
  consoleLoggingIntegration: () => ({ name: 'ConsoleLogs' }),
  // Read when the config loads: the factory runs once for the file.
  get serveTunnelIntegration() {
    return sdk.serveTunnel
  },
  get handleTunnelRequestIfMatched() {
    return sdk.answerTunnel
  },
}))
vi.mock('#imports', () => ({
  useRuntimeConfig: () => ({ app: { baseURL: '/', buildAssetsDir: '/_nuxt/', cdnURL: '' }, public: { backend: { monitoring: sdk.monitoring } } }),
  defineNuxtPlugin: (plugin: unknown) => plugin,
  isNuxtError: (error: unknown) => typeof error === 'object' && error !== null && '__nuxt_error' in error,
  onNuxtReady: (run: () => void) => void (sdk.ready = run),
}))
vi.mock('nuxt/server', () => ({ defineEventHandler: (handler: unknown) => handler, useRuntimeConfig: () => ({ public: { backend: { monitoring: sdk.monitoring } } }) }))

/** The options the config file at `path` passed to `init`, loaded fresh. */
async function initOf(file: 'client' | 'server' | 'idle server'): Promise<Record<string, unknown>> {
  vi.resetModules()
  sdk.init.mockClear()
  await (file === 'client'
    ? import('../../src/runtime/monitoring/sdk/sentry.client.config')
    : file === 'server'
      ? import('../../src/runtime/monitoring/sdk/sentry.server.config')
      : import('../../src/runtime/monitoring/sdk/idle/sentry.server.config'))
  expect(sdk.init).toHaveBeenCalledOnce()
  return sdk.init.mock.calls[0]![0] as Record<string, unknown>
}

const names = (options: Record<string, unknown>) => (options.integrations as { name: string }[]).map(integration => integration.name)

afterEach(() => {
  sdk.serveTunnel = undefined
  sdk.answerTunnel = undefined
  sdk.captured = []
  sdk.ready = undefined
  sdk.hooks.clear()
  sdk.monitoring = { dsn: 'https://key@o7.ingest.monitor.test/42', environment: 'production', tunnel: true }
})

describe('the package\'s browser config', () => {
  it('reports through the managed tunnel when the module says its server answers it', async () => {
    expect(await initOf('client')).toMatchObject({ dsn: 'https://key@o7.ingest.monitor.test/42', tunnel: true })
  })

  it('reports straight to the ingest otherwise', async () => {
    sdk.monitoring = { ...sdk.monitoring, tunnel: false }
    expect(await initOf('client')).not.toHaveProperty('tunnel')
  })
})

describe('the package\'s server config', () => {
  it('sets up the tunnel for the DSN the build gave the browser, and no other, and leaves its requests to the app', async () => {
    sdk.serveTunnel = vi.fn((options?: { allowedDsns?: string[] }) => ({ name: 'ServeTunnel', options }))
    const options = await initOf('server')
    expect(sdk.serveTunnel).toHaveBeenCalledWith({ intercept: false, allowedDsns: ['https://key@o7.ingest.monitor.test/42'] })
    expect(names(options)).toContain('ServeTunnel')
  })

  it('starts the same from the config directory of a browser that starts the SDK at idle', async () => {
    const { integrations: idle, ...idleOptions } = await initOf('idle server')
    const { integrations, ...options } = await initOf('server')
    // Its scrubbing hooks are new functions each time the module loads: compared by what they carry.
    expect(JSON.stringify(idleOptions)).toBe(JSON.stringify(options))
    expect(names({ integrations: idle })).toEqual(names({ integrations }))
  })

  it('starts on an SDK before 11.10, which has no tunnel to serve', async () => {
    const options = await initOf('server')
    expect(names(options)).not.toContain('ServeTunnel')
  })
})

describe('when the package\'s browser config starts the SDK', () => {
  it('at idle only when the build drops the SDK\'s tracing', async () => {
    const { startsAtIdle } = await import('../../src/nuxt/monitoring')
    const nuxt = (sentry?: unknown) => ({ options: { sentry } }) as unknown as Parameters<typeof startsAtIdle>[0]
    expect(startsAtIdle(nuxt({ bundleSizeOptimizations: { excludeTracing: true } }))).toBe(true)
    expect(startsAtIdle(nuxt({ bundleSizeOptimizations: { excludeDebugStatements: true } }))).toBe(false)
    expect(startsAtIdle(nuxt())).toBe(false)
  })
})

describe('the package\'s browser start at idle', () => {
  it('starts the SDK once the page is ready, and reports what failed before and after', async () => {
    const page = new EventTarget()
    vi.stubGlobal('window', page)
    vi.resetModules()
    sdk.init.mockClear()
    const { default: plugin } = await import('../../src/runtime/monitoring/sdk/idle.client')
    const { withSdk } = await import('../../src/runtime/monitoring/sdk/handoff')
    const handed = new Promise(resolve => withSdk(resolve))
    const nuxtApp = { hook: (name: string, run: (error: unknown, instance?: unknown, info?: string) => void) => void sdk.hooks.set(name, run) }
    ;(plugin as unknown as { setup: (app: typeof nuxtApp) => void }).setup(nuxtApp)
    expect(sdk.init).not.toHaveBeenCalled()
    const early = new Error('before the SDK ran')
    const thrown = new Error('thrown by the page')
    sdk.hooks.get('vue:error')!(early, {}, 'render function')
    sdk.hooks.get('app:error')!({ __nuxt_error: true, status: 404 })
    page.dispatchEvent(Object.assign(new Event('error'), { error: thrown }))
    sdk.ready!()
    // The package's plugins get the SDK once it started.
    expect(await handed).toHaveProperty('init', sdk.init)
    expect(sdk.init).toHaveBeenCalledOnce()
    // A missing page is the app working as designed, as the SDK's own plugin reads it.
    expect(sdk.captured.map(({ error }) => error)).toEqual([early, thrown])
    expect(sdk.captured[0]!.hint).toMatchObject({ captureContext: { contexts: { nuxt: { info: 'render function' } } }, mechanism: { handled: false } })
    const later = new Error('after it ran')
    sdk.hooks.get('app:error')!(later)
    expect(sdk.captured.map(({ error }) => error)).toEqual([early, thrown, later])
    // The SDK's global handlers take the page's errors from here.
    page.dispatchEvent(Object.assign(new Event('error'), { error: new Error('the SDK\'s') }))
    expect(sdk.captured).toHaveLength(3)
    vi.unstubAllGlobals()
  })
})

describe('the tunnel\'s handler', () => {
  /** The app's layers once the plugin ran, beside one of the app's own. */
  async function layers(): Promise<{ route: string, handler: unknown }[]> {
    vi.resetModules()
    const { default: plugin } = await import('../../src/runtime/monitoring/sdk/tunnel.server')
    const stack = [{ route: '/', handler: 'the app' as unknown }]
    plugin({ h3App: { stack } })
    return stack
  }

  /** What the handler answers a request to the app with. */
  async function answer(method: string): Promise<unknown> {
    const [{ handler } = { handler: undefined }] = await layers()
    return await (handler as (event: { req: Request }) => unknown)({ req: new Request('https://app.test/report', { method }) })
  }

  // An app's own middleware may refuse a visitor who isn't signed in: their reports go first.
  it('runs before every other handler of the app', async () => {
    const stack = await layers()
    expect(stack).toHaveLength(2)
    expect(stack[1]!.handler).toBe('the app')
  })

  // The SDK's own answer, ahead of the app, leaves a Vercel function open until its time limit.
  it('answers a report as the app\'s own response', async () => {
    const forwarded = new Response('{}')
    sdk.answerTunnel = vi.fn(() => Promise.resolve(forwarded))
    expect(await answer('POST')).toBe(forwarded)
  })

  it('leaves every other request to the app', async () => {
    sdk.answerTunnel = vi.fn(() => undefined)
    expect(await answer('POST')).toBeUndefined()
    expect(await answer('GET')).toBeUndefined()
    expect(sdk.answerTunnel).toHaveBeenCalledOnce()
  })

  it('answers nothing on an SDK before 11.10', async () => {
    expect(await answer('POST')).toBeUndefined()
  })
})
