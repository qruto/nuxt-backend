import type { FunctionReference } from 'convex/server'
import { calculateRateLimit } from '@convex-dev/rate-limiter'
import { useIntervalFn } from '@vueuse/core'
import { computed, shallowRef, toValue, watch, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import type { RateLimitState } from '../../../convex/core/limits'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { useBackendNamespace } from '../../core/utils/namespace'

/** The function `backend/backend.ts` deploys. */
export interface LimitsApiRefs {
  getRateLimit?: FunctionReference<'query', 'public', { name: string }, RateLimitState | null>
}

export interface UseRateLimitOptions {
  /** How much the next call spends (default `1`): credits for a limit that counts credits, such as `aiBudget`. */
  count?: MaybeRefOrGetter<number>
  /** Override the injected `api.backend`. */
  api?: LimitsApiRefs
}

export interface UseRateLimitReturn {
  /** `true` while the next call would be refused. `false` until the limit is read, after a failed read, and for a signed-out visitor. */
  isLimited: ComputedRef<boolean>
  /** What is left of the limit now, in whole calls (or credits, for a limit that counts credits), growing back as time passes; `undefined` until the limit is read, after a failed read, and for a signed-out visitor. */
  remaining: ComputedRef<number | undefined>
  /** Whole seconds until the next call is let through, counting down; `null` while it would be, and for a `count` the limit never lets through. */
  retryAfter: ComputedRef<number | null>
  /** `true` until the limit is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the limit is read without an error. */
  isReady: ComputedRef<boolean>
  /** Why the limit could not be read, else `null`: `invalid_input` for a name that is no limit, or one that is not counted per account. */
  error: ComputedRef<BackendError | null>
}

/**
 * How much of a rate limit the signed-in person has left, live, before they
 * run into it. With it a button can wait the limit out and count the
 * seconds, instead of making a call that comes back `rate_limited`.
 *
 * `name` is the limit's name in `limits` of `defineBackend`, or one of the
 * package's own, such as `write`, `upload` and `ai`. It reads limits counted
 * per account or, for metered AI, per paying workspace or person: whoever is
 * signed in, never a key the page names. A limit counted by address
 * (`emailOtp`) or shared by the whole app (`emailOtpGlobal`) can't be read.
 *
 * It is a hint for the page: the server still counts, and refuses the call
 * over the limit. Browser only, so nothing is limited in the server's HTML.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { isLimited, retryAfter } = useRateLimit('sendMessage')
 * </script>
 * <template>
 *   <button :aria-disabled="isLimited || undefined" @click="isLimited || send()">
 *     {{ isLimited ? `Wait ${retryAfter} s` : 'Send' }}
 *   </button>
 * </template>
 * ```
 */
export function useRateLimit(name: MaybeRefOrGetter<string>, options: UseRateLimitOptions = {}): UseRateLimitReturn {
  const api = useBackendNamespace<LimitsApiRefs>('limits', 'useRateLimit', options.api)
  const read = useLiveQuery(api.getRateLimit, () => {
    const limit = toValue(name)
    return limit ? { name: limit } : 'skip'
  })

  const clock = shallowRef(Date.now())
  // How far the backend's clock is ahead of this one. An answer can only be
  // older than the moment it lands, so the largest gap seen is the closest.
  // The first may be minutes old, read for another component of the page, and
  // would count a wait that is over: it never puts the backend behind. A later
  // one lands as it is counted, and does.
  const ahead = shallowRef(0)
  let widest = Number.NEGATIVE_INFINITY
  const tick = () => {
    clock.value = Date.now()
  }
  watch(read.data, (state, before) => {
    tick()
    if (!state) return
    widest = Math.max(widest, state.now - clock.value)
    ahead.value = before ? widest : Math.max(ahead.value, widest)
  }, { immediate: true, flush: 'sync' })

  /** The limit now, once `count` is spent: below zero when it would be refused. */
  const after = (count: number) => {
    const state = read.data.value
    // Never before the count itself, however far off this clock is.
    return state ? calculateRateLimit(state, state, Math.max(state.ts, clock.value + ahead.value), count) : undefined
  }
  const now = computed(() => after(0))
  const next = computed(() => after(toValue(options.count) ?? 1))
  const isLimited = computed(() => next.value !== undefined && next.value.value < 0)

  // A full limit changes only with a new read, so the clock runs only below it.
  const { pause, resume } = useIntervalFn(tick, 1000, { immediate: false })
  watch(() => now.value !== undefined && now.value.value < read.data.value!.capacity, filling => (filling ? resume() : pause()), { immediate: true })

  return {
    isLimited,
    remaining: computed(() => (now.value ? Math.max(0, Math.floor(now.value.value)) : undefined)),
    retryAfter: computed(() => {
      const wait = next.value?.retryAfter
      if (!isLimited.value || wait === undefined || (toValue(options.count) ?? 1) > read.data.value!.capacity) return null
      return Math.max(1, Math.ceil(wait / 1000))
    }),
    isLoading: read.isLoading,
    isReady: read.isReady,
    error: read.error,
  }
}
