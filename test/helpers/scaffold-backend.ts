import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vitest/config'
import { builtEntry } from '../aliases.ts'

/** A directory as Vite writes module ids: forward slashes, on Windows too. */
const dir = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/')
/** The backends run as an app runs them: the scaffold, the zero-scaffold layout's app, and the Panels template's. */
const backends = [dir('../fixtures/registration/backend/'), dir('../fixtures/zero-scaffold/backend/'), dir('../../templates/panels/backend/')]

/** What `convex codegen` writes as JavaScript: generic builders and references, the same in every app. */
const GENERATED: Record<string, string> = {
  api: `import { anyApi, componentsGeneric } from 'convex/server'
export const api = anyApi
export const internal = anyApi
export const components = componentsGeneric()`,
  server: `export {
  queryGeneric as query,
  internalQueryGeneric as internalQuery,
  mutationGeneric as mutation,
  internalMutationGeneric as internalMutation,
  actionGeneric as action,
  internalActionGeneric as internalAction,
  httpActionGeneric as httpAction,
} from 'convex/server'
export const env = process.env`,
}

const VIRTUAL = '\0scaffold-generated:'

/**
 * Run `test/fixtures/registration/backend`, the scaffold an app gets,
 * `test/fixtures/zero-scaffold/backend`, an app `defineBackend` wires, and
 * `templates/panels/backend`, the tutorial's app, as that app would: its `nuxt-backend/*` imports resolve to this package
 * through its `exports`, as from the app's node_modules, and
 * `./_generated/api` and `./_generated/server` to what codegen writes. No
 * codegen and no deployment, so a test can load every module the scaffold
 * ships and call its functions with `nuxt-backend/test`.
 *
 * The backends' `nuxt-backend/*` is looked up in package.json `exports`
 * here, explicitly: the tests' aliases (test/aliases.ts), which point a
 * test's `nuxt-backend/*` at the sources, answer test code only and never
 * reach them. A test reaches that same build, to mock it or share its
 * instances, as `#dist/<subpath>`.
 */
export function scaffoldBackend(): Plugin {
  return {
    name: 'nuxt-backend:scaffold-backend',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!backends.some(backend => importer?.startsWith(backend))) return null
      if (source === 'nuxt-backend' || source.startsWith('nuxt-backend/')) {
        const built = builtEntry(source)
        if (!built) this.error(`${importer} imports ${source}, which the package does not export`)
        return await this.resolve(built, importer, { ...options, skipSelf: true })
      }
      const generated = /^\.\/_generated\/(api|server)(?:\.js)?$/.exec(source)?.[1]
      return generated ? VIRTUAL + generated : null
    },
    load(id) {
      return id.startsWith(VIRTUAL) ? GENERATED[id.slice(VIRTUAL.length)] : null
    },
  }
}
