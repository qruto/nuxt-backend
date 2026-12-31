import { computed, type ComputedRef, type Ref } from 'vue'

/**
 * The props of a page with one slot per state: the slots' context, and a
 * key that follows the state only where the app fills that state's slot, so
 * the package's own markup stays mounted through them all.
 */
export function useStateSlotProps<State extends string, Context extends object>(
  slots: Readonly<Partial<Record<State, unknown>>>,
  state: Ref<State>,
  context: Ref<Context>,
): ComputedRef<Context & { key: string }> {
  return computed(() => ({ ...context.value, key: slots[state.value] ? state.value : 'default' }))
}
