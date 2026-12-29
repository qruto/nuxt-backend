import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vitest/config'

// The one alias map for the tests: the names a test imports instead of a
// relative path into src/, so moving a file is one line here, not an edit in
// every test that reads it. Three families, every one exact (`nuxt-backend/billing`
// never matches `nuxt-backend/billing/x`):
//
// - `nuxt-backend/<subpath>`: the source of a public entry. Derived from
//   package.json `exports` read backwards (`./dist/<path>.js` ↔ `src/<path>.ts`),
//   so a new subpath needs no edit here.
// - `#dist/<subpath>`: the same entry as an app loads it, the built file
//   `exports` names. Only for the convex-component suites that mock or share
//   the build the scaffold's backends run (test/helpers/scaffold-backend.ts).
// - `#hub/<name>`: an internal module many tests share, listed by hand below.
//
// Read by vitest.config.ts (`testAliases`, every project) and by the root
// nuxt.config.ts, which writes them into .nuxt/tsconfig.json as `paths`: the
// root type check and test/types/tsconfig.json (which inherits them) resolve
// each name to the file the tests run. test/unit/test-aliases.test.ts holds
// the generated tsconfig to this map and the tests to the names.

/** The repository root, as Vite writes module ids: forward slashes, on Windows too. */
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/')

/**
 * Internal modules many tests share (15 importing files or more when the map
 * was made), by a name that outlives a move. Never a public entry's source:
 * that one is `nuxt-backend/<subpath>`.
 */
export const HUBS = {
  '#hub/errors': 'src/convex/core/errors.ts',
  '#hub/catalog': 'src/convex/billing/catalog.ts',
  '#hub/constants': 'src/convex/core/constants.ts',
  '#hub/labels': 'src/convex/labels/index.ts',
  '#hub/component-schema': 'src/convex/components/backend/schema.ts',
  '#hub/component-api': 'src/convex/components/backend/_generated/api.ts',
  '#hub/billing': 'src/convex/billing/index.ts',
  '#hub/referrals': 'src/convex/billing/referrals/index.ts',
  '#hub/plan-change': 'src/convex/billing/plan-change.ts',
  '#hub/billing-records': 'src/convex/billing/types/records.ts',
  '#hub/billing-sync': 'src/cli/billing/sync.ts',
  '#hub/convex-cli': 'src/convex-cli.ts',
  '#hub/auth-session': 'src/runtime/auth/utils/auth-session.ts',
  // The modules behind the 0.6 import paths, which a test still reads whole:
  // the setup* entry points, the builders and the helpers 0.7 keeps internal.
  '#hub/functions': 'src/convex/core/functions.ts',
  '#hub/rate-limit': 'src/convex/core/rate-limit.ts',
  '#hub/monitoring': 'src/convex/core/monitoring/index.ts',
  '#hub/routes': 'src/convex/core/routes.ts',
  '#hub/audit': 'src/convex/events/index.ts',
  '#hub/account': 'src/convex/auth/account/index.ts',
  '#hub/admin': 'src/convex/auth/admin/index.ts',
  '#hub/auth': 'src/convex/auth/index.ts',
  '#hub/email': 'src/convex/email/index.ts',
  '#hub/notifications': 'src/convex/email/notifications/index.ts',
  '#hub/ai': 'src/convex/ai/index.ts',
  '#hub/access': 'src/convex/access/index.ts',
  '#hub/flags': 'src/convex/flags/index.ts',
  '#hub/presence': 'src/convex/data/presence.ts',
  '#hub/search': 'src/convex/data/search.ts',
  '#hub/storage': 'src/convex/data/storage.ts',
  '#hub/workflows': 'src/convex/data/workflows.ts',
  // The builders as the built package holds them, for a suite that shares the build the scaffold's backends run.
  '#hub/built-functions': 'dist/convex/core/functions.js',
  '#hub/built-billing': 'dist/convex/billing/index.js',
} as const satisfies Record<`#hub/${string}`, string>

type ExportTarget = string | { types?: string, import?: string, default?: string }

/** A public entry: one `exports` key, with the files each reader loads for it. */
export interface PublicEntry {
  /** The `exports` key: `.` or `./<subpath>`. */
  key: string
  /** `nuxt-backend`, or `nuxt-backend/<subpath>`. */
  specifier: string
  /** The source the tests run and type-check. */
  source: string
  /** What an app's bundler loads (the `default` target), or null for a types-only entry. */
  built: string | null
  /** What an app's TypeScript reads (the `types` target). */
  types: string
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, ExportTarget> }

/** `./dist/<path>.<js|mjs|d.ts|d.mts>` is built from `src/<path>.ts`; a target under src/ is its own source. */
function sourceOf(key: string, target: string): string {
  const path = target.replace(/^\.\//, '')
  const source = path.startsWith('src/') ? path : path.replace(/^dist\//, 'src/').replace(/\.d\.m?ts$|\.m?js$/, '.ts')
  if (!existsSync(ROOT + source)) throw new Error(`test/aliases.ts: the export "${key}" (${target}) has no source at ${source}`)
  return source
}

/**
 * Every public entry, from package.json `exports`. Not the manifest's own
 * key, nor the `.js` twins Convex codegen writes into an app: no test
 * imports those.
 */
export const PUBLIC_ENTRIES: PublicEntry[] = Object.entries(manifest.exports)
  .filter(([key]) => key !== './package.json' && !key.endsWith('.js'))
  .map(([key, target]) => {
    const { types, import: esm, default: fallback } = typeof target === 'string' ? { types: target, import: target, default: target } : target
    const built = esm ?? fallback
    const local = (path: string) => path.replace(/^\.\//, '')
    return {
      key,
      specifier: key === '.' ? 'nuxt-backend' : `nuxt-backend/${key.slice(2)}`,
      source: sourceOf(key, (built ?? types)!),
      built: built ? local(built) : null,
      types: local((types ?? built)!),
    }
  })

/**
 * Every alias, name → repository-relative path. `run` is what a test loads,
 * `types` what the type check reads: they differ only for `#dist/*`, whose
 * types are the built declarations.
 */
export function testAliasMap(reader: 'run' | 'types' = 'run'): Map<string, string> {
  const map = new Map<string, string>()
  for (const entry of PUBLIC_ENTRIES) map.set(entry.specifier, entry.source)
  for (const entry of PUBLIC_ENTRIES) {
    if (entry.key !== '.' && entry.built) map.set(`#dist/${entry.key.slice(2)}`, reader === 'run' ? entry.built : entry.types)
  }
  for (const [name, path] of Object.entries(HUBS)) map.set(name, path)
  return map
}

/**
 * The file an app's bundler loads for `nuxt-backend[/<subpath>]`, read from
 * `exports` the way it reads it (`import`, else `default`); null when the
 * package exports no runtime file under that name.
 */
export function builtEntry(specifier: string): string | null {
  const key = specifier === 'nuxt-backend' ? '.' : `./${specifier.slice('nuxt-backend/'.length)}`
  const target = Object.hasOwn(manifest.exports, key) ? manifest.exports[key] : undefined
  const built = typeof target === 'string' ? target : target?.import ?? target?.default
  return built ? ROOT + built.replace(/^\.\//, '') : null
}

/**
 * Whether an importer is test code: a test or a helper under test/, never an
 * app a test runs — test/fixtures, the website's backend, a template — whose
 * `nuxt-backend/*` keeps meaning the package an app installs.
 */
export function isTestCode(importer: string | undefined): boolean {
  return !!importer && importer.startsWith(`${ROOT}test/`) && !importer.startsWith(`${ROOT}test/fixtures/`)
}

/**
 * The map as a Vite plugin, for every Vitest project, answering test code
 * only (`isTestCode`). A plugin rather than `resolve.alias`, which Vite
 * applies to every importer before any plugin runs.
 */
export function testAliases(): Plugin {
  const map = testAliasMap('run')
  return {
    name: 'nuxt-backend:test-aliases',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      const target = isTestCode(importer) ? map.get(source) : undefined
      return target ? await this.resolve(ROOT + target, importer, { ...options, skipSelf: true }) : null
    },
  }
}

/** The map as tsconfig `paths`: absolute, so they hold wherever the tsconfig that declares them sits. */
export function testAliasPaths(): Record<string, string[]> {
  return Object.fromEntries([...testAliasMap('types')].map(([name, path]) => [name, [ROOT + path]]))
}
