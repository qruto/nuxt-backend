// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- the private names' declarations, for every program that compiles this file as written
/// <reference path="./base-modules.d.ts" />
import { getFunctionName, makeFunctionReference, type FunctionReference } from 'convex/server'
import { computed, getCurrentInstance, watch, type App } from 'vue'
import type { Router } from 'vue-router'
import { clearNuxtState, tryUseNuxtApp } from '#app'
import { ConvexAuthStateKey, ConvexClientKey } from '#backend-test-utils/base-client'
import { resetBetterAuthState } from 'nuxt-convex-module/testing'
import { LAST_SIGN_IN_STATE } from '../auth/utils/last-sign-in.js'
import { BackendApiKey, beforeApiRead } from '../core/utils/namespace.js'
import { BACKEND_MODULE, PACKAGED_NAMESPACES } from '../core/utils/packaged-namespaces.js'
import { workspaceRoles, workspacesView } from './auth-answers.js'
import { startNextVisitAfresh } from './fresh-visit.js'
import { activeBackendMock, callFunction, internalsOf, readQuery, registry } from './mock.js'

// Where the mock meets the base module: a client and an auth state under the
// base module's own keys, and a function tree under this package's, so its
// composables and components (`useQuery`, `<Authenticated>`, `<StorageImage>`,
// …) read the active mock as the package's do. Loaded only through the
// aliases, inside the `nuxt` test environment.

type AnyReference = FunctionReference<'query' | 'mutation' | 'action', 'public' | 'internal'>

/** A failed read as the base client's `localQueryResult` throws it: always an `Error`. */
function thrown(error: unknown): Error {
  return error instanceof Error ? error : Object.assign(new Error(String((error as { message?: unknown } | null)?.message ?? error)), { data: error })
}

/** The connection state of a client that is always connected. */
const CONNECTED = {
  hasInflightRequests: false,
  isWebSocketConnected: true,
  timeOfOldestInflightRequest: null,
  hasEverConnected: true,
  connectionCount: 1,
  connectionRetries: 0,
  inflightMutations: 0,
  inflightActions: 0,
}

/**
 * The backend client every composable gets: queries read the active mock
 * and update when it changes (a paginated query's pages too, each read with
 * its `paginationOpts`), calls go to it, and auth, admin auth and prewarming
 * are accepted and ignored.
 */
export const mockClient = {
  url: 'https://backend.mock',
  logger: { logVerbose() {}, log() {}, warn() {}, error() {} },
  watchQuery: (query: AnyReference, args?: Record<string, unknown>) => {
    const name = getFunctionName(query)
    const read = () => readQuery(name, args ?? {})
    return {
      onUpdate: (callback: () => void) => watch(read, () => callback(), { flush: 'sync' }),
      localQueryResult: () => {
        const result = read()
        if (result.status === 'error') throw thrown(result.error)
        return result.status === 'success' ? result.data : undefined
      },
      localQueryLogs: () => undefined,
      journal: () => undefined,
    }
  },
  query: (query: AnyReference, args?: Record<string, unknown>) => callFunction('query', getFunctionName(query), args ?? {}),
  mutation: (mutation: AnyReference, args?: Record<string, unknown>) => callFunction('mutation', getFunctionName(mutation), args ?? {}),
  action: (action: AnyReference, args?: Record<string, unknown>) => callFunction('action', getFunctionName(action), args ?? {}),
  prewarmQuery: () => {},
  setAuth: () => {},
  clearAuth: () => {},
  setAdminAuth: () => {},
  closed: false,
  connectionState: () => CONNECTED,
  subscribeToConnectionState: () => () => {},
  close: async () => {},
}

const references = new Map<string, AnyReference>()

/** A function's name as the app deploys it: a packaged function is `backend:<name>`, and any other namespace is a module of the app's. */
function deployedName(namespace: string, name: string): string {
  return `${Object.hasOwn(PACKAGED_NAMESPACES, namespace) ? BACKEND_MODULE : namespace}:${name}`
}

/** A function namespace (`api.billing`) where every name is a function, so a composable finds each export it looks for. */
function namespaceOf(namespace: string): Record<string, AnyReference | undefined> {
  return new Proxy({}, {
    get: (_target, property) => {
      // Vue's reactivity flags (`__v_isRef`, …) and symbols are no function names.
      if (typeof property !== 'string' || property === 'then' || property.startsWith('__v_')) return undefined
      const path = deployedName(namespace, property)
      if (!references.has(path)) references.set(path, makeFunctionReference(path) as AnyReference)
      return references.get(path)
    },
  })
}

/** The app's function tree (`api`), as the packaged plugin provides it: the names the composables read, and the app's own modules. */
const mockApi = new Proxy({} as Record<string, unknown>, {
  get: (target, property) => {
    if (typeof property !== 'string' || property === 'then' || property.startsWith('__v_')) return undefined
    return (target[property] ??= namespaceOf(property))
  },
})

/** The auth state `useConvexAuth()` and `<Authenticated>` read: signed out too while the session read fails, as `useAuth()` is. */
const mockAuthState = {
  isLoading: computed(() => activeBackendMock().state.isLoading),
  isAuthenticated: computed(() => {
    const mock = activeBackendMock()
    return !mock.state.isLoading && mock.state.user !== null && !internalsOf(mock).failures.has('useSession')
  }),
  isRefreshing: computed(() => false),
}

const PROVIDED: Array<[symbol, unknown]> = [[ConvexClientKey, mockClient], [BackendApiKey, mockApi], [ConvexAuthStateKey, mockAuthState]]

registry.provides = () => Object.fromEntries(PROVIDED)
registry.queries.set(`${BACKEND_MODULE}:getWorkspaces`, workspacesView)
registry.queries.set(`${BACKEND_MODULE}:listWorkspaceRoles`, workspaceRoles)

/**
 * Put the mock's client, functions and auth state on `provides`. A client the
 * base module's plugin already made stops authenticating: its plugin keeps
 * watching the (mock) session and would open a connection on sign-in.
 */
function provideOn(provides: Record<symbol, unknown>, replace: boolean): void {
  const real = provides[ConvexClientKey] as { setAuth?: unknown, clearAuth?: unknown } | undefined
  if (real && real !== mockClient) Object.assign(real, { setAuth: () => {}, clearAuth: () => {} })
  for (const [key, value] of PROVIDED) if (replace || !(key in provides)) provides[key] = value
}

/** The Nuxt app of the test environment, as `@nuxt/test-utils` finds it. */
function nuxtApp(): { vueApp?: App, $router?: Router, runWithContext?: <T>(fn: () => T) => T } | undefined {
  const unctx = (globalThis as { __unctx__?: { get: (key: string) => { tryUse: () => { vueApp?: App } | undefined } } }).__unctx__
  return (tryUseNuxtApp() as { $router?: Router } | undefined) ?? unctx?.get('nuxt-app')?.tryUse()
}

/** The Vue app of the test environment's Nuxt app. */
function nuxtVueApp(): App | undefined {
  return nuxtApp()?.vueApp
}

/**
 * Forget how the browser last signed in (`useLoginFlow().lastMethod`): a
 * mock's sign-ins record it, and the next test's browser has signed in
 * nowhere. It reads the browser's cookie again on its next use.
 */
function forgetLastSignIn(): void {
  nuxtApp()?.runWithContext?.(() => clearNuxtState(LAST_SIGN_IN_STATE))
}

/**
 * Provide the mock on the app the calling component belongs to, when it has
 * none yet: what a plain `mount()` needs. `mountSuspended` copies the Nuxt
 * app's, where every new mock is provided.
 */
export function provideMockOnCurrentApp(): void {
  const provides = getCurrentInstance()?.appContext.provides as Record<symbol, unknown> | undefined
  if (provides) provideOn(provides, false)
}

/** Provide the mock on the Nuxt app, over what the base module's plugins provided. */
function provideOnNuxtApp(): void {
  const app = nuxtVueApp()
  if (app) provideOn(app._context.provides as Record<symbol, unknown>, true)
}

registry.activated.add(provideOnNuxtApp)
// This package reads its function tree under its own key, not through a base composable.
beforeApiRead.add(provideMockOnCurrentApp)
registry.reset.add(resetBetterAuthState)
registry.reset.add(forgetLastSignIn)
registry.ended.add(() => {
  const router = nuxtApp()?.$router
  if (router) startNextVisitAfresh(router)
})
// A mock made before this module loaded is provided now.
if (registry.active.value) provideOnNuxtApp()

// The base module loads its Better Auth client (under the aliases, the
// mock's ./auth-client.ts) on first use, a dynamic import later, and the
// session follows the client once it has loaded. Start that load here, as
// the app starts, so a test's first session read follows the mock at once,
// as every later one does: a loaded client stays loaded for the run, and
// resetBetterAuthState() keeps it. Imported dynamically: the entry re-exports
// `#convex/auth-client`, which imports this file.
void import('nuxt-convex-module/better-auth/client').then(({ loadAuthClient }) => loadAuthClient()).catch(() => {})
