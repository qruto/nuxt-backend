import type { HttpRouter } from 'convex/server'
import { backendError } from './errors.js'

// The one piece of module state behind `defineBackend`: the instance the
// app's `backend/backend.ts` builds. A packaged function and the packaged
// router read it when they are called, never when their own module is
// evaluated: `nuxt-backend/api` is a dependency of `backend.ts` (the source of
// an `export *` is evaluated first), so nothing exists yet when it loads.
//
// No public entry exports this module: `resetBackend` is for the package's
// tests and its generator.

/** A domain that is built only once its key is in `defineBackend`'s options. */
export type OptionalDomain = 'billing' | 'ai' | 'referrals' | 'presence' | 'apiKeys' | 'agents' | 'webhooks'

/** A Convex function as `queryGeneric` and its siblings return it, read structurally. */
export interface RegisteredFunction {
  isQuery?: true
  isMutation?: true
  isAction?: true
  isPublic?: true
  isInternal?: true
  invokeQuery?: (argsStr: string) => Promise<string>
  invokeMutation?: (argsStr: string) => Promise<string>
  invokeAction?: (requestId: string, argsStr: string) => Promise<string>
  exportArgs: () => string
  exportReturns: () => string
  _handler: unknown
}

/** A packaged function a domain still builds in its factory, with the domain that owns it. */
export interface ForwardedFunction {
  domain: string
  fn: RegisteredFunction
}

/** What `defineBackend` registers for the packaged functions and the packaged router. */
export interface BackendInstance {
  /**
   * The functions `nuxt-backend/api` forwards to, by name: the ones the
   * options had a factory build. A function of a domain or an option the
   * app left out is not here, and its forwarder refuses `unavailable`. A
   * domain whose functions are module-level definitions has none here.
   */
  forwarded: ReadonlyMap<string, ForwardedFunction>
  /** Mounts the auth routes, the webhooks, the AI stream, the file route and the health route. */
  registerRoutes: (http: HttpRouter) => void
}

let instance: BackendInstance | undefined
/** Whether the next instance may hold a function `nuxt-backend/api` does not export: only the generator, which writes that list. */
let unlisted = false

/**
 * Refuse a second `defineBackend` in one module graph. The packaged
 * functions and the packaged router read one instance, so a second call
 * would silently take them over from the first: its hooks, its flags and
 * its limits would answer for every function of the app.
 */
export function claimBackend(): void {
  if (!instance) return
  throw new Error(
    '[nuxt-backend] defineBackend ran twice. An app has one backend: the call in backend/backend.ts. '
    + 'Where another file needs it, import `backend` from \'./backend\' rather than calling defineBackend again.',
  )
}

/**
 * Register the instance `defineBackend` built. `listed` are the names
 * `nuxt-backend/api` exports: a function outside them would be built and
 * never deployed, so it is an error here, when `backend.ts` is evaluated.
 */
export function setBackend(next: BackendInstance, listed: ReadonlySet<string>): void {
  claimBackend()
  if (!unlisted) {
    const stray = [...next.forwarded].filter(([name]) => !listed.has(name)).map(([name, { domain }]) => `${name} (${domain})`)
    if (stray.length > 0) {
      throw new Error(`[nuxt-backend] defineBackend built ${stray.join(', ')}, which nuxt-backend/api does not export, so nothing would deploy ${stray.length === 1 ? 'it' : 'them'}. Run \`pnpm generate\` in the package.`)
    }
  }
  instance = next
}

/**
 * Forget the instance, so `defineBackend` may run again in this module
 * graph: a test that builds several, and the generator.
 *
 * @param options - What the next instance may hold.
 * @param options.unlisted - Let it hold functions `nuxt-backend/api` does not export yet. The generator's: it is what writes that list.
 */
export function resetBackend(options: { unlisted?: boolean } = {}): void {
  instance = undefined
  unlisted = options.unlisted ?? false
}

/**
 * The instance, or the refusal that says how an entry file gets one: code
 * `unavailable`, service `backend`, reason `unconfigured`. `what` names the
 * caller in its message: `backend:getPricing`, `nuxt-backend/http`.
 */
export function useBackend(what: string): BackendInstance {
  if (!instance) {
    throw backendError(
      'unavailable',
      { service: 'backend', reason: 'unconfigured' },
      `[nuxt-backend] ${what} ran before defineBackend: this entry file never loaded backend/backend.ts. `
      + 'Import from \'./backend\' as a value (`import { user } from \'./backend\'`, or `import \'./backend\'`): '
      + 'a type-only import is dropped by the bundler.',
    )
  }
  return instance
}

/** Whether a value is a registered Convex function. */
export function isRegisteredFunction(value: unknown): value is RegisteredFunction {
  return typeof value === 'function' && typeof (value as Partial<RegisteredFunction>).exportArgs === 'function'
}
