import { computed, type ComputedRef, inject, type MaybeRefOrGetter, onBeforeUnmount, onMounted, ref, toValue, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { IN_FRAME, placedByApp, useOpenedConnection, type ConnectionStatusState } from '../components/connection-status'

export type { ConnectionStatusState } from '../components/connection-status'

export interface UseConnectionStatusOptions {
  /** How long a dropped connection lasts, in milliseconds, before it is shown. Going offline shows at once. Default `1500`. */
  delay?: MaybeRefOrGetter<number | undefined>
  /** Copy, over `appConfig.backend.labels.connection` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['connection']> | undefined>
}

export interface UseConnectionStatusReturn {
  /** Where the connection stands, once a drop has lasted `delay`: `online` until mounted, so a server render and its hydration agree. */
  status: ComputedRef<ConnectionStatusState>
  /** Changes made while the connection was down, waiting to be sent; `0` while it is up. */
  pendingChanges: ComputedRef<number>
  /** The status's words. */
  labels: UseLabelsReturn<'connection'>
}

/**
 * `<ConnectionStatus>` without its markup: the live connection's state for
 * a person. A drop shows once it has lasted `delay`, so a blip says
 * nothing; going offline shows at once, and so does coming back. It reads
 * the client's connection state once the client has a connection, never
 * opening one itself, and the browser's online state.
 *
 * @example
 * ```ts
 * import { useConnectionStatus } from '#backend/headless'
 *
 * const { status, pendingChanges } = useConnectionStatus({ delay: 3000 })
 * ```
 */
export function useConnectionStatus(options: UseConnectionStatusOptions = {}): UseConnectionStatusReturn {
  const labels = useLabels('connection', () => toValue(options.labels))
  const connection = useOpenedConnection()
  const online = useOnline()
  const mounted = ref(false)
  // The frame's own status steps aside for one the app placed: one set of
  // words, announced once.
  const inFrame = inject(IN_FRAME, false)
  onMounted(() => {
    mounted.value = true
    if (!inFrame) placedByApp.value++
  })
  onBeforeUnmount(() => {
    if (!inFrame) placedByApp.value--
  })
  const now = computed<ConnectionStatusState>(() => {
    if (!mounted.value) return 'online'
    if (!online.value) return 'offline'
    const state = connection.value
    if (!state || state.isWebSocketConnected) return 'online'
    // A first connection on its first try is no outage.
    return state.hasEverConnected || state.connectionRetries > 0 ? 'reconnecting' : 'online'
  })
  const status = ref<ConnectionStatusState>('online')
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(now, (next) => {
    clearTimeout(timer)
    const delay = toValue(options.delay) ?? 1500
    if (next === 'reconnecting' && status.value === 'online' && delay > 0) {
      timer = setTimeout(() => {
        status.value = now.value
      }, delay)
      return
    }
    status.value = next
  }, { immediate: true })
  onBeforeUnmount(() => clearTimeout(timer))
  const shown = computed<ConnectionStatusState>(() => (inFrame && placedByApp.value > 0 ? 'online' : status.value))
  const pendingChanges = computed(() => (shown.value === 'online' ? 0 : connection.value?.inflightMutations ?? 0))
  return { status: shown, pendingChanges, labels }
}
