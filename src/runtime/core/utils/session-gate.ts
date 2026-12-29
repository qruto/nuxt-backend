import { computed, inject, type ComputedRef } from 'vue'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'

/** What a composable that reads for a signed-in person asks of the session. */
export interface SessionGate {
  /** Nobody is signed in: no session, one still being read, or an app without the auth integration. */
  signedOut: ComputedRef<boolean>
  /** The session is still being read (server rendering included): what it holds is unknown, not empty. */
  authLoading: ComputedRef<boolean>
}

/** The session's two answers, read through `inject` so a composable works without the auth integration too. */
export function useSessionGate(): SessionGate {
  const auth = inject(ConvexAuthStateKey, null)
  return {
    signedOut: computed(() => auth == null || !auth.isAuthenticated.value),
    authLoading: computed(() => auth != null && auth.isLoading.value),
  }
}
