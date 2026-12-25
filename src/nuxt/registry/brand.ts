import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Nuxt, NuxtHooks } from '@nuxt/schema'
import { resolveBaseRuntime, slashed } from './shared'

// Not a capability: the base module's brand-named surface, kept out of an app.

/**
 * The base module's package directory, as resolved and as its real path (a
 * pnpm or linked install registers through either), each ending in `/`.
 * Empty when it is not installed, so nothing reads as the base module's.
 */
function baseModuleRoots(): string[] {
  const manifest = resolveBaseRuntime('nuxt-convex-module/package.json')
  if (!manifest) return []
  const root = dirname(manifest)
  return [...new Set([root, realpathSync(root)])].map(dir => `${slashed(dir).replace(/\/$/, '')}/`)
}

/** An auto-import or component name that says the platform's or a provider's name. */
export const BRAND_NAME = /convex|betterauth|polar|resend/i

/**
 * The base module's components hidden although their names say no brand:
 * the provider's own words for its billing links, with neutral aliases above.
 */
export const PROVIDER_WORDED_COMPONENTS = new Set(['CheckoutLink', 'CustomerPortalLink'])

/**
 * Keep the base module's brand-named surface out of an app that uses this
 * package: its composables (`useConvex`, `useConvexQuery`, `useBetterAuth`,
 * `provideConvexAuth`, …), its components (`<ConvexImage>`, `<CheckoutLink>`,
 * `<CustomerPortalLink>`, and `<ConvexProviderWithClerk>` /
 * `<ConvexProviderWithAuth0>` when those integrations are on), its
 * `convex-auth` route middleware and its Nitro imports (`convexAuth`,
 * `convexBetterAuthNuxt`). Most have a neutral name here — `useBackendClient`,
 * `useQuery`, `useAuth`, `<StorageImage>`,
 * `<BillingCheckoutLink>`, `<BillingPortalLink>` and `backendAuth`
 * — so an app sees one name per concept; the rest stay an explicit import
 * from the base module.
 *
 * A composable of the base module under a name this package registers
 * (`own`) goes too: the base module turns its `useRateLimit` on in an app
 * that lists `@convex-dev/rate-limiter`, and of two auto-imports of one
 * name Nuxt would keep the base module's.
 *
 * The base module registers through the same hooks, and Nuxt installs it
 * after this module, so a filter added as one more hook would run before its
 * entries arrive. The filters run after each hook call instead, once every
 * handler has added its entries, whatever order the modules installed in.
 * One rule for imports and components alike: only an entry whose file
 * lives in the base module's package directory goes. Nothing else is touched
 * — not the aliases above, not an app file that happens to sit under a
 * directory of the same name — and an argument of an unexpected shape is
 * left alone rather than failing the hook. The base module's own runtime
 * imports what it uses explicitly, so nothing it ships breaks.
 *
 * @param nuxt - The app's Nuxt.
 * @param own - The composables this package registers by name.
 */
export function hideBaseBrandNames(nuxt: Nuxt, own: readonly string[] = []): void {
  const roots = baseModuleRoots()
  const ownNames = new Set(own)
  const fromBaseModule = (path: unknown): boolean =>
    typeof path === 'string' && roots.some(root => slashed(path).startsWith(root))
  const hiddenImport = (entry: { name?: string, as?: string, from?: string } | undefined) =>
    fromBaseModule(entry?.from) && BRAND_NAME.test(entry?.as ?? entry?.name ?? '')
  const shadowsOwn = (entry: { name?: string, as?: string, from?: string } | undefined) =>
    fromBaseModule(entry?.from) && ownNames.has(entry?.as ?? entry?.name ?? '')
  const hiddenComponent = (component: { pascalName?: string, filePath?: string } | undefined) =>
    fromBaseModule(component?.filePath)
    && (BRAND_NAME.test(component?.pascalName ?? '') || PROVIDER_WORDED_COMPONENTS.has(component?.pascalName ?? ''))
  nuxt.hooks.afterEach(({ name, args }) => {
    switch (name) {
      case 'imports:extend':
        filterInPlace(args[0], (entry: Parameters<NuxtHooks['imports:extend']>[0][number]) => !hiddenImport(entry) && !shadowsOwn(entry))
        break
      case 'components:extend':
        filterInPlace(args[0], (component: Parameters<NuxtHooks['components:extend']>[0][number]) => !hiddenComponent(component))
        break
      case 'app:resolve':
        filterInPlace(args[0], (middleware: { name?: string, path?: string } | undefined) =>
          !(middleware?.name === 'convex-auth' && fromBaseModule(middleware.path)), 'middleware')
        break
      case 'nitro:config':
        filterInPlace((args[0] as Parameters<NuxtHooks['nitro:config']>[0] | undefined)?.imports, (entry: { name?: string, as?: string, from?: string }) => !hiddenImport(entry), 'imports')
        break
    }
  })
}

/**
 * Remove the entries `keep` refuses, in place: the hooks hand over the array
 * every module shares. `list` (or its `key` property) is checked to be an
 * array first, since a throw here would reject the whole hook call.
 */
function filterInPlace<T>(holder: unknown, keep: (entry: T) => boolean, key?: string): void {
  const list = key === undefined ? holder : (holder as Record<string, unknown> | undefined)?.[key]
  if (!Array.isArray(list)) return
  for (let index = list.length - 1; index >= 0; index--) {
    if (!keep(list[index] as T)) list.splice(index, 1)
  }
}
