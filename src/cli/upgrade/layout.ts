/**
 * `nuxt-backend upgrade`'s move of a 0.6 app to the one layout of 0.7.0.
 *
 * 0.6 scaffolded a file per domain; 0.7.0 has `backend.ts`, three managed
 * files, one generated config and a lock. The move writes those and deletes
 * nothing: a 0.6 file holds the app's own options and code, which only its
 * author can carry into `defineBackend`. What it leaves is listed, so the
 * report says which files to delete once their options have moved.
 *
 * `convex.config.ts`, `auth.config.ts` and `http.ts` exist in both layouts
 * under the same names. One that still holds 0.6's scaffold text, to the
 * formatter's eye (src/managed-files.ts hashes it), was never the app's own
 * and becomes the managed file. Any other is the app's and stays, named in
 * the report with what it still reads.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveFunctionsDir } from '../../functions-dir'
import { MANAGED_FILES, type ManagedFile, MANAGED_MARKER, managedHash } from '../../managed-files'
import { readTextIfPresent } from '../../source-text'
import { BACKEND_FILE } from '../../backend-file'
import { CONFIG_FILE } from '../../config-file'
import { BACKEND_FILE_TEMPLATES, MANAGED_FILE_TEMPLATES } from '../../templates'

/** The hash of each managed file's text as 0.6 scaffolded it. */
const SCAFFOLD_0_6: Readonly<Record<ManagedFile, string>> = {
  'convex.config.ts': '6f9e7d441f25',
  'auth.config.ts': 'e0e30b9175f7',
  'http.ts': '706a983636bd',
}

/** What a 0.6 file of the app's own still reads that the move replaces. */
const STILL_READS: Readonly<Record<ManagedFile, string>> = {
  'convex.config.ts': 'it keeps working as it is; `doctor` checks its mounts',
  'auth.config.ts': 'it reads `paths.generated.ts`, which is no longer written: pass `config` of `./config.generated` to `defineAuthConfig`',
  'http.ts': 'it imports the 0.6 files: `import \'./backend\'` first, then `export { default } from \'nuxt-backend/http\'` or a router of your own',
}

/**
 * 0.6's files whose functions and options now come through `backend.ts`:
 * each domain's setup file, the builders, the rate limiter, and the three
 * generated files `config.generated.ts` replaces.
 */
export const REPLACED_FILES = [
  'auth.ts', 'account.ts', 'admin.ts', 'ai.ts', 'audit.ts', 'billing.ts', 'email.ts', 'flags.ts', 'notifications.ts', 'workflows.ts',
  'webhooks.ts', 'functions.ts', 'rateLimiter.ts', 'paths.generated.ts', 'brand.generated.ts', 'labels.generated.ts',
] as const

/** Convex Auth's component, as `convex.config.ts` imports it: a Better Auth backend never mounts it. */
const CONVEX_AUTH_COMPONENT = /\bfrom\s*['"]@convex-dev\/auth\/convex\.config['"]/

/**
 * Whether the functions directory runs Convex Auth: its `convex.config.ts`
 * mounts Convex Auth's component. Such a backend is the app's own, so no
 * command writes the package's files into it (they are Better Auth's) or
 * takes it for a 0.6 app, whatever files it has.
 */
export function runsConvexAuth(rootDir: string): boolean {
  return CONVEX_AUTH_COMPONENT.test(readTextIfPresent(join(rootDir, resolveFunctionsDir(rootDir), 'convex.config.ts')) ?? '')
}

/** The files only 0.6's module wrote, from nuxt.config and app.config. */
const GENERATED_0_6 = new Set<string>(['paths.generated.ts', 'brand.generated.ts', 'labels.generated.ts'])

/** An import from the package, as 0.6's setup files all made: `from 'nuxt-backend/auth'`. */
const PACKAGE_IMPORT = /\bfrom\s*['"]nuxt-backend(?:\/[\w.-]+)?['"]/

/**
 * The 0.6 files still in the functions directory, relative to the app root:
 * each of 0.6's names that holds a file only 0.6 wrote, one of its
 * generated files or a file that imports from the package. The names alone
 * say nothing: a Convex Auth app has its own `auth.ts`, and any Convex app
 * may have a `functions.ts`. None in a Convex Auth app.
 */
export function leftoverFiles(rootDir: string): string[] {
  if (runsConvexAuth(rootDir)) return []
  const functionsDir = resolveFunctionsDir(rootDir)
  return REPLACED_FILES.filter((file) => {
    const path = join(rootDir, functionsDir, file)
    return GENERATED_0_6.has(file) ? existsSync(path) : PACKAGE_IMPORT.test(readTextIfPresent(path) ?? '')
  }).map(file => `${functionsDir}/${file}`)
}

/**
 * Whether the app is still laid out as 0.6 scaffolded it: a 0.6 file
 * ({@link leftoverFiles}) beside no `backend.ts`. `upgrade` moves such an app; `init` and
 * `doctor --fix` leave its functions directory alone and point there. A new
 * app has none of them, and is on the 0.7 layout from its first file.
 */
export function onLayout06(rootDir: string): boolean {
  return !existsSync(join(rootDir, resolveFunctionsDir(rootDir), BACKEND_FILE)) && leftoverFiles(rootDir).length > 0
}

/** What the move did with the three files both layouts name. */
export interface LayoutMove {
  /** Whether the app was on the 0.6 layout when the command started. */
  moved: boolean
  /** Files that held 0.6's scaffold text and now hold the managed file. */
  replaced: string[]
  /** Files of the app's own, left as they are, each with what it still reads. */
  kept: Array<{ file: string, reads: string }>
}

/**
 * Replace each of the three files that still holds 0.6's scaffold text
 * with the managed file, in an app on the 0.6 layout. `backend.ts` and
 * `config.generated.ts` are written first, where there are none: the
 * managed files import them, and a `convex dev` watching the directory
 * pushes whatever is there between two writes. The scaffolder writes the
 * rest after. `created` names those two when this wrote them.
 */
export function moveManagedFiles(rootDir: string): LayoutMove & { created: string[] } {
  if (!onLayout06(rootDir)) return { moved: false, replaced: [], kept: [], created: [] }
  const functionsDir = resolveFunctionsDir(rootDir)
  const created = [BACKEND_FILE, CONFIG_FILE].filter((file) => {
    const path = join(rootDir, functionsDir, file)
    if (existsSync(path)) return false
    writeFileSync(path, BACKEND_FILE_TEMPLATES[file]!)
    return true
  }).map(file => `${functionsDir}/${file}`)
  const move: LayoutMove & { created: string[] } = { moved: true, replaced: [], kept: [], created }
  for (const file of MANAGED_FILES) {
    const path = join(rootDir, functionsDir, file)
    const text = readTextIfPresent(path)
    if (text === undefined || text.startsWith(MANAGED_MARKER)) continue
    if (managedHash(text) === SCAFFOLD_0_6[file]) {
      writeFileSync(path, MANAGED_FILE_TEMPLATES[file])
      move.replaced.push(`${functionsDir}/${file}`)
    }
    else {
      move.kept.push({ file: `${functionsDir}/${file}`, reads: STILL_READS[file] })
    }
  }
  return move
}
