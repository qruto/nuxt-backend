import { computed, type ComputedRef, type Ref } from 'vue'
import type { Actions } from './actions'
import type { BackendError } from './backend-error'
import type { LiveQuery } from './live-query'

/** The state fields a composable returns, combined from its reads and its actions. */
export interface CombinedState {
  /** `true` while the session settles or any read loads. */
  isLoading: ComputedRef<boolean>
  /** `true` once every read has landed without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while one of the actions runs. */
  isPending: ComputedRef<boolean>
  /** The last action's failure first, else the first read's that failed, else `null`; with `refusalFirst`, a read's `forbidden` before them all. */
  error: ComputedRef<BackendError | null>
}

/** What {@link combineState} combines. */
export interface StateParts {
  /** The composable's reads, in the order their failures should show. */
  reads?: readonly Pick<LiveQuery<unknown>, 'isLoading' | 'isReady' | 'error'>[]
  /** The composable's actions. */
  actions?: Pick<Actions, 'isPending' | 'error'>
  /** A session still settling counts as loading, and as not ready. */
  session?: { isLoading: Readonly<Ref<boolean>> }
  /**
   * An administrator's composable: a read refused as `forbidden` comes
   * before any action's failure, so `error.code === 'forbidden'` says one
   * thing only, that this caller may not read the page.
   */
  refusalFirst?: boolean
}

/**
 * The state rule of the composable conventions, held once: loading while
 * the session settles or any read loads, ready once every read has landed,
 * pending while an action runs, and the last action's failure first, else
 * the first read's; an administrator's composable puts its page's refusal
 * (`forbidden`) before both. A composable spreads the fields that mean something for
 * it, and only those.
 */
export function combineState(parts: StateParts): CombinedState {
  const reads = parts.reads ?? []
  const settling = () => parts.session?.isLoading.value === true
  return {
    isLoading: computed(() => settling() || reads.some(read => read.isLoading.value)),
    isReady: computed(() => !settling() && reads.length > 0 && reads.every(read => read.isReady.value)),
    isPending: computed(() => parts.actions?.isPending.value ?? false),
    error: computed(() => {
      const refusal = parts.refusalFirst ? reads.find(read => read.error.value?.code === 'forbidden')?.error.value : undefined
      return refusal ?? parts.actions?.error.value ?? reads.find(read => read.error.value)?.error.value ?? null
    }),
  }
}
