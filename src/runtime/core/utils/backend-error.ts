// The error catalog's reader on the Vue side: the same module the Convex
// functions throw from, so a code and its fields mean the same on both.
import { backendError, getBackendError, type BackendError } from '../../../convex/core/errors.js'
import { diagnostics } from './diagnostics'

export { getBackendError }
export type { BackendError } from '../../../convex/core/errors.js'

/**
 * The text an app's own `ConvexError` carries, which production keeps too:
 * the string of `new ConvexError('…')`, or the `message` of
 * `new ConvexError({ message })`.
 */
function convexText(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const data = (error as { data?: unknown }).data
  if (typeof data === 'string') return data || undefined
  const message = typeof data === 'object' && data !== null ? (data as { message?: unknown }).message : undefined
  return typeof message === 'string' && message ? message : undefined
}

/**
 * The message of an auth client's error body (`{ message, status }`, a plain
 * object rather than an `Error`), on the error or anywhere down its causes.
 */
function authText(error: unknown): string | undefined {
  const seen = new Set<unknown>()
  let current = error
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current)
    const message = (current as { message?: unknown }).message
    if (!(current instanceof Error) && typeof message === 'string' && message) return message
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}

/** The package's own message for a developer, such as a function the app does not export. */
function packageText(error: unknown): string | undefined {
  return error instanceof Error && error.message.startsWith('[nuxt-backend]') ? error.message : undefined
}

/** The failure a call without a catalog code reads as, in the catalog's own sentence. */
const unexpected = (): BackendError => getBackendError(backendError('unavailable', { service: 'backend', reason: 'unexpected' }))!

/**
 * A failed call as a composable's `error`: its refusal when it carries a
 * catalog code, an auth route's own code included, which the catalog words
 * (see `getBackendError`). Anything else (a crash, which production words
 * as "Server Error", an auth code the catalog has no entry for, or an app's
 * own error) reads as `unavailable` with service `backend` and reason
 * `unexpected`.
 *
 * Its `message` is the sentence an app's own `ConvexError` wrote for the
 * person, which production keeps, and otherwise the catalog's "Something
 * went wrong.": never the platform's text, and in production never the
 * auth client's or the package's own setup message, neither of which is
 * written for the person. Development keeps those two, so a developer
 * reads the cause where it happened.
 *
 * Never `null`, so a failed read or action always shows in `error`. The
 * original error rides along as `cause`, kept out of enumeration so the
 * value still compares and serializes as `{ code, data, message }`, and
 * writable, so a deep ref may hand out its reactive copy of a plain object.
 */
export function failureOf(error: unknown): BackendError {
  let failure = getBackendError(error)
  if (!failure) {
    const text = convexText(error) ?? (diagnostics.enabled ? authText(error) ?? packageText(error) : undefined)
    failure = text ? { ...unexpected(), message: text } : unexpected()
  }
  return Object.defineProperty(failure, 'cause', { value: error, enumerable: false, configurable: true, writable: true })
}

/** Whether a failure carries no catalog code: a crash or an app's own error, which a developer should see. */
export function isUnexpected(failure: BackendError): boolean {
  return failure.code === 'unavailable' && failure.data.service === 'backend' && failure.data.reason === 'unexpected'
}

/**
 * Whether a failure carries no catalog code and no sentence but the
 * catalog's "Something went wrong.": the one case a component's own
 * sentence for the action that failed says more.
 */
export function isUnworded(failure: BackendError): boolean {
  return isUnexpected(failure) && failure.message === unexpected().message
}

/**
 * Whether a failure may pass on its own: a service that is down or not
 * ready yet, or a caller asked to wait (`unavailable`, `not_ready`,
 * `rate_limited`), a crash included. Anything else is the deployment's
 * decision about the request, which sending it again does not change.
 */
export function isTransient(failure: BackendError): boolean {
  return failure.code === 'unavailable' || failure.code === 'not_ready' || failure.code === 'rate_limited'
}

/**
 * The seconds a rate-limited failure says to wait, rounded up so a countdown
 * never lets the user retry early; `null` for any other failure, or a limit
 * that gave no wait. The package's own limits send it; Better Auth's built-in
 * limiter (off unless an app turns it on) puts it in a header the client
 * drops, so its refusals have none.
 */
export function secondsToWait(failure: BackendError | null): number | null {
  if (failure?.code !== 'rate_limited' || typeof failure.data.retryAfter !== 'number') return null
  return Math.max(1, Math.ceil(failure.data.retryAfter / 1000))
}
