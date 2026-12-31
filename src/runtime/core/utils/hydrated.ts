import { computed, type ComputedRef, getCurrentInstance, onMounted, ref, type Ref } from 'vue'
import { tryUseNuxtApp } from '#imports'

/**
 * Whether the calling component may render what only the browser knows:
 * `false` on the server and while the component takes over the HTML the
 * server rendered for it, `true` from its mount on. A component the browser
 * renders on its own (a navigation, a dialog) may at once, and so may code
 * outside a component, which renders nothing.
 *
 * It is the component's own answer, not the page's: a component whose code
 * arrives late (`<LazyPricingTable>`, `hydrate-on-visible`) hydrates after
 * the page has, when the session and the live queries have long answered,
 * over HTML that knows neither.
 */
export function useHydrated(): Ref<boolean> {
  const instance = getCurrentInstance()
  // Vue hands a component the element it hydrates before its setup runs.
  const hydrating = instance !== null && (instance.vnode.el !== null || tryUseNuxtApp()?.isHydrating === true)
  const hydrated = ref(import.meta.client && !hydrating)
  if (instance && !hydrated.value) {
    onMounted(() => {
      hydrated.value = true
    })
  }
  return hydrated
}

/** What `read` answers, and `server`, what the server rendered with, until the calling component has hydrated. */
export function afterHydration<T, S>(read: () => T, server: S): ComputedRef<T | S> {
  const hydrated = useHydrated()
  return computed(() => (hydrated.value ? read() : server))
}
