import type { FunctionReference } from 'convex/server'
import { computed, shallowRef, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { OutgoingDelivery } from '../../../convex/webhooks/index'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useCursorPages } from '../../core/utils/cursor-pages'
import { useLiveQuery } from '../../core/utils/live-query'
import { deployed } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useReaderKey } from '../../core/utils/reader'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export type { OutgoingDelivery } from '../../../convex/webhooks/index'

/** A page of the log, as the read answers it. */
interface OutgoingDeliveryPage {
  page: OutgoingDelivery[]
  isDone: boolean
  continueCursor: string
}

/** The functions `backend/backend.ts` deploys. */
export interface UseWebhookDeliveriesApi {
  listWebhookDeliveries?: FunctionReference<'query', 'public', { endpointId: string, status?: OutgoingDelivery['status'], paginationOpts: { numItems: number, cursor: string | null } }, OutgoingDeliveryPage | null>
  getWebhookDelivery?: FunctionReference<'query', 'public', { id: string }, (OutgoingDelivery & { body: string }) | null>
  replayWebhookDelivery?: FunctionReference<'mutation', 'public', { id: string }, null>
  replayWebhookFailures?: FunctionReference<'mutation', 'public', { endpointId: string }, null>
}

export interface UseWebhookDeliveriesOptions {
  /** The webhook whose log to read (reactive); nothing is read without one. */
  webhookId: MaybeRefOrGetter<string | null | undefined>
  /** Only what stands so (reactive): `pending`, `delivered` or `failed`. Default: everything. */
  status?: MaybeRefOrGetter<OutgoingDelivery['status'] | undefined>
  /** Deliveries per page (reactive), at most 100. Default 10. */
  limit?: MaybeRefOrGetter<number | undefined>
  /** Override the injected `api.backend`. */
  api?: UseWebhookDeliveriesApi
}

export interface UseWebhookDeliveriesReturn {
  /** The page in view, newest first, live. `[]` when signed out and for a member who may not manage the webhooks; `undefined` while it is still being read. */
  deliveries: ComputedRef<OutgoingDelivery[] | undefined>
  /** The page in view, from 1. */
  page: ComputedRef<number>
  /** Whether an older page exists. */
  hasMore: ComputedRef<boolean>
  /** Whether a newer page exists. */
  hasPrevious: ComputedRef<boolean>
  /** The delivery whose text is read, by its id; `null` for none. */
  opened: ComputedRef<string | null>
  /** The text the opened delivery sends, as JSON. `undefined` while none is open and while it is read; `null` once the log holds it no more. */
  body: ComputedRef<string | null | undefined>
  /** Read the text of one delivery; `null` for none. */
  open: (id: string | null) => void
  /** `true` while the page in view is being read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the page in view was read without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while something is sent again. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the page could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** Show the next, older page once it is read (no-op on the last). */
  next: () => Promise<void>
  /** Show the previous, newer page once it is read (no-op on the first). */
  previous: () => Promise<void>
  /** Back to the first page, the newest deliveries. */
  reset: () => void
  /** Send one delivery again, whatever became of it. Refused (`not_ready`) while its webhook is off. */
  replay: (id: string) => Promise<void>
  /** Send again everything the log says failed. Refused (`not_ready`) while the webhook is off. */
  replayFailed: () => Promise<void>
}

/** The default page size, and the most the server returns. */
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 100

/**
 * What was sent to one webhook of the active workspace in the last 30 days,
 * a page at a time, for whoever manages the webhooks there
 * (`webhooks:manage`): where each delivery stands and how every try of it
 * ended. A delivery that failed can be sent again. Needs the `webhooks` key
 * of `defineBackend`.
 *
 * Reads never throw: a failed read shows in `error`. The actions reject on
 * failure and mirror it into `error`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const props = defineProps<{ webhookId: string }>()
 * const { deliveries, replay } = useWebhookDeliveries({ webhookId: () => props.webhookId, status: 'failed' })
 * </script>
 * <template>
 *   <p v-for="delivery in deliveries" :key="delivery.id">
 *     {{ delivery.type }} <button @click="replay(delivery.id)">Send again</button>
 *   </p>
 * </template>
 * ```
 */
export function useWebhookDeliveries(options: UseWebhookDeliveriesOptions): UseWebhookDeliveriesReturn {
  const api = useBackendNamespace<UseWebhookDeliveriesApi>('outgoing', 'useWebhookDeliveries', options.api)
  const { signedOut, authLoading } = useSessionGate()
  const reader = useReaderKey()
  const webhookId = computed(() => toValue(options.webhookId) ?? null)
  const status = computed(() => toValue(options.status))
  const limit = computed(() => Math.max(1, Math.min(Math.floor(toValue(options.limit) ?? DEFAULT_LIMIT), MAX_LIMIT)))

  // A cursor is a place in one listing: the webhook, the status, the page size and the reader.
  const pages = useCursorPages(() => JSON.stringify([webhookId.value, status.value, limit.value, reader.value]), () => list.data.value, () => list.isLoading.value)
  const list = useLiveQuery(api.listWebhookDeliveries, () => (signedOut.value || webhookId.value === null
    ? 'skip' as const
    : { endpointId: webhookId.value, ...(status.value ? { status: status.value } : {}), paginationOpts: { numItems: limit.value, cursor: pages.cursor.value } }))

  // Kept with its webhook: another one's log opens with nothing read.
  const reading = shallowRef<{ webhook: string | null, id: string } | null>(null)
  const opened = computed(() => (reading.value?.webhook === webhookId.value ? reading.value.id : null))
  const text = useLiveQuery(api.getWebhookDelivery, () => (signedOut.value || opened.value === null ? 'skip' as const : { id: opened.value }))

  const actions = useActions({ signedOut: () => signedOut.value })
  const state = combineState({ reads: [list], session: { isLoading: authLoading }, actions })
  const call = deployed('useWebhookDeliveries()', 'webhooks')
  const replayOne = api.replayWebhookDelivery && useMutation(api.replayWebhookDelivery)
  const replayAll = api.replayWebhookFailures && useMutation(api.replayWebhookFailures)

  return {
    deliveries: computed(() => {
      if (authLoading.value) return undefined
      if (signedOut.value || webhookId.value === null || !api.listWebhookDeliveries || list.data.value === null) return []
      return list.data.value?.page
    }),
    page: pages.page,
    hasMore: pages.hasMore,
    hasPrevious: pages.hasPrevious,
    opened,
    body: computed(() => (opened.value === null || text.data.value === undefined ? undefined : text.data.value?.body ?? null)),
    open: (id) => {
      reading.value = id === null ? null : { webhook: webhookId.value, id }
    },
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending: state.isPending,
    error: state.error,
    next: pages.next,
    previous: pages.previous,
    reset: pages.reset,
    replay: id => actions.run(async () => {
      await call(replayOne, 'replayWebhookDelivery')({ id })
    }),
    replayFailed: () => actions.run(async () => {
      if (webhookId.value !== null) await call(replayAll, 'replayWebhookFailures')({ endpointId: webhookId.value })
    }),
  }
}
