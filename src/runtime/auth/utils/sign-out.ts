import { nextTick, onBeforeUnmount, type Ref, ref } from 'vue'
import { navigateTo, useNuxtApp, useRouter } from '#imports'
import { announcePolitely } from '../../core/a11y'
import { usePagePath } from '../../core/composables/use-page-path'
import type { UseLabelsReturn } from '../../core/composables/use-labels'
import { focusDropped, returnFocus } from '../../core/utils/focus-return'
import { useAuthSession } from './auth-session'

/** Signing this browser out from a control of the package's own. */
export interface SignOutControl {
  /** `true` while it runs. */
  isSigningOut: Ref<boolean>
  /** Why the last try failed, in words; `null` otherwise. */
  error: Ref<string | null>
  /** Sign out and go to the sign-in page. Resolves `true` once there; never rejects. */
  signOut: () => Promise<boolean>
}

/** Focus the page's main landmark when the control that was pressed left nothing focused: the next Tab starts in the page. */
async function focusPage(): Promise<void> {
  await nextTick()
  if (!focusDropped()) return
  const main = document.querySelector<HTMLElement>('main')
  if (!main) return
  if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1')
  returnFocus(main)
}

/**
 * Where a sign-out leads: the sign-in page. The control that was pressed goes
 * away with the session, so the outcome is spoken through the page-wide
 * announcer, and focus lands in that page once it has rendered (unless the
 * page took it). `t` are the shell's words.
 */
export function useSignedOutLanding(t: UseLabelsReturn<'shell'>['t']): () => Promise<void> {
  const login = usePagePath('login')
  const nuxtApp = useNuxtApp()
  const router = useRouter()
  return async () => {
    announcePolitely(t('account.signedOut'))
    const from = router.currentRoute.value.fullPath
    const stop = nuxtApp.hook('page:finish', () => {
      stop()
      void focusPage()
    })
    await navigateTo(login.value ?? '/')
    // Already there: no page renders, so none finishes.
    if (router.currentRoute.value.fullPath !== from) return
    stop()
    await focusPage()
  }
}

/** Sign out and land on the sign-in page, for the account menu and the consent dialog. `t` are the shell's words. */
export function useSignOut(t: UseLabelsReturn<'shell'>['t']): SignOutControl {
  const auth = useAuthSession()
  const land = useSignedOutLanding(t)
  const isSigningOut = ref(false)
  const error = ref<string | null>(null)
  let leaving = false
  onBeforeUnmount(() => {
    leaving = true
  })

  return {
    isSigningOut,
    error,
    async signOut() {
      if (isSigningOut.value) return false
      isSigningOut.value = true
      error.value = null
      try {
        await auth.signOut()
        await land()
        return true
      }
      catch {
        error.value = t('account.signOutFailed')
        return false
      }
      finally {
        if (!leaving) isSigningOut.value = false
      }
    },
  }
}
