import { type App, hasInjectionContext, inject, type InjectionKey } from 'vue'
import { PACKAGED_NAMESPACES } from './packaged-namespaces'

/**
 * The app's generated function tree (`#backend/api`). Its shape is the app's
 * own, so it stays loose here: each composable casts the namespace it reads
 * (`api.billing`, `api.flags`, …) to the references it expects.
 *
 * @internal
 */
export type BackendApi = Record<string, Record<string, unknown>>

/**
 * Where the generated `api` is provided. The base module provided it until
 * 0.12; this package now provides it itself (the `nuxt-backend-provide-api`
 * plugin) and the test utilities provide their mock under it.
 *
 * @internal
 */
export const BackendApiKey: InjectionKey<BackendApi> = Symbol('nuxt-backend:api')

/**
 * Run before the `api` is read. The test utilities register here to provide
 * their mock on the calling component's app, as a plain `mount()` needs.
 *
 * @internal
 */
export const beforeApiRead = new Set<() => void>()

/**
 * Provide the generated `api` app-wide. The packaged plugin calls it with
 * `#backend/api` once codegen exists, and with the top-level names codegen
 * listed. Codegen's runtime `api` (`anyApi`) answers every name, so a
 * composable whose file the app doesn't have would call functions the
 * deployment lacks. With the names, any other namespace reads `undefined`,
 * and each composable falls back as it does for a missing file.
 *
 * @internal
 */
export function provideBackendApi(api: BackendApi, app: App, modules?: readonly string[]): void {
  app.provide(BackendApiKey, modules ? declaredOnly(api, new Set(modules)) : api)
}

/** The `api` with only the given top-level namespaces: any other name reads `undefined`. */
function declaredOnly(api: BackendApi, modules: ReadonlySet<string>): BackendApi {
  return new Proxy(api, {
    get: (target, key, receiver) => (typeof key === 'string' && !modules.has(key) ? undefined : Reflect.get(target, key, receiver)),
  })
}

/**
 * One namespace of the provided `api` (`'billing'`), or `undefined` outside a
 * setup context, before codegen, or when the app has no such file.
 *
 * @internal
 */
export function useApiNamespace<T = Record<string, unknown>>(name: string): T | undefined {
  if (!hasInjectionContext()) return undefined
  for (const hook of beforeApiRead) hook()
  return inject(BackendApiKey, undefined)?.[name] as T | undefined
}

const warned = new Set<string>()

/** The namespaces that are files of the app's own, not the package's. */
const OWN_FILES = new Set(['jobs'])

/**
 * Say in the console that the app serves no `name` functions, why, and
 * what turns them on. `useBackendNamespace` calls it once per namespace,
 * in dev.
 *
 * @internal
 */
export function warnMissingNamespace(name: string, composable: string): void {
  const found = `[nuxt-backend] ${composable}() found no \`${name}\` functions:`
  const key = PACKAGED_NAMESPACES[name]
  if (typeof key === 'string') console.warn(`${found} ${name} is off in backend/backend.ts. Add the \`${key}\` key to defineBackend there (or pass { api } explicitly). Until then its queries stay undefined and its actions throw.`)
  else if (OWN_FILES.has(name)) console.warn(`${found} backend/${name}.ts is not deployed. Add it (or pass { api } explicitly). Until then its queries stay undefined and its actions throw.`)
  else console.warn(`${found} the app's api is not generated yet. Run \`npx nuxt-backend dev\` once (or pass { api } explicitly). Until then its queries stay undefined and its actions throw.`)
}

/**
 * Run `setup` without the warning above for `name`: for the package's own
 * UI, which every app renders, with that domain or not. The composables an
 * app calls itself still say what is missing.
 *
 * @internal
 */
export function withoutWarning<T>(name: string, setup: () => T): T {
  if (warned.has(name)) return setup()
  warned.add(name)
  try {
    return setup()
  }
  finally {
    warned.delete(name)
  }
}

/**
 * Resolve a packaged function namespace (`'billing'`), warning once per
 * namespace in dev when the app does not serve it. A keyed domain's
 * namespace is provided only once `backend.ts` sets its key, so
 * `useBilling()` in an app with billing off would otherwise degrade to
 * silent undefineds with nothing in the console.
 */
export function useBackendNamespace<T>(name: string, composable: string, api?: T): T {
  const resolved = api ?? useApiNamespace<T>(name)
  if (resolved === undefined && import.meta.dev && !warned.has(name)) {
    warned.add(name)
    warnMissingNamespace(name, composable)
  }
  return (resolved ?? {}) as T
}
