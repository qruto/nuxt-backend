import { getFunctionName, type FunctionReference } from 'convex/server'
import { effectScope, reactive, shallowReactive, shallowRef, watch, type ShallowRef } from 'vue'
import type { Passkey } from '../auth/utils/auth-session.js'
import type { WorkspaceInvitation, WorkspaceMember } from '../auth/composables/use-workspace.js'
import type { WorkspaceRole } from '../../convex/auth/workspace-roles.js'

// The mock itself: its state, its stubs and the registry the aliased modules
// read it through. Nothing here imports an aliased module, so a Vitest
// config can load this file (through the entry) in plain Node.

/** The signed-in account: Better Auth's user fields, with the admin plugin's `role` and `banned`. */
export interface BackendMockUser {
  /** Default: `'user-1'`. */
  id: string
  /** Default: `'Ada Lovelace'`. */
  name: string
  /** Default: `'ada@example.com'`. */
  email: string
  /** Default: `true`. */
  emailVerified: boolean
  image?: string | null
  /** The app-wide role (`'admin'`, or several comma-separated); `'user'` by default. */
  role: string
  /** Whether the account is an administrator (`useAuth().isAdmin`, a page's `admin: true`). Default: whether `role` holds `'admin'`, as with the backend's default `adminRoles`. */
  administrator?: boolean
  banned?: boolean
  /** How the account last signed in (`'passkey'`, `'email-otp'`); the built-in sign-in answers set it. */
  lastLoginMethod?: string | null
  [field: string]: unknown
}

/** A workspace the account belongs to, with its role there and, optionally, who else is in it. */
export interface BackendMockWorkspace {
  id: string
  name: string
  slug: string
  logo?: string | null
  createdAt: number
  /** The signed-in account's role here: a built-in one, or the id of one of `roles`. Default: `'owner'`. */
  role: string
  /** Everything that role lets the account do, the app's own permissions included (`['strips:write']`). Default: what one of `roles` holds, or what the package lets a built-in role do. */
  permissions?: string[]
  /** The roles the workspace made. Default: none. */
  roles?: WorkspaceRole[]
  /** Everyone in it. Default: the signed-in account alone, with `role`. */
  members?: WorkspaceMember[]
  /** The invitations it has sent and nobody answered. Default: none. */
  invitations?: WorkspaceInvitation[]
}

/** An invitation sent to the account, with what the invitation page shows about it. */
export interface BackendMockInvitation extends WorkspaceInvitation {
  /** Default: the workspace's name when the account knows it, else its id. */
  workspaceName?: string
  /** Default: the workspace's slug when the account knows it, else its id. */
  workspaceSlug?: string
  /** Default: `'inviter@example.com'`. */
  inviterEmail?: string
  /** The name of the role, where the workspace made it. Default: `null`, a built-in one. */
  roleName?: string | null
}

/**
 * Everything the mock answers from. Reactive: change a field and every
 * composable reading it follows, as it would follow the live backend.
 */
export interface BackendMockState {
  /** The signed-in account, or `null` while signed out. */
  user: BackendMockUser | null
  /** Session fields beyond the ones the mock derives (`userId`, `activeOrganizationId`); `id` defaults to `session-<user id>`. */
  session: { id?: string, impersonatedBy?: string | null, [field: string]: unknown }
  /** `true` while the session is still being read: the session reads as pending, with no account yet. */
  isLoading: boolean
  /** The account's workspaces. */
  workspaces: BackendMockWorkspace[]
  /** The id of the active workspace, or `null` for none. */
  activeWorkspace: string | null
  /** Invitations sent to the account, which it can accept or decline: an answered one leaves the list. */
  invitations: BackendMockInvitation[]
  /** The account's passkeys. */
  passkeys: Passkey[]
  /**
   * Query results by function name (`'backend:getCredits'`): a value, or a
   * function of the query's arguments. A query with no entry, or whose
   * function returns `undefined`, is still loading. `'backend:getWorkspaces'`
   * and `'backend:listWorkspaceRoles'` answer from the state above until they
   * have one.
   */
  queries: Record<string, unknown>
}

/** What {@link mockBackend} starts from: every field optional, the account partial. */
export interface MockBackendOptions {
  /** Signed in as this account, its missing fields filled in; `null` or left out: signed out. */
  user?: Partial<BackendMockUser> | null
  session?: BackendMockState['session']
  isLoading?: boolean
  /** Default: one personal workspace the account owns. */
  workspaces?: Array<Partial<BackendMockWorkspace> & { id: string }>
  /** Default: the first workspace. */
  activeWorkspace?: string | null
  invitations?: BackendMockInvitation[]
  passkeys?: Passkey[]
  queries?: Record<string, unknown>
}

/** One call the mock answered: a backend function by its name, or an auth client method by its path. */
export interface BackendMockCall {
  kind: 'query' | 'mutation' | 'action' | 'auth'
  /** `'backend:createCheckout'` for a function, `'organization.setActive'` for an auth client method. */
  name: string
  args: unknown
}

/**
 * A backend function by name (`'backend:getCredits'`) or reference
 * (`api.backend.getCredits`), or an auth client method by its path
 * (`'organization.setActive'`, `'signIn.emailOtp'`).
 */
export type BackendMockName = string | FunctionReference<'query' | 'mutation' | 'action', 'public' | 'internal'>

/** The fake backend {@link mockBackend} returns. */
export interface MockBackend {
  /** The reactive state every read answers from. */
  readonly state: BackendMockState
  /** Every mutation, action, one-off query and auth client call, in order. */
  readonly calls: BackendMockCall[]
  /** The arguments of each call to `name`, in order. */
  callsTo: (name: BackendMockName) => unknown[]
  /**
   * Answer `name` with `answer(args)` from now on: a query's result, a
   * mutation's or action's return value, an auth client method's `data`.
   * A throw (or a rejection) fails the call. Clears a `fail` on the name.
   */
  stub: (name: BackendMockName, answer: (args: never) => unknown) => MockBackend
  /**
   * Fail `name` with `error` from now on: a query reads it as its error, a
   * mutation or action rejects with it, and an auth client method answers
   * `{ data: null, error }` the way Better Auth's client does. The session
   * fails as `'useSession'`, which reads as signed out.
   */
  fail: (name: BackendMockName, error: unknown) => MockBackend
  /** Sign in, as the account the mock started with or a default one, with `fields` over it. */
  signIn: (fields?: Partial<BackendMockUser>) => BackendMockUser
  /** Sign out. */
  signOut: () => void
  /**
   * Forget every mock: this one, any made after it, and the session the auth
   * layer cached. The next read answers from a fresh signed-out mock until a
   * test makes its own, and the next `mountSuspended(App, { route })` visits
   * its page anew, page guard and all, even the page the last test ended on.
   * `afterEach(() => mockBackend().reset())` does it after each test of a
   * file, whichever mock the test made.
   */
  reset: () => void
  /**
   * The mock's client and auth state under the base module's keys and its
   * function tree under this package's, for a plain `mount()`:
   * `mountSuspended` copies them from the Nuxt app, where each new mock is
   * provided, but `mount()` starts an app of its own. Pass them as
   * `global.provide`. They read the newest mock. Throws when
   * `backendVitest()` is not in the Vitest project.
   *
   * @example
   * ```ts
   * import { mount } from '@vue/test-utils'
   * import { mockBackend } from 'nuxt-backend/test-utils'
   *
   * const backend = mockBackend({ user: { name: 'Ada' } })
   * const page = mount(Dashboard, { global: { provide: backend.provides() } })
   * ```
   */
  provides: () => Record<symbol, unknown>
}

/** The account a sign-in falls back to. */
const DEFAULT_USER: BackendMockUser = { id: 'user-1', name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true, role: 'user' }

/** The workspace sign-up makes, as `asUser` in `nuxt-backend/test` makes it. */
const PERSONAL_WORKSPACE: Partial<BackendMockWorkspace> & { id: string } = { id: 'workspace-1', name: 'Personal', slug: 'personal' }

type Answer = (args: never) => unknown

/** What a mock keeps beside its public face. */
interface Internals {
  stubs: Map<string, Answer>
  failures: Map<string, unknown>
  lastUser: Partial<BackendMockUser>
  /** The names an unstubbed call was already warned about. */
  warned: Set<string>
  /** Ids the mock hands out, counted per mock so every test sees the same ones. */
  created: number
}

const internals = new WeakMap<MockBackend, Internals>()

interface Registry {
  active: ShallowRef<MockBackend | undefined>
  fallback: MockBackend | undefined
  /** Run when a mock becomes the active one: the aliased modules put it on the Nuxt app. */
  activated: Set<(mock: MockBackend) => void>
  /** Run on a reset: the aliased modules drop what they cached (the session token). */
  reset: Set<() => void>
  /** Run on {@link MockBackend.reset} alone, which ends a test: a mock made halfway through one leaves the page where it is. */
  ended: Set<() => void>
  /** What a query answers from the mock's state when the test gave it no answer; set once the aliased modules load. */
  queries: Map<string, (mock: MockBackend) => unknown>
  /** What the aliased modules provide, under the base module's keys; set once they load. */
  provides?: () => Record<symbol, unknown>
}

/** The mock every aliased module reads. One per test file: Vitest loads each file's modules afresh. */
export const registry: Registry = {
  active: shallowRef<MockBackend>(),
  fallback: undefined,
  activated: new Set(),
  reset: new Set(),
  ended: new Set(),
  queries: new Map(),
}

/** A function or method name as the mock keys it. */
function nameOf(name: BackendMockName): string {
  return typeof name === 'string' ? name : getFunctionName(name)
}

/** The full workspace a partial one describes. */
function workspaceOf(input: Partial<BackendMockWorkspace> & { id: string }): BackendMockWorkspace {
  return { name: input.id, slug: input.id, createdAt: 0, role: 'owner', ...input }
}

function buildMock(init: MockBackendOptions): MockBackend {
  const workspaces = (init.workspaces ?? [PERSONAL_WORKSPACE]).map(workspaceOf)
  const state = reactive<BackendMockState>({
    user: init.user ? { ...DEFAULT_USER, ...init.user } : null,
    session: { ...init.session },
    isLoading: init.isLoading ?? false,
    workspaces,
    activeWorkspace: init.activeWorkspace !== undefined ? init.activeWorkspace : workspaces[0]?.id ?? null,
    invitations: init.invitations ?? [],
    passkeys: init.passkeys ?? [],
    // Shallow: a query hands back the very value the test gave it.
    queries: shallowReactive({ ...init.queries }),
  }) as BackendMockState
  const own: Internals = { stubs: shallowReactive(new Map()), failures: shallowReactive(new Map()), lastUser: { ...init.user }, warned: new Set(), created: 0 }
  const mock: MockBackend = {
    state,
    calls: [],
    callsTo: name => mock.calls.filter(call => call.name === nameOf(name)).map(call => call.args),
    stub: (name, answer) => {
      own.failures.delete(nameOf(name))
      own.stubs.set(nameOf(name), answer)
      return mock
    },
    fail: (name, error) => {
      own.failures.set(nameOf(name), error)
      return mock
    },
    signIn: (fields = {}) => {
      own.lastUser = { ...own.lastUser, ...fields }
      state.user = { ...DEFAULT_USER, ...own.lastUser }
      return state.user
    },
    signOut: () => {
      state.user = null
    },
    reset,
    provides,
  }
  internals.set(mock, own)
  return mock
}

/**
 * A fake backend for an app's component and page tests: the package's
 * composables and components, and the base module's own (`useQuery`,
 * `<Authenticated>`, the page guard, …), read it instead of a
 * deployment once {@link backendVitest} is in the Vitest project.
 * Queries answer from `state.queries`; mutations, actions and auth client
 * calls are recorded in `calls` and answer what `stub` says (or a built-in
 * answer for the auth flows: signing in, switching workspace, …); `fail`
 * makes any of them fail. The state is reactive: change it in a test and
 * the rendered page follows.
 *
 * The newest mock is the one everything reads, so make one per test, in a
 * `beforeEach` or the test itself. Signed out unless `user` is given.
 *
 * @param init - The starting state: the account, its workspaces, query results.
 *
 * @example
 * ```ts
 * import { mockBackend } from 'nuxt-backend/test-utils'
 * import { mountSuspended } from '@nuxt/test-utils/runtime'
 * import { flushPromises } from '@vue/test-utils'
 * import { expect, test } from 'vitest'
 * import CreditsPage from '~/pages/credits.vue'
 *
 * test('the balance follows the backend', async () => {
 *   const backend = mockBackend({
 *     user: { name: 'Ada' },
 *     queries: { 'backend:getCredits': { meters: [{ meterId: 'm1', name: 'credits', balance: 42 }] } },
 *   })
 *   const page = await mountSuspended(CreditsPage)
 *   expect(page.text()).toContain('42')
 *
 *   backend.state.queries['backend:getCredits'] = { meters: [{ meterId: 'm1', name: 'credits', balance: 0 }] }
 *   await flushPromises()
 *   expect(page.text()).toContain('0')
 * })
 * ```
 */
export function mockBackend(init: MockBackendOptions = {}): MockBackend {
  const mock = buildMock(init)
  registry.active.value = mock
  for (const hook of registry.reset) hook()
  for (const hook of registry.activated) hook(mock)
  return mock
}

/** {@link MockBackend.reset}: the active mock, the signed-out fallback, the session token the auth layer cached and the page the test ended on. */
function reset(): void {
  registry.active.value = undefined
  registry.fallback = undefined
  for (const hook of registry.reset) hook()
  for (const hook of registry.ended) hook()
}

/** {@link MockBackend.provides}. */
function provides(): Record<symbol, unknown> {
  if (!registry.provides) {
    throw new Error('[nuxt-backend/test-utils] provides() of the mock needs backendVitest() in the Vitest project, and a test that imports a component or composable of the package or the base module.')
  }
  return registry.provides()
}

/** The mock the aliased modules read: the newest one, or a signed-out one before any test made its own. */
export function activeBackendMock(): MockBackend {
  return registry.active.value ?? (registry.fallback ??= buildMock({}))
}

/** The stubs, failures and fallback account behind a mock. */
export function internalsOf(mock: MockBackend): Internals {
  return internals.get(mock)!
}

/** A fresh id for something the active mock creates: `workspace-2`, `passkey-1`, … */
export function freshId(mock: MockBackend, kind: string): string {
  return `${kind}-mock-${++internalsOf(mock).created}`
}

/** The state of a query read, as the base module's `useQuery_experimental` reports it. */
export type QueryRead
  = | { status: 'pending' }
    | { status: 'success', data: unknown }
    | { status: 'error', error: unknown }

/** Read the query `name` with `args` from `mock`, the active one by default. Reactive: call it inside a `computed`. */
export function readQuery(name: string, args: unknown, mock: MockBackend = activeBackendMock()): QueryRead {
  const { failures, stubs } = internalsOf(mock)
  if (failures.has(name)) return { status: 'error', error: failures.get(name) }
  const { queries } = mock.state
  const entry = stubs.get(name) ?? (name in queries ? queries[name] : registry.queries.get(name)?.(mock))
  try {
    const data = typeof entry === 'function' ? (entry as (args: unknown) => unknown)(args) : entry
    return data === undefined ? { status: 'pending' } : { status: 'success', data }
  }
  catch (error) {
    return { status: 'error', error }
  }
}

/**
 * Settles each one-shot query still waiting for its answer: a reset, or the
 * next mock, leaves none behind. Each fails, so what awaits it (a server
 * read's `await usePricing()`) ends rather than waiting for good.
 */
const waiting = new Set<() => void>()
registry.reset.add(() => {
  for (const settle of [...waiting]) settle()
})

/**
 * `error` as a new object each time a call fails with it: one failure per
 * call, as a deployment's are, so the app's `backend:error` hook, which
 * hears each error once, hears each failed call.
 */
function thrown(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error
  // Each field writable on the copy, whatever froze the original: a component's state may wrap it.
  const fields = Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(error)).map(([key, field]) => [key, 'value' in field ? { ...field, writable: true, configurable: true } : { ...field, configurable: true }]))
  // An error stays a real one (Vue's state leaves errors unwrapped), of the same class.
  const copy = error instanceof Error ? Object.setPrototypeOf(new Error(error.message), Object.getPrototypeOf(error)) as object : Object.create(Object.getPrototypeOf(error) as object | null) as object
  return Object.defineProperties(copy, fields)
}

/**
 * A one-shot query's answer from `mock`, as a live read of it has it. One
 * still loading (no entry yet, or a function that answers `undefined`)
 * waits, as a deployment that has not answered yet does: it settles once
 * the test answers or fails it, and fails once a reset or the next mock
 * replaced `mock`.
 */
function answerOnce(mock: MockBackend, name: string, args: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // Detached: the read lasts until it settles, whichever component asked.
    const scope = effectScope(true)
    let settled = false
    // A reset fails what still waits: the mock it asked is gone.
    const abandon = () => {
      stop()
      reject(new Error(`[nuxt-backend/test-utils] The mock was reset before the query ${name} answered.`))
    }
    const stop = () => {
      scope.stop()
      waiting.delete(abandon)
    }
    scope.run(() => watch(() => readQuery(name, args, mock), (read) => {
      if (read.status === 'pending') return
      settled = true
      stop()
      if (read.status === 'error') reject(thrown(read.error))
      else resolve(read.data)
    }, { immediate: true, flush: 'sync' }))
    if (!settled) waiting.add(abandon)
  })
}

/**
 * Run a mutation, an action or a one-off query against the active mock:
 * recorded, then stubbed or failed. A one-off query answers what a live
 * read of it does, and waits while that is still loading. A mutation or
 * action nobody stubbed resolves `undefined` and warns once per name, since
 * a test that relies on its answer has to stub it.
 */
export async function callFunction(kind: 'query' | 'mutation' | 'action', name: string, args: unknown): Promise<unknown> {
  const mock = activeBackendMock()
  mock.calls.push({ kind, name, args })
  if (kind === 'query') return await answerOnce(mock, name, args)
  const own = internalsOf(mock)
  if (own.failures.has(name)) throw thrown(own.failures.get(name))
  const stub = own.stubs.get(name)
  if (stub) return await (stub as (args: unknown) => unknown)(args)
  if (!own.warned.has(name)) {
    own.warned.add(name)
    console.warn(`[nuxt-backend/test-utils] no stub for the ${kind} ${name}: it resolved undefined. Answer it with backend.stub('${name}', args => …).`)
  }
  return undefined
}
