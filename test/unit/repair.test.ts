import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { packagedFunctions } from '../../src/api-lock'
import { repairProjectFiles } from '../../src/cli/repair'
import { convexConfigFinding } from '../../src/convex-config'
import { scaffoldFindings } from '../../src/diagnostics/checks/data'
import { appConfigLoader } from '../../src/diagnostics/context'
import { MANAGED_MARKER, stamped } from '../../src/managed-files'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'

// `doctor --fix`'s file half, which is all an app needs after a new version
// of the package: on the starter as another version left it, on apps whose
// files are their own, and on folders that are no app of the package's. A
// second run changes nothing, and what is the app's own stays.

const repo = fileURLToPath(new URL('../..', import.meta.url))
const NOT_SOURCE = /[/\\](?:node_modules|\.nuxt|\.output|\.env\.local)(?:[/\\]|$)/

let parent: string
let dir: string

beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), 'nuxt-backend-repair-'))
  dir = checkout('templates/starter')
})
afterEach(() => {
  rmSync(parent, { recursive: true, force: true })
})

/** A copy of this folder of the repository, as an app of its own. */
function checkout(source: string, target = join(parent, 'app')): string {
  rmSync(target, { recursive: true, force: true })
  cpSync(join(repo, source), target, { recursive: true, filter: path => !NOT_SOURCE.test(path) })
  return target
}

const read = (file: string, root = dir) => readFileSync(join(root, file), 'utf-8')

/** Rewrite one file of the app: `from` must be there. */
function change(file: string, from: string, to: string, root = dir) {
  const source = read(file, root)
  expect(source, file).toContain(from)
  writeFileSync(join(root, file), source.replace(from, to))
}

/** Every file of the project and its text. */
function snapshot(root = dir, prefix = ''): Record<string, string> {
  return Object.fromEntries(readdirSync(join(root, prefix)).flatMap((name) => {
    const path = prefix ? `${prefix}/${name}` : name
    return statSync(join(root, path)).isDirectory() ? Object.entries(snapshot(root, path)) : [[path, readFileSync(join(root, path), 'utf-8')]]
  }))
}

/** A brand and a label in app.config, and a packaged page moved in nuxt.config: what the generated config carries. */
const CUSTOM = { brand: 'Panels', label: 'Your strip is ready', login: '/sign-in' } as const
function customize(root = dir) {
  mkdirSync(join(root, 'app'), { recursive: true })
  writeFileSync(join(root, 'app/app.config.ts'), `export default defineAppConfig({ backend: { brand: { name: '${CUSTOM.brand}' }, labels: { notifications: { strip_ready: { title: '${CUSTOM.label}' } } } } })\n`)
  change('nuxt.config.ts', '  devtools: { enabled: true },\n', `  devtools: { enabled: true },\n  backend: { pages: { login: '${CUSTOM.login}' } },\n`, root)
}

describe('the starter', () => {
  it('needs nothing repaired', async () => {
    const before = snapshot()
    expect(await repairProjectFiles(dir)).toEqual({ written: [], changes: [] })
    expect(snapshot()).toEqual(before)
  })

  it('gets back a file it lacks, and the package\'s text in a managed file of another version, and then does nothing', async () => {
    rmSync(join(dir, 'backend/http.ts'))
    writeFileSync(join(dir, 'backend/auth.config.ts'), stamped(`${MANAGED_MARKER}\nexport default { providers: [] }\n`))
    const report = await repairProjectFiles(dir)
    expect(report.written).toEqual(['backend/auth.config.ts', 'backend/http.ts'])
    for (const file of ['auth.config.ts', 'http.ts'] as const) expect(read(`backend/${file}`), file).toBe(BACKEND_FILE_TEMPLATES[file])
    const after = snapshot()
    expect(await repairProjectFiles(dir)).toEqual({ written: [], changes: [] })
    expect(snapshot()).toEqual(after)
  })

  it('names what the lock gains, loses and sees change since the one the app committed', async () => {
    const lock = JSON.parse(read('backend/api.lock.json')) as { functions: Record<string, string> }
    const [gained, edited] = packagedFunctions().filter(fn => fn.visibility === 'public').map(fn => fn.name).sort()
    const functions = Object.fromEntries(Object.entries(lock.functions).filter(([name]) => name !== gained))
    Object.assign(functions, { [edited!]: 'query 0000000000000000 -', droppedFunction: 'query 0000000000000000 -' })
    writeFileSync(join(dir, 'backend/api.lock.json'), `${JSON.stringify({ ...lock, functions }, null, 2)}\n`)

    const lines: string[] = []
    expect((await repairProjectFiles(dir, line => lines.push(line))).changes).toEqual([`backend/api.lock.json → added ${gained}; removed droppedFunction; changed ${edited}`])
    expect(lines).toEqual([`[nuxt-backend] doctor --fix: backend/api.lock.json → added ${gained}; removed droppedFunction; changed ${edited}`])
    expect(read('backend/api.lock.json')).toBe(BACKEND_FILE_TEMPLATES['api.lock.json'])
  })

  it('writes a lock that is not JSON again', async () => {
    writeFileSync(join(dir, 'backend/api.lock.json'), '<<<<<<< HEAD\n')
    expect((await repairProjectFiles(dir)).changes).toEqual(['backend/api.lock.json → rewritten'])
    expect(read('backend/api.lock.json')).toBe(BACKEND_FILE_TEMPLATES['api.lock.json'])
  })

  it('brings the generated config to what nuxt.config and app.config say', async () => {
    customize()
    expect((await repairProjectFiles(dir)).changes).toEqual(['backend/config.generated.ts → the paths nuxt.config declares, and the brand and labels of app.config'])
    for (const value of Object.values(CUSTOM)) expect(read('backend/config.generated.ts'), value).toContain(value)
  })
})

describe('an app whose files are its own', () => {
  it('keeps its convex.config.ts, and mounts what it lacks', async () => {
    writeFileSync(join(dir, 'backend/convex.config.ts'), read('backend/convex.config.ts').split('\n').slice(1).join('\n'))
    change('backend/convex.config.ts', 'import workpool from \'@convex-dev/workpool/convex.config\'\n', '')
    change('backend/convex.config.ts', 'app.use(workpool)\n', '')
    expect(await convexConfigFinding(dir)).not.toMatchObject({ status: 'pass' })
    expect((await repairProjectFiles(dir)).changes).toContain('backend/convex.config.ts: mounted workpool')
    expect(read('backend/convex.config.ts')).toContain('app.use(workpool)')
    expect(read('backend/convex.config.ts')).not.toContain(MANAGED_MARKER)
    expect(await convexConfigFinding(dir)).toMatchObject({ id: 'convex-config', status: 'pass' })
  })

  it('keeps a functions.ts it had before the package', async () => {
    rmSync(join(dir, 'backend'), { recursive: true })
    mkdirSync(join(dir, 'backend'))
    const own = 'import { query } from \'./_generated/server\'\n\nexport const ping = query({ handler: async () => \'pong\' })\n'
    writeFileSync(join(dir, 'backend/functions.ts'), own)
    expect((await repairProjectFiles(dir)).written).toContain('backend/backend.ts')
    expect(read('backend/functions.ts')).toBe(own)
  })
})

describe('a folder that is no app of the package\'s', () => {
  it('leaves an app on Convex Auth as it is', async () => {
    dir = checkout('test/fixtures/convex-auth')
    const before = snapshot()
    expect(await repairProjectFiles(dir)).toEqual({ written: [], changes: [] })
    expect(snapshot()).toEqual(before)
  })

  // A monorepo's root has no nuxt.config to read the app's paths and labels from.
  it('leaves the generated config of the app its convex.json points into, and doctor asks nothing of it', async () => {
    const app = checkout('templates/starter', join(parent, 'root/apps/web'))
    dir = join(parent, 'root')
    customize(app)
    await repairProjectFiles(app)
    const held = read('backend/config.generated.ts', app)
    writeFileSync(join(dir, 'package.json'), '{ "name": "monorepo", "private": true }\n')
    writeFileSync(join(dir, 'convex.json'), '{ "functions": "apps/web/backend/" }\n')

    expect((await repairProjectFiles(dir)).changes).toEqual([])
    expect(read('backend/config.generated.ts', app)).toBe(held)
    const configFindings = async (root: string) => (await scaffoldFindings(root, appConfigLoader(root))).filter(found => found.id === 'config-file')
    expect(await configFindings(dir)).toEqual([])
    expect(await configFindings(app)).toMatchObject([{ status: 'pass' }])
  })
})
