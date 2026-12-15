import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import dedent from 'dedent'
import { LOCK_FILE, lockOf, packagedFunctions, renderLock } from './api-lock'
import { CONFIG_FILE, DEFAULT_CONFIG_PARTS, renderConfigFile } from './config-file'
import { packageDir } from './dirs'
import { BACKEND_FILE } from './backend-file'
import { definesStream } from './backend-sources'
import { MANAGED_FILES, type ManagedFile, stamped } from './managed-files'

/**
 * The starter's functions directory, in the package: the one copy of the
 * files a new app starts with. `npm create nuxt -- -t gh:qruto/nuxt-backend/templates/starter`
 * clones it, and `init` and `dev` write the same files into an app that
 * has none, read from here.
 */
const STARTER_BACKEND = join(packageDir, 'templates', 'starter', 'backend')

/** One of the starter's files, as the package ships it. */
function starter(file: string): string {
  return readFileSync(join(STARTER_BACKEND, file), 'utf8')
}

/**
 * A record whose values are read on first use. The Nuxt module imports this
 * file's neighbours at every start, and only the CLI reads a template.
 */
function lazy<Key extends string>(entries: Record<Key, () => string>): Readonly<Record<Key, string>> {
  const held: Partial<Record<Key, string>> = {}
  const record = {} as Record<Key, string>
  for (const key of Object.keys(entries) as Key[]) {
    Object.defineProperty(record, key, { enumerable: true, get: () => held[key] ??= entries[key]() })
  }
  return record
}

/**
 * The managed files' text for this version, each with its marker stamped
 * (src/managed-files.ts): what an app that streams nothing holds, and what
 * an app's own `convex.config.ts` is measured against.
 *
 * @internal
 */
export const MANAGED_FILE_TEMPLATES = lazy(Object.fromEntries(MANAGED_FILES.map(file => [file, () => stamped(starter(file))])) as Record<ManagedFile, () => string>)

/**
 * The component `ai.stream` keeps its text in. It runs a cron of its own
 * every minute, some 43,000 function calls a month, so only an app that
 * streams mounts it.
 */
export const STREAMING_MOUNT = { from: '@convex-dev/persistent-text-streaming/convex.config', local: 'persistentTextStreaming' } as const

/** The managed `convex.config.ts` with the streaming component mounted last. */
function streamingConfig(): string {
  const { from, local } = STREAMING_MOUNT
  return stamped(starter('convex.config.ts')
    .replace(/(?<=\nimport backend from [^\n]+\n)/, `import ${local} from '${from}'\n`)
    .replace(/(?=\n\nexport default app\n)/, `\napp.use(${local})`))
}

/** The managed files of an app that streams. */
const STREAMING_FILE_TEMPLATES = lazy(Object.fromEntries(MANAGED_FILES.map(file => [file, file === 'convex.config.ts' ? streamingConfig : () => MANAGED_FILE_TEMPLATES[file]])) as Record<ManagedFile, () => string>)

/**
 * The managed files' text for the app in `rootDir`: what the CLI writes
 * there. `convex.config.ts` mounts the streaming component once a file of
 * the functions directory defines an `ai.stream`, and not before.
 */
export function managedTemplates(rootDir: string): Readonly<Record<ManagedFile, string>> {
  return definesStream(rootDir) ? STREAMING_FILE_TEMPLATES : MANAGED_FILE_TEMPLATES
}

/**
 * The files of a new app's functions directory, by name: `backend.ts`
 * (the app's own), the three managed files, `config.generated.ts` at its
 * defaults until the Nuxt module writes the app's own, and the lock of the
 * functions this version deploys.
 *
 * The first four are the starter's own files (templates/starter/backend);
 * the last two are rendered by the code that keeps them, and the starter
 * holds what it renders (`pnpm generate`).
 *
 * Exported for the scaffolder and its tests.
 *
 * @internal
 */
export const BACKEND_FILE_TEMPLATES: Readonly<Record<string, string>> = lazy<string>({
  [BACKEND_FILE]: () => starter(BACKEND_FILE),
  ...Object.fromEntries(MANAGED_FILES.map(file => [file, () => MANAGED_FILE_TEMPLATES[file]])),
  [CONFIG_FILE]: () => renderConfigFile(DEFAULT_CONFIG_PARTS),
  [LOCK_FILE]: () => renderLock(lockOf(packagedFunctions())),
})

/**
 * `layouts/default.vue`, the frame `npx nuxt-backend init` writes beside an
 * app root that renders `<NuxtLayout>`: `<AppShell>` with the app's brand,
 * its header (the workspace switcher, the notification bell, the account
 * menu) and the app-wide notices. Written only where `<NuxtWelcome />` was
 * replaced, or the app has no layout at all; a layout of the app's own is
 * never touched. `templates/starter` ships the same file.
 */
export const DEFAULT_LAYOUT_TEMPLATE = dedent`
  <script setup lang="ts">
  // The frame of the app: the header with your brand, the workspace switcher,
  // the notification bell and the account menu, then the app-wide notices and
  // your page. Put your links in the \`nav\` slot, and your buttons before the
  // account menu in \`actions\`. \`<AppShell :switcher="false">\` hides the
  // switcher for an app whose people never share a workspace.
  const { brand } = useBackendConfig()
  </script>

  <template>
    <AppShell>
      <template #brand>
        <NuxtLink to="/">
          {{ brand.name || 'Your app' }}
        </NuxtLink>
      </template>
      <slot />
    </AppShell>
  </template>
  ` + '\n'

/**
 * `pages/index.vue`, the home page `npx nuxt-backend init` writes when the
 * app has no route for `/`: once the root component renders `<NuxtPage />`,
 * the module's pages turn the router on, and an app without a page at `/`
 * answers it with a 404. It names the app and links to the sign-in page, or
 * to the account once signed in, through the paths the module mounted them
 * at. Written only where nothing answers `/` (see `ensureIndexPage`), and
 * never over a file. `templates/starter` ships a home page of its own.
 */
export const DEFAULT_INDEX_PAGE_TEMPLATE = dedent`
  <script setup lang="ts">
  // The app's home page, which \`npx nuxt-backend init\` wrote because nothing
  // answered at /: make it yours. It names the app, and links to the sign-in
  // page, or to the account once signed in.
  const { brand } = useBackendConfig()
  const { isSignedIn } = useAuth()
  const login = usePagePath('login')
  const profile = usePagePath('profile')
  </script>

  <template>
    <div>
      <h1>{{ brand.name || 'Your app' }}</h1>
      <NuxtLink
        v-if="isSignedIn && profile"
        :to="profile"
      >
        Your account
      </NuxtLink>
      <NuxtLink
        v-else-if="!isSignedIn && login"
        :to="login"
      >
        Sign in
      </NuxtLink>
    </div>
  </template>
  ` + '\n'
