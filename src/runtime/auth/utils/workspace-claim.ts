import { useConvex } from 'nuxt-convex-module/client'
import { claimsRefreshed } from '../../core/utils/reader'
import type { AuthSession } from './auth-session'

/**
 * What a change of the active workspace runs. The workspace is a claim of
 * the backend token: this refreshes the cached token, then re-authenticates
 * the live connection, so subscriptions run again for the new workspace
 * (the session id doesn't change on a switch, so nothing else would before
 * the token expires).
 *
 * Must be called during component setup.
 */
export function useWorkspaceClaim(auth: Pick<AuthSession, 'fetchAccessToken'>): () => Promise<void> {
  const convex = useConvex()
  return async () => {
    await auth.fetchAccessToken({ forceRefreshToken: true })
    convex.setAuth(auth.fetchAccessToken)
    // What is asked from here on waits for the new token.
    claimsRefreshed.value++
  }
}
