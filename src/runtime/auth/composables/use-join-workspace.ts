import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, type MaybeRefOrGetter, ref, toValue, watch } from 'vue'
import { useRouter } from '#imports'
import { useMutation } from 'nuxt-convex-module/client'
import type { InviteLinkPreview } from '../../../convex/auth/types'
import { keepInvite } from '../../access/utils/kept-invite'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { usePagePath } from '../../core/composables/use-page-path'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { onPageOpen } from '../../core/utils/page-open'
import { useSessionGate } from '../../core/utils/session-gate'
import { tabKeep, takeFragment } from '../../core/utils/tab-keep'
import type { JoinWorkspaceState } from '../components/workspaces/join-workspace'
import { useWorkspaceClaim } from '../utils/workspace-claim'
import { unwrapAuth } from '../utils/auth-result'
import { useAuthSession } from '../utils/auth-session'

export type { JoinWorkspaceState } from '../components/workspaces/join-workspace'

/** The functions `backend/backend.ts` deploys. */
interface JoinApi {
  previewInviteLink?: FunctionReference<'query', 'public', { token: string }, InviteLinkPreview | null>
  joinWorkspace?: FunctionReference<'mutation', 'public', { token: string }, { workspaceId: string, joined: boolean }>
}

/** The link's token between the page and the sign-in that comes back to it: in the tab, never in an address. */
const kept = tabKeep('nuxt-backend:join')

export interface UseJoinWorkspaceOptions {
  /** The link's token. Default: the address's fragment (`/join#<token>`), taken off the address and kept for the tab. */
  token?: MaybeRefOrGetter<string | undefined>
  /** Copy, over `appConfig.backend.labels.invitation` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['invitation']> | undefined>
}

export interface UseJoinWorkspaceReturn {
  /**
   * Where the link stands: `loading`, `ready` (it can be used), `joined`,
   * `member` (the person was in the workspace already), `closed` (no such
   * link, or it expired or its places are taken: `reason` says which) or
   * `error` (it could not be read).
   */
  state: ComputedRef<JoinWorkspaceState>
  /** The workspace the link leads to, once read. */
  workspace: ComputedRef<InviteLinkPreview['workspace'] | null>
  /** Why a `closed` link lets nobody in, or `null`. */
  reason: ComputedRef<'missing' | 'expired' | 'used-up' | null>
  /** Where a signed-out person signs in to join, coming back here after; `null` once signed in, or with the sign-in page turned off. */
  signInTo: ComputedRef<string | null>
  /** `true` while the link is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the link has been read without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the link could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** Join the workspace and make it the active one. Resolves `false` with nothing to join or while an action runs; rejects when it fails. */
  join: () => Promise<boolean>
  /** Make the workspace the active one, for a person who is in it. Resolves `false` with none to open or while an action runs; rejects when it fails. */
  open: () => Promise<boolean>
  /** The component's words. */
  labels: UseLabelsReturn<'invitation'>
}

/**
 * `<JoinWorkspace>` without its markup: the workspace an invite link leads
 * to, for anyone who holds it, the way to sign in, and joining it. The
 * token leaves the address as the page opens and the tab keeps it through
 * the sign-in, which also carries it as the invitation a new account needs
 * while the app is closed.
 *
 * @example
 * ```ts
 * import { useJoinWorkspace } from '#backend/headless'
 *
 * const { state, workspace, signInTo, join } = useJoinWorkspace()
 * ```
 */
export function useJoinWorkspace(options: UseJoinWorkspaceOptions = {}): UseJoinWorkspaceReturn {
  const api = useBackendNamespace<JoinApi>('auth', 'useJoinWorkspace')
  const labels = useLabels('invitation', () => toValue(options.labels))
  const auth = useAuthSession()
  const { signedOut, authLoading } = useSessionGate()
  const refreshClaim = useWorkspaceClaim(auth)
  const router = useRouter()
  const loginPath = usePagePath('login')
  const joinPath = usePagePath('join')
  const runJoin = api.joinWorkspace ? useMutation(api.joinWorkspace) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const hasJoined = ref(false)

  // The server cannot read the fragment: nothing is known before the page opens in the browser.
  const isOpen = ref(false)
  const taken = ref<string | null>(null)
  onPageOpen(() => {
    if (!toValue(options.token)) {
      const fresh = takeFragment(router)
      if (fresh) kept.keep(fresh)
      taken.value = kept.read()
    }
    isOpen.value = true
  })
  const token = computed(() => toValue(options.token) || taken.value)
  const read = useLiveQuery(api.previewInviteLink, () => (isOpen.value && token.value ? { token: token.value } : 'skip'))
  const preview = computed(() => read.data.value ?? null)
  const settling = computed(() => !isOpen.value || authLoading.value || read.isLoading.value)

  const state = computed<JoinWorkspaceState>(() => {
    if (hasJoined.value) return 'joined'
    if (settling.value) return 'loading'
    if (read.error.value) return 'error'
    if (preview.value?.member) return 'member'
    return preview.value?.status === 'valid' ? 'ready' : 'closed'
  })
  // A new account needs an invitation while the app is closed, and the link is one: the sign-in hands it over.
  watch(() => state.value === 'ready' && signedOut.value, (needed) => {
    if (needed && token.value) keepInvite(token.value)
  }, { immediate: true })

  /** Make the workspace the session's active one, unless it is. */
  async function activate(workspaceId: string): Promise<void> {
    const session = auth.session.value?.data?.session as { activeOrganizationId?: string | null } | undefined
    if (session?.activeOrganizationId === workspaceId) return
    unwrapAuth(await auth.client.organization.setActive({ organizationId: workspaceId }))
    await refreshClaim()
  }

  async function join(): Promise<boolean> {
    if (state.value !== 'ready' || signedOut.value || actions.isPending.value) return false
    await actions.run(async () => {
      if (!runJoin) throw missingFunction('joinWorkspace', 'useJoinWorkspace()')
      const { workspaceId } = await runJoin({ token: token.value! })
      hasJoined.value = true
      // The person is in either way: a switch that fails here is made again as they open the workspace.
      await activate(workspaceId).catch(() => undefined)
    })
    return true
  }

  async function open(): Promise<boolean> {
    const target = preview.value?.workspace
    if (!target || !['joined', 'member'].includes(state.value) || actions.isPending.value) return false
    await actions.run(() => activate(target.id))
    return true
  }

  const error = computed(() => actions.error.value ?? read.error.value)
  return {
    state,
    workspace: computed(() => preview.value?.workspace ?? null),
    reason: computed(() => {
      if (state.value !== 'closed') return null
      const status = preview.value?.status
      return status === 'expired' || status === 'used-up' ? status : 'missing'
    }),
    signInTo: computed(() => (signedOut.value && loginPath.value ? `${loginPath.value}?redirect=${encodeURIComponent(joinPath.value ?? router.currentRoute.value.path)}` : null)),
    isLoading: computed(() => state.value === 'loading'),
    isReady: computed(() => state.value !== 'loading' && state.value !== 'error'),
    isPending: actions.isPending,
    error,
    errorText: computed(() => (error.value ? labels.errorMessage(error.value) : null)),
    join,
    open,
    labels,
  }
}
