import { computed, type ComputedRef } from 'vue'
import { backendError } from '../../../convex/core/errors.js'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'

// What the code-driven flows share — the sign-in flow (`useLoginFlow`) and the
// email change (`useEmailChange`): a step only advances when its call
// resolved, and a failure lands in the flow's `error` (with the wait of a
// rate limit beside it) instead of rejecting.

/** A basic shape check: one `@`, a dot after it, no spaces. */
export function defaultValidateEmail(email: string): boolean {
  const value = email.trim()
  const at = value.indexOf('@')
  return at > 0 && value.indexOf('.', at) > at + 1 && !value.includes(' ') && at === value.lastIndexOf('@')
}

/**
 * The refusal a flow makes itself, before any code is sent: an address that
 * does not pass. `invalid_input` on `field`, with the sentence an app's
 * own check wrote, or none, so the field's label (`errors.invalid_input_email`)
 * says it in the reader's language. Hand it to the flow's `refuse`.
 */
export function invalidInput(field: string, message?: string): Error {
  return backendError('invalid_input', message === undefined ? { field } : { field, message })
}

/**
 * Run an app's email check, or the default one: `true` passes; `false`
 * refuses with the field's label (`undefined` here); a string refuses with
 * that sentence.
 */
export function checkEmail(validate: ((email: string) => boolean | string) | undefined, email: string): true | string | undefined {
  const result = (validate ?? defaultValidateEmail)(email)
  if (result === true) return true
  return typeof result === 'string' ? result : undefined
}

/**
 * The seconds a rate-limited failure says to wait, rounded up so a countdown
 * never lets the user retry early; `null` for any other failure, or a limit
 * that gave no wait. The package's own limits send it; Better Auth's built-in
 * limiter (off unless an app turns it on) puts it in a header the client
 * drops, so its refusals have none.
 */
function secondsToWait(failure: BackendError): number | null {
  if (failure.code !== 'rate_limited' || typeof failure.data.retryAfter !== 'number') return null
  return Math.max(1, Math.ceil(failure.data.retryAfter / 1000))
}

/** The state a flow's steps share, and how a step runs. */
export interface StepState {
  /** `true` while a step's call runs. */
  isPending: ComputedRef<boolean>
  /** Why the last step failed (see `failureOf`), or `null`. */
  error: ComputedRef<BackendError | null>
  /** Seconds until a rate-limited step can be retried; `null` otherwise. */
  retryAfter: ComputedRef<number | null>
  /**
   * Run one step: `isPending` while it runs, the failure into `error`, never
   * a rejection. The step only advances on success, so a refusal leaves the
   * person where they were, with the wait beside the message for a
   * countdown. The composable calls a step makes report to `error`, not to
   * the app's `backend:error` hook: the flow shows them itself.
   */
  run: (step: () => Promise<void>) => Promise<void>
  /** Forget the last failure. */
  clearError: () => void
  /** Refuse without a step: what `cause` says lands in `error`, and nothing waits. */
  refuse: (cause: unknown) => Promise<void>
}

/** The state of a flow's steps, on the one action engine. */
export function stepState(): StepState {
  const actions = useActions()
  return {
    isPending: actions.isPending,
    error: actions.error,
    retryAfter: computed(() => (actions.error.value ? secondsToWait(actions.error.value) : null)),
    run: async (step) => {
      await actions.attempt(step)
    },
    clearError: actions.clear,
    refuse: async (cause) => {
      await actions.run(() => Promise.reject(cause), { silent: true, background: true }).catch(() => undefined)
    },
  }
}
