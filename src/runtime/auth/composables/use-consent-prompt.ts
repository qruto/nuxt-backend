import { computed, type ComputedRef, type MaybeRefOrGetter, onMounted, reactive, readonly, ref, type Ref, toValue, watch } from 'vue'
import { useRoute } from '#imports'
import { AGE_KIND, STORAGE_PURPOSES, type StoragePurpose } from '../../../convex/auth/account/consent.js'
import { LEGAL_PAGE_KEYS } from '../../../convex/auth/account/legal'
import { type LabelGroupOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { usePagePath } from '../../core/composables/use-page-path'
import type { BackendError } from '../../core/utils/backend-error'
import { useAuthSession } from '../utils/auth-session'
import { samePagePath } from '../utils/page-rules'
import { type ConsentAsk, useConsents, type UseConsentsReturn } from './use-consents'

export interface UseConsentPromptOptions {
  /** The consent kinds to ask for, by key. Default: every required kind not accepted at its latest version. */
  kinds?: MaybeRefOrGetter<readonly string[] | undefined>
  /** Copy, over `appConfig.backend.labels.consent` and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'consent'> | undefined>
  /** Called as each kind is accepted, so a failure part way through still reports the ones before it. */
  onGranted?: (kind: string) => void
}

export interface UseConsentPromptReturn {
  /** The consents, as `useConsents` reads them. */
  consents: UseConsentsReturn
  /** The kinds to ask for: none on the server, nor until the page has mounted. */
  asks: ComputedRef<ConsentAsk[]>
  /** Whether the account's age is asked for too. */
  needsAge: ComputedRef<boolean>
  /** Whether the question holds the page: a required kind, or the age. */
  isBlocking: ComputedRef<boolean>
  /** Whether the consents' question shows: something to ask, not put off with `dismiss`, and not on a legal page, which stays readable. */
  isShown: ComputedRef<boolean>
  /** Whether the storage question shows: it waits for the consents' one, and never shows on a legal page. */
  isStorageShown: ComputedRef<boolean>
  /** The optional storage purposes the question asks about. */
  purposes: ComputedRef<StoragePurpose[]>
  /** Which kinds the person ticked, by key. Nothing is ticked for them. */
  ticked: Record<string, boolean>
  /** The age typed. */
  age: Ref<string>
  /** Whether `submit` may go: every required kind ticked, and the age typed when it is asked for. */
  canSubmit: ComputedRef<boolean>
  /** `true` until the consents have been read in the browser: nothing is asked on the server. */
  isLoading: ComputedRef<boolean>
  /** `true` once they have been. */
  isReady: ComputedRef<boolean>
  /** Whether an answer is on its way. */
  isPending: Readonly<Ref<boolean>>
  /** Why the last answer could not be saved, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** Whether the age typed is not a valid one. An age under the minimum leaves it `false`: `error` is then `forbidden`, reason `under_age`. */
  isAgeInvalid: ComputedRef<boolean>
  /** Accept the ticked kinds, then the age. Resolves `false` when it may not go or while an answer is on its way; rejects when one fails. */
  submit: () => Promise<boolean>
  /** Allow or decline every storage purpose at once. Resolves `false` while an answer is on its way; rejects when it fails. */
  choose: (allow: boolean) => Promise<boolean>
  /** Put the question off for this page: "Later", where nothing required is asked. */
  dismiss: () => void
  /** The component's words. */
  labels: UseLabelsReturn<'consent'>
}

/**
 * `<ConsentPrompt>` without its markup: what the person still has to answer,
 * one question at a time. It asks for the consents they have not given at
 * their current version, and for the age when it was never answered. The
 * optional storage question comes after them.
 *
 * @example
 * ```ts
 * import { useConsentPrompt } from '#backend/headless'
 *
 * const { isShown, asks, ticked, submit } = useConsentPrompt()
 * ```
 */
export function useConsentPrompt(options: UseConsentPromptOptions = {}): UseConsentPromptReturn {
  const labels = useLabels('consent', () => toValue(options.labels))
  const consents = useConsents()

  // Nothing is asked on the server: the dialog needs the browser, and the
  // answer to "who is signed in" settles there.
  const mounted = ref(false)
  onMounted(() => {
    mounted.value = true
  })

  const asks = computed<ConsentAsk[]>(() => (mounted.value ? consents.asks(toValue(options.kinds)) : []))
  const needsAge = computed(() => {
    const kinds = toValue(options.kinds)
    return mounted.value && (kinds ? kinds.includes(AGE_KIND) : true) && consents.missing.value.includes(AGE_KIND)
  })
  const dismissed = ref(false)

  // The documents themselves are never covered by the question about them:
  // the four legal pages, and a page of the app's own a consent links to.
  const route = useRoute()
  const legalPages = LEGAL_PAGE_KEYS.map(key => usePagePath(key))
  const isLegalPage = computed(() => [...legalPages.map(page => page.value), ...[...consents.terms.value, ...asks.value].map(consent => consent.url)]
    .some(path => path != null && samePagePath(route.path, path)))

  const isAsking = computed(() => asks.value.length > 0 || needsAge.value)
  const isShown = computed(() => !dismissed.value && isAsking.value && !isLegalPage.value)
  const purposes = computed(() => Object.keys(consents.storage.value).filter((purpose): purpose is StoragePurpose => (STORAGE_PURPOSES as readonly string[]).includes(purpose)))

  const ticked = reactive<Record<string, boolean>>({})
  const age = ref('')
  // A tick is for the version on screen, by the person who sees it: one whose
  // question went (answered, or a newer version) goes too, and another
  // account starts with nothing ticked, typed or put off.
  const versions = computed(() => Object.fromEntries(asks.value.map(ask => [ask.kind, ask.version])))
  watch(versions, (now, before) => {
    for (const kind of Object.keys(before)) if (now[kind] !== before[kind]) ticked[kind] = false
  }, { flush: 'sync' })
  const auth = useAuthSession()
  watch(() => (auth.user.value as { id?: string } | null | undefined)?.id, (_now, before) => {
    if (!before) return
    for (const kind of Object.keys(ticked)) ticked[kind] = false
    age.value = ''
    dismissed.value = false
  }, { flush: 'sync' })
  const saving = ref(false)
  const canSubmit = computed(() => asks.value.every(ask => !ask.required || ticked[ask.kind]) && (!needsAge.value || age.value.trim() !== ''))

  /** Run an answer's calls, one answer at a time: `false` while another is on its way. */
  async function answering(calls: () => Promise<void>): Promise<boolean> {
    if (saving.value) return false
    saving.value = true
    try {
      await calls()
      return true
    }
    finally {
      saving.value = false
    }
  }

  return {
    consents,
    asks,
    needsAge,
    isBlocking: computed(() => asks.value.some(ask => ask.required) || needsAge.value),
    isShown,
    isStorageShown: computed(() => mounted.value && !isShown.value && consents.isAsking.value && purposes.value.length > 0 && !isLegalPage.value),
    purposes,
    ticked,
    age,
    canSubmit,
    isLoading: computed(() => !mounted.value || consents.isLoading.value),
    isReady: computed(() => mounted.value && consents.isReady.value),
    isPending: readonly(saving),
    error: consents.error,
    errorText: computed(() => (consents.error.value ? labels.errorMessage(consents.error.value) : null)),
    isAgeInvalid: computed(() => consents.error.value?.code === 'invalid_input' && consents.error.value.data.field === 'age'),
    submit: async () => canSubmit.value && answering(async () => {
      for (const ask of asks.value) {
        if (!ticked[ask.kind]) continue
        await consents.grant(ask.kind, { source: 'prompt' })
        options.onGranted?.(ask.kind)
      }
      if (needsAge.value) {
        await consents.grant(AGE_KIND, { age: Number(age.value.trim()) })
        options.onGranted?.(AGE_KIND)
        age.value = ''
      }
    }),
    choose: allow => answering(() => consents.allowStorage(Object.fromEntries(purposes.value.map(purpose => [purpose, allow])))),
    dismiss: () => {
      dismissed.value = true
    },
    labels,
  }
}
