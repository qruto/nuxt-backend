import { computed, hasInjectionContext, inject, type ComputedRef } from 'vue'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { useHydrated } from './hydrated'

/** Whether the client holds the session's token, as the calling component may render it. */
export interface AuthState {
  /** The session is still being read. True on the server, so also while the browser takes over the server's HTML. */
  isLoading: ComputedRef<boolean>
  isAuthenticated: ComputedRef<boolean>
}

/**
 * The state of the client's session, or `null` in an app without the auth
 * integration. Every packaged composable reads it here: a visitor known to
 * be signed out reads as loading until the calling component has hydrated,
 * because the server could not know, so its first render is the server's.
 */
export function useAuthState(): AuthState | null {
  const auth = hasInjectionContext() ? inject(ConvexAuthStateKey, null) : null
  if (!auth) return null
  const hydrated = useHydrated()
  return {
    isLoading: computed(() => auth.isLoading.value || (!hydrated.value && !auth.isAuthenticated.value)),
    isAuthenticated: computed(() => auth.isAuthenticated.value),
  }
}

/** What a composable that reads for a signed-in person asks of the session. */
export interface SessionGate {
  /** Nobody is signed in: no session, one still being read, or an app without the auth integration. */
  signedOut: ComputedRef<boolean>
  /** The session is still being read (server rendering included): what it holds is unknown, not empty. */
  authLoading: ComputedRef<boolean>
}

/** The session's two answers, so that a composable works without the auth integration too. */
export function useSessionGate(): SessionGate {
  const auth = useAuthState()
  return {
    signedOut: computed(() => auth == null || !auth.isAuthenticated.value),
    authLoading: computed(() => auth != null && auth.isLoading.value),
  }
}
