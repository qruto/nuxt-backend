import { type ApiLock, lockDifference, type LockDifference, lockLocation, lockOf, packagedFunctions, readLock, sameLock, writeLock } from '../api-lock'
import { backendFileOf } from '../backend-file'
import { appBrandOf } from '../brand-file'
import { brandFileLocation, syncBrandFile } from '../brand-sync'
import { configFileLocation, configPartsOf, syncConfigFile } from '../config-file'
import { fixConvexConfig } from '../convex-config'
import { appLabelsOf } from '../labels-file'
import { labelsFileLocation, syncLabelsFile } from '../labels-sync'
import { usesScaffoldedLayout } from '../layout'
import { backendPathsOf, pathsSourceOf, type PathsSource } from '../paths-file'
import { pathsFileLocation, syncPathsFile } from '../paths-sync'
import { scaffoldBackendFiles } from '../scaffold'
import { adoptBackendDevScript } from './dev'
import { type LayoutMove, moveManagedFiles } from './upgrade/layout'

/** What the file repairs did. */
export interface ProjectRepairs {
  /** Files written, relative to the app root. */
  written: string[]
  /** Changes made to files that were there, one line each. */
  changes: string[]
  /** With `move`: what became of a 0.6 app's three shared files. */
  layout?: LayoutMove
  /** With `lock`: how the lock it wrote differs from the one it found; every function `added` when there was none. */
  lock?: LockDifference
}

interface RepairOptions {
  /** Where nuxt.config and app.config are read from, `rootDir` by default. */
  configRoot?: string
  /** Move an app on the 0.6 layout to `backend.ts`: `upgrade` does, `doctor --fix` does not. */
  move?: boolean
  /** Rewrite `api.lock.json` to what the installed package deploys: `upgrade` does, `doctor --fix` never. */
  lock?: boolean
}

/**
 * `doctor --fix`'s file repairs, everything it does before it pushes env:
 * restore the files of the functions directory the project lacks (an
 * existing `backend.ts` and lock are never overwritten), rewrite a managed
 * file that holds an earlier version's text, add the mounts an own
 * `convex.config.ts` lacks, write `config.generated.ts` from nuxt.config and
 * app.config when it says something else (what the module does on its next
 * start), and replace a `dev` script that stalls on a new deployment.
 * `nuxt-backend upgrade` runs exactly this with `move` and `lock`, and the
 * upgrade fixture runs it on an older starter. Resolves with the files it
 * wrote and the changes it made, one line each.
 *
 * `configRoot` is where nuxt.config and app.config are read from, `rootDir`
 * by default: `upgrade --dry-run` repairs a scratch copy that holds no
 * config, so it reads the app's own and writes the copy.
 */
export async function repairProjectFiles(rootDir: string, print: (line: string) => void = () => {}, { configRoot = rootDir, move = false, lock = false }: RepairOptions = {}): Promise<ProjectRepairs> {
  const changes: string[] = []
  const changed = (line: string) => {
    changes.push(line)
    print(`[nuxt-backend] doctor --fix: ${line}`)
  }
  const config = await loadConfig(configRoot)
  if (!move && usesScaffoldedLayout(rootDir)) {
    await repairScaffoldedFiles(rootDir, config, changed)
    return { written: [], changes }
  }
  // The lock as it was, before the scaffolder writes one where there is none.
  const held = lock ? readLock(rootDir) : null
  // backend.ts first: the managed files import it, and a watching `convex dev` pushes between writes.
  const { created, ...layout } = move ? moveManagedFiles(rootDir) : { created: [], moved: false, replaced: [], kept: [] }
  for (const name of created) print(`[nuxt-backend] Created ${name}`)
  for (const file of layout.replaced) changed(`${file} → the managed file (it held 0.6's scaffold text)`)
  const written = [...created, ...scaffoldBackendFiles(rootDir, { log: print, move })]
  for (const change of await fixConvexConfig(rootDir)) changed(change)
  const parts = await configPartsOf(config as Parameters<typeof configPartsOf>[0])
  if (parts && syncConfigFile(rootDir, parts) === 'written') changed(`${configFileLocation(rootDir).name} → the paths nuxt.config declares, and the brand and labels of app.config`)
  const devScript = adoptBackendDevScript(rootDir, { onlyCombined: true })
  if (devScript?.changed) changed(`scripts.dev → \`${devScript.script}\``)
  return { written, changes, ...(move ? { layout } : {}), ...(lock ? { lock: await rewriteLock(rootDir, held, changed) } : {}) }
}

/**
 * Write the lock the installed package deploys through the app's
 * `backend.ts` (every public function, or the app's own list), with the
 * app's `overrides` kept, and resolve with how it differs from `held`,
 * the lock that was there.
 */
async function rewriteLock(rootDir: string, held: ReturnType<typeof readLock>, changed: (line: string) => void): Promise<LockDifference> {
  const file = await backendFileOf(rootDir)
  const readable = held && !('unreadable' in held) ? held : null
  const before: ApiLock = readable ?? { version: 1, functions: {}, overrides: [] }
  const wanted = lockOf(packagedFunctions(), { exports: file, overrides: before.overrides })
  const difference = lockDifference(before, wanted)
  if (!sameLock(difference) || !readable) {
    writeLock(rootDir, wanted)
    const count = (names: string[], word: string) => names.length > 0 ? [`${names.length} ${word}`] : []
    changed(`${lockLocation(rootDir).name} → ${[...count(difference.added, 'added'), ...count(difference.removed, 'removed'), ...count(difference.changed, 'changed')].join(', ') || 'rewritten'}`)
  }
  return difference
}

/**
 * The repairs of an app still on the 0.6 layout: its mounts and route
 * groups, its three generated files, its dev script. Nothing of the 0.7
 * layout is written beside its files. Goes with src/layout.ts.
 */
async function repairScaffoldedFiles(rootDir: string, config: Awaited<ReturnType<typeof loadConfig>>, changed: (line: string) => void): Promise<void> {
  for (const change of await fixConvexConfig(rootDir)) changed(change)
  const source = config ? pathsSourceOf(config) : null
  if (source && syncPathsFile(rootDir, backendPathsOf(source)) === 'written') changed(`${pathsFileLocation(rootDir).name} → the paths nuxt.config declares`)
  const brand = await appBrandOf(config as Parameters<typeof appBrandOf>[0])
  if (brand && syncBrandFile(rootDir, brand) === 'written') changed(`${brandFileLocation(rootDir).name} → the brand app.config declares`)
  const labels = await appLabelsOf(config as Parameters<typeof appLabelsOf>[0])
  if (labels && syncLabelsFile(rootDir, labels) === 'written') changed(`${labelsFileLocation(rootDir).name} → the labels app.config sets`)
  const devScript = adoptBackendDevScript(rootDir, { onlyCombined: true })
  if (devScript?.changed) changed(`scripts.dev → \`${devScript.script}\``)
}

/** The app's resolved nuxt.config, or `null` when it does not load. */
async function loadConfig(rootDir: string): Promise<{ backend?: PathsSource, modules?: unknown[] } | null> {
  try {
    const { loadNuxtConfig } = await import('@nuxt/kit')
    return await loadNuxtConfig({ cwd: rootDir }) as { backend?: PathsSource, modules?: unknown[] }
  }
  catch {
    return null
  }
}
