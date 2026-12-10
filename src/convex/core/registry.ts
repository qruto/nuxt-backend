import type { HttpRouter } from 'convex/server'

// The one piece of module state behind `defineBackend`: the instance the
// app's `backend/backend.ts` builds. A packaged function and the packaged
// router read it when they are called, never when their own module is
// evaluated: `nuxt-backend/api` is a dependency of `backend.ts` (the source of
// an `export *` is evaluated first), so nothing exists yet when it loads.

/** A domain that exists only once its key is in `defineBackend`'s options. */
export type OptionalDomain = 'billing' | 'ai' | 'referrals'

/** Every {@link OptionalDomain}. */
export const OPTIONAL_DOMAINS: readonly OptionalDomain[] = ['billing', 'ai', 'referrals']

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
   * The functions `nuxt-backend/api` forwards to, by name: the ones a
   * domain's factory builds. A domain whose functions are module-level
   * definitions has none here.
   */
  forwarded: ReadonlyMap<string, ForwardedFunction>
  /** The optional domains the options named: a public function of another refuses `unavailable`. */
  configured: ReadonlySet<OptionalDomain>
  /** Mounts the auth routes, the webhooks, the AI stream, the file route and the health route. */
  registerRoutes: (http: HttpRouter) => void
}

let instance: BackendInstance | undefined

/** Register the instance `defineBackend` built. A second call in one module graph replaces the first. */
export function setBackend(next: BackendInstance): void {
  instance = next
}

/**
 * The instance, or the error that says how an entry file gets one. `what`
 * names the caller in that error: `backend:getPricing`, `nuxt-backend/http`.
 */
export function useBackend(what: string): BackendInstance {
  if (!instance) {
    throw new Error(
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
