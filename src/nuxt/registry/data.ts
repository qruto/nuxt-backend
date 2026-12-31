import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { addComponent, addPluginTemplate, addTypeTemplate, updateTemplates, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { backendTypeFallbackContents, generatedModules, hasGeneratedApi } from '../../aliases'
import { resolveFunctionsDir } from '../../functions-dir'
import { BACKEND_MODULE, backendFileOf, setsOption } from '../../backend-file'
import { PACKAGED_NAMESPACES } from '../../runtime/core/utils/packaged-namespaces'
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
  { name: 'useUpload', from: './runtime/data/composables/use-upload' },
  { name: 'useUploadQueue', from: './runtime/data/composables/use-upload-queue' },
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
 * The packaged namespaces the app serves, as the plugin maps them onto
 * `api.backend`: every one without a key, and each
 * keyed one `backend.ts` sets (all of them when its options cannot be
 * read).
 */
async function servedNamespaces(rootDir: string): Promise<string[]> {
  const file = await backendFileOf(rootDir)
  return Object.entries(PACKAGED_NAMESPACES)
    .filter(([, key]) => key === true || setsOption(file, key) !== false)
    .map(([name]) => name)
}

/**
 * The plugin's source: the generated `api`, provided app-wide under the
 * names the composables read. One object, written out: each packaged
 * namespace the app serves as `api.backend`, the one module the packaged
 * functions deploy as, and every other module codegen lists under its own
 * name. A file of the app's named like a packaged namespace (`account.ts`,
 * `email/`) is not in it: its own code calls it through `#backend/api`. A
 * name the object does not hold reads `undefined`.
 */
async function providePluginContents(rootDir: string, functionsDir: string, namespaceModule: string): Promise<string> {
  const own = (generatedModules(rootDir, functionsDir) ?? [BACKEND_MODULE]).filter(name => !Object.hasOwn(PACKAGED_NAMESPACES, name))
  const served = await servedNamespaces(rootDir)
  const entries = [
    ...own.map(name => `${JSON.stringify(name)}: api[${JSON.stringify(name)}]`),
    ...served.map(name => `${JSON.stringify(name)}: api[${JSON.stringify(BACKEND_MODULE)}]`),
  ]
  return [
    'import { defineNuxtPlugin } from \'#app\'',
    'import { api } from \'#backend/api\'',
    `import { provideBackendApi } from ${JSON.stringify(namespaceModule)}`,
    `const provided = { ${entries.join(', ')} }`,
    'export default defineNuxtPlugin({ name: \'nuxt-backend:api\', setup(nuxtApp) { provideBackendApi(provided, nuxtApp.vueApp) } })',
    '',
  ].join('\n')
}

/** The plugin that provides the generated `api`, rendered again when codegen or `backend.ts` changes. */
export const PROVIDE_API_TEMPLATE = 'nuxt-backend-provide-api.mjs'

/** The templates that change the moment `convex dev` emits `_generated/api`. */
const CODEGEN_GUARDED_TEMPLATES = ['types/nuxt-backend-api-fallback.d.ts', PROVIDE_API_TEMPLATE]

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
    filename: PROVIDE_API_TEMPLATE,
    getContents: () => generated()
      ? providePluginContents(nuxt.options.rootDir, functionsDir, namespaceModule)
      : 'import { defineNuxtPlugin } from \'#app\'\nexport default defineNuxtPlugin({ name: \'nuxt-backend:api\', setup() {} })\n',
  })

  if (!nuxt.options.dev) return
  nuxt.hook('builder:watch', async (_event, path) => {
    // backend.ts, whose keys say which namespaces the plugin maps, is not among the files Nuxt watches: ../capabilities.ts follows it.
    if (!path.replace(/\\/g, '/').includes('_generated/api')) return
    await updateTemplates({ filter: template => CODEGEN_GUARDED_TEMPLATES.includes(template.filename) })
  })
}
