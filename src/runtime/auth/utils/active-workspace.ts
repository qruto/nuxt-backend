import { watch } from 'vue'
import type { AuthSession } from './auth-session'

type AuthClient = AuthSession['client']

/** The workspace each client's reads and backend token are for, and the session and account it was read from. */
const held = new WeakMap<AuthClient, { session: string, account: string, workspace: string | null }>()

/**
 * Follow the session's active workspace, which every tab of the browser
 * shares: `refetch` runs once when it is another than the one this tab
 * holds, however many components watch, and `refreshClaim` with it. A
 * switch made here is applied as it is made, so its action says so with the
 * returned function. A session that takes the place of another brings a
 * token of its own, so only the reads run again; another account's reads
 * are `useAccountReads`' to run.
 *
 * Must be called during component setup.
 */
export function useActiveWorkspace(auth: Pick<AuthSession, 'client' | 'session'>, { refetch, refreshClaim }: { refetch: () => Promise<unknown>, refreshClaim: () => Promise<unknown> }): (workspace: string) => void {
  const now = () => auth.session.value?.data?.session as { id: string, userId: string, activeOrganizationId?: string | null } | undefined
  if (import.meta.client) {
    watch(() => [now()?.id, now()?.activeOrganizationId ?? null] as const, ([session, workspace]) => {
      if (!session) return
      const last = held.get(auth.client)
      const account = now()!.userId
      held.set(auth.client, { session, account, workspace })
      if (!last || last.account !== account || last.workspace === workspace) return
      void refetch()
      if (last.session === session) void refreshClaim()
    }, { immediate: true, flush: 'sync' })
  }
  return (workspace) => {
    const session = now()
    if (session) held.set(auth.client, { session: session.id, account: session.userId, workspace })
  }
}
