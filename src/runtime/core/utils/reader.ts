import { computed, type ComputedRef, shallowRef } from 'vue'
import { useBetterAuth } from 'nuxt-convex-module/better-auth/client'

/**
 * How many times the connection took up a fresh token for another active
 * workspace (`useWorkspace`). The server answers an action for the token's
 * workspace, and the session may name the new one first: what an action read
 * before this moved may be the last workspace's, and is read again.
 *
 * @internal
 */
export const claimsRefreshed = shallowRef(0)

/**
 * Who reads, as one key: the signed-in account and its active workspace.
 * What the server scopes to the caller (a cursor, a page of the billing
 * provider's history) belongs to one reader: when the key changes, another
 * reader starts again from the first page. Must be called during setup.
 *
 * @internal
 */
export function useReaderKey(): ComputedRef<string> {
  const { session } = useBetterAuth()
  return computed(() => {
    const data = session?.value?.data as { user?: { id?: string }, session?: { activeOrganizationId?: string | null } } | null | undefined
    return `${data?.user?.id ?? ''}:${data?.session?.activeOrganizationId ?? ''}`
  })
}
