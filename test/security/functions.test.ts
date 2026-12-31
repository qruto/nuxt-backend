import { defineSchema, type FunctionReference, makeFunctionReference } from 'convex/server'
import { getBackendError } from '#hub/errors'
import { asUser, backendTest } from 'nuxt-backend/test'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import manifest from '../../src/convex/api.manifest.json'
import { OPT_IN_POLICIES, POLICIES } from '../convex-component/authorization-policies'
import { type Kind, ownModules, readScaffoldFunctions, SCAFFOLD, type ScaffoldFunction, scaffoldModules } from '../helpers/scaffold-world'

// The guarantees every public function holds by what it carries, read off
// the scaffold an app gets with every option on (test/helpers/scaffold-world.ts,
// the reader the authorization probes call): S1 an argument validator, S2 a
// return validator that is not `v.any()`, S3 exactly one policy, S5 one
// administrator gate, S12 the `write` limit on every `user` and `member`
// write that does not opt out. What the policy refuses, caller by caller,
// is the probes' (test/convex-component/authorization-probes.test.ts).
//
// The package's builder (src/convex/core/packaged.ts) puts the policy and
// the limit a function spends on the registered function. A packaged
// function is deployed as a forwarder (src/convex/core/forward.ts), so the
// policy is read off the function the instance built, which the forwarder
// calls. Every domain is on it, billing and its referrals included: no
// function is exempt from any guarantee.

vi.mock('../fixtures/registration/backend/billing.generated', async () => (await import('../helpers/scaffold-world')).scaffoldProducts())
vi.mock('../fixtures/registration/backend/config.generated', async original => (await import('../helpers/scaffold-world')).scaffoldConfig(await original()))
vi.mock('../fixtures/registration/backend/backend', async original => (await import('../helpers/scaffold-world')).scaffoldBackendFile(await original()))

vi.stubEnv('BILLING_ACCESS_TOKEN', 'invariant-token')
vi.stubEnv('EMAIL_API_KEY', 're_invariant')
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'invariant-secret-for-the-security-suite-0123456789')

/** Where the builder keeps a function's policy and the limit it spends (src/convex/core/packaged.ts). */
const POLICY = Symbol.for('nuxt-backend.policy')
const SPENDS = Symbol.for('nuxt-backend.spends')

const ACCESS = ['public', 'user', 'member', 'admin', 'internal']
/** Every key a policy may carry (`Policy` in src/convex/core/policy.ts). */
const POLICY_KEYS = new Set(['access', 'entity', 'feature', 'permission', 'recentSignIn', 'sensitive'])

/**
 * The `user` and `member` writes that spend no `write`, each by its
 * `limit: false` and why: the account's defence and its ways out, which a
 * stolen session that drains the bucket must not block, and a metered call
 * and a report, which spend their own limit. A new one is a reviewed line here.
 */
const SPENDS_NO_WRITE: Record<string, string> = {
  'backend:revokeSession': 'signs a device out: the account\'s defence',
  'backend:withdrawConsent': 'a way out',
  'backend:exportAccountData': 'a way out, with its own cap on exports',
  'backend:unsubscribeAllTopics': 'a way out',
  'backend:unsubscribePush': 'a way out',
  'backend:revokeShareLink': 'a way out: takes a shared link back',
  'backend:revokeInviteLink': 'a way out: closes the workspace to strangers',
  'backend:revokeApiKey': 'turns a key off: how a leak is stopped',
  'backend:removeWebhookEndpoint': 'removes an address: how a leak is stopped',
  'backend:cancelSubscription': 'a way out: ends the plan',
  'backend:withdraw': 'a way out: the EU withdrawal right',
  'backend:disconnectApp': 'a way out: ends an AI assistant\'s access',
  'backend:declineConnection': 'a way out: refuses an AI assistant',
  'backend:reviewConnection': 'spends its own `agentRequest`, thirty an hour, before it fetches anything for the caller',
  'backend:sendHeartbeat': 'beats every few seconds while a room is open',
  'backend:finishUpload': 'ends an upload whose start spent `write` and `upload`: a file sent is never lost to a limit',
  'backend:reportContent': 'spends its own `report`, ten an hour, far under `write`',
  'ai:transform': 'a metered AI call: spends the meter\'s own limit',
}

interface Read {
  path: string
  kind: Kind
  /** The domain whose factory builds it, or `app` for a function of the app's own. */
  domain: string
  fn: ScaffoldFunction
  policy: Record<string, unknown> | undefined
  spends: string | null | undefined
}

const DOMAINS = new Map(manifest.functions.map(row => [row.name, row.domain]))

let read: Promise<Read[]> | undefined
/** Every public function of the scaffold, with the policy and the limit the function behind it carries. */
function functions(): Promise<Read[]> {
  return read ??= (async () => {
    const found = await readScaffoldFunctions()
    // The instance backend.ts registered while it loaded: the build's, as the scaffold imports it.
    const { useBackend } = await import(/* @vite-ignore */ '../../dist/convex/core/registry.js') as { useBackend: (what: string) => { forwarded: ReadonlyMap<string, { fn: object }> } }
    const forwarded = useBackend('test/security/functions.test.ts').forwarded
    return [...found].map(([path, { kind, fn }]) => {
      const [module, name] = path.split(':') as [string, string]
      const behind = (module === 'backend' ? forwarded.get(name)?.fn : fn) as Record<symbol, unknown> | undefined
      return {
        path,
        kind,
        domain: module === 'backend' ? DOMAINS.get(name) ?? 'unlisted' : 'app',
        fn,
        policy: behind?.[POLICY] as Record<string, unknown> | undefined,
        spends: behind?.[SPENDS] as string | null | undefined,
      }
    })
  })()
}

/** The validator JSON a function exports, or `null` for none. */
function validator(json: string): { type: string } | null {
  return json === 'null' ? null : JSON.parse(json) as { type: string }
}

const breaks = {
  S1: (entry: Read) => validator(entry.fn.exportArgs())?.type === 'any',
  S2: (entry: Read) => {
    const returns = validator(entry.fn.exportReturns())
    return returns === null || returns.type === 'any'
  },
  S3: (entry: Read) => {
    const { policy } = entry
    if (!policy || typeof policy !== 'object') return true
    // A public function's policy is one of the four that check a caller: `internal` registers an internal one.
    return !ACCESS.includes(policy.access as string) || policy.access === 'internal' || Object.keys(policy).some(key => !POLICY_KEYS.has(key))
  },
  S12: (entry: Read) => {
    if (entry.kind === 'query' || Object.hasOwn(SPENDS_NO_WRITE, entry.path)) return false
    // Off the builder there is no policy to read the access from: the probes' registry says who the write is for.
    const access = entry.policy?.access ?? probeAccess(entry.path)
    return ['user', 'member'].includes(access as string) && entry.spends !== 'write'
  },
}

/** Who the probes' registry says a function is for, in the policy's words: `authed` and `manage` are signed-in callers (`user`, or `member` with a permission), as S12 counts them. The policies themselves are held to the registry by test/unit/packaged-policies.test.ts. */
function probeAccess(path: string): string | undefined {
  const access = (POLICIES[path] ?? OPT_IN_POLICIES[path])?.access
  return access === 'authed' || access === 'manage' ? 'user' : access
}

beforeAll(() => {
  // The package logs what building every option leaves to say; the functions are asserted, not the log.
  for (const level of ['log', 'info', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('every public function of the scaffold', () => {
  // The first to read: it imports every module of the scaffold, and the package behind it.
  test('is read, the packaged ones through the function the instance built', async () => {
    const all = await functions()
    // The reader itself: a scaffold without these would mean it read nothing.
    expect(all.map(entry => entry.path)).toEqual(expect.arrayContaining(['backend:getAuthUser', 'backend:setFlag', 'backend:createCheckout', 'ai:transform']))
    expect(all.length).toBeGreaterThan(100)
    expect(all.filter(entry => entry.domain === 'unlisted').map(entry => entry.path), 'a packaged function the manifest does not list: run `pnpm generate`').toEqual([])
  }, 30_000)

  test('checks its arguments with a validator (S1)', async () => {
    expect((await functions()).filter(breaks.S1).map(entry => entry.path)).toEqual([])
  })

  test('declares what it returns with a validator that is not `v.any()` (S2)', async () => {
    expect((await functions()).filter(breaks.S2).map(entry => entry.path)).toEqual([])
  })

  test('carries exactly one policy, with one access and only the keys a policy has (S3)', async () => {
    expect((await functions()).filter(breaks.S3).map(entry => entry.path)).toEqual([])
  })

  test('spends the `write` limit, as a `user` or `member` write, unless it declares `limit: false` (S12)', async () => {
    expect((await functions()).filter(breaks.S12).map(entry => entry.path)).toEqual([])
  })

  test('opts out of the `write` limit only where SPENDS_NO_WRITE says why (S12)', async () => {
    const all = new Map((await functions()).map(entry => [entry.path, entry]))
    for (const path of Object.keys(SPENDS_NO_WRITE)) {
      const entry = all.get(path)
      expect(entry, `${path} is no public function of the scaffold: drop it`).toBeDefined()
      expect(entry!.kind, path).not.toBe('query')
      expect(['user', 'member'], `${path} is no user or member write: drop it`).toContain(entry!.policy?.access)
      expect(entry!.spends, `${path} spends write after all: drop it`).toBeNull()
    }
  })
})

describe('one administrator gate (S5)', () => {
  test('every function the probes call admin-only is the builder\'s `admin`, through its one check', async () => {
    const all = await functions()
    const adminOnly = all.filter(entry => probeAccess(entry.path) === 'admin')
    expect(adminOnly.length).toBeGreaterThan(40)
    expect(adminOnly.filter(entry => entry.policy?.access !== 'admin').map(entry => entry.path), 'an admin function with a gate of its own').toEqual([])
    // And the other way: the builder's admin policy only on what the probes hold to it.
    expect(all.filter(entry => entry.policy?.access === 'admin' && probeAccess(entry.path) !== 'admin').map(entry => entry.path)).toEqual([])
  })
})

// The `write` limit is on by default: the scaffold's instance has the rate
// limiter, so the static mark above is spent, not only declared. Its bucket
// holds 60 at once (DEFAULT_LIMITS.write): the 61st write in a burst is
// refused, the same account's next read is not. The clock stands still for
// the burst: the bucket refills 2 a second, so a slow run would otherwise
// get a 62nd write in.
describe('the scaffold\'s `write` limit (S12)', () => {
  const app = backendTest(defineSchema({}), {
    ...scaffoldModules,
    ...ownModules,
    [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  })

  test('refuses a signed-in account\'s burst of writes past the bucket', async () => {
    await functions()
    const t = app()
    const user = await asUser(t)
    const update = makeFunctionReference<'mutation'>('backend:updateProfile') as FunctionReference<'mutation'>
    let refusal: ReturnType<typeof getBackendError> = null
    let made = 0
    // convex-test reads a transaction's time from the test's clock, fake Date included.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      for (; made < 70 && !refusal; made++) {
        refusal = await user.mutation(update, { name: `Burst ${made}` }).then(() => null, (error: unknown) => getBackendError(error))
      }
    }
    finally {
      vi.useRealTimers()
    }
    expect(refusal?.code).toBe('rate_limited')
    expect(made).toBe(61)
  }, 60_000)
})
