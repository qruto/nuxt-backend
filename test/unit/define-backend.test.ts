import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { httpRouter, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_FILE, apiText, functionRows, MANIFEST_FILE, manifestText, readFunctionRows, STATIC_MODULES, validatorHash } from '../../scripts/packaged-api.mjs'

// `defineBackend`, the instance it registers and the packaged functions that
// read it. The instance is module state, so each group loads its own copy of
// the modules: a group that never calls `defineBackend` sees none.
// test/convex-component/define-backend.test.ts runs an app on it.

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(`${root}/${file}`, 'utf8')

/** A fresh copy of the modules, sharing one registry. */
async function fresh() {
  vi.resetModules()
  const [server, registry, forwarding, api, http, names] = await Promise.all([
    import('nuxt-backend/server'),
    import('../../src/convex/core/registry'),
    import('../../src/convex/core/forward'),
    import('nuxt-backend/api'),
    import('nuxt-backend/http'),
    import('#hub/constants'),
  ])
  return { ...server, ...registry, ...forwarding, api, http, names }
}

/** A packaged function as Convex reads it: the members its public type leaves out. */
function registered(fn: unknown) {
  return fn as { exportArgs: () => string, exportReturns: () => string, _handler: unknown }
}

/** What a thrown refusal carries, or the thrown value. */
function thrownBy(run: () => unknown): unknown {
  try {
    run()
  }
  catch (error) {
    return (error as { data?: unknown }).data ?? error
  }
  return undefined
}

afterEach(() => {
  vi.doUnmock('nuxt-backend/auth')
  vi.doUnmock('../../src/convex/auth/admin/webhooks')
})

describe('before defineBackend', () => {
  let loaded: Awaited<ReturnType<typeof fresh>>
  beforeAll(async () => {
    loaded = await fresh()
  })

  it('every entry loads: nothing reads the instance while a module is evaluated', () => {
    expect(Object.keys(loaded.api).length).toBeGreaterThan(100)
    expect(loaded.http.default.isRouter).toBe(true)
    expect(typeof loaded.http.registerBackendRoutes).toBe('function')
  })

  it('a packaged function says its kind and visibility without an instance', () => {
    const flags = (fn: object) => Object.keys(fn).filter(key => key.startsWith('is')).sort()
    expect(flags(loaded.api.getAuthUser)).toEqual(['isPublic', 'isQuery'])
    expect(flags(loaded.api.checkInvite)).toEqual(['isMutation', 'isPublic'])
    expect(flags(loaded.api.resyncEntitlements)).toEqual(['isAction', 'isInternal'])
  })

  it('says how an entry file gets the instance, naming what asked', () => {
    const asked = (run: () => unknown) => String(thrownBy(run))
    expect(asked(() => registered(loaded.api.getAuthUser).exportArgs())).toMatch(/backend:getAuthUser ran before defineBackend.*import '\.\/backend'/)
    expect(asked(() => loaded.http.default.getRoutes())).toMatch(/nuxt-backend\/http ran before defineBackend/)
    expect(asked(() => loaded.http.default.lookup('/backend/health', 'GET'))).toMatch(/nuxt-backend\/http ran before defineBackend/)
    expect(asked(() => loaded.useBackend('a test'))).toMatch(/^Error: \[nuxt-backend\] a test ran before defineBackend/)
  })

  it('a packaged function is not a function to call', () => {
    expect(() => (loaded.api.getAuthUser as unknown as () => void)()).toThrow(/backend:getAuthUser is a Convex query: call it through the client or `ctx\.runQuery`/)
    expect(() => (loaded.api.resyncEntitlements as unknown as () => void)()).toThrow(/`ctx\.runAction`/)
  })

  it('the package\'s own function names follow the scaffolded layout', () => {
    expect(loaded.names.START_FREE_PLAN_FUNCTION).toBe('billing:startFreePlan')
    expect(loaded.names.ERASE_ACCOUNT_FUNCTION).toBe('account:eraseAccountData')
  })
})

describe('defineBackend()', () => {
  let loaded: Awaited<ReturnType<typeof fresh>>
  let backend: ReturnType<Awaited<ReturnType<typeof fresh>>['defineBackend']>
  beforeAll(async () => {
    loaded = await fresh()
    backend = loaded.defineBackend()
  })

  it('builds every domain from no options', () => {
    expect(Object.keys(backend).sort()).toEqual(['access', 'account', 'admin', 'ai', 'auth', 'billing', 'email', 'events', 'flags', 'functions', 'limits', 'notifications', 'referrals', 'storage', 'webhooks', 'workflows'])
    expect(Object.keys(backend.functions)).toEqual(['user', 'member', 'admin'])
    expect(typeof backend.email.defineSequence).toBe('function')
    expect(typeof backend.access.waitlist.api.joinWaitlist).toBe('function')
  })

  it('registers what the packaged functions forward to, under one name each', () => {
    const { forwarded, configured } = loaded.useBackend('a test')
    expect([...configured]).toEqual([])
    expect([...forwarded.keys()].sort()).toEqual(Object.keys(loaded.api).sort())
    expect(forwarded.get('getPricing')).toMatchObject({ domain: 'billing' })
    expect(forwarded.get('setUserRole')).toMatchObject({ domain: 'auth' })
  })

  it('a packaged function reads its validators and its handler from the instance', () => {
    const target = loaded.useBackend('a test').forwarded.get('checkInvite')!.fn
    const checkInvite = registered(loaded.api.checkInvite)
    expect(checkInvite.exportArgs()).toBe(target.exportArgs())
    expect(checkInvite.exportReturns()).toBe(target.exportReturns())
    expect(checkInvite._handler).toBe(target._handler)
    expect(JSON.parse(checkInvite.exportArgs())).toMatchObject({ type: 'object', value: { code: { fieldType: { type: 'string' } } } })
  })

  it('a name the instance does not hold is an error that says what to run', () => {
    const stray = loaded.forward<{ exportArgs: () => string }>('billing', 'noSuchFunction', 'query', 'public')
    expect(() => stray.exportArgs()).toThrow(/backend:noSuchFunction is not a function of the installed nuxt-backend/)
  })

  it('an optional domain left out keeps its functions and refuses its helpers', () => {
    // Deployed either way, so the validators are there for the push.
    expect(registered(loaded.api.getPricing).exportArgs()).toBe(registered(backend.billing.api.getPricing).exportArgs())
    expect(thrownBy(() => backend.billing.activePlans({} as never))).toMatchObject({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
    expect(thrownBy(() => backend.ai.meteredAction({} as never))).toMatchObject({ code: 'unavailable', service: 'ai', reason: 'unconfigured' })
    expect(thrownBy(() => backend.referrals.codeFor({} as never, 'u1'))).toMatchObject({ code: 'unavailable', service: 'referrals', reason: 'unconfigured' })
    // What is no function stays readable.
    expect(backend.referrals.terms).toBeDefined()
  })

  it('a public function of a domain left out answers with the refusal; an internal one with the function', () => {
    const handlerOf = (fn: unknown) => (fn as { _handler: (...args: unknown[]) => unknown })._handler
    expect(thrownBy(() => handlerOf(loaded.api.getPricing)({}, {}))).toMatchObject({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
    expect(thrownBy(() => handlerOf(loaded.api.getReferralCode)({}, {}))).toMatchObject({ service: 'referrals' })
    expect(thrownBy(() => handlerOf(loaded.api.getCosts)({}, {}))).toMatchObject({ service: 'ai' })
    expect(handlerOf(loaded.api.runGiftSweep)).toBe(loaded.useBackend('a test').forwarded.get('runGiftSweep')!.fn._handler)
    // A domain every app has is never refused.
    expect(handlerOf(loaded.api.getAccessPhase)).toBe(loaded.useBackend('a test').forwarded.get('getAccessPhase')!.fn._handler)
  })

  it('names the package\'s own functions under backend', () => {
    expect(loaded.names).toMatchObject({
      START_FREE_PLAN_FUNCTION: 'backend:startFreePlan',
      RESYNC_ENTITLEMENTS_FUNCTION: 'backend:resyncEntitlements',
      RUN_GIFT_SWEEP_FUNCTION: 'backend:runGiftSweep',
      RUN_REFERRAL_SWEEP_FUNCTION: 'backend:runReferralSweep',
      ERASE_ACCOUNT_FUNCTION: 'backend:eraseAccountData',
    })
    // A second instance in one module graph names nothing twice.
    loaded.defineBackend()
    expect(loaded.names.START_FREE_PLAN_FUNCTION).toBe('backend:startFreePlan')
  })

  it('the packaged router mounts the instance\'s routes at its first read, once', () => {
    const routes = loaded.http.default.getRoutes().map(([path, method]) => `${method} ${path}`)
    expect(routes).toEqual(expect.arrayContaining(['GET /backend/health', 'POST /billing/events', 'POST /email/events', 'POST /ai/stream', 'OPTIONS /ai/stream', 'GET /storage/*']))
    expect(loaded.http.default.getRoutes()).toHaveLength(routes.length)
    expect(loaded.http.default.lookup('/backend/health', 'GET')).not.toBeNull()
    expect(loaded.http.default.lookup('/nowhere', 'GET')).toBeNull()
  })
})

describe('the options', () => {
  let loaded: Awaited<ReturnType<typeof fresh>>
  beforeEach(async () => {
    loaded = await fresh()
  })

  it('a configured optional domain is itself, and its functions answer', () => {
    const backend = loaded.defineBackend({ billing: {} as never, ai: {} as never, referrals: {} as never })
    expect([...loaded.useBackend('a test').configured].sort()).toEqual(['ai', 'billing', 'referrals'])
    const handlerOf = (fn: unknown) => (fn as { _handler: unknown })._handler
    expect(handlerOf(loaded.api.getPricing)).toBe(handlerOf(backend.billing.api.getPricing))
    expect(typeof backend.billing.activePlans).toBe('function')
  })

  it('checks a limit when backend.ts is evaluated, naming it', () => {
    expect(() => loaded.defineBackend({ limits: { noteWrite: { kind: 'leaky bucket', rate: 10, period: 60_000 } as never } })).toThrow('[nuxt-backend] defineBackend: `limits.noteWrite` needs a `kind`: \'token bucket\' or \'fixed window\'.')
    expect(() => loaded.defineBackend({ limits: { noteWrite: { kind: 'token bucket', rate: 0, period: 60_000 } } })).toThrow('`limits.noteWrite` needs a `rate` and a `period` above zero')
    expect(() => loaded.defineBackend({ limits: { noteWrite: undefined as never } })).toThrow('`limits.noteWrite`')
    expect(() => loaded.defineBackend({ limits: { noteWrite: { kind: 'fixed window', rate: 10, period: 60_000 } } })).not.toThrow()
  })

  it('checks a flag when backend.ts is evaluated, naming it', () => {
    expect(() => loaded.defineBackend({ flags: { 'beta notes': { default: false, description: 'Shared notes.' } } })).toThrow(/defineFlags: `beta notes`/)
    expect(() => loaded.defineBackend({ flags: { betaNotes: { default: 'off' as never, description: 'Shared notes.' } } })).toThrow(/defineFlags: `betaNotes`/)
    expect(() => loaded.defineBackend({ flags: { betaNotes: { default: false, description: 'Shared notes.' } } })).not.toThrow()
  })

  it('splits `access.waitlist` between the rule and the questions', () => {
    const backend = loaded.defineBackend({ access: { phases: ['early-access', 'public'], waitlist: { boost: false, questions: { role: ['Writer', 'Reader'] } } } })
    expect(backend.access.internals.waitlistRule).toMatchObject({ notify: false, boost: { cap: 0 } })
    // A rule the access domain refuses is refused here, by its own message.
    expect(() => loaded.defineBackend({ access: { waitlist: { boost: { perFriend: 1 } } } })).toThrow(/waitlist\.boost\.perFriend/)
  })
})

describe('the hooks', () => {
  /** `defineBackend` with `setupAuth` watched: what it was handed. */
  async function authOptionsFor(hooks: Record<string, unknown> | undefined) {
    vi.resetModules()
    const seen: Array<Record<string, unknown>> = []
    vi.doMock('nuxt-backend/auth', async (original) => {
      const real = await original<typeof import('nuxt-backend/auth')>()
      return { ...real, setupAuth: (components: never, builder: never, options: never) => (seen.push(options), real.setupAuth(components, builder, options)) }
    })
    const { defineBackend } = await import('nuxt-backend/server')
    defineBackend(hooks ? { hooks } : {})
    return seen[0] as { onUserCreated?: (ctx: unknown, user: unknown) => Promise<unknown>, onUserDeleted?: (ctx: unknown, user: unknown) => Promise<unknown>, access?: unknown, account?: unknown }
  }

  it('user:created and user:deleted reach auth with the event\'s ctx and user, and what they return is dropped', async () => {
    const created = vi.fn((_ctx: unknown, _user: unknown) => 'a workflow id')
    const deleted = vi.fn(async (_ctx: unknown, _user: unknown) => ({ erased: 3 }))
    const options = await authOptionsFor({ 'user:created': created, 'user:deleted': deleted })
    const ctx = { runMutation: vi.fn() }
    await expect(options.onUserCreated!(ctx, { id: 'u1', email: 'ada@example.com', name: 'Ada' })).resolves.toBeUndefined()
    await expect(options.onUserDeleted!(ctx, { id: 'u1', email: 'ada@example.com' })).resolves.toBeUndefined()
    expect(created).toHaveBeenCalledExactlyOnceWith(ctx, { id: 'u1', email: 'ada@example.com', name: 'Ada' })
    expect(deleted).toHaveBeenCalledExactlyOnceWith(ctx, { id: 'u1', email: 'ada@example.com' })
  })

  it('a hook that throws fails the event it runs in', async () => {
    const options = await authOptionsFor({ 'user:created': () => Promise.reject(new Error('no welcome')) })
    await expect(options.onUserCreated!({}, {})).rejects.toThrow('no welcome')
  })

  it('no hook leaves auth its own default, and auth is handed access and account', async () => {
    const options = await authOptionsFor(undefined)
    expect(options).not.toHaveProperty('onUserCreated')
    expect(options).not.toHaveProperty('onUserDeleted')
    expect(options.access).toBeDefined()
    expect(options.account).toBeDefined()
  })
})

describe('one name per function', () => {
  it('two domains that export one name fail when backend.ts is evaluated', async () => {
    vi.resetModules()
    vi.doMock('../../src/convex/auth/admin/webhooks', async (original) => {
      const real = await original<typeof import('../../src/convex/auth/admin/webhooks')>()
      return { ...real, setupWebhooks: () => ({ api: { getAuthUser: queryGeneric({ args: {}, handler: async () => null }) } }) }
    })
    const { defineBackend } = await import('nuxt-backend/server')
    expect(() => defineBackend()).toThrow('[nuxt-backend] two packaged functions are named getAuthUser: auth\'s and webhooks\'s. A name is unique across the package.')
  })
})

describe('the managed files\' helpers', () => {
  it('forwardEnv reads the component\'s five variables off app.env, by name', async () => {
    const { forwardEnv } = await import('nuxt-backend/app')
    const asked: string[] = []
    // `app.env` lists no keys: a name is all it answers to.
    const env = new Proxy({}, {
      get: (_target, name: string) => (asked.push(name), { ref: name }),
      ownKeys: () => [],
    }) as Parameters<typeof forwardEnv>[0]
    expect(forwardEnv(env)).toEqual({
      BACKEND_ENVIRONMENT: { ref: 'BACKEND_ENVIRONMENT' },
      EMAIL_API_KEY: { ref: 'EMAIL_API_KEY' },
      EMAIL_FROM: { ref: 'EMAIL_FROM' },
      EMAIL_WEBHOOK_SECRET: { ref: 'EMAIL_WEBHOOK_SECRET' },
      MONITORING_DSN: { ref: 'MONITORING_DSN' },
    })
    expect(asked).toHaveLength(5)
  })

  it('forwardEnv names exactly what the component declares', async () => {
    const source = read('src/convex/components/backend/convex.config.ts')
    const declared = source.slice(source.indexOf('env: {'), source.indexOf('component.use(')).match(/^\s+[A-Z][A-Z_]+(?=:)/gm)!.map(name => name.trim())
    expect(declared).toHaveLength(5)
    const { forwardEnv } = await import('nuxt-backend/app')
    const all = new Proxy({}, { get: (_target, name: string) => name }) as Parameters<typeof forwardEnv>[0]
    expect(Object.keys(forwardEnv(all)).sort()).toEqual([...declared].sort())
  })

  it('env and stage are the names the managed convex.config imports', async () => {
    const app = await import('nuxt-backend/app')
    expect(app.env).toBe(app.backendEnv)
    expect(app.stage).toBe(app.backendEnvironment)
  })

  it('defineAuthConfig takes the generated config whole and reads its paths', async () => {
    const { defineAuthConfig, defineBackendAuthConfig } = await import('nuxt-backend/auth.config')
    const config = { paths: { authRoute: '/api/session' }, brand: { name: 'Notes' }, labels: {} }
    expect(defineAuthConfig(config)).toEqual(defineBackendAuthConfig({ paths: config.paths }))
    expect(defineAuthConfig()).toEqual(defineBackendAuthConfig())
  })

  it('registerBackendRoutes still mounts on an app\'s own router, with no instance', async () => {
    vi.resetModules()
    const { registerBackendRoutes } = await import('nuxt-backend/http')
    const http = httpRouter()
    expect(() => registerBackendRoutes(http, {} as never)).toThrow(/registerBackendRoutes is missing/)
  })
})

describe('the generated module and its manifest', () => {
  let rows: Awaited<ReturnType<typeof readFunctionRows>>
  beforeAll(async () => {
    vi.resetModules()
    rows = await readFunctionRows()
  })

  it('are what `pnpm generate` writes from the code as it stands', () => {
    expect(apiText(rows), `${API_FILE} is stale: run \`pnpm generate\``).toBe(read(API_FILE))
    expect(manifestText(rows), `${MANIFEST_FILE} is stale: run \`pnpm generate\``).toBe(read(MANIFEST_FILE))
  })

  it('list every function once, by name, with a hash of its validators', () => {
    const names = rows.map(row => row.name)
    expect(names).toEqual([...new Set(names)].sort())
    for (const row of rows) {
      expect(row.args, row.name).toMatch(/^[0-9a-f]{16}$/)
      expect(row.returns, row.name).toSatisfy((hash: string | null) => hash === null || /^[0-9a-f]{16}$/.test(hash))
    }
    expect(rows.find(row => row.name === 'getAuthUser')).toMatchObject({ domain: 'auth', kind: 'query', visibility: 'public' })
    expect(rows.find(row => row.name === 'resyncEntitlements')).toMatchObject({ domain: 'billing', kind: 'action', visibility: 'internal' })
  })

  it('hash a validator the same however its keys are ordered', () => {
    expect(validatorHash('{"type":"object","value":{"a":{"fieldType":{"type":"string"},"optional":false}}}'))
      .toBe(validatorHash('{"value":{"a":{"optional":false,"fieldType":{"type":"string"}}},"type":"object"}'))
    expect(validatorHash('{"type":"string"}')).not.toBe(validatorHash('{"type":"number"}'))
  })

  it('every domain builds its functions in a factory today', () => {
    expect(STATIC_MODULES).toEqual([])
    expect(rows.every(row => row.module === undefined)).toBe(true)
  })

  it('a domain leaves the forwarders by exporting its functions from a module', () => {
    const getFlags = queryGeneric({ args: {}, returns: v.null(), handler: async () => null })
    const setFlag = mutationGeneric({ args: { key: v.string() }, handler: async () => null })
    const kept = new Map([['getAuthUser', { domain: 'auth', fn: queryGeneric({ args: {}, handler: async () => null }) }]])
    const moved = functionRows(kept, [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags, setFlag, FLAG_LIMIT: 20, helper: () => null } }])
    expect(moved.map(row => [row.name, row.domain, row.module])).toEqual([['getAuthUser', 'auth', undefined], ['getFlags', 'flags', './flags/functions.js'], ['setFlag', 'flags', './flags/functions.js']])
    const text = apiText(moved)
    expect(text).toContain('export { getFlags, setFlag } from \'./flags/functions.js\'')
    expect(text).toContain('export const getAuthUser: PackagedApi[\'getAuthUser\'] = /* @__PURE__ */ forward(\'auth\', \'getAuthUser\', \'query\', \'public\')')
    expect(text).not.toContain('forward(\'flags\'')
    // The manifest lists them like any other: where a function is defined is not its contract.
    expect(JSON.parse(manifestText(moved)).functions.map((row: object) => Object.keys(row))).toEqual(Array.from({ length: 3 }, () => ['name', 'domain', 'kind', 'visibility', 'args', 'returns']))
    // With every domain moved, nothing is left to forward.
    expect(apiText(functionRows(new Map(), [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags } }]))).not.toContain('forward')
  })

  it('a name a moved module shares with another domain is an error', () => {
    const fn = queryGeneric({ args: {}, handler: async () => null })
    expect(() => functionRows(new Map([['getFlags', { domain: 'auth', fn }]]), [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags: fn } }]))
      .toThrow('two packaged functions are named getFlags: auth\'s and flags\'s')
  })
})
