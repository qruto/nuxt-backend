import { computed, effectScope, inject, nextTick, watch, type ComputedRef, type Ref } from 'vue'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { REAUTHENTICATE_HEADER, type SignInMethod } from '../../../convex/core/constants.js'
import { backendError } from '../../../convex/core/errors.js'
import { unwrapAuth } from '../utils/auth-result'
import { stepState } from '../utils/auth-steps'
import { canAsk, coordinator, type ReauthenticationStep, registerPrompt, settle, startOver } from '../utils/reauthentication'
import { type BackendError, getBackendError } from '../../core/utils/backend-error'
import { useLastSignInState } from '../utils/last-sign-in'
import { needsTwoFactor, useAuthSession } from '../utils/auth-session'

export type { ReauthenticationStep } from '../utils/reauthentication'

export interface UseReauthenticationOptions {
  /**
   * This component asks the person itself, with markup of its own over
   * `isRequired`, `step` and the step actions. While it is mounted,
   * `reauthenticate()` waits for it, and a `<ReauthenticateDialog>`
   * mounted after it stays closed, as does the one `<AppShell>` brings.
   * With no prompt on the page, nobody can confirm: what asks is refused at
   * once, with an error that says what to add.
   */
  prompt?: boolean
}

export interface UseReauthenticationReturn {
  /**
   * `true` while the app waits for the person to sign in again: an action
   * was refused as `reauthentication_required`, or `reauthenticate()` asked.
   * `<ReauthenticateDialog>` is open while it is. App-wide: every call of
   * the composable reads the same one.
   */
  isRequired: ComputedRef<boolean>
  /**
   * Where the person is: `choose` (a passkey, or a code), then
   * `verify-code`, then `two-factor` for an account with an authenticator
   * app. A passkey needs neither of the last two.
   */
  step: Ref<ReauthenticationStep>
  /** The address the code goes to: the signed-in account's own, never one typed in. */
  email: ComputedRef<string | null>
  /** The code the person typed, for `verifyCode`. */
  otp: Ref<string>
  /** On `two-factor`: the code from the authenticator app or, with `withBackupCode`, a backup code. */
  twoFactorCode: Ref<string>
  /** Whether `two-factor` takes a backup code instead of the app's code. Switching clears the field and `error`. */
  withBackupCode: Ref<boolean>
  /** `true` while a step's call runs. */
  isPending: ComputedRef<boolean>
  /**
   * Why the last step failed, or `null`: a closed passkey prompt
   * (`invalid_input` on `passkey`), a wrong code, another account's passkey
   * (`forbidden`, reason `other_account`), a rate limit. Read-only:
   * `clearError()` or `back()` clears it.
   */
  error: ComputedRef<BackendError | null>
  /** Seconds until a rate-limited step can be retried; `null` otherwise. */
  retryAfter: ComputedRef<number | null>
  /** Sign in again with a passkey on this device. Never rejects: a failure stays in `error`. */
  withPasskey: () => Promise<void>
  /** Email a code to the account's own address → `verify-code`. Never rejects. */
  sendCode: () => Promise<void>
  /** Sign in again with the code → `two-factor` for an account with an authenticator app. Never rejects. */
  verifyCode: () => Promise<void>
  /**
   * Check `twoFactorCode` on `two-factor`, which confirms the sign-in. A
   * wrong code is `invalid_input` on `twoFactorCode`; ten minutes after the
   * emailed code its reason is `two_factor_expired`, and `back()` starts
   * again. Never rejects.
   */
  verifyTwoFactor: () => Promise<void>
  /** Back to `choose`, the codes cleared; a step on its way is dropped. */
  back: () => void
  /** Forget the last failure, where a form clears it as the person types. */
  clearError: () => void
  /** Stop waiting: what waits rejects with the `reauthentication_required` refusal, and the session stays as it was. */
  cancel: () => void
  /**
   * Ask the person to sign in again now. Resolves once they did, with a
   * fresh session and the token that names it; rejects with the
   * `reauthentication_required` refusal when they cancel, and at once when
   * nothing on the page can ask them (`<AppShell>`, a
   * `<ReauthenticateDialog>`, or a component of your own with
   * `prompt: true`). One request at a time: a second call waits on the same
   * sign-in.
   */
  reauthenticate: () => Promise<void>
  /**
   * Run `action`. When the server refuses it as `reauthentication_required`
   * (a sensitive action, and a sign-in older than it takes), ask the person
   * to sign in again, then run it once more and settle with that. A
   * cancelled sign-in rejects with the first refusal; any other failure
   * rejects as it came.
   */
  withReauthentication: <T>(action: () => Promise<T>) => Promise<T>
}

/** What a call says when nothing on the page can ask: what to add. */
const NO_PROMPT = '[nuxt-backend] This action needs the person to confirm it is them, and nothing on the page can ask. Put your pages in <AppShell>, which brings the dialog, or add <ReauthenticateDialog /> to your layout.'

/** The headers that mark a sign-in as a re-authentication of this browser's session. */
const MARKED = { headers: { [REAUTHENTICATE_HEADER]: '1' } }

/** How long the live connection may take to take up the new session's token before the action runs anyway. */
const TOKEN_WAIT_MS = 10_000

/**
 * After a confirmed sign-in, how often and how far apart the action is
 * tried again while it still reads the old token: the connection may not
 * have started taking up the new one when the session's refetch returns.
 */
const RETRIES = 6
const RETRY_DELAY_MS = 500

/**
 * Asks the person to confirm it is them before a sensitive action. It is the
 * client half of `requireRecentSignIn` and of the routes that take a recent
 * sign-in. A sensitive action refused as `reauthentication_required` goes
 * through `withReauthentication`. That opens `<ReauthenticateDialog>`, waits
 * for the person to sign in again and runs the action once more.
 *
 * The person signs in with a passkey first, or with a code to the account's
 * own address and then the authenticator app's, where the account has one.
 * `<AppShell>` brings the dialog, and the packaged settings components
 * render their own. In a layout without either, mount one yourself.
 *
 * Signing in again opens a new session for the same account. The server
 * refuses another account's passkey (`forbidden`, reason `other_account`)
 * and keeps the active workspace. It signs the old session out once every
 * code checked, so a person who cancels half way stays signed in. The flow
 * then refreshes the session and waits for the live connection to take up
 * the new token, so the retried action has the new sign-in. While the action
 * still has the old one, it is tried again a moment later, a few times.
 *
 * The state is the app's: every call reads the same `isRequired`, `step` and
 * `error`, so one dialog serves every action. A component that builds its
 * own dialog wires these to its markup and says `prompt: true`. With nothing
 * on the page to ask, `withReauthentication` rejects with a
 * `reauthentication_required` error that says what to add. The step actions
 * never reject, while `reauthenticate` and `withReauthentication` resolve or
 * reject.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { withReauthentication } = useReauthentication()
 * const { remove } = usePasskeys()
 *
 * // Asks the person to confirm it is them when their sign-in is too old.
 * const removePasskey = (id: string) => withReauthentication(() => remove(id))
 * </script>
 * ```
 */
export function useReauthentication(options: UseReauthenticationOptions = {}): UseReauthenticationReturn {
  const auth = useAuthSession()
  const state = coordinator()
  if (options.prompt) registerPrompt(state)
  const connection = inject(ConvexAuthStateKey, null)
  const lastMethod = useLastSignInState()
  // The app's, not the first caller's: it outlives the component that made it.
  const steps = state.steps ??= effectScope(true).run(stepState)!
  const { run, clearError, restart } = steps

  const email = computed(() => {
    const address = (auth.user.value as { email?: unknown } | null)?.email
    return typeof address === 'string' && address ? address : null
  })

  /**
   * Once signed in again: the new session, then the live connection on its
   * token (the session's change sets it off), so the action that runs next
   * carries the new sign-in.
   */
  async function confirmed(live: <T>(call: PromiseLike<T>) => Promise<T>, method: SignInMethod): Promise<void> {
    await live(auth.session.value.refetch())
    lastMethod.value = method
    await live(nextTick())
    if (connection?.isLoading.value) {
      await live(new Promise<void>((resolve) => {
        const timer = setTimeout(done, TOKEN_WAIT_MS)
        const stop = watch(() => connection.isLoading.value, (loading) => {
          if (!loading) done()
        })
        function done() {
          clearTimeout(timer)
          stop()
          resolve()
        }
      }))
    }
    settle(state, 'confirmed')
  }

  const withPasskey = () => run(async (live) => {
    unwrapAuth(await live(auth.client.signIn.passkey({ fetchOptions: MARKED })))
    await confirmed(live, 'passkey')
  })

  const sendCode = () => run(async (live) => {
    if (!email.value) throw backendError('unauthenticated')
    unwrapAuth(await live(auth.client.emailOtp.sendVerificationOtp({ email: email.value, type: 'sign-in', fetchOptions: MARKED })))
    state.otp.value = ''
    state.step.value = 'verify-code'
  })

  const verifyCode = () => run(async (live) => {
    if (!email.value) throw backendError('unauthenticated')
    const answer = unwrapAuth<unknown>(await live(auth.client.signIn.emailOtp({ email: email.value, otp: state.otp.value.trim(), fetchOptions: MARKED })))
    if (needsTwoFactor(answer)) state.step.value = 'two-factor'
    else await confirmed(live, 'email-otp')
  })

  const withBackupCode = computed({
    get: () => state.withBackupCode.value,
    set: (backup) => {
      state.withBackupCode.value = backup
      state.twoFactorCode.value = ''
      clearError()
    },
  })

  const verifyTwoFactor = () => run(async (live) => {
    const code = state.twoFactorCode.value.replace(/\s+/g, '')
    if (!code) throw backendError('invalid_input', { field: 'twoFactorCode', reason: 'required' })
    const { twoFactor } = auth.client
    const args = { code, fetchOptions: MARKED }
    const answer = await live(state.withBackupCode.value ? twoFactor.verifyBackupCode(args) : twoFactor.verifyTotp(args))
    unwrapAuth(answer)
    await confirmed(live, 'email-otp')
  })

  /** The refusal of a call nobody on the page can be asked about; development says it in the console too, where an app's own error text hides it. */
  function nobodyAsks(cause?: unknown): Error {
    if (import.meta.dev) console.warn(NO_PROMPT)
    return Object.assign(backendError('reauthentication_required', {}, NO_PROMPT), cause === undefined ? {} : { cause })
  }

  const reauthenticate = () => new Promise<void>((resolve, reject) => {
    // Nobody on the page can ask: refused at once, never left waiting.
    if (!canAsk(state)) {
      reject(nobodyAsks())
      return
    }
    state.waiting.push({ resolve, reject })
    if (!state.required.value) {
      clearError()
      startOver(state)
      state.required.value = true
    }
  })

  const wantsSignIn = (error: unknown) => getBackendError(error)?.code === 'reauthentication_required'

  /**
   * The action after a new sign-in: tried once more, and a moment later while
   * the connection still carries the old token, which reads as an old sign-in
   * or, where the action reads the session, as none: the new one ended it.
   * Any other outcome is final.
   */
  async function again<T>(action: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await action()
      }
      catch (stale) {
        if (attempt >= RETRIES || !(wantsSignIn(stale) || getBackendError(stale)?.code === 'unauthenticated')) throw stale
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
      }
    }
  }

  async function withReauthentication<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    }
    catch (refusal) {
      if (!wantsSignIn(refusal)) throw refusal
      // Nobody can ask: the same refusal, saying what the app is missing, with the server's as its cause.
      if (!canAsk(state)) throw nobodyAsks(refusal)
      try {
        await reauthenticate()
      }
      catch {
        throw refusal
      }
      return await again(action)
    }
  }

  return {
    isRequired: computed(() => state.required.value),
    step: state.step,
    email,
    otp: state.otp,
    twoFactorCode: state.twoFactorCode,
    withBackupCode,
    isPending: steps.isPending,
    error: steps.error,
    retryAfter: steps.retryAfter,
    withPasskey,
    sendCode,
    verifyCode,
    verifyTwoFactor,
    back: () => {
      restart()
      startOver(state)
    },
    clearError,
    cancel: () => settle(state, 'cancelled'),
    reauthenticate,
    withReauthentication,
  }
}
