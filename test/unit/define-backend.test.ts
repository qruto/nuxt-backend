import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { actionGeneric, componentsGeneric, httpActionGeneric, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_FILE, apiText, functionRow, functionRows, GATES, MANIFEST_FILE, manifestText, neededKeys, readFunctionRows, STATIC_MODULES, validatorHash } from '../../scripts/packaged-api.mjs'

// `defineBackend`, the instance it registers and the packaged functions that
// read it. The instance is module state, so each group loads its own copy of
// the modules: a group that never calls `defineBackend` sees none.
// test/convex-component/define-backend.test.ts runs an app on it.

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(`${root}/${file}`, 'utf8')
/** The committed manifest: every packaged function, with the key it needs when it is not in every app. */
const manifest = JSON.parse(read('src/convex/api.manifest.json')) as { functions: Array<{ name: string, domain: string, needs?: string }> }
const namesNeeding = (needs: string | undefined) => manifest.functions.filter(row => row.needs === needs).map(row => row.name).sort()

/** A fresh copy of the modules, sharing one registry. */
async function fresh() {
  vi.resetModules()
  const [server, registry, forwarding, api, http, names, functionNames, entities] = await Promise.all([
    import('nuxt-backend/server'),
    import('../../src/convex/core/registry'),
    import('../../src/convex/core/forward'),
    import('nuxt-backend/api'),
    import('nuxt-backend/http'),
    import('#hub/constants'),
    import('../../src/convex/core/function-names'),
    import('../../src/convex/auth/entities'),
  ])
  return { ...server, ...registry, ...forwarding, ...functionNames, ...entities, api, http, names }
}

/** A packaged function as Convex reads and calls it: the members its public type leaves out. */
function registered(fn: unknown) {
  return fn as {
    exportArgs: () => string
    exportReturns: () => string
    _handler: (...args: unknown[]) => unknown
    invokeQuery: (argsStr: string) => Promise<string>
    invokeMutation: (argsStr: string) => Promise<string>
    invokeAction: (requestId: string, argsStr: string) => Promise<string>
  }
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

/** The message of what `run` throws. */
function messageOf(run: () => unknown): string {
  try {
    run()
  }
  catch (error) {
    return (error as Error).message
  }
  return ''
}

/**
 * What a call rejects with, as the deployment hands it to a client: Convex
 * serializes a `ConvexError`'s data to a JSON string on the error it rethrows.
 */
async function rejection(call: Promise<unknown>): Promise<{ data: unknown, message: string, serialized: boolean }> {
  const error = await call.then(() => undefined, (thrown: unknown) => thrown) as { data?: unknown, message: string, ConvexErrorSymbol?: symbol } | undefined
  if (!error) throw new Error('the call was answered')
  return { data: typeof error.data === 'string' ? JSON.parse(error.data) : error.data, message: error.message, serialized: typeof error.data === 'string' && error.ConvexErrorSymbol === Symbol.for('ConvexError') }
}

const NO_BACKEND = { code: 'unavailable', service: 'backend', reason: 'unconfigured' }
const unconfigured = (service: string) => ({ code: 'unavailable', service, reason: 'unconfigured' })

afterEach(() => {
  vi.doUnmock('#hub/auth')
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
    // The router alone: an app's routes are the `routes` key of defineBackend, never a router of its own.
    expect(Object.keys(loaded.http)).toEqual(['default'])
  })

  it('a packaged function says its kind and visibility without an instance', () => {
    const flags = (fn: object) => Object.keys(fn).filter(key => key.startsWith('is')).sort()
    expect(flags(loaded.api.getAuthUser)).toEqual(['isPublic', 'isQuery'])
    expect(flags(loaded.api.checkInvite)).toEqual(['isMutation', 'isPublic'])
    expect(flags(loaded.api.resyncEntitlements)).toEqual(['isAction', 'isInternal'])
  })

  it('says how an entry file gets the instance, naming what asked', () => {
    expect(messageOf(() => registered(loaded.api.getAuthUser).exportArgs())).toMatch(/backend:getAuthUser ran before defineBackend.*import '\.\/backend'/)
    expect(messageOf(() => loaded.http.default.getRoutes())).toMatch(/nuxt-backend\/http ran before defineBackend/)
    expect(messageOf(() => loaded.http.default.lookup('/backend/health', 'GET'))).toMatch(/nuxt-backend\/http ran before defineBackend/)
    expect(messageOf(() => loaded.useBackend('a test'))).toMatch(/^\[nuxt-backend\] a test ran before defineBackend/)
  })

  it('refuses with the catalog\'s code, so a client reads why', async () => {
    expect(thrownBy(() => loaded.useBackend('a test'))).toEqual(NO_BACKEND)
    expect(thrownBy(() => registered(loaded.api.getAuthUser)._handler({}, {}))).toEqual(NO_BACKEND)
    // Called the way a deployment calls it, the data survives: it is thrown inside a registered function.
    for (const call of [
      registered(loaded.api.getAuthUser).invokeQuery('[{}]'),
      registered(loaded.api.checkInvite).invokeMutation('[{"code":"ABCD"}]'),
      registered(loaded.api.resyncEntitlements).invokeAction('request', '[{}]'),
    ]) {
      expect(await rejection(call)).toMatchObject({ data: NO_BACKEND, serialized: true, message: expect.stringContaining('ran before defineBackend') })
    }
  })

  it('a packaged function is not a function to call', () => {
    expect(() => (loaded.api.getAuthUser as unknown as () => void)()).toThrow(/backend:getAuthUser \(auth\) is a Convex query: call it through the client or `ctx\.runQuery`/)
    expect(() => (loaded.api.resyncEntitlements as unknown as () => void)()).toThrow(/`ctx\.runAction`/)
  })

  it('the package\'s own function names follow the scaffolded layout', () => {
    expect(loaded.names.START_FREE_PLAN_FUNCTION).toBe('billing:startFreePlan')
    expect(loaded.names.ERASE_ACCOUNT_FUNCTION).toBe('account:runErasure')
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
    expect(Object.keys(backend).sort()).toEqual(['access', 'account', 'admin', 'ai', 'auth', 'billing', 'defineApi', 'email', 'events', 'flags', 'functions', 'limits', 'notifications', 'presence', 'referrals', 'retention', 'search', 'storage', 'webhooks', 'workflows', 'workspaces'])
    expect(Object.keys(backend.functions)).toEqual(['user', 'member', 'admin', 'key'])
    expect(typeof backend.email.defineSequence).toBe('function')
    expect(typeof backend.access.waitlist.api.joinWaitlist).toBe('function')
  })

  it('registers what it built, under one name each: nothing of a domain or an option left out', () => {
    const { forwarded } = loaded.useBackend('a test')
    expect([...forwarded.keys()].sort()).toEqual(namesNeeding(undefined))
    expect(forwarded.get('setUserRole')).toMatchObject({ domain: 'auth' })
    expect(forwarded.has('getPricing')).toBe(false)
    expect(forwarded.has('reportContent')).toBe(false)
  })

  it('a packaged function reads its validators and its handler from the instance', () => {
    const target = loaded.useBackend('a test').forwarded.get('checkInvite')!.fn
    const checkInvite = registered(loaded.api.checkInvite)
    expect(checkInvite.exportArgs()).toBe(target.exportArgs())
    expect(checkInvite.exportReturns()).toBe(target.exportReturns())
    expect(checkInvite._handler).toBe(target._handler)
    expect(JSON.parse(checkInvite.exportArgs())).toMatchObject({ type: 'object', value: { code: { fieldType: { type: 'string' } } } })
  })

  it('a listed function nothing builds and no key turns on fails the push', () => {
    const stray = registered(loaded.forward('billing', 'noSuchFunction', 'query', 'public'))
    expect(() => stray.exportArgs()).toThrow(/backend:noSuchFunction is not a function of the installed nuxt-backend/)
    expect(() => stray.exportReturns()).toThrow(/backend:noSuchFunction is not a function/)
    expect(() => stray._handler({}, {})).toThrow(/backend:noSuchFunction is not a function/)
  })

  it('an optional domain left out is not built: every member of it refuses, naming the key', () => {
    expect(thrownBy(() => backend.billing.activePlans({} as never))).toEqual(unconfigured('billing'))
    expect(thrownBy(() => backend.ai.meteredAction({} as never))).toEqual(unconfigured('ai'))
    expect(thrownBy(() => backend.referrals.codeFor({} as never, 'u1'))).toEqual(unconfigured('referrals'))
    expect(thrownBy(() => backend.webhooks.listEndpoints({} as never, { workspaceId: 'w1' }))).toEqual(unconfigured('webhooks'))
    expect(messageOf(() => backend.billing.activePlans({} as never))).toBe('[nuxt-backend] backend.billing.activePlans needs the `billing` key in defineBackend (backend/backend.ts). If it is there, this deployment still runs an earlier push.')
    // Nothing was built, so there is no value to read either.
    expect(thrownBy(() => (backend.referrals.terms as unknown as () => void)())).toEqual(unconfigured('referrals'))
    // A promise check and a serializer find nothing to call.
    expect((backend.billing as unknown as { then?: unknown }).then).toBeUndefined()
    expect(JSON.stringify({ billing: backend.billing })).toBe('{"billing":{}}')
  })

  it('a function of a domain left out is deployed and refuses, public or internal', () => {
    const { getPricing, ensureReferralCode, getAdminCosts, runGiftSweep, resyncEntitlements, startFreePlan, getAccessPhase } = loaded.api
    expect(thrownBy(() => registered(getPricing)._handler({}, {}))).toEqual(unconfigured('billing'))
    expect(thrownBy(() => registered(ensureReferralCode)._handler({}, {}))).toEqual(unconfigured('referrals'))
    expect(thrownBy(() => registered(getAdminCosts)._handler({}, {}))).toEqual(unconfigured('ai'))
    // Nothing stands behind an internal one either: `npx convex run backend:resyncEntitlements` says why.
    for (const internal of [runGiftSweep, resyncEntitlements, startFreePlan]) expect(thrownBy(() => registered(internal)._handler({}, {}))).toEqual(unconfigured('billing'))
    expect(messageOf(() => registered(getPricing)._handler({}, {}))).toBe('[nuxt-backend] getPricing needs the `billing` key in defineBackend (backend/backend.ts). If it is there, this deployment still runs an earlier push.')
    // All it does is refuse, so it takes any arguments: the push needs no validator of a domain that was never built.
    expect(registered(getPricing).exportArgs()).toBe('{"type":"any"}')
    expect(registered(getPricing).exportReturns()).toBe('null')
    // A domain every app has is never refused.
    expect(registered(getAccessPhase)._handler).toBe(loaded.useBackend('a test').forwarded.get('getAccessPhase')!.fn._handler)
  })

  it('a function of an option left out refuses the same way, naming the option', () => {
    for (const name of namesNeeding('admin.reports')) {
      const fn = registered((loaded.api as Record<string, unknown>)[name])
      expect(thrownBy(() => fn._handler({}, {})), name).toEqual(unconfigured('admin'))
      expect(messageOf(() => fn._handler({}, {})), name).toBe(`[nuxt-backend] ${name} needs the \`admin.reports\` key in defineBackend (backend/backend.ts). If it is there, this deployment still runs an earlier push.`)
    }
    expect(namesNeeding('admin.reports')).toEqual(['appealDecision', 'closeReports', 'decideAppeal', 'decideReport', 'flagCrime', 'getAdminReports', 'getAppeal', 'receiveNotice', 'reportContent', 'sendNotice'])
    expect(namesNeeding('access.memberTickets')).toEqual(['getMemberTicket', 'issueMemberTicket'])
    for (const name of namesNeeding('access.memberTickets')) expect(thrownBy(() => registered((loaded.api as Record<string, unknown>)[name])._handler({}, {})), name).toEqual(unconfigured('access'))
  })

  it('with no billing, an entity made outside the auth routes queues nothing by name', () => {
    // Without a listener, auth schedules `backend:startFreePlan`, which would refuse on every sign-up.
    expect(loaded.entityListenersOf(backend.auth.createAuth)()).toHaveLength(1)
  })

  it('a second call throws: the packaged functions read one instance', () => {
    expect(() => loaded.defineBackend()).toThrow('[nuxt-backend] defineBackend ran twice. An app has one backend: the call in backend/backend.ts.')
    expect(() => loaded.defineBackend({ flags: { betaNotes: { default: false, description: 'Shared notes.' } } })).toThrow(/ran twice/)
    // The first stands.
    expect(loaded.useBackend('a test').forwarded.size).toBe(namesNeeding(undefined).length)
  })

  it('names the package\'s own functions under backend', () => {
    expect(loaded.names).toMatchObject({
      START_FREE_PLAN_FUNCTION: 'backend:startFreePlan',
      RESYNC_ENTITLEMENTS_FUNCTION: 'backend:resyncEntitlements',
      RUN_GIFT_SWEEP_FUNCTION: 'backend:runGiftSweep',
      RUN_REFERRAL_SWEEP_FUNCTION: 'backend:runReferralSweep',
      ERASE_ACCOUNT_FUNCTION: 'backend:runErasure',
      RUN_HOOKS_FUNCTION: 'backend:runHooks',
    })
    // Naming them again changes nothing.
    loaded.nameFunctionsUnderBackend()
    expect(loaded.names.START_FREE_PLAN_FUNCTION).toBe('backend:startFreePlan')
    expect(loaded.whereExported(loaded.names.ERASE_ACCOUNT_FUNCTION)).toBe('backend/backend.ts must keep `export * from \'nuxt-backend/api\'`, which exports runErasure (`backend:runErasure`)')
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
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** One more instance in this module graph: only a test builds several. */
  const again = (options?: Parameters<typeof loaded.defineBackend>[0]) => {
    loaded.resetBackend()
    return loaded.defineBackend(options)
  }

  it('a configured optional domain is itself, and its functions answer', () => {
    const backend = loaded.defineBackend({ billing: {} as never, ai: {} as never, referrals: {} as never })
    const { forwarded } = loaded.useBackend('a test')
    expect([...forwarded.keys()].sort()).toEqual([...namesNeeding(undefined), ...namesNeeding('billing'), ...namesNeeding('ai'), ...namesNeeding('referrals')].sort())
    expect(registered(loaded.api.getPricing)._handler).toBe(registered(backend.billing.api.getPricing)._handler)
    expect(registered(loaded.api.getPricing).exportArgs()).toBe(registered(backend.billing.api.getPricing).exportArgs())
    expect(typeof backend.billing.activePlans).toBe('function')
    expect(backend.referrals.terms).toBeTypeOf('object')
  })

  it('`webhooks` names the events an app sends, checked where they are set', () => {
    const backend = loaded.defineBackend({ webhooks: { events: { 'strip.finished': 'A comic strip is ready' } } })
    expect(backend.webhooks.events).toEqual([{ type: 'strip.finished', label: 'A comic strip is ready' }])
    expect([...loaded.useBackend('a test').forwarded.keys()].sort()).toEqual([...namesNeeding(undefined), ...namesNeeding('webhooks')].sort())
    expect(() => again({ webhooks: { events: {} } })).toThrow('[nuxt-backend] defineBackend: `webhooks.events` names no event.')
  })

  it('ai and referrals need billing beside them, and say so when backend.ts is evaluated', () => {
    expect(() => loaded.defineBackend({ ai: {} as never })).toThrow('[nuxt-backend] defineBackend: `ai` needs the `billing` key beside it: AI is metered in credits.')
    expect(() => again({ referrals: {} })).toThrow('[nuxt-backend] defineBackend: `referrals` needs the `billing` key beside it: a referral is rewarded through billing.')
  })

  it('builds no optional domain that has no key, so a variable the app never uses cannot fail its push', () => {
    vi.stubEnv('BILLING_PROVIDER', 'no-such-provider')
    expect(() => loaded.defineBackend()).not.toThrow()
    // With the key, billing is built and reads it.
    expect(() => again({ billing: {} })).toThrow(/BILLING_PROVIDER is "no-such-provider"/)
  })

  it('`admin.reports` turns the report functions on, with this call\'s email and paths', () => {
    loaded.defineBackend({ admin: { reports: { describe: async () => null, hide: async () => {} } } })
    const { forwarded } = loaded.useBackend('a test')
    for (const name of namesNeeding('admin.reports')) {
      expect(forwarded.get(name), name).toMatchObject({ domain: 'admin' })
      expect(registered((loaded.api as Record<string, unknown>)[name])._handler, name).toBe(forwarded.get(name)!.fn._handler)
    }
    // What the option itself needs is still checked, by its own message.
    expect(() => again({ admin: { reports: {} as never } })).toThrow(/`describe` and `hide` are functions/)
  })

  it('`access.memberTickets` turns the ticket functions on, and is checked where it is set', () => {
    const backend = loaded.defineBackend({ access: { memberTickets: { uses: 5 } } })
    const { forwarded } = loaded.useBackend('a test')
    for (const name of namesNeeding('access.memberTickets')) expect(registered((loaded.api as Record<string, unknown>)[name])._handler, name).toBe(forwarded.get(name)!.fn._handler)
    expect(backend.access).not.toHaveProperty('memberTickets')
    expect(() => again({ access: { memberTickets: { uses: 0 } } })).toThrow('[nuxt-backend] defineBackend({ access }): `memberTickets.uses` is a whole number from 1')
  })

  it('deploys the contact form only with `email.contact`: without it the public write refuses, naming the key', () => {
    expect(namesNeeding('email.contact')).toEqual(['submitContactMessage'])
    loaded.defineBackend()
    const fn = registered((loaded.api as Record<string, unknown>).submitContactMessage)
    expect(loaded.useBackend('a test').forwarded.has('submitContactMessage')).toBe(false)
    expect(thrownBy(() => fn._handler({}, {}))).toEqual(unconfigured('email'))
    expect(messageOf(() => fn._handler({}, {}))).toBe('[nuxt-backend] submitContactMessage needs the `email.contact` key in defineBackend (backend/backend.ts). If it is there, this deployment still runs an earlier push.')

    again({ email: { contact: {} } })
    expect(loaded.useBackend('a test').forwarded.get('submitContactMessage')).toMatchObject({ domain: 'email' })
    expect(fn._handler).toBe(loaded.useBackend('a test').forwarded.get('submitContactMessage')!.fn._handler)
  })

  it('checks a limit when backend.ts is evaluated, naming it', () => {
    expect(() => loaded.defineBackend({ limits: { noteWrite: { kind: 'leaky bucket', rate: 10, period: 60_000 } as never } })).toThrow('[nuxt-backend] defineBackend: `limits.noteWrite` needs a `kind`: \'token bucket\' or \'fixed window\'.')
    expect(() => loaded.defineBackend({ limits: { noteWrite: { kind: 'token bucket', rate: 0, period: 60_000 } } })).toThrow('[nuxt-backend] defineBackend: `limits.noteWrite` needs a `rate` and a `period` above zero')
    expect(() => loaded.defineBackend({ limits: { noteWrite: undefined as never } })).toThrow('[nuxt-backend] defineBackend: `limits.noteWrite`')
    expect(() => loaded.defineBackend({ limits: { noteWrite: { kind: 'fixed window', rate: 10, period: 60_000 } } })).not.toThrow()
  })

  it('checks a flag when backend.ts is evaluated, naming it as defineBackend takes it', () => {
    expect(() => loaded.defineBackend({ flags: { 'beta notes': { default: false, description: 'Shared notes.' } } })).toThrow(/^\[nuxt-backend\] defineBackend: `flags\.beta notes` /)
    expect(() => loaded.defineBackend({ flags: { betaNotes: { default: 'off' as never, description: 'Shared notes.' } } })).toThrow(/^\[nuxt-backend\] defineBackend: `flags\.betaNotes` /)
    expect(() => loaded.defineBackend({ flags: { betaNotes: { default: false, description: 'Shared notes.' } } })).not.toThrow()
  })

  it('splits `access.waitlist` between the rule and the questions', () => {
    const backend = loaded.defineBackend({ access: { phases: ['early-access', 'public'], waitlist: { boost: false, questions: { role: ['Writer', 'Reader'] } } } })
    expect(backend.access.internals.waitlistRule).toMatchObject({ notify: false, boost: { cap: 0 } })
    // A rule the access domain refuses is refused here, by its own message.
    expect(() => again({ access: { waitlist: { boost: { perFriend: 1 } } } })).toThrow(/waitlist\.boost\.perFriend/)
  })
})

describe('called the way a deployment calls them', () => {
  // convex-test runs a function through `_handler`; a deployment calls
  // `invokeQuery`, `invokeMutation` and `invokeAction` with JSON. These go
  // through the second path, with an instance that holds one function of each kind.
  let loaded: Awaited<ReturnType<typeof fresh>>
  beforeAll(async () => {
    loaded = await fresh()
    const functions = {
      getAccessPhase: queryGeneric({ args: {}, handler: async () => ({ phase: 'public' }) }),
      checkInvite: mutationGeneric({ args: { code: v.string() }, handler: async (_ctx, { code }) => ({ status: code.toLowerCase() }) }),
      exportAccountData: actionGeneric({ args: {}, handler: async () => ['a', 'b'] }),
    }
    const forwarded = new Map(Object.entries(functions).map(([name, fn]) => [name, { domain: 'test', fn: fn as never }]))
    loaded.setBackend({ forwarded, registerRoutes: () => {} }, new Set(Object.keys(loaded.api)))
  })

  it('a query answers through the instance\'s function, and one left out refuses with its data', async () => {
    expect(JSON.parse(await registered(loaded.api.getAccessPhase).invokeQuery('[{}]'))).toEqual({ phase: 'public' })
    expect(await rejection(registered(loaded.api.getPricing).invokeQuery('[{}]'))).toEqual({
      data: { ...unconfigured('billing'), message: undefined },
      message: '[nuxt-backend] getPricing needs the `billing` key in defineBackend (backend/backend.ts). If it is there, this deployment still runs an earlier push.',
      serialized: true,
    })
  })

  it('a mutation answers through the instance\'s function, and one left out refuses with its data', async () => {
    expect(JSON.parse(await registered(loaded.api.checkInvite).invokeMutation('[{"code":"ABCD"}]'))).toEqual({ status: 'abcd' })
    expect(await rejection(registered(loaded.api.ensureReferralCode).invokeMutation('[{}]'))).toMatchObject({ data: unconfigured('referrals'), serialized: true })
    expect(await rejection(registered(loaded.api.reportContent).invokeMutation('[{}]'))).toMatchObject({ data: unconfigured('admin'), serialized: true, message: expect.stringContaining('`admin.reports`') })
  })

  it('an action answers through the instance\'s function, and one left out refuses with its data', async () => {
    expect(JSON.parse(await registered(loaded.api.exportAccountData).invokeAction('request', '[{}]'))).toEqual(['a', 'b'])
    expect(await rejection(registered(loaded.api.cancelSubscription).invokeAction('request', '[{}]'))).toMatchObject({ data: unconfigured('billing'), serialized: true })
    // An internal one too: nothing stands behind it.
    expect(await rejection(registered(loaded.api.resyncEntitlements).invokeAction('request', '[{}]'))).toMatchObject({ data: unconfigured('billing'), serialized: true })
  })
})

describe('the hooks', () => {
  /** `defineBackend` with `setupAuth` watched: what it was handed. */
  async function authOptionsFor(hooks: Record<string, unknown> | undefined, options: Record<string, unknown> = {}) {
    vi.resetModules()
    const seen: Array<Record<string, unknown>> = []
    vi.doMock('#hub/auth', async (original) => {
      const real = await original<typeof import('#hub/auth')>()
      return { ...real, setupAuth: (components: never, builder: never, options: never) => (seen.push(options), real.setupAuth(components, builder, options)) }
    })
    const { defineBackend } = await import('nuxt-backend/server')
    defineBackend({ ...options, ...(hooks ? { hooks } : {}) })
    type Hook = (ctx: unknown, event: unknown) => Promise<unknown>
    return seen[0] as { onUserCreated?: Hook, onWorkspaceDeleted?: Hook, onMemberRemoved?: Hook, access?: unknown, account?: unknown }
  }

  it('user:created reaches auth with the event\'s ctx and user, and what it returns is dropped', async () => {
    const created = vi.fn((_ctx: unknown, _user: unknown) => 'a workflow id')
    const options = await authOptionsFor({ 'user:created': created })
    const ctx = { runMutation: vi.fn() }
    await expect(options.onUserCreated!(ctx, { id: 'u1', email: 'ada@example.com', name: 'Ada' })).resolves.toBeUndefined()
    expect(created).toHaveBeenCalledExactlyOnceWith(ctx, { id: 'u1', email: 'ada@example.com', name: 'Ada' })
  })

  it('a member who is removed, and everyone of a deleted workspace, leave its own presence room before the app hears', async () => {
    const heard: string[] = []
    const ctx = {
      runQuery: vi.fn(),
      runMutation: vi.fn(async (_ref: unknown, args: Record<string, unknown>) => void heard.push(JSON.stringify(args))),
    }
    const note = (name: string) => () => heard.push(name)
    const options = await authOptionsFor({ 'member:removed': note('removed'), 'workspace:deleted': note('deleted') }, { presence: {} })
    const workspace = { id: 'w1', name: 'Acme', slug: 'acme' }
    await options.onMemberRemoved!(ctx, { workspace, userId: 'u1', role: 'member' })
    // However many rooms they are in: which ones is never read.
    expect(ctx.runQuery).not.toHaveBeenCalled()
    await options.onWorkspaceDeleted!(ctx, { workspace, userId: 'u1' })
    expect(heard).toEqual(['{"roomId":"workspace:w1","userId":"u1"}', 'removed', '{"roomId":"workspace:w1"}', 'deleted'])
    // Without a hook of the app's they leave all the same, and a presence component that is not there fails nothing.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const alone = await authOptionsFor(undefined, { presence: {} })
    ctx.runMutation.mockRejectedValue(new Error('not mounted'))
    await expect(alone.onMemberRemoved!(ctx, { workspace, userId: 'u1', role: 'member' })).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('presence.leave_failed'), expect.anything())
    expect(await authOptionsFor(undefined)).not.toHaveProperty('onMemberRemoved')
  })

  it('a hook that throws fails the event it runs in', async () => {
    const options = await authOptionsFor({ 'user:created': () => Promise.reject(new Error('no welcome')) })
    await expect(options.onUserCreated!({}, {})).rejects.toThrow('no welcome')
  })

  it('a hook that could never run fails the push: its domain is off, or no balance counts as low', async () => {
    const { defineBackend, resetBackend } = await fresh()
    for (const [hook, key] of [['billing:event', 'billing'], ['job:ended', 'ai'], ['credits:low', 'ai'], ['credits:exhausted', 'ai']] as const) {
      expect(() => defineBackend({ hooks: { [hook]: () => {} } }), hook).toThrow(`the \`'${hook}'\` hook needs the \`${key}\` key`)
    }
    expect(() => defineBackend({ billing: {} as never, ai: {} as never, hooks: { 'credits:low': () => {} } })).toThrow('needs `ai.credits.lowBalanceThreshold`')
    resetBackend()
    expect(() => defineBackend({ billing: {} as never, ai: { credits: { lowBalanceThreshold: 10 } } as never, hooks: { 'credits:low': () => {}, 'job:ended': () => {}, 'billing:event': () => {} } })).not.toThrow()
  })

  it('a `creditsLow` email that could never be sent fails the push, as its hook does', async () => {
    const { defineBackend, resetBackend } = await fresh()
    for (const ai of [undefined, {}, { credits: {} }]) {
      expect(() => defineBackend({ billing: {} as never, ...(ai ? { ai: ai as never } : {}), email: { lifecycle: { creditsLow: true } } })).toThrow('the `creditsLow` lifecycle email needs `ai.credits.lowBalanceThreshold`')
    }
    // Not named, it is off, and the other flows need no threshold.
    expect(() => defineBackend({ email: { lifecycle: { creditsLow: undefined, welcome: true } } })).not.toThrow()
    resetBackend()
    expect(() => defineBackend({ billing: {} as never, ai: { credits: { lowBalanceThreshold: 10 } } as never, email: { lifecycle: { creditsLow: true } } })).not.toThrow()
  })

  it('a `checkoutAbandoned` email fails the push while no abandoned checkout is recorded', async () => {
    const { defineBackend, resetBackend } = await fresh()
    const email = { topics: { offers: { name: 'Offers', description: 'Discounts.', subscribedByDefault: false } }, lifecycle: { checkoutAbandoned: { topic: 'offers' } } } as never
    for (const billing of [undefined, {}, { lifecycle: {} }, { lifecycle: { abandonedCheckout: false } }]) {
      expect(() => defineBackend({ ...(billing ? { billing: billing as never } : {}), email })).toThrow('the `checkoutAbandoned` lifecycle email needs `billing.lifecycle.abandonedCheckout: true`')
    }
    resetBackend()
    expect(() => defineBackend({ billing: { lifecycle: { abandonedCheckout: true } } as never, email })).not.toThrow()
  })

  it('no hook leaves auth its own default, and auth is handed access and account', async () => {
    const options = await authOptionsFor(undefined)
    expect(options).not.toHaveProperty('onUserCreated')
    expect(options.access).toBeDefined()
    expect(options.account).toBeDefined()
  })
})

describe('the app\'s one trail', () => {
  it('every domain records on the trail that carries the `event:recorded` hook: none builds its own', async () => {
    vi.resetModules()
    const built = vi.fn()
    vi.doMock('#hub/audit', async (original) => {
      const real = await original<typeof import('#hub/audit')>()
      return { ...real, setupAudit: (components: never, options: never) => (built(options), real.setupAudit(components, options)) }
    })
    const [{ defineBackend }, { defineJobQueue }] = await Promise.all([import('nuxt-backend/server'), import('../../src/convex/ai/jobs/api')])
    const backend = defineBackend({
      hooks: { 'event:recorded': () => {} },
      admin: { reports: { describe: async () => null, hide: async () => {} } },
      billing: {} as never,
      ai: {} as never,
      referrals: {} as never,
    })
    defineJobQueue(componentsGeneric() as never, { ai: backend.ai })
    vi.doUnmock('#hub/audit')
    expect(built).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ onEvent: expect.any(Function) }))
  })

  it('a friend a member\'s ticket admits counts for the member once the app has a referral program', async () => {
    vi.resetModules()
    const seen: Array<{ referrals?: () => unknown }> = []
    vi.doMock('#hub/access', async (original) => {
      const real = await original<typeof import('#hub/access')>()
      return { ...real, setupAccess: (components: never, options: never) => (seen.push(options), real.setupAccess(components, options)) }
    })
    const { defineBackend } = await import('nuxt-backend/server')
    const backend = defineBackend({ billing: {} as never, referrals: {} as never })
    vi.doUnmock('#hub/access')
    expect(seen[0]!.referrals!()).toBe(backend.referrals)
  })
})

describe('what a domain hands over', () => {
  /** `defineBackend` with the webhooks domain handing over `api`. */
  async function withWebhooksApi(api: Record<string, unknown>) {
    vi.resetModules()
    vi.doMock('../../src/convex/auth/admin/webhooks', async (original) => {
      const real = await original<typeof import('../../src/convex/auth/admin/webhooks')>()
      return { ...real, setupWebhookLog: () => ({ api }) }
    })
    return (await import('nuxt-backend/server')).defineBackend
  }
  const fn = () => queryGeneric({ args: {}, handler: async () => null })

  it('two domains that export one name fail when backend.ts is evaluated', async () => {
    const defineBackend = await withWebhooksApi({ getAuthUser: fn() })
    expect(() => defineBackend()).toThrow('[nuxt-backend] two packaged functions are named getAuthUser: auth\'s and webhooks\'s. A name is unique across the package.')
  })

  it('a member that is no function is an error, not a function skipped', async () => {
    const defineBackend = await withWebhooksApi({ listAdminWebhooks: fn(), replayWebhook: fn(), retention: 30 })
    expect(() => defineBackend()).toThrow('[nuxt-backend] webhooks\'s `retention` is no Convex function: a domain\'s `api` holds only what is deployed.')
  })

  it('a function nuxt-backend/api does not export is an error: nothing would deploy it', async () => {
    const defineBackend = await withWebhooksApi({ listAdminWebhooks: fn(), replayWebhook: fn(), purgeWebhookDeliveries: fn() })
    expect(() => defineBackend()).toThrow('[nuxt-backend] defineBackend built purgeWebhookDeliveries (webhooks), which nuxt-backend/api does not export, so nothing would deploy it. Run `pnpm generate` in the package.')
  })
})

describe('the managed files\' helpers', () => {
  it('forwardEnv reads the component\'s nine variables off app.env, by name', async () => {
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
      STORAGE_ENDPOINT: { ref: 'STORAGE_ENDPOINT' },
      STORAGE_BUCKET: { ref: 'STORAGE_BUCKET' },
      STORAGE_ACCESS_KEY_ID: { ref: 'STORAGE_ACCESS_KEY_ID' },
      STORAGE_SECRET_ACCESS_KEY: { ref: 'STORAGE_SECRET_ACCESS_KEY' },
    })
    expect(asked).toHaveLength(9)
  })

  it('forwardEnv names exactly what the component declares', async () => {
    const source = read('src/convex/components/backend/convex.config.ts')
    const declared = source.slice(source.indexOf('env: {'), source.indexOf('component.use(')).match(/^\s+[A-Z][A-Z_]+(?=:)/gm)!.map(name => name.trim())
    expect(declared).toHaveLength(9)
    const { forwardEnv } = await import('nuxt-backend/app')
    const all = new Proxy({}, { get: (_target, name: string) => name }) as Parameters<typeof forwardEnv>[0]
    expect(Object.keys(forwardEnv(all)).sort()).toEqual([...declared].sort())
  })

  it('defineAuthConfig takes the generated config whole and reads its paths', async () => {
    const { defineAuthConfig } = await import('nuxt-backend/auth.config')
    const config = { paths: { auth: '/api/session' }, brand: { name: 'Notes' }, labels: {} }
    expect(defineAuthConfig(config).providers).toMatchObject([{ jwks: expect.stringMatching(/\/api\/session\/convex\/jwks$/) }])
    expect(defineAuthConfig().providers).toMatchObject([{ jwks: expect.stringMatching(/\/api\/auth\/convex\/jwks$/) }])
  })

  it('mounts the webhooks and the AI stream where the `routes` key says, and nothing at their defaults', async () => {
    vi.resetModules()
    const [{ defineBackend }, http] = await Promise.all([import('nuxt-backend/server'), import('nuxt-backend/http')])
    defineBackend({ routes: { billing: '/hooks/billing', email: '/hooks/email', ai: '/hooks/ai' } })
    const routes = http.default.getRoutes().map(([path, method]) => `${method} ${path}`)
    expect(routes).toEqual(expect.arrayContaining(['POST /hooks/billing', 'POST /hooks/email', 'POST /hooks/ai', 'OPTIONS /hooks/ai']))
    expect(routes.filter(route => /\/(?:billing|email)\/events$|\/ai\/stream$/.test(route))).toEqual([])
  })
})

describe('a route of the app\'s own', () => {
  it('goes on the packaged router beside the package\'s', async () => {
    vi.resetModules()
    const [{ defineBackend }, { default: http }] = await Promise.all([import('nuxt-backend/server'), import('nuxt-backend/http')])
    const handler = httpActionGeneric(async () => new Response('mine'))
    http.route({ path: '/strips/feed', method: 'GET', handler })
    defineBackend({})
    expect(http.lookup('/strips/feed', 'GET')?.[0]).toBe(handler)
    expect(http.lookup('/backend/health', 'GET')?.[0]).toBeTypeOf('function')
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
    // `v.any()` hashes like any validator; a function off the package's builder lists no policy.
    expect(rows.find(row => row.name === 'getAuthUser')).toEqual({ name: 'getAuthUser', domain: 'auth', kind: 'query', visibility: 'public', args: expect.any(String), returns: expect.any(String), policy: { access: 'user' }, spends: null, takes: '{"type":"object","value":{}}', answers: expect.any(String) })
    expect(rows.find(row => row.name === 'revokeSession')).toMatchObject({ policy: { access: 'user', sensitive: true }, spends: null })
    expect(rows.find(row => row.name === 'updateProfile')?.spends).toBe('write')
    expect(rows.find(row => row.name === 'resyncEntitlements')).toMatchObject({ domain: 'billing', kind: 'action', visibility: 'internal', needs: 'billing' })
  })

  it('give every function that is not in every app the key it needs, and the forwarder carries it', () => {
    expect(GATES.map(gate => gate.needs)).toEqual(['billing', 'ai', 'referrals', 'presence', 'apiKeys', 'agents', 'webhooks', 'admin.reports', 'access.memberTickets', 'email.contact'])
    expect([...new Set(rows.map(row => row.needs))].sort()).toEqual(['access.memberTickets', 'admin.reports', 'agents', 'ai', 'apiKeys', 'billing', 'email.contact', 'presence', 'referrals', 'webhooks', undefined])
    for (const gate of GATES) expect(rows.filter(row => row.needs === gate.needs).length, gate.needs).toBeGreaterThan(0)
    expect(rows.filter(row => row.needs === 'admin.reports').every(row => row.domain === 'admin')).toBe(true)
    const text = read(API_FILE)
    expect(text).toContain('forward(\'billing\', \'getPricing\', \'query\', \'public\', \'billing\')')
    expect(text).toContain('forward(\'admin\', \'reportContent\', \'mutation\', \'public\', \'admin.reports\')')
    expect(text).toContain('forward(\'auth\', \'getAuthUser\', \'query\', \'public\')')
    expect(JSON.parse(read(MANIFEST_FILE)).functions.find((row: { name: string }) => row.name === 'getPricing')).toMatchObject({ needs: 'billing' })
  })

  it('name a key only for a function one gate accounts for', () => {
    const fn = queryGeneric({ args: {}, handler: async () => null })
    const instance = (...names: string[]) => new Map(names.map(name => [name, fn]))
    const has = (options: Record<string, unknown>, key: string) => key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], options) !== undefined
    const keys = (options: Record<string, unknown>) => GATES.filter(gate => has(options, gate.needs)).map(gate => gate.needs)
    const { needs, whole } = neededKeys(options => instance('getAuthUser', ...keys(options).map(key => `of.${key}`)))
    expect([...needs]).toEqual([['of.billing', 'billing'], ['of.ai', 'ai'], ['of.referrals', 'referrals'], ['of.presence', 'presence'], ['of.apiKeys', 'apiKeys'], ['of.agents', 'agents'], ['of.webhooks', 'webhooks'], ['of.admin.reports', 'admin.reports'], ['of.access.memberTickets', 'access.memberTickets'], ['of.email.contact', 'email.contact']])
    expect([...whole.keys()]).toEqual(['getAuthUser', 'of.billing', 'of.ai', 'of.referrals', 'of.presence', 'of.apiKeys', 'of.agents', 'of.webhooks', 'of.admin.reports', 'of.access.memberTickets', 'of.email.contact'])
    // One that only two keys together build has no key to name.
    expect(() => neededKeys(options => instance('getAuthUser', ...(has(options, 'ai') && has(options, 'referrals') ? ['getReferredCosts'] : []))))
      .toThrow('[packaged-api] getReferredCosts exists only with several keys of GATES set at once: give it a gate of its own.')
    // One a key removes could not be refused by naming a key.
    expect(() => neededKeys(options => instance(...(has(options, 'billing') ? [] : ['getFreeTier']))))
      .toThrow('[packaged-api] getFreeTier is gone once every key of GATES is set: a function may not depend on a key being left out.')
  })

  it('do not depend on the shell: the variables building billing reads are cleared, and put back', async () => {
    vi.stubEnv('BILLING_PROVIDER', 'no-such-provider')
    vi.resetModules()
    expect(await readFunctionRows()).toEqual(rows)
    expect(process.env.BILLING_PROVIDER).toBe('no-such-provider')
    vi.unstubAllEnvs()
  })

  it('refuse what they cannot classify', () => {
    const query = queryGeneric({ args: {}, handler: async () => null })
    expect(() => functionRow('limit', 'flags', 20)).toThrow('[packaged-api] flags\'s limit cannot be classified: it is no Convex function.')
    expect(() => functionRow('helper', 'flags', () => null)).toThrow('it is no Convex function')
    expect(() => functionRow('bare', 'flags', Object.assign(() => null, { exportArgs: () => '{}', exportReturns: () => 'null' }))).toThrow('[packaged-api] flags\'s bare cannot be classified: it is no query, mutation or action.')
    expect(() => functionRow('both', 'flags', Object.assign(() => null, query, { isMutation: true }))).toThrow('it is more than one query, mutation or action')
    expect(() => functionRow('hidden', 'flags', Object.assign(() => null, query, { isPublic: undefined }))).toThrow('[packaged-api] flags\'s hidden cannot be classified: it is no public or internal function.')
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
    const moved = functionRows(kept, [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags, setFlag } }], new Map([['setFlag', 'flags.console']]))
    expect(moved.map(row => [row.name, row.domain, row.module])).toEqual([['getAuthUser', 'auth', undefined], ['getFlags', 'flags', './flags/functions.js'], ['setFlag', 'flags', './flags/functions.js']])
    const text = apiText(moved)
    expect(text).toContain('export { getFlags, setFlag } from \'./flags/functions.js\'')
    expect(text).toContain('export const getAuthUser: PackagedApi[\'getAuthUser\'] = /* @__PURE__ */ forward(\'auth\', \'getAuthUser\', \'query\', \'public\')')
    expect(text).not.toContain('forward(\'flags\'')
    // The manifest lists them like any other: where a function is defined is not its contract.
    const listed = ['name', 'domain', 'kind', 'visibility', 'args', 'returns', 'policy']
    expect(JSON.parse(manifestText(moved)).functions.map((row: object) => Object.keys(row))).toEqual([listed, listed, [...listed, 'needs']])
    // A module listed there holds only what is deployed: a constant beside the functions is refused, not skipped.
    expect(() => functionRows(kept, [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags, FLAG_LIMIT: 20 } }])).toThrow('flags\'s FLAG_LIMIT cannot be classified')
    // With every domain moved, nothing is left to forward.
    expect(apiText(functionRows(new Map(), [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags } }]))).not.toContain('forward')
  })

  it('a name a moved module shares with another domain is an error', () => {
    const fn = queryGeneric({ args: {}, handler: async () => null })
    expect(() => functionRows(new Map([['getFlags', { domain: 'auth', fn }]]), [{ domain: 'flags', module: './flags/functions.js', exports: { getFlags: fn } }]))
      .toThrow('two packaged functions are named getFlags: auth\'s and flags\'s')
  })
})
