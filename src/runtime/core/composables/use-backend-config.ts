import { computed, isReactive, type ComputedRef, type DeepReadonly as DeepReadonlyValue } from 'vue'
import { useAppConfig } from '#imports'
import { backendAppConfigDefaults, type BackendAppConfig, type BackendAppConfigInput } from '../../config'

/** Whether a value is a plain object or an array: what the config copies, rather than hands on as it is. */
function isPlain(value: unknown): value is Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return true
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * A frozen copy of a config value, all the way down: every plain object and
 * array is copied, then frozen, so a read can change neither the app's
 * config nor the package's defaults, which every request of a server shares.
 * Reading the app's value through its reactive proxy key by key is also what
 * lets the section's `computed` follow every key of it.
 */
function frozenCopy<T>(value: T): T {
  if (!isPlain(value)) return value
  const copy: Record<string, unknown> | unknown[] = Array.isArray(value)
    ? value.map(frozenCopy)
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, frozenCopy(item)]))
  return Object.freeze(copy) as T
}

/** One section's keys: the app's value for each key it sets, the package's default for the rest. */
function merged<T extends object>(defaults: T, own: Partial<T> | undefined): T {
  const section = { ...defaults } as Record<string, unknown>
  for (const [key, value] of Object.entries(own ?? {})) {
    if (value !== undefined && value !== null) section[key] = value
  }
  return frozenCopy(section) as T
}

type SectionName = keyof BackendAppConfig
type Sections = Record<SectionName, ComputedRef<object>>

/**
 * Each section's merged copy, per app config: built when it is first read,
 * and built again only once a key it read changed, so a reader that asks for
 * it on every call (`useLabels`'s `t()`) gets the same object back. An
 * app config that is not reactive (a test's plain object) cannot say when it
 * changed, so its sections are built on every read instead.
 */
const sectionsOf = new WeakMap<object, Sections>()

function sections(appConfig: { backend?: BackendAppConfigInput }): Sections {
  if (!isReactive(appConfig)) {
    return Object.fromEntries((Object.keys(backendAppConfigDefaults) as SectionName[]).map(name => [
      name,
      { get value() { return merged<object>(backendAppConfigDefaults[name], appConfig.backend?.[name]) } },
    ])) as unknown as Sections
  }
  let found = sectionsOf.get(appConfig)
  if (!found) {
    found = Object.fromEntries((Object.keys(backendAppConfigDefaults) as SectionName[]).map(name => [
      name,
      computed(() => merged<object>(backendAppConfigDefaults[name], appConfig.backend?.[name])),
    ])) as Sections
    sectionsOf.set(appConfig, found)
  }
  return found
}

/**
 * Vue's `DeepReadonly` of an object, under its own name: every key
 * read-only, and every value read-only all the way down. Vue's is a
 * conditional type, which TypeScript prints key by key once it resolves —
 * every label of the config, in an editor's hover and on the reference page.
 * A mapped type keeps its name, and for an object the two are the same type.
 */
type DeepReadonly<T extends object> = { readonly [K in keyof T]: DeepReadonlyValue<T[K]> }

/**
 * `appConfig.backend` with the package defaults filled in, so a partial
 * config is always safe to read. The packaged components read their content
 * through it: the plan catalog, the labels and the brand.
 *
 * Every section the defaults name is here, read from `useAppConfig` when you
 * ask for it. A read inside a `computed` or a template follows the app
 * config as it changes (HMR, or `updateAppConfig`). It is for reading: every
 * section is a frozen copy, so neither a section nor any key under it can be
 * changed through it.
 */
export function useBackendConfig(): DeepReadonly<BackendAppConfig> {
  const section = sections(useAppConfig() as { backend?: BackendAppConfigInput })
  const config = {}
  for (const name of Object.keys(section) as SectionName[]) {
    Object.defineProperty(config, name, { enumerable: true, get: () => section[name].value })
  }
  return config as DeepReadonly<BackendAppConfig>
}
