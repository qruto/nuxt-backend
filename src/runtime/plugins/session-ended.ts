// The `backend:session-ended` hook is typed beside the watch (../utils/session-end), which this file loads.
import { defineNuxtPlugin, useRouter, useRuntimeConfig } from '#imports'
import { onFirstGuardedPage, signInPath } from '../auth/utils/page-rules'

/**
 * Sends a person to the sign-in page, with `?redirect=` back, when their
 * session ends while they are on a page `definePageMeta({ auth })` guards: a
 * sign-out in another tab, or a session revoked from another device. The
 * page guard only runs on a navigation, so without this a page would keep
 * rendering for someone who is no longer signed in. Always on; the
 * cancellable `backend:session-ended` hook changes where they go, or keeps
 * them on the page.
 *
 * It loads the auth client and the watch only once a guarded page is open:
 * a public page (a landing page, the docs) never pays for them here.
 */
export default defineNuxtPlugin({
  name: 'nuxt-backend:session-ended',
  setup(nuxtApp) {
    const router = useRouter()
    const loginPath = signInPath((useRuntimeConfig().public.backend as { pages?: { login?: string | false } } | undefined)?.pages)
    onFirstGuardedPage(router, () => {
      Promise.all([import('../auth/utils/auth-session'), import('../auth/utils/session-end'), import('../auth/utils/local-sign-out')])
        .then(([{ useAuthSession }, { watchSessionEnd }, { settledSessionKey }]) => nuxtApp.runWithContext(() => {
          const { session } = useAuthSession()
          watchSessionEnd(nuxtApp, {
            router,
            session: () => settledSessionKey(session.value),
            loginPath,
          })
        }))
        .catch((cause: unknown) => {
          // A chunk that failed to load leaves the page as it was: the next
          // navigation's middleware still guards it.
          if (import.meta.dev) console.error('[nuxt-backend] the session-ended watch could not start:', cause)
        })
    })
  },
})
