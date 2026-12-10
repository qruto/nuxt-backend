/**
 * `api.lock.json`: the public functions the star of `backend.ts` deploys,
 * committed beside it. One star makes a function public the moment a
 * version of the package adds it, so the lock is where that shows: a new
 * name, a function that left, or one whose arguments or return changed is a
 * line of a diff in a pull request.
 *
 *   {
 *     "version": 1,
 *     "functions": {
 *       "getPricing": "query 5f0e3a1c9d2b7a64 0c1d2e3f4a5b6c7d public",
 *       "setFlag": "mutation 91ab23cd45ef6701 - admin+recentSignIn"
 *     },
 *     "overrides": []
 *   }
 *
 * Each function is one line: its kind, a hash of its argument validator, a
 * hash of its return validator (`-` when it declares none) and its policy
 * (`-` when it has none yet), read from the package's own list
 * (src/convex/api.manifest.json). A policy reads as its access, then each
 * guard: `user+sensitive`, `member+roles=owner,admin`,
 * `admin+recentSignIn`; so a function whose access is weakened, `admin`
 * to `user`, is a changed line as a new argument is. Internal functions are
 * not listed: nothing outside the deployment can call them. `overrides`
 * names the public packaged functions the app replaces on purpose with an
 * export of the same name in `backend.ts`; `doctor` reads it.
 *
 * `init` and `doctor --fix` write the lock only when it is missing,
 * `upgrade` rewrites it and prints what changed, and `doctor` fails while
 * it differs from what the installed package would deploy. `doctor --fix`
 * never writes over one: accepting a change to the public API is a
 * decision.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageDir } from './dirs'
import { generatedFileLocation } from './generated-file'
import { readTextIfPresent } from './source-text'
import type { ListedExport } from './backend-file'

/** The lock's name, in the functions directory. */
export const LOCK_FILE = 'api.lock.json'

/** One packaged function, as the package's list has it. */
export interface PackagedFunction {
  name: string
  domain: string
  kind: 'query' | 'mutation' | 'action'
  visibility: 'public' | 'internal'
  args: string
  returns: string | null
  /** Who may call it and what else it takes (`Policy`), its keys sorted; `null` for a function not on the package's builder yet. */
  policy: { access: string, [key: string]: unknown } | null
  /** The key of `defineBackend` that builds it, when not every app has it. */
  needs?: string
}

let packaged: PackagedFunction[] | undefined

/** Every function `nuxt-backend/api` exports, read once from the package's list. */
export function packagedFunctions(): readonly PackagedFunction[] {
  packaged ??= (JSON.parse(readFileSync(join(packageDir, 'src/convex/api.manifest.json'), 'utf8')) as { functions: PackagedFunction[] }).functions
  return packaged
}

/** The lock, as the file holds it. */
export interface ApiLock {
  version: 1
  /** Each public function's line, by name: `<kind> <args hash> <returns hash or -> <policy or ->`. */
  functions: Record<string, string>
  /** Public packaged functions the app replaces on purpose. */
  overrides: string[]
}

/** How `backend.ts` exports the packaged functions: the star, and the names it lists (renamed ones under their new name). */
export interface PackagedExports {
  star: boolean
  listed: readonly ListedExport[]
}

/**
 * The packaged functions an app deploys, by the name each deploys as: every
 * one with the star, and each one it exports by name, a renamed one under
 * its new name. The one count the lock and `doctor`'s override rule share.
 */
export function deployedFunctions(functions: readonly PackagedFunction[], { star, listed }: PackagedExports = { star: true, listed: [] }): Map<string, PackagedFunction> {
  const byName = new Map(functions.map(fn => [fn.name, fn]))
  const deployed = new Map(star ? byName : [])
  for (const entry of listed) {
    const fn = byName.get(entry.from)
    if (fn) deployed.set(entry.name, fn)
  }
  return deployed
}

/**
 * The lock the installed package would write: every public function the
 * app deploys (all of them for an app with the star, the default), each
 * under the name it deploys as. `overrides` is the app's own, carried over.
 */
export function lockOf(functions: readonly PackagedFunction[], { exports, overrides = [] }: { exports?: PackagedExports | null, overrides?: readonly string[] } = {}): ApiLock {
  const rows = [...deployedFunctions(functions, exports ?? undefined)].filter(([, fn]) => fn.visibility === 'public').sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return {
    version: 1,
    functions: Object.fromEntries(rows.map(([name, fn]) => [name, `${fn.kind} ${fn.args} ${fn.returns ?? '-'} ${policyText(fn.policy)}`])),
    overrides: [...new Set(overrides)].sort(),
  }
}

/**
 * A policy as its lock line reads it: the access, then each guard in a fixed
 * order (`entity`, `roles`, `feature`, `sensitive`, `recentSignIn`), a
 * value after `=` where it is more than `true` (a list sorted); `-` for none.
 */
export function policyText(policy: PackagedFunction['policy']): string {
  if (!policy) return '-'
  const guards = ['entity', 'roles', 'feature', 'sensitive', 'recentSignIn'].flatMap((key) => {
    const value = policy[key]
    if (value === undefined) return []
    if (value === true) return [key]
    // A list is sorted, so the line does not depend on the order the source wrote it in.
    const text = Array.isArray(value) ? [...value].map(String).sort().join(',') : typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value)
    return [`${key}=${text}`]
  })
  return [policy.access, ...guards].join('+')
}

/** The lock's text: one function a line. Deterministic. */
export function renderLock(lock: ApiLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`
}

/** The lock's location, relative to the project and absolute. */
export function lockLocation(rootDir: string): { name: string, path: string } {
  return generatedFileLocation(rootDir, LOCK_FILE)
}

/** The app's lock; `null` when there is none, and the reason when it does not read. */
export function readLock(rootDir: string): ApiLock | null | { unreadable: string } {
  const text = readTextIfPresent(lockLocation(rootDir).path)
  if (text === undefined) return null
  try {
    const parsed = JSON.parse(text) as Partial<ApiLock>
    if (parsed.version !== 1 || !parsed.functions || typeof parsed.functions !== 'object' || Array.isArray(parsed.functions)) return { unreadable: 'it is not a version 1 lock' }
    const functions = Object.fromEntries(Object.entries(parsed.functions).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    const overrides = Array.isArray(parsed.overrides) ? parsed.overrides.filter((name): name is string => typeof name === 'string') : []
    return { version: 1, functions, overrides }
  }
  catch (error) {
    return { unreadable: error instanceof Error ? error.message : String(error) }
  }
}

/** Write the lock. */
export function writeLock(rootDir: string, lock: ApiLock): void {
  writeFileSync(lockLocation(rootDir).path, renderLock(lock))
}

/** What separates two locks' functions. */
export interface LockDifference {
  /** In `wanted` and not in `held`: functions the package would newly deploy. */
  added: string[]
  /** In `held` and not in `wanted`: functions that are gone. */
  removed: string[]
  /** In both, with another kind, argument or return validator, or policy. */
  changed: string[]
}

/** How `wanted` (what the installed package deploys) differs from `held` (the committed lock). */
export function lockDifference(held: ApiLock, wanted: ApiLock): LockDifference {
  const added = Object.keys(wanted.functions).filter(name => !(name in held.functions))
  const removed = Object.keys(held.functions).filter(name => !(name in wanted.functions))
  const changed = Object.keys(wanted.functions).filter(name => name in held.functions && held.functions[name] !== wanted.functions[name])
  return { added, removed, changed }
}

/** Whether a difference holds nothing. */
export function sameLock(difference: LockDifference): boolean {
  return difference.added.length === 0 && difference.removed.length === 0 && difference.changed.length === 0
}
