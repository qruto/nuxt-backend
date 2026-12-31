import { computed, type ComputedRef, type MaybeRefOrGetter, onMounted, readonly, ref, type Ref, toValue } from 'vue'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useDialogTurn } from '../utils/reauthentication'
import { useReauthentication, type UseReauthenticationReturn } from './use-reauthentication'

export interface UseReauthenticateDialogOptions {
  /** Copy, over `appConfig.backend.labels.reauthenticate` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['reauthenticate']> | undefined>
}

export interface UseReauthenticateDialogReturn extends UseReauthenticationReturn {
  /** Whether this dialog is the one open: a sign-in is asked for, and no dialog mounted before it speaks for it. */
  isOpen: ComputedRef<boolean>
  /** How the last request ended: `confirmed`, `cancelled`, or `null` while none has. */
  outcome: () => 'confirmed' | 'cancelled' | null
  /** Whether this browser can run a passkey ceremony: `null` until the page has mounted. */
  passkeys: Readonly<Ref<boolean | null>>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** The dialog's words. */
  labels: UseLabelsReturn<'reauthenticate'>
}

/**
 * `<ReauthenticateDialog>` without its markup: `useReauthentication` as the
 * dialog runs it, with the dialog's words. Of several dialogs on a page,
 * only the one whose turn it is opens. It also says whether this browser can
 * use a passkey.
 *
 * @example
 * ```ts
 * import { useReauthenticateDialog } from '#backend/headless'
 *
 * const { isOpen, step, withPasskey, sendCode, cancel } = useReauthenticateDialog()
 * ```
 */
export function useReauthenticateDialog(options: UseReauthenticateDialogOptions = {}): UseReauthenticateDialogReturn {
  const labels = useLabels('reauthenticate', () => toValue(options.labels))
  const reauth = useReauthentication()
  const turn = useDialogTurn()
  // Read after mount, so the server render and the first client render agree.
  const passkeys = ref<boolean | null>(null)
  onMounted(() => {
    passkeys.value = typeof window.PublicKeyCredential === 'function'
  })
  return Object.assign(reauth, {
    isOpen: computed(() => turn.active.value && reauth.isRequired.value),
    outcome: turn.outcome,
    passkeys: readonly(passkeys),
    errorText: computed(() => (reauth.error.value ? labels.errorMessage(reauth.error.value) : null)),
    labels,
  })
}
