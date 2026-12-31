import { computed, type ComputedRef, type MaybeRefOrGetter, ref, type Ref, shallowRef, toValue, watch } from 'vue'
import { matchLocale, normalizeLocale } from '../../../convex/core/locale.js'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { type AppLanguage, useAppLanguages } from '../../core/utils/active-locale'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { useEmailPreferences, type UseEmailPreferencesReturn } from '../../email/composables/use-email-preferences'
import { useAuthSession } from '../utils/auth-session'
import { defaultValidateEmail } from '../utils/auth-steps'
import { type SettingsMessage, useSettingsMessage } from '../utils/settings-message'
import { useEmailChange, type UseEmailChangeReturn } from './use-email-change'
import { useWorkspace } from './use-workspace'

export interface UseProfileSettingsOptions {
  /** Gate the new email before any code is sent (`true` | `false` | custom message). Default: a basic shape check. */
  validateEmail?: (email: string) => boolean | string
  /** Copy, over `appConfig.backend.labels.profile` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['profile']> | undefined>
  /** Called once the address changed, with the new one. */
  onEmailChanged?: (email: string) => void
}

export interface UseProfileSettingsReturn {
  /** The signed-in account. */
  user: ComputedRef<Record<string, unknown> | null | undefined>
  /** Its app-wide role. */
  role: ComputedRef<string>
  /** The active workspace's name, or `null`. */
  workspaceName: ComputedRef<string | null>
  /** Up to two letters for an avatar, from the name or the address. */
  initials: ComputedRef<string>
  /** The display name being edited: the account's until the person types. */
  name: Ref<string>
  /** Whether the name is being saved. */
  isSavingName: ComputedRef<boolean>
  /** Save `name`. Resolves `false` while it already saves; rejects when it fails. */
  saveName: () => Promise<boolean>
  /** The address change, a step at a time: a step machine that never rejects. */
  emailChange: UseEmailChangeReturn
  /** The email topics the person chose. */
  preferences: UseEmailPreferencesReturn
  /** The languages the app offers. */
  languages: ComputedRef<AppLanguage[]>
  /** The person's language: the account's, else the one the app shows. */
  language: ComputedRef<string | undefined>
  /** Store a language on the account and switch the app to it. Rejects when it fails. */
  selectLanguage: (code: string) => Promise<void>
  /** What the last action left, in the reader's language: good news, or why it failed. */
  message: ComputedRef<SettingsMessage | null>
  /** Whether the email change refused `field` (`email`, `otp`): mark it invalid. */
  invalid: (field: string) => boolean
  /** `true` while the account, its workspace or its email topics are read. */
  isLoading: ComputedRef<boolean>
  /** `true` once all of them have been read. */
  isReady: ComputedRef<boolean>
  /** Whether the name is being saved, or a step of the email change runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, the address change's steps included, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** The component's words. */
  labels: UseLabelsReturn<'profile'>
}

/**
 * `<ProfileSettings>` without its markup: the name, the address change a
 * step at a time, the email topics and the language, with one message for
 * what the last action did.
 *
 * @example
 * ```ts
 * import { useProfileSettings } from '#backend/headless'
 *
 * const { name, saveName, emailChange, message } = useProfileSettings()
 * ```
 */
export function useProfileSettings(options: UseProfileSettingsOptions = {}): UseProfileSettingsReturn {
  const auth = useAuthSession()
  const workspace = useWorkspace()
  const preferences = useEmailPreferences()
  const labels = useLabels('profile', () => toValue(options.labels))
  const { t } = labels
  const { note, message } = useSettingsMessage()
  const failure = shallowRef<BackendError | null>(null)
  const savingName = ref(false)

  const name = ref('')
  // What the field was filled with, and for which account: it follows the
  // account's name until the person types, before the account has loaded
  // included, and another account's fills it anew.
  const filled: { id?: unknown, name: string } = { name: '' }
  watch(auth.user, (user) => {
    if (!user) return
    const typed = name.value !== filled.name && (filled.id === undefined || filled.id === user.id)
    filled.id = user.id
    if (typed) return
    filled.name = (user.name as string | undefined) ?? ''
    name.value = filled.name
  }, { immediate: true, flush: 'sync' })

  /** Say why an action failed, where every message goes, and keep it in `error`. */
  function fail(cause: unknown): BackendError {
    failure.value = failureOf(cause)
    note.value = { ok: false, text: () => labels.errorMessage(cause) }
    return failure.value
  }
  /** An action starts: the last message goes. */
  function begin(): void {
    note.value = null
    failure.value = null
  }

  // The person's language is the account's, which the emails read: the
  // picker shows it, and a pick stores it whether or not the app switches
  // (a pick of the language the app already shows switches nothing, so the
  // locale-sync plugin, which stores switches, never sees it).
  const languages = useAppLanguages()
  const language = computed(() =>
    matchLocale(auth.user.value?.locale as string | undefined, languages.available.value.map(entry => entry.code)) ?? languages.current.value)
  async function selectLanguage(code: string): Promise<void> {
    begin()
    try {
      const locale = normalizeLocale(code)
      if (locale && auth.user.value && normalizeLocale(auth.user.value.locale) !== locale) {
        await auth.updateUser({ locale })
        // The session carries the stored language before the app switches,
        // so the switch finds nothing left to store.
        await auth.session.value.refetch()
        note.value = { ok: true, text: () => t('languageSaved') }
      }
      await languages.select(code)
    }
    catch (cause) {
      fail(cause)
      throw cause
    }
  }

  async function saveName(): Promise<boolean> {
    if (savingName.value) return false
    begin()
    savingName.value = true
    try {
      const saved = name.value
      await auth.updateUser({ name: saved.trim() })
      filled.name = saved
      note.value = { ok: true, text: () => t('saved') }
      return true
    }
    catch (cause) {
      fail(cause)
      throw cause
    }
    finally {
      savingName.value = false
    }
  }

  const emailChange = useEmailChange({
    // The option when the app passes one, else the composable's own shape
    // check: read on every call, so an option that changes takes effect.
    validateEmail: email => (options.validateEmail ? options.validateEmail(email) : defaultValidateEmail(email)),
    onChanged: (email) => {
      note.value = { ok: true, text: () => t('changed', { email }) }
      options.onEmailChanged?.(email)
      emailChange.reset()
    },
  })
  // A step that failed says why where every other message goes.
  watch(emailChange.error, (cause) => {
    if (cause) fail(cause)
  })

  return {
    user: auth.user as ComputedRef<Record<string, unknown> | null | undefined>,
    role: auth.role,
    workspaceName: computed(() => workspace.current.value?.name ?? null),
    initials: computed(() =>
      ((auth.user.value?.name as string | undefined) ?? (auth.user.value?.email as string | undefined) ?? '?')
        .split(/[\s@]+/).filter(Boolean).slice(0, 2).map(part => part[0]!.toUpperCase()).join('')),
    name,
    isSavingName: computed(() => savingName.value),
    saveName,
    emailChange,
    preferences,
    languages: languages.available,
    language,
    selectLanguage,
    message,
    invalid: (field) => {
      const error = emailChange.error.value
      return error?.code === 'invalid_input' && (error.data as { field?: unknown }).field === field
    },
    isLoading: computed(() => auth.isLoading.value || workspace.isLoading.value || preferences.isLoading.value),
    isReady: computed(() => !auth.isLoading.value && workspace.isReady.value && preferences.isReady.value),
    isPending: computed(() => savingName.value || emailChange.isPending.value),
    error: computed(() => failure.value),
    errorText: computed(() => (failure.value ? labels.errorMessage(failure.value) : null)),
    labels,
  }
}
