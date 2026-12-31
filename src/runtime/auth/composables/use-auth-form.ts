import { computed, type ComputedRef, type MaybeRefOrGetter, onMounted, toValue, watch } from 'vue'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useAuthTitle } from '../components/auth-form'
import { preparePasskeyPrompt } from '../utils/passkey-prompt'
import { useLoginFlow, type UseLoginFlowReturn } from './use-login-flow'

export interface UseAuthFormOptions {
  /** The form's heading. Default: the `auth` labels' `title`, with the brand's name when the app config has one. */
  title?: MaybeRefOrGetter<string | undefined>
  /** Copy, over `appConfig.backend.labels.auth` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['auth']> | undefined>
  /** Gate emails before sending (`true` | `false` | custom message). Default: a basic shape check. */
  validateEmail?: (email: string) => boolean | string
  /** Called once the person is signed in. */
  onSignedIn?: () => void
}

export interface UseAuthFormReturn extends UseLoginFlowReturn {
  /** The form's heading. */
  title: ComputedRef<string>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** The form's words. */
  labels: UseLabelsReturn<'auth'>
}

/**
 * `<AuthForm>` without its markup: `useLoginFlow` as the form runs it, with
 * the form's heading and words. It opens on the way this browser last signed
 * in, and offers saved passkeys in the email field's autofill. In a browser
 * that cannot run a passkey, it skips the passkey offer.
 *
 * @example
 * ```ts
 * import { useAuthForm } from '#backend/headless'
 *
 * const { step, email, sendCode, errorText } = useAuthForm({ onSignedIn: () => navigateTo('/app') })
 * ```
 */
export function useAuthForm(options: UseAuthFormOptions = {}): UseAuthFormReturn {
  const labels = useLabels('auth', () => toValue(options.labels))
  const title = useAuthTitle(() => toValue(options.title), () => toValue(options.labels))
  const flow = useLoginFlow({
    validateEmail: options.validateEmail,
    autofill: true,
    preferLastMethod: true,
    onSuccess: () => options.onSignedIn?.(),
  })
  // The ceremony and the auth client, loaded before the tap, which then opens the prompt in its own task.
  onMounted(() => preparePasskeyPrompt())
  // An in-app browser or a plain-http origin has no WebAuthn: offering a
  // passkey there only ends in an error, so the form goes past the offer.
  watch([flow.step, flow.webAuthnSupported], ([step, supported]) => {
    if (step === 'passkey-offer' && supported === false) void flow.skipPasskey()
  })
  return Object.assign(flow, {
    title,
    errorText: computed(() => (flow.error.value ? labels.errorMessage(flow.error.value) : null)),
    labels,
  })
}
