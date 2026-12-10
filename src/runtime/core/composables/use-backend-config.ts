import type { DeepReadonly as DeepReadonlyValue } from 'vue'
import { useAppConfig } from '#imports'
import { backendAppConfigDefaults, type BackendAppConfig, type BackendAppConfigInput } from '../../config'

/** One section's keys: the app's value for each key it sets, the package's default for the rest. */
function merged<T extends object>(defaults: T, own: Partial<T> | undefined): T {
  const section = { ...defaults } as Record<string, unknown>
  for (const [key, value] of Object.entries(own ?? {})) {
    if (value !== undefined && value !== null) section[key] = value
  }
  return section as T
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
 * `appConfig.backend` with the package defaults merged in — the shipped
 * components read content (plan catalog, labels, brand) through this, so a
 * partial user config is always safe to read. Every section the defaults
 * name is here, read from `useAppConfig` when you ask for it: a read inside
 * a `computed` or a template follows the app config as it changes (HMR, or
 * `updateAppConfig`). It is for reading: a section cannot be replaced, and
 * its type is read-only all the way down.
 */
export function useBackendConfig(): DeepReadonly<BackendAppConfig> {
  const appConfig = useAppConfig() as { backend?: BackendAppConfigInput }
  const config = {}
  for (const name of Object.keys(backendAppConfigDefaults) as Array<keyof BackendAppConfig>) {
    Object.defineProperty(config, name, {
      enumerable: true,
      get: () => merged<object>(backendAppConfigDefaults[name], appConfig.backend?.[name]),
    })
  }
  return config as DeepReadonly<BackendAppConfig>
}
