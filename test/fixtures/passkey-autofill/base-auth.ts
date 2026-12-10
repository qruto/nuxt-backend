import { computed } from 'vue'
import { authClient } from '../../../src/runtime/auth/client/auth-client'

// The base module's session layer for the passkey autofill page, over the
// package's own Better Auth client (src/runtime/auth/client/auth-client.ts), which
// talks to the test's server on the page's own origin.

/** The base module's loader, as it resolves: the one client, already loaded here. */
export async function loadAuthClient() {
  return authClient
}

export function useBetterAuth() {
  const session = authClient.useSession()
  return {
    client: authClient,
    session,
    user: computed(() => session.value.data?.user ?? null),
    isAuthenticated: computed(() => Boolean(session.value.data)),
    isLoading: computed(() => session.value.isPending),
    fetchAccessToken: async () => null,
    authVersion: computed(() => session.value.data?.session.id ?? null),
  }
}
