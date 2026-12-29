import { computed, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { tryOnScopeDispose } from '@vueuse/core'

/** The longest wait a timer keeps (2^31 - 1 ms, about 24.8 days): a later time is waited for in steps. */
const LONGEST_WAIT = 2 ** 31 - 1

/**
 * The time now (epoch ms), which moves on as each of the `times` comes: a
 * `computed` over `Date.now()` alone would keep its first answer until
 * something else it reads changes. The browser arms one timer, for the
 * soonest time ahead; the server answers once.
 *
 * @internal
 */
export function useNowPast(times: () => readonly number[]): Readonly<Ref<number>> {
  const now = shallowRef(Date.now())
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const arm = () => {
    clear()
    now.value = Date.now()
    const ahead = times().filter(time => time > now.value)
    if (!ahead.length || typeof window === 'undefined') return
    timer = setTimeout(arm, Math.min(Math.min(...ahead) - now.value + 1, LONGEST_WAIT))
  }
  watch(times, arm, { immediate: true })
  tryOnScopeDispose(clear)
  return now
}

/**
 * Whether the time `at` (epoch ms) has come, flipping when it does (see
 * {@link useNowPast}). `false` while there is no time.
 *
 * @internal
 */
export function usePassed(at: () => number | null | undefined): ComputedRef<boolean> {
  const now = useNowPast(() => {
    const time = at()
    return time == null ? [] : [time]
  })
  return computed(() => {
    const time = at()
    return time != null && time <= now.value
  })
}
