// Type-check a consumer app against the BUILT package.
//
// This package's product is its types, and nothing else checks that the emitted
// `.d.ts` files actually compile in an app. `vue-tsc` in the `static` job checks
// the sources. `attw` checks that the declarations resolve. Neither answers the
// question a user has: with this tarball installed, does
// `useBilling()` in a page — and `defineBackend({ … })` in the
// app's Convex functions — type-check?
//
// It runs against the directory the pack job already installed the tarball into,
// so what gets checked is the real published package, not the workspace.
//
//   node scripts/check-consumer-types.mjs <app-dir>
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { step } from './lib/step.mjs'

const appDir = process.argv[2]
if (!appDir) {
  console.error('usage: node scripts/check-consumer-types.mjs <app-dir>')
  process.exit(1)
}

// The checkers are the exact versions this repository resolved, read out of its
// own node_modules rather than from the manifest's ranges. Handing npm
// `vue-tsc: ^3.3.11` would install whatever is newest, so this job could check
// the published declarations with a different compiler than the `static` job
// used on the sources — and the two could then disagree about the same types.
const installed = (name) => {
  const path = new URL(`../node_modules/${name}/package.json`, import.meta.url)
  return JSON.parse(readFileSync(path, 'utf8')).version
}
const checkers = ['vue-tsc', 'typescript', '@types/node'].map(
  name => `${name}@${installed(name)}`,
)
console.log(`check:consumer-types: ${checkers.join(' ')}`)

// Nuxt's documented per-context setup, written out rather than extended: an
// app's tsconfig references the four generated contexts and holds no files of
// its own. https://nuxt.com/docs/4.x/guide/directory-structure/tsconfig
//
// The Convex functions directory needs no exclude here: none of the four
// contexts include it, and it is checked on its own below.
writeFileSync(
  join(appDir, 'tsconfig.json'),
  `${JSON.stringify({
    files: [],
    references: [
      { path: './.nuxt/tsconfig.app.json' },
      { path: './.nuxt/tsconfig.server.json' },
      { path: './.nuxt/tsconfig.shared.json' },
      { path: './.nuxt/tsconfig.node.json' },
    ],
  }, null, 2)}\n`,
)

const run = (label, file, args) => step(label, file, args, { cwd: appDir })

console.log(`check:consumer-types: ${appDir}\n`)

// npm, not pnpm: this directory was installed by the consumer's npm and has no
// pnpm workspace above it.
run('Install checkers', 'npm', ['install', '--no-audit', '--no-fund', '--no-save', ...checkers])

// Generates the four `.nuxt/tsconfig.*.json` the references above point at,
// plus the `#convex/*` aliases the module registers.
run('Prepare', 'npx', ['--no-install', 'nuxt', 'prepare'])

// A type that leads to a file the package does not ship reads as `any`, and
// the app compiles all the same. So one more file asks, of everything the
// module registers and `#backend/headless` exports, that no prop and no
// returned field is `any`: a name that has one fails with the fields it found.
const { autoImports, headless } = JSON.parse(readFileSync(join(appDir, 'node_modules/nuxt-backend/skills/nuxt-backend/references/surface.json'), 'utf8'))
const union = names => names.map(name => `'${name}'`).join(' | ')
writeFileSync(join(appDir, 'app/nuxt-backend-types.ts'), `import type { AllowedComponentProps, VNodeProps } from 'vue'

type IsAny<T> = 0 extends 1 & T ? true : false
type AnyFields<T> = IsAny<T> extends true ? 'any' : { [K in keyof T]-?: IsAny<T[K]> extends true ? K : never }[keyof T]
type Props<C> = IsAny<C> extends true ? C : C extends new (...args: never) => { $props: infer P } ? Omit<P, keyof VNodeProps | keyof AllowedComponentProps> : never
type Component = ${union([...autoImports.components, ...autoImports.parts])}
type Composable = ${union(autoImports.composables.filter(name => name.startsWith('use')))}
type Headless = ${union(headless)}

declare const props: { [K in Component]: AnyFields<Props<(typeof import('#components'))[K]>> }
declare const returned: { [K in Composable]: AnyFields<ReturnType<(typeof import('#imports'))[K]>> }
declare const headless: { [K in Headless]: AnyFields<ReturnType<(typeof import('#backend/headless'))[K]>> }
export const readAsAny: [Record<Component, never>, Record<Composable, never>, Record<Headless, never>] = [props, returned, headless]
`)

// `--build`, not `--noEmit`. The tsconfig above is solution-style — `files: []`
// plus four project references — and `vue-tsc --noEmit` on one of those checks
// nothing at all: it reports success having compiled zero files, so this would
// pass whatever the declarations do. Checked by planting a real type error in
// the consumer app: `--noEmit` exits 0, `--build` exits 2.
run('Type check the consumer', 'npx', ['--no-install', 'vue-tsc', '--build'])

// An app skips the errors inside declarations (`skipLibCheck`, Nuxt's
// default), where a name that is not there reads as `any` and says nothing. So
// the package's own are read once with the errors on: a declaration that names
// what another one no longer exports (`@internal` strips it) fails here. An
// optional peer the app did not install is the one thing they may miss.
const { peerDependenciesMeta = {} } = JSON.parse(readFileSync(join(appDir, 'node_modules/nuxt-backend/package.json'), 'utf8'))
const optional = Object.keys(peerDependenciesMeta).filter(name => peerDependenciesMeta[name].optional)
console.log('::group::Type check the package\'s declarations')
const { stdout, stderr, status, error } = spawnSync('npx', ['--no-install', 'vue-tsc', '--project', '.nuxt/tsconfig.app.json', '--noEmit', '--skipLibCheck', 'false', '--pretty', 'false'], { cwd: appDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
if (error) throw error
// It exits with an error for the checks below to sort. One with none to show never ran.
if (status !== 0 && !stdout.includes('error TS')) throw new Error(`check:consumer-types: vue-tsc read no declaration (exit ${status}). ${stderr}`)
const mistakes = stdout.split('\n')
  .filter(line => /^(?:node_modules\/nuxt-backend\/|\.nuxt\/).*error TS/.test(line) && line.includes('nuxt-backend'))
  // Nuxt types its plugins this way itself: its own fail the same check.
  .filter(line => !line.startsWith('.nuxt/types/plugins.d.ts'))
  .filter(line => !optional.some(name => line.includes(`Cannot find module '${name}`)))
console.log(mistakes.length ? mistakes.join('\n') : 'no mistakes')
console.log('::endgroup::')
if (mistakes.length) {
  console.error(`check:consumer-types: ${mistakes.length} mistake(s) in the package's declarations, which an app reads as \`any\``)
  process.exit(1)
}

// The other half of the package: the app's Convex functions (`backend/` — the
// scaffold's integrations, the `components.backend.*` references its codegen
// wrote, the component's own declarations under dist/convex). Convex checks
// this directory with the tsconfig it writes for a new project; the same file
// is written here when the app has none, and checked with the same compiler.
const functionsDir = join(appDir, 'backend')
if (existsSync(join(functionsDir, '_generated/api.d.ts'))) {
  // One exclusive create (`wx`) rather than exists-then-write, as in
  // `scaffoldBackendFiles`: a tsconfig the app already has is kept, whenever
  // it appeared.
  try {
    writeFileSync(join(functionsDir, 'tsconfig.json'), `${JSON.stringify({
      compilerOptions: {
        allowJs: true,
        strict: true,
        moduleResolution: 'Bundler',
        skipLibCheck: true,
        allowSyntheticDefaultImports: true,
        target: 'ESNext',
        lib: ['ES2023', 'dom'],
        forceConsistentCasingInFileNames: true,
        module: 'ESNext',
        isolatedModules: true,
        noEmit: true,
      },
      include: ['./**/*'],
      exclude: ['./_generated'],
    }, null, 2)}\n`, { flag: 'wx' })
  }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  run('Type check the Convex functions', 'npx', ['--no-install', 'tsc', '-p', functionsDir])
}
else {
  console.log('check:consumer-types: no backend/_generated in the app — the Convex functions were not codegen\'d, skipping their type check\n')
}

console.log('check:consumer-types: the published declarations compile in a real app')
