#!/usr/bin/env node
/**
 * The files of `templates/starter/backend` the code keeps, so the starter
 * a person clones is what `npx nuxt-backend init` writes:
 *
 * - the marker line of each managed file (`convex.config.ts`,
 *   `auth.config.ts`, `http.ts`), stamped with the hash of the text under
 *   it (src/managed-files.ts). The text itself is written by hand, here in
 *   the starter, and nowhere else: the CLI reads these files.
 * - `config.generated.ts`, at the defaults (src/config-file.ts).
 * - `api.lock.json`, the public functions of src/convex/api.manifest.json
 *   (src/api-lock.ts).
 *
 * It writes the same files into `test/fixtures/zero-scaffold/backend`, the
 * app the component tests deploy, so that one never holds an older text, and
 * the lock into the other apps of the repository.
 *
 *   pnpm starter:generate            write them (part of `pnpm generate`, after `api:generate`)
 *   pnpm starter:generate --check    fail when one is stale
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
/** The starter's functions directory, from the repository root. */
export const STARTER_BACKEND = 'templates/starter/backend'
/** The fixture app's functions directory, from the repository root. */
export const FIXTURE_BACKEND = 'test/fixtures/zero-scaffold/backend'

/** The other apps' functions directories: only their lock is written, the rest is each app's own. */
const LOCKED_BACKENDS = ['templates/panels/backend', 'examples/advanced/backend']

const source = path => import(pathToFileURL(join(ROOT, path)).href)

/** Every file this script keeps, as `[path from the root, text]`. */
export async function starterFiles() {
  const { MANAGED_FILES, stamped } = await source('src/managed-files.ts')
  const { CONFIG_FILE, DEFAULT_CONFIG_PARTS, renderConfigFile } = await source('src/config-file.ts')
  const { LOCK_FILE, lockOf, packagedFunctions, renderLock } = await source('src/api-lock.ts')
  const managed = MANAGED_FILES.map(file => [file, stamped(readFileSync(join(ROOT, STARTER_BACKEND, file), 'utf8'))])
  const lock = renderLock(lockOf(packagedFunctions()))
  return [
    ...managed.map(([file, text]) => [`${STARTER_BACKEND}/${file}`, text]),
    [`${STARTER_BACKEND}/${CONFIG_FILE}`, renderConfigFile(DEFAULT_CONFIG_PARTS)],
    [`${STARTER_BACKEND}/${LOCK_FILE}`, lock],
    ...managed.map(([file, text]) => [`${FIXTURE_BACKEND}/${file}`, text]),
    [`${FIXTURE_BACKEND}/${CONFIG_FILE}`, renderConfigFile({ ...DEFAULT_CONFIG_PARTS, brand: { name: 'Notes' } })],
    [`${FIXTURE_BACKEND}/${LOCK_FILE}`, lock],
    ...LOCKED_BACKENDS.map(directory => [`${directory}/${LOCK_FILE}`, lock]),
  ]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = await starterFiles()
  const read = (file) => {
    try {
      return readFileSync(join(ROOT, file), 'utf8')
    }
    catch {
      return ''
    }
  }
  const stale = files.filter(([file, text]) => read(file) !== text).map(([file]) => file)
  if (process.argv.includes('--check')) {
    if (stale.length > 0) {
      console.error(`${stale.join(', ')} ${stale.length > 1 ? 'are' : 'is'} stale: run \`pnpm generate\`.`)
      process.exit(1)
    }
    console.log('starter-files: up to date')
  }
  else {
    for (const [file, text] of files) {
      if (stale.includes(file)) writeFileSync(join(ROOT, file), text)
    }
    console.log(`starter-files: ${files.length} files, ${stale.length} written`)
  }
}
