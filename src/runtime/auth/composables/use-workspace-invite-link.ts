import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { InviteLink } from '../../../convex/auth/types'
import { usePagePath } from '../../core/composables/use-page-path'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { usePageOrigin } from '../../core/utils/page-origin'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export type { InviteLink } from '../../../convex/auth/types'

/** The functions `backend/backend.ts` deploys. */
export interface InviteLinkApi {
  getInviteLink?: FunctionReference<'query', 'public', Record<string, never>, InviteLink | null>
  createInviteLink?: FunctionReference<'mutation', 'public', { expiresIn?: number, maxUses?: number }, InviteLink>
  revokeInviteLink?: FunctionReference<'mutation', 'public', Record<string, never>, null>
}

export interface UseWorkspaceInviteLinkOptions {
  /** `false` pauses the read, for a page that shows the link only sometimes. */
  enabled?: MaybeRefOrGetter<boolean>
  /** Override the injected `api.backend`. */
  api?: InviteLinkApi
}

export interface UseWorkspaceInviteLinkReturn {
  /**
   * The active workspace's link, live: `none` before one is made, `active`,
   * `expired` or `used-up` with how many joined of how many, `off` in an app
   * without invite links. `null` for anyone but the workspace's owners and
   * admins, `undefined` while it is read.
   */
  link: ComputedRef<InviteLink | null | undefined>
  /** The address to share, `<origin>/join#<token>`, while the link is `active`; else `null`. */
  url: ComputedRef<string | null>
  /**
   * Make a link in place of the one before it, which stops working at once.
   * `expiresIn` (milliseconds) and `maxUses` choose less than the app's own
   * limits. Takes a recent sign-in: wrap it in
   * `useReauthentication().withReauthentication`. Rejects on failure.
   */
  create: (options?: { expiresIn?: number, maxUses?: number }) => Promise<InviteLink>
  /** Close the link: it lets nobody else in. Rejects on failure. */
  revoke: () => Promise<void>
  /** `true` until the link is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the link could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
}

/**
 * The active workspace's invite link, for its owners and admins: one
 * address to share, which lets anyone who opens it join as a member until
 * it expires or its places are taken. The packaged `/join` page is where it
 * leads. The token rides in the address's fragment, out of every server's
 * logs. Removing a member closes the link, so the person cannot come back
 * through it.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { link, url, create } = useWorkspaceInviteLink()
 * const { withReauthentication } = useReauthentication()
 * </script>
 * <template>
 *   <p v-if="link?.state === 'active'">{{ url }} ({{ link.uses }} of {{ link.maxUses }} joined)</p>
 *   <button v-else-if="link" @click="withReauthentication(() => create())">Invite with a link</button>
 * </template>
 * ```
 */
export function useWorkspaceInviteLink(options: UseWorkspaceInviteLinkOptions = {}): UseWorkspaceInviteLinkReturn {
  const api = useBackendNamespace<InviteLinkApi>('auth', 'useWorkspaceInviteLink', options.api)
  const { signedOut, authLoading } = useSessionGate()
  const read = useLiveQuery(api.getInviteLink, () => (signedOut.value ? 'skip' : {}), { enabled: () => toValue(options.enabled) ?? true })
  const runCreate = api.createInviteLink ? useMutation(api.createInviteLink) : null
  const runRevoke = api.revokeInviteLink ? useMutation(api.revokeInviteLink) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const joinPath = usePagePath('join')
  const origin = usePageOrigin()
  const link = computed<InviteLink | null | undefined>(() => {
    if (authLoading.value) return undefined
    return signedOut.value ? null : read.data.value
  })

  return {
    link,
    url: computed(() => (link.value?.state === 'active' && joinPath.value ? `${origin}${joinPath.value}#${link.value.token}` : null)),
    create: (limits = {}) => actions.run(async () => {
      if (!runCreate) throw missingFunction('createInviteLink', 'useWorkspaceInviteLink()')
      return runCreate(limits)
    }),
    revoke: () => actions.run(async () => {
      if (!runRevoke) throw missingFunction('revokeInviteLink', 'useWorkspaceInviteLink()')
      await runRevoke({})
    }),
    ...combineState({ reads: [read], session: { isLoading: authLoading }, actions }),
  }
}
