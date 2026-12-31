import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { WorkspaceRole, WorkspaceRoles } from '../../../convex/auth/workspace-roles'
import { useLabels, valueLabel } from '../../core/composables/use-labels'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export type { WorkspaceRole } from '../../../convex/auth/workspace-roles'

/** The functions `backend/backend.ts` deploys. */
export interface WorkspaceRolesApi {
  listWorkspaceRoles?: FunctionReference<'query', 'public', Record<string, never>, WorkspaceRoles | null>
  createWorkspaceRole?: FunctionReference<'mutation', 'public', { name: string, permissions: string[] }, { id: string }>
  updateWorkspaceRole?: FunctionReference<'mutation', 'public', { id: string, name: string, permissions: string[] }, null>
  deleteWorkspaceRole?: FunctionReference<'mutation', 'public', { id: string }, null>
}

/** Something a role may let its holder do, as a page lists it. */
export interface RolePermissionView {
  /** The name code checks: `strips:write`. */
  name: string
  /** What a person reads, in their language. */
  label: string
  /** The lowest built-in role that has it. */
  role: 'member' | 'admin' | 'owner'
}

/** What a role is made of: what people call it, and what it lets its holder do. */
export interface WorkspaceRoleInput {
  /** Up to 40 characters, and no other role's of the workspace. */
  name: string
  permissions: string[]
}

export interface UseWorkspaceRolesOptions {
  /** `false` pauses the read, for a page that shows the roles only sometimes. */
  enabled?: MaybeRefOrGetter<boolean>
  /** Override the injected `api.backend`. */
  api?: WorkspaceRolesApi
}

export interface UseWorkspaceRolesReturn {
  /** The roles the active workspace made, the first made first, each with how many people have it. The built-in `owner`, `admin` and `member` are not among them. */
  roles: ComputedRef<WorkspaceRole[]>
  /** Everything a role may hold, in the order to list it: the app's permissions, then the package's. */
  permissions: ComputedRef<RolePermissionView[]>
  /** The roles the person may give a member or take away, the built-in ones first: none when they don't manage the members. */
  assignable: ComputedRef<string[]>
  /** How many roles the workspace may make: `0` in an app that turned them off, and until it is read. */
  max: ComputedRef<number>
  /** What people call a role: the name the workspace gave it, or the built-in one's word in the reader's language. */
  nameOf: (role: string) => string
  /** Make a role. Takes `roles:manage` and a recent sign-in: wrap it in `useReauthentication().withReauthentication`. It can hold only what the person's own role does. Resolves with its id; rejects on failure. */
  create: (role: WorkspaceRoleInput) => Promise<{ id: string }>
  /** Rename a role or change what it holds, at once for everyone who has it. Takes what `create` does. Rejects on failure. */
  update: (id: string, role: WorkspaceRoleInput) => Promise<void>
  /** Delete a role nobody has. Rejects while a member or an open invitation has it. */
  remove: (id: string) => Promise<void>
  /** `true` until the roles are first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the roles could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
}

/**
 * The roles the active workspace makes of its own, beside the built-in
 * owner, admin and member: a name and a list of permissions, such as a
 * "Bookkeeper" who only handles the payments. Any member reads them. Making
 * and changing one takes the `roles:manage` permission, and nobody gives a
 * role more than their own holds. Give one with
 * `useWorkspace().updateMemberRole(memberId, id)` or `invite({ email, role: id })`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { roles, create } = useWorkspaceRoles()
 * const { withReauthentication } = useReauthentication()
 * const addBookkeeper = () => withReauthentication(() => create({ name: 'Bookkeeper', permissions: ['billing:manage'] }))
 * </script>
 * <template>
 *   <p v-for="role in roles" :key="role.id">{{ role.name }}: {{ role.members }}</p>
 *   <button @click="addBookkeeper">Add a bookkeeper role</button>
 * </template>
 * ```
 */
export function useWorkspaceRoles(options: UseWorkspaceRolesOptions = {}): UseWorkspaceRolesReturn {
  const api = useBackendNamespace<WorkspaceRolesApi>('auth', 'useWorkspaceRoles', options.api)
  const { signedOut, authLoading } = useSessionGate()
  const labels = useLabels('settings')
  const read = useLiveQuery(api.listWorkspaceRoles, () => (signedOut.value ? 'skip' : {}), { enabled: () => toValue(options.enabled) ?? true })
  const runCreate = api.createWorkspaceRole ? useMutation(api.createWorkspaceRole) : null
  const runUpdate = api.updateWorkspaceRole ? useMutation(api.updateWorkspaceRole) : null
  const runRemove = api.deleteWorkspaceRole ? useMutation(api.deleteWorkspaceRole) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const answer = computed(() => (signedOut.value ? null : read.data.value ?? null))
  const roles = computed(() => answer.value?.roles ?? [])

  return {
    roles,
    permissions: computed(() => (answer.value?.permissions ?? []).map(({ name, label, role }) => ({ name, label: labels.lookup(label) ?? label, role }))),
    assignable: computed(() => answer.value?.assignable ?? []),
    max: computed(() => answer.value?.max ?? 0),
    nameOf: role => roles.value.find(({ id }) => id === role)?.name ?? valueLabel(labels, 'settings', 'members.roles', role),
    create: ({ name, permissions }) => actions.run(async () => {
      if (!runCreate) throw missingFunction('createWorkspaceRole', 'useWorkspaceRoles()')
      return runCreate({ name, permissions })
    }),
    update: (id, { name, permissions }) => actions.run(async () => {
      if (!runUpdate) throw missingFunction('updateWorkspaceRole', 'useWorkspaceRoles()')
      await runUpdate({ id, name, permissions })
    }),
    remove: id => actions.run(async () => {
      if (!runRemove) throw missingFunction('deleteWorkspaceRole', 'useWorkspaceRoles()')
      await runRemove({ id })
    }),
    ...combineState({ reads: [read], session: { isLoading: authLoading }, actions }),
  }
}
