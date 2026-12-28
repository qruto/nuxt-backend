import { whenever } from '@vueuse/core'
import { shallowRef, watch, type Ref } from 'vue'
import { useNuxtApp } from '#imports'
import { choiceOwner, parseStorage } from '../../../convex/auth/account/consent.js'
import { storageReader } from './storage-choice'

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
