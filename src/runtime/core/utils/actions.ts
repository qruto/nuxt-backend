import { computed, ref, watch, type ComputedRef } from 'vue'
import { type BackendError, failureOf } from './backend-error'
import { useErrorHook } from './error-hook'

/** How one action runs. */
export interface RunOptions {
  /** Keep a failure from the `backend:error` hook. */
  silent?: boolean
  /**
   * Leave it out of `isPending`, and leave the last failure in `error` as it
   * starts: an action that waits on the person for as long as the page is
   * open, a passkey offered in autofill, must neither keep every button
   * busy nor wipe what an action the person ran said. Its own failure still
   * lands in `error`.
   */
  background?: boolean
}

/** The state a composable's actions share: whether one runs, and why the last one failed. */
export interface Actions {
  /** `true` while any action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed (see `failureOf`), or `null`. Cleared when the next one starts. */
  error: ComputedRef<BackendError | null>
  /**
   * Run one action: clear the last failure, count it as pending, and on
   * failure keep `failureOf(cause)` in `error`, tell the `backend:error`
   * hook (unless `silent`), and reject with the error the call threw, as it
   * threw it.
   */
  run: <T>(call: () => Promise<T>, options?: RunOptions) => Promise<T>
  /**
   * Run one step of a step machine: as `run`, but it never rejects (a
   * failure resolves `undefined` and stays in `error`), and neither the step
   * nor the composable calls it makes until it settles tell the
   * `backend:error` hook, since the machine shows its own `error`.
   */
  attempt: <T>(call: () => Promise<T>) => Promise<T | undefined>
  /** Forget the last failure. */
  clear: () => void
}

/** How a composable's actions behave. */
export interface ActionsOptions {
  /** A failure belongs to the session it happened in: it is dropped once this turns `true`. */
  signedOut?: () => boolean
}

/** How many `quietly` calls are on the stack: a run that starts inside one is silent. */
let quiet = 0

/**
 * Start actions that report their own failures: every `run` that begins
 * while `start` runs is silent, however long it then takes. Only the
 * synchronous start counts: a call that waits on the person (a passkey
 * offered in autofill) must not hush the page while it waits.
 */
export function quietly<T>(start: () => T): T {
  quiet++
  try {
    return start()
  }
  finally {
    quiet--
  }
}

/**
 * Run a step whose failures the caller shows itself: every `run` that
 * begins before `step` settles is silent, the ones after an `await` in it
 * included, such as a refusal a step machine handles as its next step.
 */
async function hushed<T>(step: () => Promise<T>): Promise<T> {
  quiet++
  try {
    return await step()
  }
  finally {
    quiet--
  }
}

/**
 * The action half of the composable conventions, and the one engine every
 * action runs on: an action resolves with its result or rejects with what
 * the call threw, mirrors a failure into the composable's `error`, and
 * counts toward `isPending` while it runs. Every failure also calls the
 * app's `backend:error` hook, once per error, unless it is silent.
 */
export function useActions(options: ActionsOptions = {}): Actions {
  const pending = ref(0)
  const failure = ref<BackendError | null>(null)
  const report = useErrorHook()
  if (options.signedOut) {
    watch(options.signedOut, (out) => {
      if (out) failure.value = null
    })
  }

  async function run<T>(call: () => Promise<T>, runOptions: RunOptions = {}): Promise<T> {
    // Read before the first await: a `quietly` around this call has returned by then.
    const silent = runOptions.silent === true || quiet > 0
    const counted = runOptions.background !== true
    if (counted) {
      failure.value = null
      pending.value++
    }
    try {
      return await call()
    }
    catch (cause) {
      failure.value = failureOf(cause)
      if (!silent) report(failure.value, cause)
      throw cause
    }
    finally {
      if (counted) pending.value--
    }
  }

  return {
    isPending: computed(() => pending.value > 0),
    error: computed(() => failure.value),
    run,
    attempt: call => run(() => hushed(call), { silent: true }).catch(() => undefined),
    clear: () => {
      failure.value = null
    },
  }
}
