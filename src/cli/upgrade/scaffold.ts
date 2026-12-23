/**
 * `nuxt-backend upgrade`'s scaffold half: the repairs `doctor --fix` makes
 * (src/cli/repair.ts), run as they are. For a dry run they run on a scratch
 * copy of what they read — the functions directory, `convex.json` and
 * `package.json`, with the app's `node_modules` linked so an installed
 * package reads as installed, and nuxt.config and app.config read from the
 * app itself — and the copy is compared with the app, so the dry run shows
 * exactly what the real run writes.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveFunctionsDir } from '../../functions-dir'
import { type ProjectRepairs, repairProjectFiles } from '../repair'
import { onScratchCopy } from '../scratch'

/** A file the repairs change: its text before and after. */
interface FileChange {
  path: string
  before: string
  after: string
}

/** What the repairs write: new files, their change lines, and every file's text before and after. */
interface RepairPlan extends ProjectRepairs {
  files: FileChange[]
}

/** Every file under `dir`, relative to it, `/`-separated. */
function filesUnder(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(join(dir, entry.name), `${path}/`)
    return entry.isFile() ? [path] : []
  })
}

/**
 * The repairs, planned on a scratch copy: what they would write and change.
 * Nothing in the app is touched, and nothing outside the scratch copy is
 * written.
 */
export async function planRepairs(rootDir: string): Promise<RepairPlan> {
  const functionsDir = resolveFunctionsDir(rootDir)
  const plan = await onScratchCopy(rootDir, [functionsDir, 'convex.json', 'package.json'], async (scratch): Promise<RepairPlan> => {
    // The copy holds no nuxt.config or app.config: they are read from the app,
    // or the paths, brand and labels files would be planned empty.
    // As `upgrade` runs them: a 0.6 app is moved, and the lock rewritten.
    const repairs = await repairProjectFiles(scratch, undefined, { configRoot: rootDir, move: true, lock: true })
    const files = [...filesUnder(join(scratch, functionsDir), `${functionsDir}/`), 'convex.json', 'package.json'].flatMap((path) => {
      if (!existsSync(join(scratch, path))) return []
      const after = readFileSync(join(scratch, path), 'utf-8')
      const before = existsSync(join(rootDir, path)) ? readFileSync(join(rootDir, path), 'utf-8') : ''
      return after === before ? [] : [{ path, before, after }]
    })
    return { ...repairs, files }
  })
  return plan ?? { written: [], changes: [`${functionsDir}: on another drive, which the dry run cannot copy; \`npx nuxt-backend doctor\` names what the repairs would change`], files: [] }
}
