import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { packagedFunctions } from '../../src/api-lock'
import { repairProjectFiles } from '../../src/cli/repair'
import { leftoverFiles, REPLACED_FILES } from '../../src/cli/upgrade/layout'
import { convexConfigFinding, readConvexConfigDrift } from '../../src/convex-config'
import { renderLabelsFile } from '../../src/labels-file'
import { usesScaffoldedLayout } from '../../src/layout'
import { MANAGED_FILES } from '../../src/managed-files'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'
import { ADDED_SINCE_BASE, checkoutBaseStarter, removeFixture, UPGRADE_BASE } from '../helpers/upgrade-fixture'

// The upgrade fixture: the starter as it shipped at UPGRADE_BASE, on the
// 0.6 layout. `doctor --fix` (its file half; the env push needs a
// deployment) leaves it on that layout and adds exactly what 0.6's scaffold
// gained since; `upgrade` moves it to backend.ts, and leaves it what a new
// app is today beside the 0.6 files it lists to delete.
// test/e2e/upgrade.test.ts typechecks and builds the result.

let dir: string
let repair: Awaited<ReturnType<typeof repairProjectFiles>>
let before: string[]
let texts: Record<string, string>
let driftBefore: Awaited<ReturnType<typeof readConvexConfigDrift>>

/** Every file of the functions directory and its text. */
function backendFiles(root: string): Record<string, string> {
  return Object.fromEntries(readdirSync(join(root, 'backend')).sort().map(file => [file, readFileSync(join(root, 'backend', file), 'utf-8')]))
}

beforeAll(async () => {
  dir = checkoutBaseStarter(join(tmpdir(), 'nuxt-backend-upgrade'))
  before = readdirSync(join(dir, 'backend')).sort()
  texts = backendFiles(dir)
  driftBefore = await readConvexConfigDrift(dir)
  repair = await repairProjectFiles(dir)
}, 60_000)

afterAll(() => {
  if (dir) removeFixture(dir)
})

describe(`the ${UPGRADE_BASE} starter, after doctor --fix`, () => {
  it('starts from a starter that lacks what was added since', () => {
    expect(before.filter(file => ADDED_SINCE_BASE.files.includes(file))).toEqual([])
    expect(driftBefore.missingMounts.length).toBe(ADDED_SINCE_BASE.mounts.length)
    expect(driftBefore.missingRoutes).toEqual(ADDED_SINCE_BASE.routes)
    expect(driftBefore.missingForwards).toEqual(ADDED_SINCE_BASE.forwards)
  })

  it('gains the backend files the scaffold added since, and nothing else', () => {
    expect(repair.written.sort()).toEqual(ADDED_SINCE_BASE.files.map(file => `backend/${file}`).sort())
  })

  it('gains the mounts, forwarded env names and route groups the scaffold added since', () => {
    const mounted = repair.changes.find(change => change.startsWith('backend/convex.config.ts: mounted '))
    expect(mounted?.replace('backend/convex.config.ts: mounted ', '').split(', ') ?? []).toEqual(ADDED_SINCE_BASE.mounts)
    const forwarded = repair.changes.find(change => change.startsWith('backend/convex.config.ts: forwarded '))
    expect(forwarded?.replace('backend/convex.config.ts: forwarded ', '').split(', ') ?? []).toEqual(ADDED_SINCE_BASE.forwards)
    const registered = repair.changes.find(change => change.startsWith('backend/http.ts: registered '))
    expect(registered?.replace('backend/http.ts: registered ', '').split(', ') ?? []).toEqual(ADDED_SINCE_BASE.routes)
  })

  it('stays on the 0.6 layout: nothing of 0.7 is written beside its files, and no file changes', () => {
    expect(usesScaffoldedLayout(dir)).toBe(true)
    expect(backendFiles(dir)).toEqual(texts)
  })

  it('then passes the convex-config check', async () => {
    expect(await convexConfigFinding(dir)).toMatchObject({ id: 'convex-config', status: 'pass' })
  })

  it('mounts the optional crons component once the app imports it', async () => {
    mkdirSync(join(dir, 'node_modules/@convex-dev/crons'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/@convex-dev/crons/package.json'), '{ "name": "@convex-dev/crons" }\n')
    writeFileSync(join(dir, 'backend/digest.ts'), 'import { Crons } from \'@convex-dev/crons\'\nimport { components } from \'./_generated/api\'\nexport const schedules = new Crons(components.crons)\n')
    try {
      expect((await repairProjectFiles(dir)).changes).toEqual(['backend/convex.config.ts: mounted crons'])
      expect(await convexConfigFinding(dir)).toMatchObject({ status: 'pass' })
    }
    finally {
      writeFileSync(join(dir, 'backend/convex.config.ts'), texts['convex.config.ts']!)
      rmSync(join(dir, 'backend/digest.ts'))
    }
  })

  it('writes the labels app.config sets into labels.generated.ts, and goes back with them', async () => {
    // The starter has no app.config of its own: this one comes and goes with the test.
    const config = join(dir, 'app/app.config.ts')
    mkdirSync(join(dir, 'app'), { recursive: true })
    writeFileSync(config, `export default defineAppConfig({ backend: { labels: { notifications: { strip_ready: { title: 'Your strip is ready' } } } } })\n`)
    try {
      expect((await repairProjectFiles(dir)).changes).toEqual(['backend/labels.generated.ts → the labels app.config sets'])
      expect(readFileSync(join(dir, 'backend/labels.generated.ts'), 'utf-8')).toBe(renderLabelsFile({ notifications: { strip_ready: { title: 'Your strip is ready' } } }))
    }
    finally {
      rmSync(config, { force: true })
    }
    expect((await repairProjectFiles(dir)).changes).toEqual(['backend/labels.generated.ts → the labels app.config sets'])
    expect(readFileSync(join(dir, 'backend/labels.generated.ts'), 'utf-8')).toBe(renderLabelsFile({}))
  })

  it('changes nothing on a second run', async () => {
    expect(await repairProjectFiles(dir)).toEqual({ written: [], changes: [] })
  })
})

describe(`the ${UPGRADE_BASE} starter, after upgrade`, () => {
  let moved: string
  let move: Awaited<ReturnType<typeof repairProjectFiles>>

  beforeAll(async () => {
    moved = checkoutBaseStarter(join(tmpdir(), 'nuxt-backend-upgrade'))
    move = await repairProjectFiles(moved, undefined, { move: true, lock: true })
  }, 60_000)

  afterAll(() => {
    if (moved) removeFixture(moved)
  })

  it('writes backend.ts, the generated config and the lock, as a new app has them', () => {
    expect(move.written).toEqual(['backend/backend.ts', 'backend/config.generated.ts', 'backend/api.lock.json'])
    for (const file of ['backend.ts', 'config.generated.ts', 'api.lock.json']) expect(readFileSync(join(moved, 'backend', file), 'utf-8'), file).toBe(BACKEND_FILE_TEMPLATES[file])
    expect(usesScaffoldedLayout(moved)).toBe(false)
  })

  it('replaces the three files that held 0.6\'s scaffold text with the managed files', () => {
    expect(move.layout).toEqual({ moved: true, replaced: MANAGED_FILES.map(file => `backend/${file}`), kept: [] })
    for (const file of MANAGED_FILES) expect(readFileSync(join(moved, 'backend', file), 'utf-8'), file).toBe(BACKEND_FILE_TEMPLATES[file])
  })

  it('deletes nothing, changes no other file, and lists the 0.6 files to delete by hand', () => {
    const after = backendFiles(moved)
    for (const file of before) expect(existsSync(join(moved, 'backend', file)), file).toBe(true)
    for (const file of before.filter(file => !(MANAGED_FILES as readonly string[]).includes(file))) expect(after[file], file).toBe(texts[file])
    expect(leftoverFiles(moved)).toEqual(REPLACED_FILES.filter(file => before.includes(file)).map(file => `backend/${file}`))
    expect(leftoverFiles(moved)).toContain('backend/auth.ts')
  })

  it('locks every public function the package deploys, each one added', () => {
    const publicNames = packagedFunctions().filter(fn => fn.visibility === 'public').map(fn => fn.name)
    expect(move.lock?.added.slice().sort()).toEqual(publicNames.slice().sort())
    expect(move.lock).toMatchObject({ removed: [], changed: [] })
  })

  it('then passes the convex-config check, against the managed files', async () => {
    expect(await convexConfigFinding(moved)).toMatchObject({ id: 'convex-config', status: 'pass' })
  })

  it('changes nothing on a second run, and finds the lock current', async () => {
    expect(await repairProjectFiles(moved, undefined, { move: true, lock: true })).toEqual({ written: [], changes: [], layout: { moved: false, replaced: [], kept: [] }, lock: { added: [], removed: [], changed: [] } })
  })
})
