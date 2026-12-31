import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef } from 'vue'
import type { WorkspacesView } from '../../../convex/auth/types'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export interface UsePermissionsReturn {
  /**
   * Whether the person may do this in the active workspace, or in the one
   * `workspaceId` names: a permission of the app's (`strips:write`) or one of
   * the package's (`billing:manage`). `false` while it is read, signed out and
   * for a name nobody declared, so what it shows stays hidden.
   */
  can: (permission: string, workspaceId?: string) => boolean
  /** Everything their role in the active workspace lets them do. */
  permissions: ComputedRef<string[]>
  /** `true` until the first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error. */
  isReady: ComputedRef<boolean>
  /** Why the read failed, or `null`. While it is set, `can` says no. */
  error: ComputedRef<BackendError | null>
}

/**
 * What the person may do in their workspace, live: a role changed for them,
 * or what the role holds, shows at once. It decides what the screen offers,
 * never what a person may do: the function behind a button names the same
 * `permission` and checks it again. It is the read `useWorkspace` makes, so
 * a page that uses both asks once.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { can } = usePermissions()
 * </script>
 * <template>
 *   <NuxtLink v-if="can('strips:write')" to="/strips/new">New strip</NuxtLink>
 * </template>
 * ```
 */
export function usePermissions(): UsePermissionsReturn {
  const api = useBackendNamespace<{ getWorkspaces?: FunctionReference<'query', 'public', Record<string, never>, WorkspacesView | null> }>('auth', 'usePermissions')
  const { signedOut, authLoading } = useSessionGate()
  const read = useLiveQuery(api.getWorkspaces, () => (signedOut.value ? 'skip' : {}))
  const heldIn = (workspaceId: string | undefined): string[] =>
    (signedOut.value ? undefined : read.data.value?.workspaces.find(({ id }) => id === workspaceId))?.permissions ?? []
  const permissions = computed(() => heldIn(read.data.value?.current?.id))
  const { isLoading, isReady, error } = combineState({ reads: [read], session: { isLoading: authLoading } })

  return {
    can: (permission, workspaceId) => (workspaceId === undefined ? permissions.value : heldIn(workspaceId)).includes(permission),
    permissions,
    isLoading,
    isReady,
    error,
  }
}
