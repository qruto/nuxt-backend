import { actionGeneric, mutationGeneric, queryGeneric } from 'convex/server'
import { backendError } from './errors.js'
import { type RegisteredFunction, useBackend } from './registry.js'

// A packaged function as `nuxt-backend/api` exports it while its domain
// still builds it inside a factory: a registered Convex function whose kind
// and visibility are static, and whose validators and handler come from the
// instance when Convex asks for them.
//
// Convex reads a module's functions after the whole entry file is evaluated:
// the kind and the visibility as own properties, the validators through
// `exportArgs()` and `exportReturns()`. So the first are set here, and the
// rest wait for `defineBackend`, which has run by then. A domain whose
// functions become module-level definitions leaves this file: the generated
// `api.ts` re-exports them as they are.

type Kind = 'query' | 'mutation' | 'action'
type Visibility = 'public' | 'internal'

/**
 * The error of a call into what the options left out: code `unavailable`,
 * reason `unconfigured`, and for its service the domain the key belongs to.
 * While a key is being added, the app reads its functions before the push
 * that turns them on has landed, so the message names that too.
 *
 * @param needs - The key that turns it on, as `defineBackend` takes it: `billing`, `admin.reports`.
 * @param subject - What was called: `getPricing`, `backend.billing.activePlans`.
 */
export function unconfigured(needs: string, subject: string): Error {
  return backendError('unavailable', { service: needs.split('.')[0]!, reason: 'unconfigured' }, `[nuxt-backend] ${subject} needs the \`${needs}\` key in defineBackend (backend/backend.ts). If it is there, this deployment still runs an earlier push.`)
}

/** The error of a listed function nothing builds and no key turns on: the package's own mistake. */
function stray(name: string): Error {
  return new Error(`[nuxt-backend] backend:${name} is not a function of the installed nuxt-backend. Run \`pnpm generate\` in the package, or reinstall it.`)
}

/**
 * What answers a call of `name`: the instance's function, or what refuses
 * it. A refusal is a thrower, for a registered function to throw from.
 */
function resolve(name: string, needs: string | undefined): { fn: RegisteredFunction } | { refuse: () => never } {
  let found: RegisteredFunction | undefined
  try {
    found = useBackend(`backend:${name}`).forwarded.get(name)?.fn
  }
  catch (error) {
    // No instance: this entry file never loaded backend.ts.
    return {
      refuse: () => {
        throw error
      },
    }
  }
  if (found) return { fn: found }
  return {
    refuse: () => {
      // Every option's functions are listed with the key they need.
      throw needs ? unconfigured(needs, name) : stray(name)
    },
  }
}

/**
 * One packaged function, forwarded to the instance.
 *
 * A function the options did not build (its domain's key, or the option it
 * belongs to, is out of `defineBackend`) is deployed all the same and
 * refuses: public or internal, since nothing stands behind either.
 *
 * A refusal is thrown inside a registered function of its own, never by the
 * forwarder: Convex serializes a `ConvexError`'s data in the wrapper that
 * `queryGeneric` and its siblings put around a handler, so one thrown outside
 * it would reach the client as a bare server error with no code.
 *
 * @param domain - The domain whose factory builds the function.
 * @param name - Its name: `backend:<name>` once deployed.
 * @param kind - Query, mutation or action.
 * @param visibility - Public or internal.
 * @param needs - The key of `defineBackend` it exists under, when it is not in every app: `billing`, `admin.reports`.
 */
export function forward<F>(domain: string, name: string, kind: Kind, visibility: Visibility, needs?: string): F {
  const fn = (() => {
    throw new Error(`[nuxt-backend] backend:${name} (${domain}) is a Convex ${kind}: call it through the client or \`ctx.run${kind[0]!.toUpperCase()}${kind.slice(1)}\`, not as a function.`)
  }) as unknown as RegisteredFunction
  /** What answers this call: the instance's function, or a registered function that refuses. */
  const answering = (): RegisteredFunction => {
    const found = resolve(name, needs)
    if ('fn' in found) return found.fn
    const refusing = kind === 'query' ? queryGeneric(found.refuse) : kind === 'mutation' ? mutationGeneric(found.refuse) : actionGeneric(found.refuse)
    return refusing as unknown as RegisteredFunction
  }
  if (kind === 'query') {
    fn.isQuery = true
    fn.invokeQuery = async argsStr => answering().invokeQuery!(argsStr)
  }
  else if (kind === 'mutation') {
    fn.isMutation = true
    fn.invokeMutation = async argsStr => answering().invokeMutation!(argsStr)
  }
  else {
    fn.isAction = true
    fn.invokeAction = async (requestId, argsStr) => answering().invokeAction!(requestId, argsStr)
  }
  if (visibility === 'public') fn.isPublic = true
  else fn.isInternal = true
  // The push reads these, and fails there when there is no instance (by the message that says what to
  // import) or nothing builds the function. One the options left out takes any arguments: all it does is refuse.
  const exported = (validator: 'exportArgs' | 'exportReturns') => (): string => {
    if (!useBackend(`backend:${name}`).forwarded.has(name) && !needs) throw stray(name)
    return answering()[validator]()
  }
  fn.exportArgs = exported('exportArgs')
  fn.exportReturns = exported('exportReturns')
  // What calls a registered function in process reads `_handler`: convex-test, and a custom function wrapping this one.
  Object.defineProperty(fn, '_handler', { enumerable: true, get: () => answering()._handler })
  return fn as unknown as F
}
