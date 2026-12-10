import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The upgrade fixture. templates/starter as the last release shipped it, a
// committed snapshot that scripts/upgrade-fixture.mjs writes from git history
// (no network, no history needed at test time): the unit test asserts what
// `doctor --fix` adds to it and how `upgrade` moves it to the 0.7 layout,
// the e2e test also typechecks and builds the result. The repair machinery
// itself (test/unit/cli-upgrade.test.ts) also runs on a drifted copy of it,
// {@link checkoutDriftedStarter}, so a file of the app's own has something
// to repair whatever the snapshot lacks.

/**
 * The snapshot the fixture upgrades from, by its label under
 * test/fixtures/upgrade/: the starter 0.6.0 shipped. At each release, write
 * the starter it shipped there (`node scripts/upgrade-fixture.mjs <tag>
 * <version>`), point this at it, empty {@link ADDED_SINCE_BASE} and delete
 * the old `starter.json` (the `surface.json` beside 0.6.0's stays: 0.7's
 * rename map is checked against it, test/unit/upgrade-surface.test.ts).
 */
export const UPGRADE_BASE = '0.6.0'

/**
 * What the scaffold gained after {@link UPGRADE_BASE}, which `doctor --fix`
 * must add to the old starter while it is still on the 0.6 layout:
 * backend files, `convex.config.ts` mounts (by component name) and the
 * env names the `backend` component declares since. A change that is not
 * an addition (a file, mount or forward the scaffold drops) is edited into
 * the snapshot by hand instead:
 * the repair does not rewrite an app's code. Every PR that changes the
 * scaffold adds its own here.
 */
export const ADDED_SINCE_BASE = {
  files: [] as string[],
  mounts: [] as string[],
  forwards: [] as string[],
}

/**
 * What {@link checkoutDriftedStarter} takes out of the {@link UPGRADE_BASE}
 * starter's `convex.config.ts`: a mount (its import and its `app.use`).
 * The file no longer holds 0.6's scaffold text, so `upgrade` keeps it as the
 * app's own and puts the mount back, measured against the managed file. Not
 * a value to keep up: a scaffold change touches it only when it drops the
 * mount, and then the checkout throws and names it.
 */
export const DRIFT = { mount: 'workpool' } as const

/** Write a fixture's files into a new directory under `parent` and return it. */
function checkout(parent: string, fixture: string): string {
  const { files } = JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/upgrade/${fixture}`, import.meta.url)), 'utf-8')) as { files: Record<string, string> }
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, 'upgrade-'))
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), contents)
  }
  return dir
}

/** Write the {@link UPGRADE_BASE} starter into a new directory under `parent` and return it. */
export function checkoutBaseStarter(parent: string): string {
  return checkout(parent, `${UPGRADE_BASE}/starter.json`)
}

/**
 * Write the {@link UPGRADE_BASE} starter into a new directory under `parent`,
 * {@link DRIFT} taken out, and return it: an older starter whose
 * `convex.config.ts` is the app's own and lacks a mount, for the tests of
 * the repair machinery (diffs, dry runs, links, a functions directory
 * outside the app).
 */
export function checkoutDriftedStarter(parent: string): string {
  const dir = checkoutBaseStarter(parent)
  const config = join(dir, 'backend/convex.config.ts')
  let source = readFileSync(config, 'utf-8')
  for (const line of [
    `import ${DRIFT.mount} from '@convex-dev/${DRIFT.mount}/convex.config'\n`,
    `app.use(${DRIFT.mount})\n`,
  ]) {
    if (!source.includes(line)) throw new Error(`The ${UPGRADE_BASE} starter's convex.config.ts has no ${JSON.stringify(line)}: pick another DRIFT in test/helpers/upgrade-fixture.ts.`)
    source = source.replace(line, '')
  }
  writeFileSync(config, source)
  return dir
}

/**
 * What {@link customizeStarter} gives a starter: a brand and a label in
 * app.config, and a packaged page moved in nuxt.config, so the generated
 * config (or, on the 0.6 layout, the brand, labels and paths files) has
 * something of the app's own to carry.
 */
export const CUSTOM = { brand: 'Panels', label: 'Your strip is ready', login: '/sign-in' } as const

/** Give the starter in `dir` the app config of {@link CUSTOM}: an app.config and a nuxt.config of its own. */
export function customizeStarter(dir: string): void {
  mkdirSync(join(dir, 'app'), { recursive: true })
  writeFileSync(join(dir, 'app/app.config.ts'), `export default defineAppConfig({ backend: { brand: { name: '${CUSTOM.brand}' }, labels: { notifications: { strip_ready: { title: '${CUSTOM.label}' } } } } })\n`)
  const config = join(dir, 'nuxt.config.ts')
  const source = readFileSync(config, 'utf-8')
  const modules = '  modules: [\'nuxt-backend\'],\n'
  if (!source.includes(modules)) throw new Error(`The ${UPGRADE_BASE} starter's nuxt.config.ts has no ${JSON.stringify(modules)}: update customizeStarter in test/helpers/upgrade-fixture.ts.`)
  writeFileSync(config, source.replace(modules, `${modules}  backend: { pages: { login: '${CUSTOM.login}' } },\n`))
}

/** A rename map entry, as the core skill's `references/renames.json` ships it. */
interface ShippedRename { release?: string, from: string, to: string | null, scope?: string[], match?: string, auto?: boolean }

/** Whether release `a` is later than `b`, both `major.minor.patch`. */
function laterThan(a: string, b: string): boolean {
  const [x, y] = [a, b].map(version => version.split('.').map(Number))
  const at = x!.findIndex((part, index) => part !== y![index])
  return at !== -1 && x![at]! > y![at]!
}

/**
 * Make the rename map's mechanical edits in an app, as an upgrade past
 * {@link UPGRADE_BASE} makes them: each entry marked `auto` of a later
 * release, read from the shipped `renames.json` (so the map `pnpm generate`
 * wrote is the one proven), replaces each use its `match` finds in its
 * `scope` files with `to`. A match that spells the old name in more (an
 * import path in its quotes) keeps the rest. Answers the files it changed.
 */
export function applyAutoRenames(dir: string): string[] {
  const shipped = JSON.parse(readFileSync(fileURLToPath(new URL('../../skills/nuxt-backend/references/renames.json', import.meta.url)), 'utf-8')) as { renames: ShippedRename[] }
  const changed = new Set<string>()
  for (const entry of shipped.renames) {
    if (!entry.auto || entry.to === null || !entry.match || !entry.scope || !entry.release || !laterThan(entry.release, UPGRADE_BASE)) continue
    const { from, to } = entry
    const pattern = new RegExp(entry.match, 'g')
    for (const file of globSync(entry.scope, { cwd: dir, exclude: path => /(?:^|\/)(?:node_modules|\.nuxt|\.output|_generated)$/.test(path) })) {
      const source = readFileSync(join(dir, file), 'utf-8')
      const next = source.replace(pattern, found => (found.includes(from) ? found.split(from).join(to) : to))
      if (next === source) continue
      writeFileSync(join(dir, file), next)
      changed.add(file)
    }
  }
  return [...changed].sort()
}

/** Remove a fixture directory. */
export function removeFixture(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}
