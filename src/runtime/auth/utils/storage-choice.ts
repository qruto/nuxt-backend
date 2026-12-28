import { whenever } from '@vueuse/core'
import { ref, shallowRef, watch, type Ref } from 'vue'
import { tryUseNuxtApp, useNuxtApp, useState } from '#imports'
import { LAST_SIGN_IN_COOKIE, type SignInMethod } from '../../../convex/core/constants.js'
import { choiceOwner, encodeChoice, parseStorage, STORAGE_COOKIE, STORAGE_COOKIE_MAX_AGE, storageFromCookieHeader, type StoragePurpose } from '../../../convex/auth/account/consent.js'
import { authRoute } from '../../core/utils/auth-route'

// What this browser chose for optional storage (the consent manager): a
// first-party cookie the page and the auth route both read. The browser reads
// `document.cookie` once; `writeStorageChoice` then updates both the cookie
// and the shared state. The server render never reads it: a page may be kept
// in a cache and served to other people, so it carries nobody's choice. The
// cookie is not strictly necessary itself, and it is exempt only because it
// stores the choice the person made about the rest.

/** The `useState` key that holds the cookie's value. */
export const STORAGE_CHOICE_STATE = 'backend:storage-choice'

/** The cookie's value in the browser, or `undefined` without one. */
function browserCookie(): string | undefined {
  return typeof document === 'undefined' ? undefined : storageFromCookieHeader(document.cookie)
}

/** Outside a Nuxt app's context (a unit test): a plain ref over the browser's cookie. */
const detached = ref<string | undefined>(undefined)
let detachedRead = false

/**
 * The raw value of this browser's choice, with whose it is
 * (`preferences,replay@visitor`; `allowedFor` reads it), or `undefined` when it never chose, and always on the server. Reactive: a
 * choice written through {@link writeStorageChoice} updates it. What a page
 * renders from it waits for `useHydrated`, as the server had none.
 */
export function useStorageChoice(): Ref<string | undefined> {
  if (!tryUseNuxtApp()) {
    if (!detachedRead) {
      detached.value = browserCookie()
      detachedRead = true
    }
    return detached
  }
  return useState<string | undefined>(STORAGE_CHOICE_STATE, browserCookie)
}

/** How many choices made on this page the ledger has not answered yet: until then it still says the choice before. */
const detachedSaving = ref(0)
export function useStorageSaving(): Ref<number> {
  return tryUseNuxtApp() ? useState<number>('backend:storage-saving', () => 0) : detachedSaving
}

/**
 * Whose browser this is, from the Better Auth session: the account signed
 * in, `null` signed out, `undefined` until the session is known. On an
 * administrator's visit it is the administrator, whose browser it stays.
 */
export function storageReader(state: { isPending: boolean, data: unknown } | undefined): string | null | undefined {
  const { session, user } = (state?.data ?? {}) as { session?: { userId?: string, impersonatedBy?: string | null }, user?: { id?: string } }
  return session?.impersonatedBy ?? user?.id ?? session?.userId ?? (state?.isPending ? undefined : null)
}

/**
 * {@link storageReader} for a plugin that runs on every page. The auth client
 * loads only for a choice that allows something and that no visitor made: the
 * others read the same whoever looks.
 */
export function useStorageReader(choice: Ref<string | undefined>): Ref<string | null | undefined> {
  const nuxtApp = useNuxtApp()
  const reader = shallowRef<string | null>()
  whenever(() => Boolean(choice.value && parseStorage(choice.value)?.length && choiceOwner(choice.value) !== 'visitor'), () => {
    import('./auth-session')
      .then(({ useAuthSession }) => nuxtApp.runWithContext(() => {
        const { session } = useAuthSession()
        watch(() => storageReader(session.value), (now) => {
          reader.value = now
        }, { immediate: true })
      }))
      .catch((cause: unknown) => {
        // Unknown stays unknown: nothing optional runs.
        if (import.meta.dev) console.error('[nuxt-backend] the session could not be read for the storage choice:', cause)
      })
  }, { immediate: true, once: true })
  return reader
}

/** A cookie as `document.cookie` takes it: its pair, then its attributes. */
function serialize(name: string, value: string, attributes: Record<string, string | number | true>): string {
  const pairs = Object.entries(attributes).map(([key, setting]) => (setting === true ? key : [key, setting].join('=')))
  return [[encodeURIComponent(name), encodeURIComponent(value)].join('='), ...pairs].join('; ')
}

/** Delete a cookie the browser holds, on the path it was set on. */
export function deleteBrowserCookie(name: string): void {
  if (typeof document === 'undefined') return
  const gone = { 'Max-Age': 0, 'Expires': 'Thu, 01 Jan 1970 00:00:00 GMT' }
  document.cookie = serialize(name, '', { ...gone, Path: '/' })
  // Better Auth's cookie sits on the auth route's path as well: the app's own, when it moved it.
  document.cookie = serialize(name, '', { ...gone, Path: authRoute(tryUseNuxtApp()?.$config ?? {}) })
}

/**
 * Keep the choice `userId` made (`null` signed out): the cookie, readable by
 * the page and by the auth route (never HttpOnly), for six months, and the
 * state `choice` holds (read in setup: a call after an `await` has no app to
 * find it in).
 * Withdrawing a purpose deletes what it stored: the last-sign-in-method
 * cookie, for `preferences`, which `lastMethod` holds the state of.
 */
export function writeStorageChoice(choice: Ref<string | undefined>, allowed: readonly StoragePurpose[], userId: string | null, lastMethod?: Ref<SignInMethod | null>): void {
  const value = encodeChoice(allowed, userId)
  choice.value = value
  if (typeof document === 'undefined') return
  const secure = typeof location !== 'undefined' && location.protocol === 'https:'
  document.cookie = serialize(STORAGE_COOKIE, value, { 'Max-Age': STORAGE_COOKIE_MAX_AGE, 'Path': '/', 'SameSite': 'Lax', ...(secure ? { Secure: true as const } : {}) })
  if (!allowed.includes('preferences')) {
    deleteBrowserCookie(LAST_SIGN_IN_COOKIE)
    if (lastMethod) lastMethod.value = null
  }
}
