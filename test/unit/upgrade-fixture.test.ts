import { readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { repairProjectFiles } from '../../src/cli/repair'
import { convexConfigFinding, readConvexConfigDrift } from '../../src/convex-config'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'
import { ADDED_SINCE_BASE, checkoutBaseStarter, removeFixture, UPGRADE_BASE } from '../helpers/upgrade-fixture'

// The upgrade fixture: the starter as it shipped at UPGRADE_BASE. `doctor
// --fix` (its file half; the env push needs a deployment) adds exactly what
// the scaffold gained since and leaves the lock; `upgrade` rewrites the lock
// too, and leaves the starter what a new app is today.
// test/e2e/upgrade.test.ts typechecks and builds the result.

let dir: string
let repair: Awaited<ReturnType<typeof repairProjectFiles>>
let before: string[]
let lockBefore: string
let driftBefore: Awaited<ReturnType<typeof readConvexConfigDrift>>

/** Every file of the functions directory and its text. */
function backendFiles(root: string): Record<string, string> {
  return Object.fromEntries(readdirSync(join(root, 'backend')).sort().map(file => [file, readFileSync(join(root, 'backend', file), 'utf-8')]))
}

beforeAll(async () => {
  dir = checkoutBaseStarter(join(tmpdir(), 'nuxt-backend-upgrade'))
  before = readdirSync(join(dir, 'backend')).sort()
  lockBefore = readFileSync(join(dir, 'backend/api.lock.json'), 'utf-8')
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
    expect(driftBefore.missingForwards).toEqual(ADDED_SINCE_BASE.forwards)
  })

  it('gains the backend files the scaffold added since, and nothing else', () => {
    expect(repair.written.sort()).toEqual(ADDED_SINCE_BASE.files.map(file => `backend/${file}`).sort())
  })

  it('gains the mounts and forwarded env names the scaffold added since', () => {
    const mounted = repair.changes.find(change => change.startsWith('backend/convex.config.ts: mounted '))
    expect(mounted?.replace('backend/convex.config.ts: mounted ', '').split(', ') ?? []).toEqual(ADDED_SINCE_BASE.mounts)
    const forwarded = repair.changes.find(change => change.startsWith('backend/convex.config.ts: forwarded '))
    expect(forwarded?.replace('backend/convex.config.ts: forwarded ', '').split(', ') ?? []).toEqual(ADDED_SINCE_BASE.forwards)
  })

  it('holds every file a new app has, and its own lock, which only upgrade rewrites', () => {
    expect(backendFiles(dir)).toEqual({ ...BACKEND_FILE_TEMPLATES, 'api.lock.json': lockBefore })
  })

  it('then passes the convex-config check', async () => {
    expect(await convexConfigFinding(dir)).toMatchObject({ id: 'convex-config', status: 'pass' })
  })

  it('changes nothing on a second run', async () => {
    expect(await repairProjectFiles(dir)).toEqual({ written: [], changes: [] })
  })
})

describe(`the ${UPGRADE_BASE} starter, after upgrade`, () => {
  let upgraded: string
  let upgrade: Awaited<ReturnType<typeof repairProjectFiles>>

  beforeAll(async () => {
    upgraded = checkoutBaseStarter(join(tmpdir(), 'nuxt-backend-upgrade'))
    upgrade = await repairProjectFiles(upgraded, undefined, { lock: true })
  }, 60_000)

  afterAll(() => {
    if (upgraded) removeFixture(upgraded)
  })

  it('has the backend files a new app has, the lock included', () => {
    expect(backendFiles(upgraded)).toEqual(BACKEND_FILE_TEMPLATES)
  })

  it('names how the lock moved: each function the package gained, lost or changed since', () => {
    const functionsOf = (lock: string) => (JSON.parse(lock) as { functions: Record<string, string> }).functions
    const [was, is] = [functionsOf(lockBefore), functionsOf(BACKEND_FILE_TEMPLATES['api.lock.json']!)]
    expect(upgrade.lock).toEqual({
      added: Object.keys(is).filter(name => !(name in was)).sort(),
      removed: Object.keys(was).filter(name => !(name in is)).sort(),
      changed: Object.keys(is).filter(name => name in was && was[name] !== is[name]).sort(),
    })
  })

  it('changes nothing on a second run, and finds the lock current', async () => {
    expect(await repairProjectFiles(upgraded, undefined, { lock: true })).toEqual({ written: [], changes: [], lock: { added: [], removed: [], changed: [] } })
  })
})
