import type { FunctionArgs, FunctionReference, FunctionReference_future, FunctionReturnType } from 'convex/server'
import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery, warnSubjectFirst } from '../../core/utils/live-query'

export interface UseWorkflowStatusReturn<Query extends FunctionReference<'query'> | FunctionReference_future<'query'>> {
  /** The status your query returns: `undefined` until the first read lands, while paused, and after a failed read. */
  data: ComputedRef<FunctionReturnType<Query> | undefined>
  /** `true` until the first read for the current id lands; `false` while paused. */
  isLoading: ComputedRef<boolean>
  /** `true` once the read for the current id has landed without an error, telling "nothing yet" from "nothing"; at once while no id is given. */
  isReady: ComputedRef<boolean>
  /** Why the read failed, or `null`. */
  error: ComputedRef<BackendError | null>
}

/**
 * Reactively track a durable {@link https://www.convex.dev/components/workflow |
 * Workflow}'s status. Pass a query that takes `{ workflowId }` (wrapping
 * `workflow.status`) and the id to watch (a value, ref or getter); the
 * subscription pauses while the id is `null`, `undefined` or blank and updates live as the workflow progresses. It never throws: a
 * failed read shows in `error`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { useWorkflowStatus } from '#imports'
 * import { api } from '#backend/api'
 *
 * const status = useWorkflowStatus(api.onboarding.status, workflowId)
 * // status.data.value?.type: 'inProgress' | 'completed' | 'failed' | 'canceled'
 * </script>
 * ```
 *
 * @experimental Tracks the upstream workflow component's status shape, which
 * is still pre-1.0; may change in a minor release (see STABILITY.md).
 */
export function useWorkflowStatus<Query extends FunctionReference<'query'> | FunctionReference_future<'query'>>(
  query: Query,
  workflowId: MaybeRefOrGetter<string | null | undefined>,
): UseWorkflowStatusReturn<Query> {
  warnSubjectFirst('useWorkflowStatus', workflowId, 'workflowId', 'useWorkflowStatus(query, workflowId)')
  const args = computed((): FunctionArgs<Query> | 'skip' => {
    const value = toValue(workflowId)
    const id = typeof value === 'string' ? value.trim() : undefined
    // The Query is constrained to take `{ workflowId: string }`, but TS treats
    // `FunctionArgs<Query>` as opaque for a generic Query, so assert the shape.
    return id ? ({ workflowId: id } as FunctionArgs<Query>) : 'skip'
  })
  return useLiveQuery(query, args)
}
