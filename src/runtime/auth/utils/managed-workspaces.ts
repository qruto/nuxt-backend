import { computed, type ComputedRef, shallowRef, watch } from 'vue'
import { BILLING_MANAGER_ROLES } from '../../../convex/core/constants.js'
import { useWorkspace, type Workspace } from '../composables/use-workspace'
import { useAuthSession } from './auth-session'
import { hasAnyRole } from './roles'

/**
 * The workspaces whose billing the person manages (its owner, or an admin),
 * for a choice the server takes only those in. The workspace list names no
 * role, so each workspace is asked for the person's, while `wanted` and
 * only when there are several. One not answered yet, or whose read failed,
 * is left out.
 *
 * @internal
 */
export function useManagedWorkspaces(wanted: () => boolean): ComputedRef<Workspace[]> {
  const { client, user } = useAuthSession()
  const { workspaces } = useWorkspace()
  const roles = shallowRef<ReadonlyMap<string, string>>(new Map())

  const roleIn = async (id: string): Promise<[string, string]> => {
    const answer = await client.organization.getActiveMemberRole({ query: { organizationId: id } }).catch(() => null)
    return [id, answer?.data?.role ?? '']
  }

  // Asked again for another account, or another list of workspaces.
  watch(() => JSON.stringify(wanted() && workspaces.value.length > 1 ? [user.value?.id, ...workspaces.value.map(workspace => workspace.id)] : []), async (key, _, onCleanup) => {
    let stale = false
    onCleanup(() => (stale = true))
    roles.value = new Map()
    const [, ...ids] = JSON.parse(key) as string[]
    const answers = await Promise.all(ids.map(roleIn))
    if (!stale) roles.value = new Map(answers)
  }, { immediate: true })

  return computed(() => workspaces.value.filter(workspace => hasAnyRole(roles.value.get(workspace.id), BILLING_MANAGER_ROLES)))
}
