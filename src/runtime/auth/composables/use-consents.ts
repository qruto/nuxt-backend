import type { FunctionReference } from 'convex/server'
import { computed, getCurrentInstance, inject, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { tryUseNuxtApp, useState } from '#imports'
import { useBetterAuth } from 'nuxt-convex-module/better-auth/client'
import { ConvexAuthStateKey, useMutation } from 'nuxt-convex-module/client'
import { AGE_KIND, allowedFor, choiceOwner, encodeChoice, encodeStorage, parseStorage, STORAGE_PURPOSES, type CookieChoice, type StoragePurpose } from '../../../convex/auth/account/consent.js'
import type { Consents, ConsentTerms } from '../../../convex/auth/account/index'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useHydrated } from '../../core/utils/hydrated'
import { useLiveQuery } from '../../core/utils/live-query'
import { combineState } from '../../core/utils/state'
import { useApiNamespace } from '../../core/utils/namespace'
import { useLastSignInState } from '../utils/last-sign-in'
import { storageReader, useStorageChoice, useStorageSaving, writeStorageChoice } from '../utils/storage-choice'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { useLabels } from '../../core/composables/use-labels'
import { missingFunction } from '../../core/utils/missing-function'

export type { Consents, ConsentTerms } from '../../../convex/auth/account/index'
export type { CookieChoice } from '../../../convex/auth/account/consent'

/** The consent functions `backend/backend.ts` deploys. */
export interface ConsentsApi {
  getConsents?: FunctionReference<'query', 'public', Record<string, never>, Consents | null>
  getConsentTerms?: FunctionReference<'query', 'public', Record<string, never>, ConsentTerms>
  grantConsent?: FunctionReference<'mutation', 'public', { kind: string, age?: number, source?: 'prompt' | 'settings' }, null>
  withdrawConsent?: FunctionReference<'mutation', 'public', { kind: string }, null>
  chooseStorage?: FunctionReference<'mutation', 'public', { purposes: string[], source?: 'prompt' | 'settings' }, null>
}

export interface UseConsentsOptions {
  /** Override the injected `api.backend`. */
  api?: ConsentsApi
}

/** One consent the person gave, as `consents` holds it. */
export interface ConsentState {
  /** The version they agreed to. */
  version: string
  /** When they agreed (epoch ms). */
  grantedAt: number
  /** `true` when that is the latest version the app declares. */
  current: boolean
}

/** One required consent of the app, as a sign-in form names it. */
export interface ConsentTerm {
  kind: string
  version: string
  /** The words that name it: the declaration's `title`, else the `consent.kinds` label for `terms` and `privacy`, else the kind in words. */
  title: string
  url?: string
}

/** One kind the person is asked about, as `<ConsentPrompt>` lists it. */
export interface ConsentAsk extends ConsentTerm {
  required: boolean
  /** `true` when they agreed to an earlier version: the document changed. */
  changed: boolean
}

export interface UseConsentsReturn {
  /**
   * What the signed-in person agreed to, by kind: its `version`, when
   * (`grantedAt`) and whether that is the latest version (`current`). A kind
   * they never agreed to, or withdrew, is absent. Empty when signed out and
   * while it is read.
   */
  consents: ComputedRef<Record<string, ConsentState | undefined>>
  /**
   * The required kinds not yet accepted at their latest version, with `age`
   * while the app's minimum age is unanswered. What `<ConsentPrompt>` asks.
   */
  missing: ComputedRef<string[]>
  /** The required kinds the app declares, for the agreement line of a sign-in form of your own. */
  terms: ComputedRef<ConsentTerm[]>
  /** The minimum age the app sets, else `null`. */
  minimumAge: ComputedRef<number | null>
  /**
   * The kinds the person is asked about now: `missing`, with their names,
   * versions and links, or the ones `kinds` names.
   */
  asks: (kinds?: readonly string[]) => ConsentAsk[]
  /**
   * Agree to a kind of the app's at its latest version. For `age`, pass the
   * `age` typed: it is checked against the minimum and never kept. Rejects on
   * failure (`invalid_input` on `kind`; `forbidden`, reason `under_age`;
   * `forbidden`, reason `impersonating` for an administrator acting as the
   * account). `source` says where it happened, on the ledger. Default: `prompt`
   * for `age`, `settings` for any other kind.
   */
  grant: (kind: string, options?: { age?: number, source?: 'prompt' | 'settings' }) => Promise<void>
  /** Withdraw an opt-in. A required kind can't be withdrawn (`invalid_input` on `kind`, reason `required`). Rejects on failure. */
  withdraw: (kind: string) => Promise<void>
  /** `true` while the consents or the terms are read. */
  isLoading: ComputedRef<boolean>
  /** `true` once both have been read. */
  isReady: ComputedRef<boolean>
  /** `true` while a grant, a withdrawal or a choice of storage runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the consents could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /**
   * The optional storage this browser asks about, by purpose: `true` once
   * allowed, `false` until then. Empty while the app uses only strictly
   * necessary storage (`appConfig.backend.consent.purposes` is empty), when
   * the consent manager is off and nothing renders. A signed-in person's
   * choice follows them from the ledger to a browser that has none, and
   * what they withdraw stops in every browser they are signed in to. A choice
   * made signed in is that account's alone: once they sign out, the browser
   * has none. One made signed out goes to the account signed in to next. Every
   * purpose reads `false` on the server and until the page has hydrated, so a
   * page kept in a cache shows nobody's choice.
   */
  storage: ComputedRef<CookieChoice>
  /**
   * Choose purposes of optional storage: the ones named are set, the rest
   * keep their value, so `allowStorage({ analytics: true })` leaves the others
   * as they are. Keeps the choice in a first-party cookie and, signed in, on
   * the ledger. A purpose that turns off deletes what it stored. Resolves
   * once saved; a failure to reach the ledger rejects, and the cookie stands.
   */
  allowStorage: (choice: CookieChoice) => Promise<void>
  /**
   * `true` while the consent manager is on and this browser has not chosen
   * yet. Never on the server or before the page has hydrated, and never while
   * an administrator visits an account: the choice is the account's own, and
   * they cannot make it.
   */
  isAsking: ComputedRef<boolean>
}

declare module '#app' {
  interface RuntimeNuxtHooks {
    /**
     * The browser's choice of optional storage was set or read back, told once
     * for each change: start an
     * integration that needs a purpose when it is `true`, and stop it when
     * it turns `false`, as every purpose does when the person who allowed it
     * signs out. Runs on the client only.
     */
    'backend:storage': (choice: CookieChoice) => void | Promise<void>
  }
}

/** A kind's name when nothing else names it: `gallery-rules` reads "gallery rules". */
function plain(kind: string): string {
  return kind.replace(/[-_]+/g, ' ')
}

/**
 * Whether a read's data is for the account signed in: a live query keeps the
 * last account's answer from the moment another signs in until its own
 * arrives. `account` names the one signed in, `null` while it is not known.
 */
function useOwnRead(data: Ref<unknown>, account: () => string | null): ComputedRef<boolean> {
  const heldBy = shallowRef<string | null>(null)
  watch(account, (now) => {
    heldBy.value ??= now
  }, { immediate: true, flush: 'sync' })
  watch(data, () => {
    heldBy.value = account()
  }, { flush: 'sync' })
  return computed(() => heldBy.value === null || account() === null || heldBy.value === account())
}

/**
 * What a signed-in person agreed to, and the consent manager for optional
 * storage. Declare the kinds in `defineBackend({ account: { consents } })`.
 * For a settings page of your own, read them here, and grant or withdraw
 * opt-ins. You can also read or change which optional storage this browser
 * allows. `<ConsentPrompt>` is built on it.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { consents, grant, withdraw, isPending } = useConsents()
 * </script>
 * <template>
 *   <label>
 *     <input type="checkbox" :checked="consents.gallery?.current" :aria-disabled="isPending || undefined"
 *       @change="consents.gallery?.current ? withdraw('gallery') : grant('gallery')">
 *     Show my strips in the public gallery
 *   </label>
 * </template>
 * ```
 */
export function useConsents(options: UseConsentsOptions = {}): UseConsentsReturn {
  // Quiet when the app has none: the consent manager rides on every page, and an app that never declared a consent has nothing to warn about.
  const api = options.api ?? useApiNamespace<ConsentsApi>('account') ?? {}
  const config = useBackendConfig()
  const { t } = useLabels('consent')
  const nuxtApp = tryUseNuxtApp()
  const state = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => state == null || !state.isAuthenticated.value)
  const { session } = useBetterAuth()
  const visiting = computed(() => Boolean((session?.value?.data?.session as { impersonatedBy?: unknown } | undefined)?.impersonatedBy))

  const read = useLiveQuery(api.getConsents, () => (signedOut.value ? 'skip' : {}))
  const termsRead = useLiveQuery(api.getConsentTerms, () => ({}))
  const grantCall = api.grantConsent ? useMutation(api.grantConsent) : null
  const withdrawCall = api.withdrawConsent ? useMutation(api.withdrawConsent) : null
  const chooseCall = api.chooseStorage ? useMutation(api.chooseStorage) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const failure = actions.error

  /** Whose browser this is: a choice of optional storage counts for them alone. */
  const reader = computed(() => storageReader(session?.value))
  const isOwn = useOwnRead(read.data, () => (reader.value === undefined ? null : [reader.value, visiting.value].join()))

  const view = computed(() => (signedOut.value || !isOwn.value ? null : read.data.value ?? null))
  const reading = combineState({ reads: [read, termsRead], session: { isLoading: computed(() => state != null && state.isLoading.value) } })

  const titleOf = (kind: string, title?: string): string => {
    if (title) return title
    // The two the package knows are labels, which an app overrides or translates; any other kind is named by its declaration.
    if (kind === 'terms' || kind === 'privacy') return t(`kinds.${kind}`)
    return plain(kind).replace(/^./, first => first.toUpperCase())
  }

  const terms = computed<ConsentTerm[]>(() => (termsRead.data.value?.terms ?? []).map(({ kind, version, url, title }) => ({
    kind,
    version,
    title: titleOf(kind, title),
    ...(url ? { url } : {}),
  })))

  const asks = (kinds?: readonly string[]): ConsentAsk[] => {
    const current = view.value
    if (!current) return []
    const wanted = kinds ?? current.missing.filter(kind => kind !== AGE_KIND)
    return current.consents
      .filter(consent => wanted.includes(consent.kind) && !consent.current)
      .map(consent => ({
        kind: consent.kind,
        version: consent.version,
        title: titleOf(consent.kind, consent.title),
        ...(consent.url ? { url: consent.url } : {}),
        required: consent.required,
        changed: consent.grantedVersion !== null,
      }))
  }

  // ── Optional storage ──────────────────────────────────────────────────

  /** The purposes this browser asks about: the app's, with `preferences` whenever another is. */
  const asked = computed<StoragePurpose[]>(() => {
    const declared = (config.consent?.purposes ?? []).filter((purpose): purpose is StoragePurpose => (STORAGE_PURPOSES as readonly string[]).includes(purpose))
    const withPreferences = declared.length > 0 && !declared.includes('preferences') ? [...declared, 'preferences' as const] : declared
    return STORAGE_PURPOSES.filter(purpose => withPreferences.includes(purpose))
  })

  const cookie = useStorageChoice()
  const saving = useStorageSaving()
  const lastSignIn = useLastSignInState()
  /** What the person allows here: their choice in the cookie, else (signed in) the ledger's choice from another browser. */
  const allowed = computed<StoragePurpose[] | null>(() => allowedFor(cookie.value, reader.value) ?? (visiting.value ? null : (view.value?.storage as StoragePurpose[] | null | undefined) ?? null))
  /** Whether a choice may still turn up: the session is not known yet, or its ledger is on the way. */
  const isUnsettled = computed(() => allowed.value === null && (reader.value === undefined
    || (reader.value !== null && !view.value && (state?.isLoading.value === true || read.isLoading.value))))

  const choiceOf = (purposes: StoragePurpose[] | null): CookieChoice => Object.fromEntries(asked.value.map(purpose => [purpose, purposes?.includes(purpose) ?? false]))
  const chosen = computed<CookieChoice>(() => choiceOf(allowed.value))
  const unanswered = computed(() => asked.value.length > 0 && allowed.value === null && !visiting.value && !isUnsettled.value)
  // What a page renders: the server knows no choice, so neither does the render that hydrates its page.
  const hydrated = getCurrentInstance() ? useHydrated() : ref(import.meta.client)
  const storage = computed<CookieChoice>(() => (hydrated.value ? chosen.value : choiceOf(null)))
  const isAsking = computed(() => hydrated.value && unanswered.value)

  // A choice made in another browser reaches this one, and a choice made
  // signed out reaches the ledger once the person signs in, and is that
  // account's from then on. Another account's choice reaches nobody. Where
  // both exist, only what both allow stays: a purpose withdrawn elsewhere
  // stops here too, and none declined here is turned on. Never an
  // administrator's browser, visiting.
  watch([view, cookie, saving, visiting, reader], ([current, value, unsaved, isVisiting, userId], [, , unsavedBefore]) => {
    if (!current || !userId || asked.value.length === 0 || unsaved > 0 || isVisiting) return
    const fromLedger = current.storage as StoragePurpose[] | null
    const theirs = allowedFor(value, userId)
    if (fromLedger === null) {
      // One made here, signed in, was sent as it was made.
      if (theirs === null || !chooseCall || unsavedBefore) return
      saving.value += 1
      writeStorageChoice(cookie, theirs, userId, lastSignIn)
      void chooseCall({ purposes: theirs, source: 'prompt' }).catch(() => {}).finally(() => {
        saving.value -= 1
      })
      return
    }
    // A choice that does not say whose it is may still only take away.
    const here = value && choiceOwner(value) === null ? parseStorage(value) : theirs
    const both = here === null ? fromLedger : here.filter(purpose => fromLedger.includes(purpose))
    if (value !== encodeChoice(both, userId)) writeStorageChoice(cookie, both, userId, lastSignIn)
  }, { immediate: true })

  // Integrations hear the choice: the client only.
  if (import.meta.client && nuxtApp) {
    // The choice last told on this page, shared by every call: each change is told once, and without one there is nothing to stop.
    const told = useState<string | null>('backend:storage-told', () => null)
    watch(() => (isUnsettled.value ? undefined : allowed.value && encodeStorage(allowed.value)), (now) => {
      if (now === undefined || now === told.value) return
      told.value = now
      void nuxtApp.callHook('backend:storage', chosen.value)
    }, { immediate: true })
  }

  const allowStorage = (choice: CookieChoice): Promise<void> => {
    const source = unanswered.value ? 'prompt' : 'settings'
    const next = STORAGE_PURPOSES.filter(purpose => asked.value.includes(purpose) && (purpose in choice ? choice[purpose] === true : chosen.value[purpose] === true))
    const save = !signedOut.value && chooseCall
    if (save) saving.value += 1
    writeStorageChoice(cookie, next, reader.value ?? null, lastSignIn)
    if (!save) return Promise.resolve()
    return run(async () => {
      await save({ purposes: next, source })
    }).finally(() => {
      saving.value -= 1
    })
  }

  return {
    consents: computed(() => Object.fromEntries((view.value?.consents ?? [])
      .filter(consent => consent.grantedVersion !== null)
      .map(consent => [consent.kind, { version: consent.grantedVersion!, grantedAt: consent.grantedAt!, current: consent.current }]))),
    missing: computed(() => view.value?.missing ?? []),
    terms,
    minimumAge: computed(() => termsRead.data.value?.minimumAge ?? view.value?.minimumAge ?? null),
    asks,
    grant: (kind, grantOptions = {}) => run(async () => {
      if (!grantCall) throw missingFunction('grantConsent', 'useConsents()')
      await grantCall({ kind, ...(grantOptions.age !== undefined ? { age: grantOptions.age } : {}), source: grantOptions.source ?? (kind === AGE_KIND ? 'prompt' : 'settings') })
    }),
    withdraw: kind => run(async () => {
      if (!withdrawCall) throw missingFunction('withdrawConsent', 'useConsents()')
      await withdrawCall({ kind })
    }),
    isLoading: reading.isLoading,
    isReady: reading.isReady,
    isPending,
    error: computed(() => (signedOut.value ? null : failure.value ?? read.error.value)),
    storage,
    allowStorage,
    isAsking,
  }
}
