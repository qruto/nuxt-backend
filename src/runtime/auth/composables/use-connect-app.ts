import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, type MaybeRefOrGetter, onMounted, readonly, ref, type Ref, shallowRef, toValue, watch, type WritableComputedRef } from 'vue'
import { useAction, useMutation } from 'nuxt-convex-module/client'
import type { ConnectionReview } from '../../../convex/agents/index'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useActions } from '../../core/utils/actions'
import { type BackendError, isUnworded } from '../../core/utils/backend-error'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { leaveTo } from '../../core/utils/open-url'
import { useSessionGate } from '../../core/utils/session-gate'
import { useReauthentication } from './use-reauthentication'
import { useWorkspace } from './use-workspace'

/**
 * Where a request to connect stands: `loading` while it is checked, `ask`
 * while the person decides, `allowed` or `declined` once they did.
 * `returned` is a request this app can't give, which goes back to the
 * assistant once the person says so; `refused` one that is no good at all;
 * `error` one that could not be read, or ran out.
 */
export type ConnectAppState = 'loading' | 'ask' | 'returned' | 'refused' | 'allowed' | 'declined' | 'error'

/** The functions behind the consent page, which `backend/backend.ts` deploys once `defineBackend` has an `agents` key. */
export interface ConnectAppApi {
  reviewConnection?: FunctionReference<'action', 'public', { query: string }, ConnectionReview>
  approveConnection?: FunctionReference<'mutation', 'public', { requestId: string, workspaceId: string, permissions: string[] }, { url: string }>
  declineConnection?: FunctionReference<'mutation', 'public', { requestId: string }, { url: string | null }>
}

export interface UseConnectAppOptions {
  /** The request, as the query of the link the assistant opened. Default: the page's own. */
  query?: MaybeRefOrGetter<string | undefined>
  /** Copy, over `appConfig.backend.labels.connect` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['connect']> | undefined>
  /** Override the injected `api.backend`. */
  api?: ConnectAppApi
}

export interface UseConnectAppReturn {
  /** Where the request stands. */
  state: Readonly<Ref<ConnectAppState>>
  /** Who asks: the name the assistant gives itself, and the site that proves it, `null` for a name nobody checked. */
  app: ComputedRef<{ name: string, host: string | null } | null>
  /** Where the answer goes: a site, or a program on the person's own device (`local`). */
  redirect: ComputedRef<{ host: string, local: boolean } | null>
  /** What the person can allow in the workspace they picked, of what the assistant asked for: the permissions their own role holds there, each in the person's words. */
  permissions: ComputedRef<Array<{ name: string, label: string }>>
  /** The names of the permissions left on. All of them at first; the person turns off what they won't give. */
  granted: Ref<string[]>
  /** Whether the assistant asked for more than the person's role in that workspace holds. That part can't be allowed. */
  isWithheld: ComputedRef<boolean>
  /** The workspaces the person can connect it to. */
  workspaces: ComputedRef<Array<{ id: string, name: string }>>
  /** The workspace it will work in. Default: the active one. */
  workspaceId: WritableComputedRef<string>
  /** Why the request was refused, for `refused`. */
  refusal: ComputedRef<Extract<ConnectionReview, { kind: 'refused' }>['reason'] | null>
  /** `true` while the request is checked. */
  isLoading: ComputedRef<boolean>
  /** `true` once it was checked. */
  isReady: ComputedRef<boolean>
  /** Whether an answer is on its way. */
  isPending: ComputedRef<boolean>
  /** Which answer is on its way, or `null`. */
  answering: Readonly<Ref<'allow' | 'deny' | null>>
  /** Why the request could not be checked or answered, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /**
   * Allow it, then send the browser back to the assistant. A sign-in older
   * than ten minutes is asked for again first, through
   * `<ReauthenticateDialog>`. Resolves `false` with nothing to answer or
   * while an answer is on its way; rejects when it fails.
   */
  allow: () => Promise<boolean>
  /** Refuse it, then send the browser back to the assistant. Resolves `false` with nothing to answer or while an answer is on its way; rejects when it fails. */
  deny: () => Promise<boolean>
  /** Take a `returned` request back to the assistant. */
  goBack: () => void
  /** The component's words. */
  labels: UseLabelsReturn<'connect'>
}

/** Whether this failure ends the request: it ran out, or was answered elsewhere, so no second press can help. */
const isOver = (error: BackendError | null): boolean => error?.code === 'invalid_input' && error.data.reason === 'connect_expired'

/**
 * `<ConnectApp>` without its markup: an AI assistant's request to use the
 * app for the person, read from the link that opened the page, and the
 * person's answer. Nothing is connected until they allow it, and the browser
 * goes back to the assistant only once they answered.
 *
 * A page of your own says who asks (`app.host` is the proof; without one,
 * any program could use that name), what it may do, in which workspace, and
 * where the answer goes. Put a `<ReauthenticateDialog>` on it.
 *
 * @example
 * ```ts
 * import { useConnectApp } from '#backend/headless'
 *
 * const { state, app, permissions, granted, allow, deny } = useConnectApp()
 * ```
 */
export function useConnectApp(options: UseConnectAppOptions = {}): UseConnectAppReturn {
  const api = useBackendNamespace<ConnectAppApi>('agents', 'useConnectApp', options.api)
  const labels = useLabels('connect', () => toValue(options.labels))
  const { signedOut, authLoading } = useSessionGate()
  const { withReauthentication } = useReauthentication()
  const workspace = useWorkspace()
  const { error, isPending, run } = useActions()
  const state = ref<ConnectAppState>('loading')
  const review = shallowRef<ConnectionReview | null>(null)
  const answering = ref<'allow' | 'deny' | null>(null)
  const granted = ref<string[]>([])
  const picked = ref<string | null>(null)

  const runReview = api.reviewConnection ? useAction(api.reviewConnection) : null
  const runApprove = api.approveConnection ? useMutation(api.approveConnection) : null
  const runDecline = api.declineConnection ? useMutation(api.declineConnection) : null
  /** The request the person is asked about, while there is one. */
  const asked = computed(() => (review.value?.kind === 'ask' ? review.value : null))
  const known = computed(() => (review.value && review.value.kind !== 'refused' ? review.value : null))

  async function check(): Promise<void> {
    try {
      const answer = await run(async () => {
        if (!runReview) throw missingFunction('reviewConnection', 'useConnectApp()', 'agents')
        return runReview({ query: toValue(options.query) ?? window.location.search })
      })
      review.value = answer
      if (answer.kind === 'ask') granted.value = answer.permissions.map(permission => permission.name)
      state.value = answer.kind === 'return' ? 'returned' : answer.kind
    }
    catch {
      state.value = 'error'
    }
  }

  // Once, as the person: the request is checked for whoever is signed in, and each check spends one of their tries.
  onMounted(() => {
    let checked = false
    watch(() => !authLoading.value && !signedOut.value, (signedIn) => {
      if (!signedIn || checked) return
      checked = true
      void check()
    }, { immediate: true })
  })

  async function answer(action: 'allow' | 'deny', send: (requestId: string) => Promise<{ url: string | null }>): Promise<boolean> {
    if (!asked.value || state.value !== 'ask' || answering.value) return false
    const { requestId } = asked.value
    answering.value = action
    try {
      const { url } = await run(() => send(requestId))
      state.value = action === 'allow' ? 'allowed' : 'declined'
      if (url) leaveTo(url)
      return true
    }
    catch (cause) {
      if (isOver(error.value)) state.value = 'error'
      throw cause
    }
    finally {
      answering.value = null
    }
  }

  const workspaces = computed(() => (asked.value?.workspaces ?? []).map(({ id, name }) => ({ id, name })))
  const workspaceId = computed({
    get: () => {
      const wanted = picked.value ?? workspace.current.value?.id
      return (workspaces.value.find(({ id }) => id === wanted) ?? workspaces.value[0])?.id ?? ''
    },
    set: (id) => {
      picked.value = id
    },
  })

  /** What the person can give in the workspace they picked. */
  const givable = computed(() => asked.value?.workspaces.find(({ id }) => id === workspaceId.value)?.permissions ?? [])

  return {
    state: readonly(state),
    app: computed(() => known.value?.app ?? null),
    redirect: computed(() => known.value?.redirect ?? null),
    // A permission's label is plain text, or the key of a label of the app's.
    permissions: computed(() => (asked.value?.permissions ?? []).filter(({ name }) => givable.value.includes(name)).map(({ name, label }) => ({ name, label: labels.lookup(label) ?? label }))),
    granted,
    isWithheld: computed(() => (asked.value?.permissions.length ?? 0) > givable.value.length),
    workspaces,
    workspaceId,
    refusal: computed(() => (review.value?.kind === 'refused' ? review.value.reason : null)),
    isLoading: computed(() => state.value === 'loading'),
    isReady: computed(() => review.value !== null),
    isPending: computed(() => isPending.value && answering.value !== null),
    answering: readonly(answering),
    error,
    // Worded when it renders, so a locale switch rewords it; once, when the failure says no more than the sentence.
    errorText: computed(() => {
      if (!error.value) return null
      const why = labels.errorMessage(error.value)
      return isUnworded(error.value) || isOver(error.value) ? why : labels.t('failed', { message: why })
    }),
    allow: () => answer('allow', (requestId) => {
      if (!runApprove) throw missingFunction('approveConnection', 'useConnectApp()', 'agents')
      return withReauthentication(() => runApprove({ requestId, workspaceId: workspaceId.value, permissions: granted.value.filter(name => givable.value.includes(name)) }))
    }),
    deny: () => answer('deny', async (requestId) => {
      if (!runDecline) throw missingFunction('declineConnection', 'useConnectApp()', 'agents')
      return runDecline({ requestId })
    }),
    goBack: () => {
      if (review.value?.kind === 'return') leaveTo(review.value.url)
    },
    labels,
  }
}
