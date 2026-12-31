import { type ApiLock, lockDifference, lockLocation, lockOf, packagedFunctions, readLock, sameLock, writeLock } from '../api-lock'
import { backendFileOf } from '../backend-file'
import { configFileLocation, configPartsOf, syncConfigFile } from '../config-file'
import { fixConvexConfig } from '../convex-config'
import { type AppConfig, appConfigLoader } from '../diagnostics/context'
import { scaffoldBackendFiles } from '../scaffold'
import { adoptBackendDevScript } from './dev'
import { runsConvexAuth } from '../convex-auth'

/** What the file repairs did. */
export interface ProjectRepairs {
  /** Files written, relative to the app root. */
  written: string[]
  /** Changes made to files that were there, one line each. */
  changes: string[]
}

/**
 * `doctor --fix`'s file repairs, everything it does before it pushes env:
 * restore the files of the functions directory the project lacks (an
 * existing `backend.ts` is never overwritten), rewrite a managed file that
 * holds another version's text, add the mounts an own `convex.config.ts`
 * lacks, write `config.generated.ts` from nuxt.config and app.config when it
 * says something else (what the module does on its next start; left as it is
 * in a folder with no nuxt.config), bring `api.lock.json` to what the
 * installed package deploys, and replace a `dev` script that stalls on a new
 * deployment. Resolves with the files it wrote and the changes it made, one
 * line each. It is all an app needs after a new version is installed.
 */
export async function repairProjectFiles(rootDir: string, print: (line: string) => void = () => {}): Promise<ProjectRepairs> {
  const changes: string[] = []
  const changed = (line: string) => {
    changes.push(line)
    print(`[nuxt-backend] doctor --fix: ${line}`)
  }
  // An app on Convex Auth: the functions directory is its own, with none of the package's files to repair or lock.
  const written = runsConvexAuth(rootDir) ? [] : await repairBackendFiles(rootDir, await appConfigLoader(rootDir)(), print, changed)
  adoptDevScript(rootDir, changed)
  return { written, changes }
}

/**
 * The functions directory's half of the repairs: write what the scaffold
 * lacks, add the mounts, sync the generated config, and rewrite the lock
 * last. Resolves with the files it wrote.
 */
async function repairBackendFiles(rootDir: string, config: AppConfig | null, print: (line: string) => void, changed: (line: string) => void): Promise<string[]> {
  const written = scaffoldBackendFiles(rootDir, { log: print })
  for (const change of await fixConvexConfig(rootDir)) changed(change)
  const parts = await configPartsOf(config as Parameters<typeof configPartsOf>[0])
  if (parts && syncConfigFile(rootDir, parts) === 'written') changed(`${configFileLocation(rootDir).name} → the paths nuxt.config declares, and the brand and labels of app.config`)
  await rewriteLock(rootDir, changed)
  return written
}

/** Replace a `dev` script that stalls on a new deployment. */
function adoptDevScript(rootDir: string, changed: (line: string) => void): void {
  const devScript = adoptBackendDevScript(rootDir, { onlyCombined: true })
  if (devScript?.changed) changed(`scripts.dev → \`${devScript.script}\``)
}

/**
 * Bring the lock to what the installed package deploys through the app's
 * `backend.ts` (every public function, or the app's own list), with the
 * app's `overrides` kept, and name each function it added, removed or
 * changed. A lock that already says so, or that is unreadable for a reason
 * other than its JSON, is left alone.
 */
async function rewriteLock(rootDir: string, changed: (line: string) => void): Promise<void> {
  const held = readLock(rootDir)
  const readable = held && !('unreadable' in held) ? held : null
  const before: ApiLock = readable ?? { version: 1, functions: {}, overrides: [] }
  const wanted = lockOf(packagedFunctions(), { exports: await backendFileOf(rootDir), overrides: before.overrides })
  const difference = lockDifference(before, wanted)
  if (readable && sameLock(difference)) return
  writeLock(rootDir, wanted)
  const names = (list: string[], word: string) => list.length > 0 ? [`${word} ${list.join(', ')}`] : []
  changed(`${lockLocation(rootDir).name} → ${readable ? [...names(difference.added, 'added'), ...names(difference.removed, 'removed'), ...names(difference.changed, 'changed')].join('; ') : 'rewritten'}`)
}
