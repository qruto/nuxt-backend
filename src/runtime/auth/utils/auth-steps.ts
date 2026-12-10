import { computed, ref, type ComputedRef } from 'vue'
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
   *
   * The step awaits each call through `live`: once the flow moved on
   * (`restart`) while the call was on its way, `live` never hands its
   * answer back, so a late answer neither writes the flow's state nor
   * advances its step, and its failure lands nowhere.
   */
  run: (step: (live: <T>(call: PromiseLike<T>) => Promise<T>) => Promise<void>) => Promise<void>
  /** Forget the last failure. */
  clearError: () => void
  /** Drop the step on its way, if any: `isPending` clears at once, and the failure with it. */
  restart: () => void
  /** Refuse without a step: what `cause` says lands in `error`, and nothing waits. */
  refuse: (cause: unknown) => Promise<void>
}

/** What `live` throws for an answer that came back after the flow moved on; the step's runner swallows it. */
class DroppedStep extends Error {}

/** The state of a flow's steps, on the one action engine. */
export function stepState(): StepState {
  const actions = useActions()
  // Each restart starts a generation: a step belongs to the one it started in.
  let generation = 0
  const running = ref(0)
  return {
    isPending: computed(() => running.value > 0),
    error: actions.error,
    retryAfter: computed(() => (actions.error.value ? secondsToWait(actions.error.value) : null)),
    run: async (step) => {
      const mine = generation
      const dropped = () => mine !== generation
      const live = async <T>(call: PromiseLike<T>): Promise<T> => {
        try {
          const answer = await call
          if (dropped()) throw new DroppedStep()
          return answer
        }
        catch (cause) {
          throw dropped() ? new DroppedStep() : cause
        }
      }
      running.value++
      try {
        await actions.attempt(async () => {
          try {
            await step(live)
          }
          catch (cause) {
            if (!(cause instanceof DroppedStep) && !dropped()) throw cause
          }
        })
      }
      finally {
        if (!dropped()) running.value--
      }
    },
    clearError: actions.clear,
    restart: () => {
      generation++
      running.value = 0
      actions.clear()
    },
    refuse: async (cause) => {
      await actions.run(() => Promise.reject(cause), { silent: true, background: true }).catch(() => undefined)
    },
  }
}
