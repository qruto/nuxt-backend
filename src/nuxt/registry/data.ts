import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { addComponent, addPluginTemplate, addTypeTemplate, updateTemplates, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { backendTypeFallbackContents, generatedModules, hasGeneratedApi, resolveFunctionsDir } from '../../aliases'
import { BACKEND_FILE, backendFileOf, setsOption } from '../../backend-file'
import { BACKEND_MODULE, usesScaffoldedLayout } from '../../layout'
import { type Composable, resolveBaseRuntime } from './shared'

// Data: the client, search, presence and files, the `#backend/api` plugin,
// and the base module's storage image under its neutral name. The index
// (index.ts) registers what this file lists, in the order the module has
// always registered it.

/** The client and its connection, under neutral names. */
export const client: readonly Composable[] = [
  // Backend-neutral names over the base module's brand-named surface.
  { name: 'useConnectionState', from: './runtime/data/composables/base-aliases' },
  { name: 'useBackendClient', from: './runtime/data/composables/base-aliases' },
]

/** Full-text search over the app's own tables. */
export const search: readonly Composable[] = [
  { name: 'useSearch', from: './runtime/data/composables/use-search' },
]

/** Who is in a room now. */
export const presence: readonly Composable[] = [
  { name: 'useRoomPresence', from: './runtime/data/composables/use-room-presence' },
]

/** Files: share links, uploads and photos. */
export const storage: readonly Composable[] = [
  { name: 'useShareLink', from: './runtime/data/composables/use-share-link' },
  { name: 'useUploadField', from: './runtime/data/composables/use-upload-field' },
  { name: 'preparePhoto', from: './runtime/data/composables/prepare-photo' },
  { name: 'isPhotoFile', from: './runtime/data/composables/prepare-photo' },
  { name: 'PhotoPrepError', from: './runtime/data/composables/prepare-photo' },
]

/**
 * The neutral names of the base module's components that carry a provider's
 * vocabulary: `<StorageImage>` is its `<ConvexImage>`, pointing at the same
 * export. Its `<CheckoutLink>` and `<CustomerPortalLink>` are replaced
 * outright by this package's `<BillingCheckoutLink>` and
 * `<BillingPortalLink>`, bound to its own checkout and portal.
 * {@link hideBaseBrandNames} hides the originals. Without the base runtime
 * on disk there is nothing to alias (and the base module's own registration
 * is missing too).
 */
export function registerBaseComponentAliases(): void {
  const client = resolveBaseRuntime('nuxt-convex-module/client')
  if (client) {
    // The component's own file when the build has one (what the base module
    // registers), so a page using it does not pull in the whole client entry.
    const own = ['components/convex-image.js', 'components/convex-image.mjs', 'components/convex-image.ts']
      .map(file => join(dirname(client), file))
      .find(file => existsSync(file))
    addComponent({ name: 'StorageImage', filePath: own ?? client, export: 'ConvexImage' })
  }
}

/**
 * The namespaces the composables read (`useBilling()` reads `api.billing`),
 * each a module of its own until 0.7, all one module since: whether an app
 * serves it without asking (`true`), or the key of `defineBackend` that
 * turns it on. `jobs` and `presence` are files of the app's own, as before.
 */
const PACKAGED_NAMESPACES: Readonly<Record<string, true | string>> = {
  auth: true, account: true, admin: true, email: true, audit: true, notifications: true, flags: true,
  webhooks: true, access: true, waitlist: true, storage: true, billing: 'billing', referrals: 'referrals', ai: 'ai',
}

/**
 * The packaged namespaces an app on the one-module layout serves, as the
 * plugin maps them onto `api.backend`: every one without a key, and each
 * keyed one `backend.ts` sets (all of them when its options cannot be
 * read). A name codegen lists is a module of the app's own and keeps it.
 */
async function servedNamespaces(rootDir: string, own: readonly string[]): Promise<string[]> {
  const file = await backendFileOf(rootDir)
  return Object.entries(PACKAGED_NAMESPACES)
    .filter(([name, key]) => !own.includes(name) && (key === true || !file?.options || setsOption(file, key)))
    .map(([name]) => name)
}

/** The plugin's source: the generated `api`, provided app-wide under the names the composables read. */
async function providePluginContents(rootDir: string, functionsDir: string, namespaceModule: string): Promise<string> {
  const modules = generatedModules(rootDir, functionsDir)
  const head = [
    'import { defineNuxtPlugin } from \'#app\'',
    'import { api } from \'#backend/api\'',
    `import { provideBackendApi } from ${JSON.stringify(namespaceModule)}`,
  ]
  if (usesScaffoldedLayout(rootDir)) {
    return [
      ...head,
      // The top-level names codegen listed: `api` itself answers any name.
      `const modules = ${JSON.stringify(modules)}`,
      'export default defineNuxtPlugin({ name: \'nuxt-backend:api\', setup(nuxtApp) { provideBackendApi(api, nuxtApp.vueApp, modules ?? undefined) } })',
      '',
    ].join('\n')
  }
  const served = await servedNamespaces(rootDir, modules ?? [])
  return [
    ...head,
    // The packaged functions deploy as one module: each namespace a composable reads is that module.
    `const served = new Set(${JSON.stringify(served)})`,
    `const mapped = new Proxy(api, { get: (target, key, receiver) => Reflect.get(target, typeof key === 'string' && served.has(key) ? ${JSON.stringify(BACKEND_MODULE)} : key, receiver) })`,
    // The top-level names codegen listed, with the mapped ones: `api` itself answers any name.
    `const modules = ${JSON.stringify(modules ? [...new Set([...modules, ...served])].sort() : null)}`,
    'export default defineNuxtPlugin({ name: \'nuxt-backend:api\', setup(nuxtApp) { provideBackendApi(mapped, nuxtApp.vueApp, modules ?? undefined) } })',
    '',
  ].join('\n')
}

/** The templates that change the moment `convex dev` emits `_generated/api`. */
const CODEGEN_GUARDED_TEMPLATES = ['types/nuxt-backend-api-fallback.d.ts', 'nuxt-backend-provide-api.mjs']

/**
 * Fallback ambient types for `#backend/*` until `convex dev` emits codegen,
 * and the plugin that provides the generated `api` app-wide, both re-rendered
 * live the moment `_generated/api` appears.
 *
 * The plugin is what every composable reads its namespace through
 * (`useBilling()` reads `api.billing`). The base module provided the `api`
 * until 0.12, which leaves it to the app. Before codegen the import would fail
 * the build, so the plugin is a no-op until then and the composables degrade
 * with their dev warning.
 */
export function registerBackendApi(resolver: Resolver, nuxt: Nuxt): void {
  const functionsDir = resolveFunctionsDir(nuxt.options.rootDir)
  const generated = () => hasGeneratedApi(nuxt.options.rootDir, functionsDir)
  addTypeTemplate({
    filename: 'types/nuxt-backend-api-fallback.d.ts',
    getContents: () => backendTypeFallbackContents(generated(), functionsDir),
  }, { nuxt: true, nitro: true })

  const namespaceModule = resolver.resolve('./runtime/core/utils/namespace')
  addPluginTemplate({
    filename: 'nuxt-backend-provide-api.mjs',
    getContents: () => generated()
      ? providePluginContents(nuxt.options.rootDir, functionsDir, namespaceModule)
      : 'import { defineNuxtPlugin } from \'#app\'\nexport default defineNuxtPlugin({ name: \'nuxt-backend:api\', setup() {} })\n',
  })

  if (!nuxt.options.dev) return
  nuxt.hook('builder:watch', async (_event, path) => {
    // Codegen's api, or backend.ts: its keys say which namespaces the plugin maps.
    const changed = path.replace(/\\/g, '/')
    if (!changed.includes('_generated/api') && !changed.endsWith(`/${BACKEND_FILE}`)) return
    await updateTemplates({ filter: template => CODEGEN_GUARDED_TEMPLATES.includes(template.filename) })
  })
}
