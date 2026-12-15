import { computed, shallowRef, watch, type ComputedRef } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'

/** The longest wait a timer keeps (2^31 - 1 ms, about 24.8 days): a later time is waited for in steps. */
const LONGEST_WAIT = 2 ** 31 - 1

/**
 * Whether the time `at` (epoch ms) has come, flipping when it does: a
 * `computed` over `Date.now()` alone would keep its first answer until
 * something else it reads changes. `false` while there is no time. The
 * browser arms one timer for the time it waits on; the server answers once.
 *
 * @internal
 */
export function usePassed(at: () => number | null | undefined): ComputedRef<boolean> {
  const now = shallowRef(Date.now())
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const arm = () => {
    clear()
    now.value = Date.now()
    const time = at()
    if (time == null || time <= now.value || typeof window === 'undefined') return
    timer = setTimeout(arm, Math.min(time - now.value + 1, LONGEST_WAIT))
  }
  watch(at, arm, { immediate: true })
  tryOnScopeDispose(clear)
  return computed(() => {
    const time = at()
    return time != null && time <= now.value
  })
}
