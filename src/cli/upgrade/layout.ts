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
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveFunctionsDir } from '../../functions-dir'
import { MANAGED_FILES, type ManagedFile, MANAGED_MARKER, managedHash } from '../../managed-files'
import { readTextIfPresent } from '../../source-text'
import { BACKEND_FILE } from '../../backend-file'
import { CONFIG_FILE } from '../../config-file'
import { onLayout06 } from '../../layout'
import { BACKEND_FILE_TEMPLATES, managedTemplates } from '../../templates'

/** The hash of each managed file's text as 0.6 scaffolded it. */
const SCAFFOLD_0_6: Readonly<Record<ManagedFile, string>> = {
  'convex.config.ts': '6f9e7d441f25',
  'auth.config.ts': 'e0e30b9175f7',
  'http.ts': '706a983636bd',
}

/** What a 0.6 file of the app's own still reads that the move replaces. */
const STILL_READS: Readonly<Record<ManagedFile, string>> = {
  'convex.config.ts': 'import `env` from `nuxt-backend/app`, 0.6\'s `backendEnv`, and delete the mounts of `@convex-dev/polar` and `@convex-dev/sharded-counter`; `doctor` checks the rest',
  'auth.config.ts': 'it reads `paths.generated.ts`, which is no longer written: pass `config` of `./config.generated` to `defineAuthConfig`',
  'http.ts': 'it imports the 0.6 files: `import \'./backend\'` first, then `export { default } from \'nuxt-backend/http\'` or a router of your own',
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
    // One exclusive create, so a file that appears meanwhile is kept, never overwritten.
    try {
      writeFileSync(path, BACKEND_FILE_TEMPLATES[file]!, { flag: 'wx' })
      return true
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
  }).map(file => `${functionsDir}/${file}`)
  const move: LayoutMove & { created: string[] } = { moved: true, replaced: [], kept: [], created }
  const templates = managedTemplates(rootDir)
  for (const file of MANAGED_FILES) {
    const path = join(rootDir, functionsDir, file)
    const text = readTextIfPresent(path)
    if (text === undefined || text.startsWith(MANAGED_MARKER)) continue
    if (managedHash(text) === SCAFFOLD_0_6[file]) {
      writeFileSync(path, templates[file])
      move.replaced.push(`${functionsDir}/${file}`)
    }
    else {
      move.kept.push({ file: `${functionsDir}/${file}`, reads: STILL_READS[file] })
    }
  }
  return move
}
