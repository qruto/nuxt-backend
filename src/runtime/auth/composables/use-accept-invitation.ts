import { computed, type ComputedRef, type MaybeRefOrGetter, onMounted, readonly, ref, type Ref, shallowRef, toValue } from 'vue'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { type BackendError, failureOf, isUnworded } from '../../core/utils/backend-error'
import type { InvitationState } from '../components/workspaces/accept-invitation'
import { type InvitationDetails, useWorkspace } from './use-workspace'

export type { InvitationState } from '../components/workspaces/accept-invitation'

export interface UseAcceptInvitationOptions {
  /** The invitation's id. Default: the `id` query parameter of the page's URL. */
  invitationId?: MaybeRefOrGetter<string | undefined>
  /** Make the joined workspace the active one after accepting. Default `true`. */
  activate?: MaybeRefOrGetter<boolean | undefined>
  /** Copy, over `appConfig.backend.labels.invitation` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['invitation']> | undefined>
}

export interface UseAcceptInvitationReturn {
  /** Where the invitation stands: `loading`, `ready`, `accepted`, `declined`, `missing` (no id, or no such invitation) or `error`. */
  state: Readonly<Ref<InvitationState>>
  /** The invitation, once read: who invited the person to which workspace, in which role. */
  invitation: Readonly<Ref<InvitationDetails | null>>
  /** `true` while the invitation is read, in the browser. */
  isLoading: ComputedRef<boolean>
  /** `true` once the invitation has been read, or there is none to read; `false` when it could not be read. */
  isReady: ComputedRef<boolean>
  /** Whether an answer is on its way. */
  isPending: ComputedRef<boolean>
  /** Which answer is on its way, or `null`. */
  answering: Readonly<Ref<'accept' | 'decline' | null>>
  /** Why the invitation could not be read or answered, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language ("Something went wrong: …"), or `null`. */
  errorText: ComputedRef<string | null>
  /** Join the workspace. Resolves `false` with nothing to answer or while an answer is on its way; rejects when it fails. */
  accept: () => Promise<boolean>
  /** Turn the invitation down. Resolves `false` with nothing to answer or while an answer is on its way; rejects when it fails. */
  decline: () => Promise<boolean>
  /** The component's words. */
  labels: UseLabelsReturn<'invitation'>
}

/**
 * `<AcceptInvitation>` without its markup: the invitation the link names,
 * read in the browser, and the answers to it, one at a time.
 *
 * @example
 * ```ts
 * import { useAcceptInvitation } from '#backend/headless'
 *
 * const { state, invitation, accept } = useAcceptInvitation()
 * ```
 */
export function useAcceptInvitation(options: UseAcceptInvitationOptions = {}): UseAcceptInvitationReturn {
  const workspace = useWorkspace()
  const labels = useLabels('invitation', () => toValue(options.labels))
  const state = ref<InvitationState>('loading')
  const invitation = ref<InvitationDetails | null>(null)
  const failed = shallowRef<BackendError | null>(null)
  const answering = ref<'accept' | 'decline' | null>(null)

  const resolveId = (): string | null => {
    const id = toValue(options.invitationId)
    if (id) return id
    if (typeof window === 'undefined') return null
    return new URLSearchParams(window.location.search).get('id')
  }

  onMounted(async () => {
    const id = resolveId()
    if (!id) {
      state.value = 'missing'
      return
    }
    try {
      invitation.value = await workspace.getInvitation(id)
      state.value = invitation.value ? 'ready' : 'missing'
    }
    catch (error) {
      failed.value = failureOf(error)
      state.value = 'error'
    }
  })

  async function answer(action: 'accept' | 'decline'): Promise<boolean> {
    const current = invitation.value
    if (!current || answering.value) return false
    answering.value = action
    failed.value = null
    try {
      if (action === 'accept') await workspace.acceptInvitation(current.id, { activate: toValue(options.activate) ?? true })
      else await workspace.declineInvitation(current.id)
      state.value = action === 'accept' ? 'accepted' : 'declined'
      return true
    }
    catch (error) {
      failed.value = failureOf(error)
      state.value = 'error'
      throw error
    }
    finally {
      answering.value = null
    }
  }

  // Worded when it renders, so a locale switch rewords it; once, when the failure says no more than the sentence.
  const errorText = computed(() => {
    if (!failed.value) return null
    const why = labels.errorMessage(failed.value)
    return isUnworded(failed.value) ? why : labels.t('failed', { message: why })
  })

  return {
    state: readonly(state),
    invitation: readonly(invitation) as Readonly<Ref<InvitationDetails | null>>,
    isLoading: computed(() => state.value === 'loading'),
    isReady: computed(() => invitation.value !== null || state.value === 'missing'),
    isPending: computed(() => answering.value !== null),
    answering: readonly(answering),
    error: computed(() => failed.value),
    errorText,
    accept: () => answer('accept'),
    decline: () => answer('decline'),
    labels,
  }
}
