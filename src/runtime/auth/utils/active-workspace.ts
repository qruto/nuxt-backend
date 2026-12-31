import { watch } from 'vue'
import type { AuthSession } from './auth-session'

type AuthClient = AuthSession['client']

/** The session and the workspace each client's backend token is for. */
const held = new WeakMap<AuthClient, { session: string, workspace: string | null }>()

/**
 * Follow the session's active workspace, which every tab of the browser
 * shares: `refreshClaim` runs once when it is another than the one this
 * tab's token names, however many components watch. A switch made here is
 * applied as it is made, so its action says so with the returned function. A
 * session that takes the place of another brings a token of its own.
 *
 * Must be called during component setup.
 */
export function useActiveWorkspace(auth: Pick<AuthSession, 'client' | 'session'>, refreshClaim: () => Promise<unknown>): (workspace: string) => void {
  const now = () => auth.session.value?.data?.session as { id: string, activeOrganizationId?: string | null } | undefined
  if (import.meta.client) {
    watch(() => [now()?.id, now()?.activeOrganizationId ?? null] as const, ([session, workspace]) => {
      if (!session) return
      const last = held.get(auth.client)
      held.set(auth.client, { session, workspace })
      if (last?.session === session && last.workspace !== workspace) void refreshClaim()
    }, { immediate: true, flush: 'sync' })
  }
  return (workspace) => {
    const session = now()?.id
    if (session) held.set(auth.client, { session, workspace })
  }
}
