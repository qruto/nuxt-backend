import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** How many folders above the project a path lies: 0 inside it, undefined on another drive. */
function foldersUp(rootDir: string, path: string): number | undefined {
  const from = relative(rootDir, resolve(rootDir, path))
  return isAbsolute(from) ? undefined : from.split(sep).filter(segment => segment === '..').length
}

/**
 * Run `work` on a scratch copy of what it reads in the project, then delete
 * the copy: how a dry run shows exactly what the real run writes. Copies,
 * never links, so nothing is written through one into the app; only the
 * app's `node_modules` is linked, so an installed package reads as
 * installed. The copy keeps as many of the project's own last folders as a
 * path above it needs (`functions: "../backend"` in a monorepo), so both
 * lie as they do on disk. Undefined when a path is on another drive, which
 * no copy can mirror.
 */
export async function onScratchCopy<T>(rootDir: string, paths: readonly string[], work: (scratch: string) => T | Promise<T>): Promise<T | undefined> {
  const ups = paths.map(path => foldersUp(rootDir, path))
  if (ups.includes(undefined)) return undefined
  const up = Math.max(0, ...ups as number[])
  const scratchDir = mkdtempSync(join(tmpdir(), 'nuxt-backend-'))
  try {
    // A drive's colon is no part of a folder's name.
    const kept = up === 0 ? [] : resolve(rootDir).split(sep).filter(Boolean).slice(-up).map(segment => segment.replace(/:/g, ''))
    const scratch = join(scratchDir, ...kept)
    mkdirSync(scratch, { recursive: true })
    const modules = join(rootDir, 'node_modules')
    for (const path of paths.filter(item => existsSync(join(rootDir, item)))) {
      mkdirSync(dirname(join(scratch, path)), { recursive: true })
      cpSync(join(rootDir, path), join(scratch, path), { recursive: true, dereference: true, filter: source => !source.includes(modules) })
    }
    if (existsSync(modules)) symlinkSync(modules, join(scratch, 'node_modules'), 'junction')
    return await work(scratch)
  }
  finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}
