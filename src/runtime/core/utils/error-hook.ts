import { toRaw } from 'vue'
import { tryUseNuxtApp } from '#imports'
import type { BackendError } from './backend-error'

/** What the `backend:error` hook receives. */
export interface BackendErrorContext {
  /** The failure, as the composable's `error` holds it. */
  error: BackendError
  /** What the call threw, as it threw it. */
  cause: unknown
}

declare module '#app' {
  interface RuntimeNuxtHooks {
    /**
     * A composable's action failed: the same failure its `error` holds and
     * its promise rejects with. One place for an app-wide toast or an error
     * report. Reads never call it, not even one a composable runs as an
     * action (`useWorkspace().getInvitation`), and neither do the step
     * machines (`useLoginFlow`, `useEmailChange`) for the calls they make,
     * since they show their own `error`.
     */
    'backend:error': (context: BackendErrorContext) => void | Promise<void>
  }
}

/**
 * The errors the hook has heard of: an action that runs another (a form's
 * submit calling a composable's action) fails with the same error twice,
 * and the hook hears it once.
 */
const reported = new WeakSet<object>()

/**
 * The calling app's `backend:error` hook, as a function that tells its
 * listeners of a failure, once per error; a listener's own failure never
 * replaces the action's. Read in `setup`, where the app is found.
 */
export function useErrorHook(): (error: BackendError, cause: unknown) => void {
  const nuxtApp = tryUseNuxtApp()
  return (error, cause) => {
    if (typeof cause === 'object' && cause !== null) {
      if (reported.has(cause)) return
      reported.add(cause)
    }
    const context = { error: toRaw(error), cause: toRaw(cause) }
    void nuxtApp?.callHook('backend:error', context)?.catch((listenerError: unknown) => {
      if (import.meta.dev) console.warn('[nuxt-backend] A backend:error listener threw:', listenerError)
    })
  }
}
