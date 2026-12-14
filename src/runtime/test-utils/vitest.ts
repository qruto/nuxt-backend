import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** A path as Vite takes an alias target: forward slashes on every platform. */
const slashed = (path: string) => path.split('\\').join('/')

/**
 * The base module's real client entry, from its `exports` map. The real
 * path, so the file loads once, as the base module's own plugins load it.
 */
function baseClientEntry(): string {
  const manifest = realpathSync(createRequire(import.meta.url).resolve('nuxt-convex-module/package.json'))
  const { exports } = JSON.parse(readFileSync(manifest, 'utf8')) as { exports: Record<string, { import: string }> }
  return slashed(join(dirname(manifest), exports['./client']!.import))
}

/**
 * The Vitest preset for an app's tests, as a Vite plugin:
 * `plugins: [backendVitest()]` in each project that tests your Convex
 * functions with `nuxt-backend/test` or your components and pages over
 * {@link createBackendMock}. It does two things:
 *
 * - inlines `nuxt-backend`, so Vite transforms `nuxt-backend/test` where
 *   the package is installed: its `import.meta.glob` of the component's
 *   modules, and the official components' test kits it registers, which
 *   ship as TypeScript. Externalized, Node loads them and fails;
 * - swaps three imports for the mock's stand-ins: `#convex/auth-client`,
 *   the Better Auth client the session layer is built on (`useAuth`,
 *   `useBetterAuth`, the page guard), which the base module loads on first
 *   use; and `nuxt-convex-module/client` and `nuxt-convex-module/vue`, for
 *   the base module's own entry with every export kept, whose composables
 *   also provide the mock where a plain `mount()` needs it.
 *
 * One private name reaches the base module's real entry for that stand-in;
 * the session state the base module keeps between tests is reset through its
 * public `nuxt-convex-module/testing`. With the preset in a project, a test
 * needs no `vi.mock`.
 *
 * Component and page tests run in `@nuxt/test-utils`' `nuxt` environment
 * (`defineVitestProject`): it transforms the package and the base module,
 * which is where the swaps apply. Keep tests that need a live deployment in
 * a project without the preset.
 *
 * @example
 * ```ts [vitest.config.ts]
 * import { defineConfig } from 'vitest/config'
 * import { defineVitestProject } from '@nuxt/test-utils/config'
 * import { backendVitest } from 'nuxt-backend/test-utils'
 *
 * export default defineConfig({
 *   test: {
 *     projects: [
 *       {
 *         plugins: [backendVitest()],
 *         test: { name: 'backend', include: ['backend/**\/*.test.ts'], environment: 'edge-runtime' },
 *       },
 *       await defineVitestProject({
 *         plugins: [backendVitest()],
 *         test: { name: 'app', include: ['test/app/*.test.ts'], environment: 'nuxt' },
 *       }),
 *     ],
 *   },
 * })
 * ```
 */
export function backendVitest(): { name: string, config: () => { resolve: { alias: Record<string, string> }, test: { server: { deps: { inline: string[] } } } } } {
  const here = fileURLToPath(import.meta.url)
  // The built `.js` next to the built `.js`, the source `.ts` next to the source.
  const sibling = (name: string) => slashed(join(dirname(here), `${name}${extname(here)}`))
  return {
    name: 'nuxt-backend:vitest',
    config: () => ({
      resolve: {
        alias: {
          '#convex/auth-client': sibling('auth-client'),
          'nuxt-convex-module/client': sibling('client'),
          'nuxt-convex-module/vue': sibling('client'),
          '#backend-test-utils/base-client': baseClientEntry(),
        },
      },
      test: { server: { deps: { inline: ['nuxt-backend'] } } },
    }),
  }
}
