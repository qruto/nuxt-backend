import { actionGeneric, mutationGeneric, queryGeneric } from 'convex/server'
import { backendError } from './errors.js'
import { OPTIONAL_DOMAINS, type OptionalDomain, type RegisteredFunction, useBackend } from './registry.js'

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

/** The function the instance holds under `name`. */
function target(name: string): RegisteredFunction {
  const found = useBackend(`backend:${name}`).forwarded.get(name)
  if (!found) throw new Error(`[nuxt-backend] backend:${name} is not a function of the installed nuxt-backend. Run \`pnpm generate\` in the package, or reinstall it.`)
  return found.fn
}

/** Whether a domain is one the options may leave out. */
function isOptional(domain: string): domain is OptionalDomain {
  return (OPTIONAL_DOMAINS as readonly string[]).includes(domain)
}

/**
 * The refusal of a public function whose optional domain the options left
 * out, or nothing. The package's own schedules and `npx convex run` pass:
 * they call internal functions.
 */
function refusal(domain: string, name: string, visibility: Visibility): (() => never) | undefined {
  if (visibility === 'internal' || !isOptional(domain)) return undefined
  if (useBackend(`backend:${name}`).configured.has(domain)) return undefined
  return () => {
    throw unconfigured(domain, `${name} needs`)
  }
}

/** The error of a call into an optional domain the options left out. */
export function unconfigured(domain: OptionalDomain, subject: string): Error {
  return backendError('unavailable', { service: domain, reason: 'unconfigured' }, `[nuxt-backend] ${subject} the \`${domain}\` key in defineBackend (backend/backend.ts).`)
}

/**
 * One packaged function, forwarded to the instance.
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
 */
export function forward<F>(domain: string, name: string, kind: Kind, visibility: Visibility): F {
  const fn = (() => {
    throw new Error(`[nuxt-backend] backend:${name} is a Convex ${kind}: call it through the client or \`ctx.run${kind[0]!.toUpperCase()}${kind.slice(1)}\`, not as a function.`)
  }) as unknown as RegisteredFunction
  /** What answers this call: the refusal, or the instance's function. */
  const answering = (): RegisteredFunction => {
    const refuse = refusal(domain, name, visibility)
    if (!refuse) return target(name)
    const refusing = kind === 'query' ? queryGeneric(refuse) : kind === 'mutation' ? mutationGeneric(refuse) : actionGeneric(refuse)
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
  fn.exportArgs = () => target(name).exportArgs()
  fn.exportReturns = () => target(name).exportReturns()
  // What calls a registered function in process reads `_handler`: convex-test, and a custom function wrapping this one.
  Object.defineProperty(fn, '_handler', { enumerable: true, get: () => answering()._handler })
  return fn as unknown as F
}
