import { computed, type ComputedRef } from 'vue'

/** One element's bindings: its attributes and handlers, built from nothing or from the item it shows. */
type Element = (...item: never[]) => Record<string, unknown>

/**
 * A composable's `bind`: an element that takes no argument is its bag of
 * attributes and handlers, read as `x.bind.root`; one that takes an item
 * stays a function, read as `x.bind.row(item)`.
 */
export type Bindings<E extends Record<string, Element>> = {
  readonly [K in keyof E]: Parameters<E[K]> extends [] ? ReturnType<E[K]> : E[K]
}

/**
 * The one `bind` convention: spread `v-bind="x.bind.root"` or
 * `v-bind="x.bind.row(item)"`, never `.value`, and never from a copy of
 * `bind`. An element with no argument becomes a getter, cached until the
 * state it reads changes and read when the markup renders, so a template
 * that spreads it re-renders when that state does.
 */
export function defineBindings<E extends Record<string, Element>>(elements: E): Bindings<E> {
  const bindings = {}
  for (const [name, element] of Object.entries(elements)) {
    if (element.length > 0) {
      Object.defineProperty(bindings, name, { value: element, enumerable: true })
      continue
    }
    let cached: ComputedRef<Record<string, unknown>> | undefined
    Object.defineProperty(bindings, name, {
      enumerable: true,
      get: () => (cached ??= computed(() => (element as () => Record<string, unknown>)())).value,
    })
  }
  return bindings as Bindings<E>
}
