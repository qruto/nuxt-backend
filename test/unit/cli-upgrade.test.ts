import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand } from 'citty'
import { main } from '../../src/cli/main'
import { AGENTS_END, AGENTS_START } from '../../src/agents'
import { DEPLOY_COMMAND } from '../../src/cli/deploy/host'
import type { UpgradeEnvelope, UpgradeReport } from '../../src/cli/upgrade'
import { migrateData } from '../../src/cli/upgrade/data'
import { repairProjectFiles } from '../../src/cli/repair'
import { scaffoldFindings } from '../../src/diagnostics/checks/data'
import { appConfigLoader } from '../../src/diagnostics/context'
import { ConvexCliError, runConvex } from '#hub/convex-cli'
import { PACKAGE_MIGRATIONS, type PackageMigrationStatus } from '../../src/convex/core/package-migrations'
import { packagedFunctions } from '../../src/api-lock'
import { dependencyRange, packageVersion } from '../../src/dirs'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'
import { schemaErrors } from '../helpers/json-schema'
import { checkoutBaseStarter, checkoutDriftedStarter, CUSTOM, customizeStarter, DRIFT, removeFixture } from '../helpers/upgrade-fixture'

// `nuxt-backend upgrade` on the upgrade fixture (test/fixtures/upgrade/): the
// starter as the last release shipped it, with a mount taken out of its
// convex.config.ts (DRIFT) where the scaffold's repair is under test, so a
// file of the app's own has something to repair. It repairs the scaffold,
// rewrites the lock and runs the package's data migrations. A dry run shows
// each change as a diff and writes nothing, the run writes what the dry run
// showed, and a second run changes nothing. The deployment is a stub of
// `convex run`; the migrations themselves run in
// test/convex-component/package-migrations.test.ts.

/** Every public packaged function as the report lists what the lock gained. */
const PUBLIC_API = packagedFunctions().filter(fn => fn.visibility === 'public').map(({ name, kind, domain }) => ({ name, kind, domain })).sort((a, b) => a.name < b.name ? -1 : 1)

vi.mock('#hub/convex-cli', async importOriginal => ({ ...await importOriginal<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

const parent = join(tmpdir(), 'nuxt-backend-cli-upgrade')
let dir: string
let stdout: string[]
let stderr: string[]

beforeEach(() => {
  for (const name of ['BILLING_PROVIDER', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT', 'CONVEX_DEPLOYMENT_TOKEN']) vi.stubEnv(name, undefined)
  vi.mocked(runConvex).mockReset()
  stdout = []
  stderr = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void stderr.push(args.map(String).join(' ')))
})

afterEach(() => {
  if (dir) removeFixture(dir)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

async function upgrade(...args: string[]) {
  stdout = []
  await runCommand(main, { rawArgs: ['upgrade', ...args, '--cwd', dir] })
}

/** The JSON Schema `upgrade --json` names, which each envelope here is held to. */
const SCHEMA = JSON.parse(readFileSync(join(__dirname, '../../website/public/schemas/upgrade.json'), 'utf-8')) as Record<string, unknown>

/** The envelope `upgrade --json` prints, checked against its schema. */
async function upgradeEnvelope(...args: string[]): Promise<UpgradeEnvelope> {
  await upgrade(...args, '--json')
  const envelope = JSON.parse(stdout.join('\n')) as UpgradeEnvelope
  expect(schemaErrors(SCHEMA, envelope)).toEqual([])
  return envelope
}

/** The run `upgrade --json` reports: its `data`, with the envelope's `dryRun` and `next`. */
async function upgradeJson(...args: string[]): Promise<UpgradeReport> {
  const { data, dryRun, next } = await upgradeEnvelope(...args)
  return { ...data, dryRun, next }
}

/** Every file of the project and its text. */
function snapshot(root = dir, prefix = ''): Record<string, string> {
  return Object.fromEntries(readdirSync(join(root, prefix)).flatMap((name) => {
    const path = prefix ? `${prefix}/${name}` : name
    return statSync(join(root, path)).isDirectory() ? Object.entries(snapshot(root, path)) : [[path, readFileSync(join(root, path), 'utf-8')]]
  }))
}

/** A deploy key of this type, made up for the test. */
function deployKey(type: string): string {
  return `${type}:test-app|${randomBytes(12).toString('hex')}`
}

const statuses = (state: PackageMigrationStatus['state'], extra: Partial<PackageMigrationStatus> = {}): PackageMigrationStatus[] =>
  PACKAGE_MIGRATIONS.map(({ name, since, does }) => ({ name, since, does, state, processed: state === 'done' ? 3 : 0, ...extra }))

/** The count of the account deletions and retries that lost their call. */
const LOST = ['run', '--component', 'backend', 'erasures:lost', '{"timer":"backend:runErasure"}']

/** `convex run` naming a function the component does not have. */
const absent = () => new ConvexCliError('convex run exited with code 1', { code: 1, signal: null, timedOut: false, stderrTail: '• lib:get', missingFunction: true })

/** `convex run` answering `migrations:status` and `migrations:run` with these, in turn. */
function deployment(...answers: Array<PackageMigrationStatus[] | Error>) {
  writeFileSync(join(dir, '.env.local'), 'CONVEX_DEPLOYMENT=local:test-app\n')
  for (const answer of answers) {
    if (answer instanceof Error) vi.mocked(runConvex).mockRejectedValueOnce(answer)
    else vi.mocked(runConvex).mockResolvedValueOnce({ stdout: JSON.stringify(answer), stderr: '' })
  }
}

describe('the starter of the last release', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  it('takes the files a new app has, every other file as it was, and then does nothing', async () => {
    const before = snapshot()
    const envelope = await upgradeEnvelope()
    expect(envelope).toMatchObject({ schema: 'https://nuxt-backend.dev/schemas/upgrade.json', ok: true, command: 'upgrade', dryRun: false, deployment: { kind: 'none' }, errors: [] })
    expect(Object.keys(envelope.data).sort()).toEqual(['api', 'ejected', 'erasures', 'from', 'migrations', 'scaffold', 'to'])
    const after = snapshot()
    for (const [file, text] of Object.entries(BACKEND_FILE_TEMPLATES)) expect(after[`backend/${file}`], file).toBe(text)
    for (const path of Object.keys(before).filter(path => !path.startsWith('backend/'))) expect(after[path], path).toBe(before[path])
    expect(Object.keys(before).filter(path => !(path in after))).toEqual([])

    const again = await upgradeJson()
    expect(again.scaffold).toEqual({ written: [], changes: [] })
    expect(again.api).toEqual({ added: [], removed: [], changed: [] })
    expect(snapshot()).toEqual(after)
  })

  it('names what the lock gains, loses and sees change since the one the app committed', async () => {
    await upgradeJson()
    const lockPath = join(dir, 'backend/api.lock.json')
    const committed = JSON.parse(readFileSync(lockPath, 'utf-8')) as { version: 1, functions: Record<string, string>, overrides: string[] }
    const [gained, edited] = PUBLIC_API
    const functions = Object.fromEntries(Object.entries(committed.functions).filter(([name]) => name !== gained!.name))
    functions[edited!.name] = 'query 0000000000000000 -'
    functions.retiredFunction = 'query 0000000000000000 -'
    writeFileSync(lockPath, `${JSON.stringify({ ...committed, functions }, null, 2)}\n`)

    const planned = await upgradeJson('--dry-run')
    expect(planned.api).toEqual({ added: [gained], removed: ['retiredFunction'], changed: [edited!.name] })
    expect(planned.scaffold.changes).toEqual(['backend/api.lock.json → 1 added, 1 removed, 1 changed'])
    const report = await upgradeJson()
    expect(report.api).toEqual(planned.api)
    expect(readFileSync(lockPath, 'utf-8')).toBe(BACKEND_FILE_TEMPLATES['api.lock.json'])
  })

  it('reads the app\'s own nuxt.config and app.config in a dry run, so it plans what the run writes', async () => {
    customizeStarter(dir)
    const planned = await upgradeJson('--dry-run')
    const line = 'backend/config.generated.ts → the paths nuxt.config declares, and the brand and labels of app.config'
    expect(planned.scaffold.changes).toContain(line)
    const report = await upgradeJson()
    expect(report.scaffold.changes).toEqual(planned.scaffold.changes)
    const config = readFileSync(join(dir, 'backend/config.generated.ts'), 'utf-8')
    for (const value of Object.values(CUSTOM)) expect(config, value).toContain(value)
    // Before the fix the scratch copy had no config to read, and a dry run of the upgraded app emptied it.
    expect((await upgradeJson('--dry-run')).scaffold).toEqual({ written: [], changes: [], diffs: [] })
  })
})

describe('a monorepo root whose convex.json points into the app', () => {
  it('leaves the app\'s config.generated.ts, and doctor asks nothing of it: there is no nuxt.config to read', async () => {
    dir = mkdtempSync(join(parent, 'monorepo-'))
    const app = join(dir, 'apps/web')
    cpSync(join(__dirname, '../../templates/starter'), app, { recursive: true, filter: source => !/[/\\](?:node_modules|\.nuxt|\.output|\.env\.local)(?:[/\\]|$)/.test(source) })
    customizeStarter(app)
    await repairProjectFiles(app)
    const file = join(app, 'backend/config.generated.ts')
    const held = readFileSync(file, 'utf-8')
    expect(held).toContain(Object.values(CUSTOM)[0])
    writeFileSync(join(dir, 'package.json'), '{ "name": "monorepo", "private": true }\n')
    writeFileSync(join(dir, 'convex.json'), '{ "functions": "apps/web/backend/" }\n')

    expect((await upgradeJson('--dry-run')).scaffold.changes).toEqual([])
    expect((await repairProjectFiles(dir)).changes).toEqual([])
    expect(readFileSync(file, 'utf-8')).toBe(held)
    expect((await scaffoldFindings(dir, appConfigLoader(dir))).filter(found => found.id === 'config-file')).toEqual([])
    expect((await scaffoldFindings(app, appConfigLoader(app))).filter(found => found.id === 'config-file')).toMatchObject([{ status: 'pass' }])
  })
})

describe('a starter whose own convex.config.ts lacks a mount', () => {
  beforeEach(() => {
    dir = checkoutDriftedStarter(parent)
  })

  it('keeps the file as the app\'s own, and mounts what it lacks', async () => {
    const report = await upgradeJson()
    expect(report.scaffold.changes).toContain(`backend/convex.config.ts: mounted ${DRIFT.mount}`)
    const config = readFileSync(join(dir, 'backend/convex.config.ts'), 'utf-8')
    expect(config).toContain(`app.use(${DRIFT.mount})`)
    expect(config).not.toContain('// nuxt-backend: managed')
  })

  it.skipIf(process.platform === 'win32')('never writes through a link in a dry run', async () => {
    // backend/convex.config.ts, the file the repairs change, as a link to a file outside the app.
    const outside = mkdtempSync(join(tmpdir(), 'cli-upgrade-outside-'))
    const target = join(outside, 'convex.config.ts')
    writeFileSync(target, readFileSync(join(dir, 'backend/convex.config.ts')))
    rmSync(join(dir, 'backend/convex.config.ts'))
    symlinkSync(target, join(dir, 'backend/convex.config.ts'))
    const before = readFileSync(target, 'utf-8')
    try {
      expect((await upgradeJson('--dry-run')).scaffold.changes).toContain(`backend/convex.config.ts: mounted ${DRIFT.mount}`)
      expect(readFileSync(target, 'utf-8')).toBe(before)
    }
    finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('repairs a functions directory above the project on a copy, in a dry run, and writes nothing beside it', async () => {
    // A monorepo: the functions sit beside the app, `functions: "../<name>"` in convex.json.
    const name = `functions-${randomBytes(4).toString('hex')}`
    const functions = join(dirname(dir), name)
    renameSync(join(dir, 'backend'), functions)
    writeFileSync(join(dir, 'convex.json'), JSON.stringify({ functions: `../${name}` }))
    try {
      const before = snapshot(functions)
      const report = await upgradeJson('--dry-run')
      expect(report.scaffold.changes).toContain(`../${name}/convex.config.ts: mounted ${DRIFT.mount}`)
      expect(snapshot(functions)).toEqual(before)
      // Before the fix, the scratch copy's `../<name>` was a folder of the temporary directory itself.
      expect(existsSync(join(tmpdir(), name))).toBe(false)
    }
    finally {
      rmSync(functions, { recursive: true, force: true })
    }
  })

  it('shows the repairs as diffs in a dry run, and lists each new file by name', async () => {
    rmSync(join(dir, 'backend/http.ts'))
    const before = snapshot()
    const report = await upgradeJson('--dry-run')
    expect(snapshot()).toEqual(before)
    expect(report.scaffold.written).toEqual(['backend/http.ts'])
    expect(report.scaffold.diffs?.map(diff => diff.split('\n')[0])).toEqual(['--- a/backend/api.lock.json', '--- a/backend/convex.config.ts'])
    const diff = report.scaffold.diffs?.find(text => text.startsWith('--- a/backend/convex.config.ts\n')) ?? ''
    expect(diff.split('\n').filter(line => /^[+-](?![+-]{2} )/.test(line)).sort()).toEqual([
      `+app.use(${DRIFT.mount})`,
      `+import ${DRIFT.mount} from '@convex-dev/${DRIFT.mount}/convex.config'`,
    ])
  })
})

describe('a starter of the installed version', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(parent, 'starter-'))
    cpSync(join(__dirname, '../../templates/starter'), dir, { recursive: true, filter: source => !/[/\\](?:node_modules|\.nuxt|\.output|\.env\.local)(?:[/\\]|$)/.test(source) })
  })

  it('needs nothing repaired, and finds its lock current', async () => {
    const report = await upgradeJson('--dry-run')
    expect(report.scaffold).toMatchObject({ written: [], changes: [] })
    expect(report.api).toEqual({ added: [], removed: [], changed: [] })
  })
})

describe('a Convex Auth app (test/fixtures/convex-auth)', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(parent, 'convex-auth-'))
    cpSync(join(__dirname, '../../test/fixtures/convex-auth'), dir, { recursive: true, filter: source => !/[/\\](?:node_modules|\.nuxt|\.output|\.env\.local)(?:[/\\]|$)/.test(source) })
  })

  it('gets none of the package\'s files from upgrade, and no lock', async () => {
    const before = snapshot()
    const planned = await upgradeJson('--dry-run')
    expect(planned.scaffold).toMatchObject({ written: [], changes: [] })
    const report = await upgradeJson()
    expect(report.scaffold).toMatchObject({ written: [], changes: [] })
    expect(snapshot()).toEqual(before)
  })

  it('doctor --fix repairs what applies, and writes no backend file', async () => {
    const before = snapshot()
    expect(await repairProjectFiles(dir)).toEqual({ written: [], changes: [] })
    expect(snapshot()).toEqual(before)
  })
})

describe('upgrade --diff', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  it('reads only the ejected files, and prints them as the envelope data', async () => {
    const before = snapshot()
    expect(await upgradeEnvelope('--diff')).toMatchObject({ ok: true, command: 'upgrade', dryRun: true, deployment: null, data: { ejected: [] }, errors: [], next: [] })
    expect((await upgradeEnvelope('--diff', 'PricingTable')).data).toEqual({ ejected: [] })
    expect(snapshot()).toEqual(before)
    expect(runConvex).not.toHaveBeenCalled()
  })
})

describe('a Convex app with a functions.ts of its own', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(parent, 'own-functions-'))
    cpSync(join(__dirname, '../../templates/starter'), dir, { recursive: true, filter: source => !/[/\\](?:node_modules|\.nuxt|\.output|\.env\.local|backend)(?:[/\\]|$)/.test(source) })
    mkdirSync(join(dir, 'backend'))
    writeFileSync(join(dir, 'backend/functions.ts'), 'import { query } from \'./_generated/server\'\n\nexport const ping = query({ handler: async () => \'pong\' })\n')
  })

  it('gets the scaffold\'s files from doctor --fix, its own file kept', async () => {
    const repair = await repairProjectFiles(dir)
    expect(repair.written).toContain('backend/backend.ts')
    expect(readFileSync(join(dir, 'backend/functions.ts'), 'utf-8')).toContain('export const ping')
  })
})

describe('the data migrations', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  /** Give the app a catalog, which is what makes it bill. */
  function bills() {
    writeFileSync(join(dir, 'backend/billing.catalog.ts'), 'export default { plans: {} }\n')
  }

  it('start on the dev deployment and are followed until done', async () => {
    deployment(statuses('pending'), statuses('done'))
    const report = await upgradeJson()
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args)).toEqual([
      ['run', '--component', 'backend', 'migrations:status', '{}'],
      ['run', '--component', 'backend', 'migrations:run', '{}'],
      LOST,
    ])
    expect(report.migrations).toEqual({ deployment: 'dev', state: 'done', migrations: statuses('done') })
    expect(process.exitCode).toBeUndefined()
  })

  it('are read, not started, in a dry run, and left alone once done', async () => {
    deployment(statuses('pending'))
    expect((await upgradeJson('--dry-run')).migrations.state).toBe('pending')
    deployment(statuses('done'))
    expect((await upgradeJson()).migrations.state).toBe('done')
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-2))).toEqual(['migrations:status', 'erasures:lost', 'migrations:status', 'erasures:lost'])
  })

  it('name billing resync next for an app that bills, once the deployment is migrated, and never run it', async () => {
    bills()
    deployment(statuses('pending'), statuses('done'))
    const report = await upgradeJson()
    expect(report.next).toContain('npx nuxt-backend billing resync')
    expect(vi.mocked(runConvex).mock.calls.flatMap(([, args]) => args).join(' ')).not.toMatch(/resync/i)
  })

  it('come after the install in a preview from a newer CLI, which names every step in order', async () => {
    bills()
    mkdirSync(join(dir, 'node_modules/nuxt-backend'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/nuxt-backend/package.json'), '{ "name": "nuxt-backend", "version": "0.7.0" }')
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { dependencies: Record<string, string> }
    // Two optional packages under the version this one takes, the first by its installed copy; a third is on it.
    Object.assign(manifest.dependencies, { 'convex-test': '>=0.0.54', '@convex-dev/bundle-analyzer': '^0.1.0', 'ai': '^7.0.129' })
    mkdirSync(join(dir, 'node_modules/convex-test'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/convex-test/package.json'), '{ "name": "convex-test", "version": "0.0.66" }')
    // A component the app lists itself on the line 0.7.0 took; another is on the package's, and an aggregate is the app's own.
    Object.assign(manifest.dependencies, { '@convex-dev/rate-limiter': '^0.4.3', '@convex-dev/workpool': dependencyRange('@convex-dev/workpool'), '@convex-dev/aggregate': '^0.3.0' })
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    deployment(absent())
    const report = await upgradeJson('--dry-run')
    expect(report.to).toBe(packageVersion())
    expect(report.next).toEqual([
      `npm install nuxt-backend@${packageVersion()} convex@latest @convex-dev/rate-limiter@0.5 @convex-dev/bundle-analyzer@0.1.2 convex-test@latest`,
      'npx nuxt-backend upgrade',
      'npx nuxt-backend init --agents',
      'npx nuxt typecheck',
      'npx nuxt-backend dev',
      'npx nuxt-backend upgrade',
      'npx nuxt-backend billing resync',
      'npx nuxt-backend doctor',
    ])
  })

  it('name no billing resync for an app that does not bill', async () => {
    deployment(statuses('pending'), statuses('done'))
    expect((await upgradeJson()).next.some(command => command.includes('billing resync'))).toBe(false)
  })

  it('report a failed migration as an error of the envelope', async () => {
    deployment(statuses('failed', { error: 'boom' }), statuses('failed', { error: 'boom' }))
    const envelope = await upgradeEnvelope()
    expect(envelope).toMatchObject({ ok: false, errors: [{ code: 'migrations-failed', message: expect.stringContaining('boom') }] })
  })

  it('wait for a push when the deployment knows only an earlier version\'s migrations, and start none of those', async () => {
    // 0.7.2's own, done: none of them is this version's.
    deployment([{ ...statuses('done')[0]!, name: 'billingLedger' as PackageMigrationStatus['name'], since: '0.7.0' }])
    const report = await upgradeJson()
    expect(report.migrations).toMatchObject({ state: 'needs-push', reason: expect.stringContaining('push it first') })
    expect(report.migrations.migrations).toEqual(statuses('pending'))
    expect(vi.mocked(runConvex).mock.calls.flatMap(([, args]) => args)).not.toContain('migrations:run')
  })

  it('wait for a push when the deployment runs an older backend', async () => {
    bills()
    // What the CLI's error keeps of its output: the end of the component's function list.
    deployment(new ConvexCliError('convex run failed', { code: 1, signal: null, timedOut: false, stderrTail: '• webhooks:trim • webhooks:find • webhooks:listRecent' }))
    const report = await upgradeJson()
    expect(report.migrations).toMatchObject({ state: 'needs-push', reason: 'the dev deployment runs a backend older than this version: push it first' })
    expect(report.next).toEqual([
      'npx nuxt-backend init --agents',
      'npx nuxt typecheck',
      'npx nuxt-backend dev',
      'npx nuxt-backend upgrade',
      'npx nuxt-backend billing resync',
      'npx nuxt-backend doctor',
    ])
    expect(process.exitCode).toBeUndefined()
  })

  it('start one that failed again, and fail the command when it fails again', async () => {
    deployment(statuses('failed', { error: 'boom' }), statuses('failed', { error: 'boom' }))
    expect((await upgradeJson()).migrations.state).toBe('failed')
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-2))).toEqual(['migrations:status', 'migrations:run', 'erasures:lost'])
    expect(process.exitCode).toBe(1)
  })

  it('resume one that failed or was canceled on an earlier run', async () => {
    deployment(statuses('failed', { error: 'canceled' }), statuses('running'), statuses('done'))
    expect(await migrateData(dir, { prod: false, dryRun: false, interval: 0 })).toMatchObject({ state: 'done' })
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-2))).toEqual(['migrations:status', 'migrations:run', 'migrations:status'])
  })

  it('run on production with --prod --yes and a production key', async () => {
    bills()
    vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey('prod'))
    deployment(statuses('pending'), statuses('done'))
    const report = await upgradeJson('--prod', '--yes')
    expect(report.migrations).toMatchObject({ deployment: 'production', state: 'done' })
    expect(report.next).toContain('npx nuxt-backend billing resync --prod --yes')
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args)).toEqual([
      ['run', '--component', 'backend', '--prod', 'migrations:status', '{}'],
      ['run', '--component', 'backend', '--prod', 'migrations:run', '{}'],
      ['run', '--prod', ...LOST.slice(1)],
    ])
  })

  /** A deployment migrated already, which answers the count of its lost erasures, and what it was asked to run. */
  function losing(lost: object | Error) {
    const ran: string[] = []
    deployment()
    vi.mocked(runConvex).mockImplementation(async (_root, args) => {
      if (args.includes('migrations:status')) return { stdout: JSON.stringify(statuses('done')), stderr: '' }
      if (args.includes('erasures:lost')) {
        if (lost instanceof Error) throw lost
        return { stdout: JSON.stringify(ran.length > 0 ? { deletions: 0, due: 0, retries: 0 } : lost), stderr: '' }
      }
      if (args.includes('--inline-query')) return { stdout: '[]', stderr: '' }
      ran.push(args.slice(-2).join(' '))
      return { stdout: 'null', stderr: '' }
    })
    return ran
  }

  it('are followed by the account deletions an earlier release scheduled, counted on a dry run and then scheduled again', async () => {
    const ran = losing({ deletions: 3, due: 1, retries: 0 })
    expect((await upgradeJson('--dry-run')).erasures).toEqual({ state: 'pending', deletions: 3, due: 1, retries: 0, sweeps: [] })
    expect(ran).toEqual([])
    expect((await upgradeJson()).erasures).toEqual({ state: 'rescheduled', deletions: 3, due: 1, retries: 0, sweeps: [] })
    expect(ran).toEqual(['backend:runErasure {"reschedule":true}'])
  })

  it('wait for a push when the deployment cannot count those deletions, and fail --prod then', async () => {
    losing(absent())
    const report = await upgradeJson()
    expect(report.erasures.state).toBe('needs-push')
    expect(report.next).toEqual(expect.arrayContaining(['npx nuxt-backend dev', 'npx nuxt-backend upgrade']))
    expect(process.exitCode).toBeUndefined()
    vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey('prod'))
    expect((await upgradeEnvelope('--prod', '--yes')).errors).toEqual([expect.objectContaining({ code: 'production-unmigrated', fix: DEPLOY_COMMAND })])
    expect(process.exitCode).toBe(1)
  })

  it('fail the command when production\'s deletions cannot be read', async () => {
    losing(new Error('network down'))
    vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey('prod'))
    expect((await upgradeEnvelope('--prod', '--yes')).errors).toEqual([expect.objectContaining({ code: 'erasures-failed', fix: 'npx nuxt-backend upgrade --prod --yes' })])
  })

  it('fail --prod when production runs an older backend', async () => {
    bills()
    vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey('prod'))
    deployment(new ConvexCliError('convex run failed', { code: 1, signal: null, timedOut: false, stderrTail: 'Could not find function for \'migrations:status\' in \'backend\'. Did you forget to run `npx convex dev`?' }))
    const report = await upgradeJson('--prod', '--yes')
    expect(report.migrations.state).toBe('needs-push')
    // Production's deploy first: the same command again would meet the same backend.
    expect(report.next.slice(-4)).toEqual([DEPLOY_COMMAND, 'npx nuxt-backend upgrade --prod --yes', 'npx nuxt-backend billing resync --prod --yes', 'npx nuxt-backend doctor --prod'])
    expect(process.exitCode).toBe(1)
  })

  it('are followed through the scheduler, and go on past the wait', async () => {
    deployment(statuses('pending'), statuses('running'), statuses('running'), statuses('done'))
    const lines: string[] = []
    expect(await migrateData(dir, { prod: false, dryRun: false, interval: 0, print: line => void lines.push(line) })).toMatchObject({ state: 'done' })
    expect(lines).toEqual(Array.from({ length: 2 }, () => `[nuxt-backend] upgrade: 0 of ${PACKAGE_MIGRATIONS.length} package migrations done…`))
    deployment(statuses('pending'), statuses('running'))
    expect(await migrateData(dir, { prod: false, dryRun: false, wait: 0 })).toMatchObject({ state: 'running' })
  })
})

describe('what it refuses, before it reads or writes anything', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  it.each([
    [['--prod'], [], 'it writes production, which takes --yes: add it to confirm, or --dry-run to see the plan. The production data is migrated, and the accounts whose deletion an earlier release left past its date are erased.'],
    [['--prod', '--yes'], ['dev'], 'CONVEX_DEPLOY_KEY is a dev deploy key, and the Convex CLI would act on that deployment instead of production. Use the production deploy key, or unset it to use your Convex login.'],
    [[], ['prod'], 'CONVEX_DEPLOY_KEY is a production deploy key, and the Convex CLI follows it whatever .env.local names. Unset it to act on your dev deployment. For production, run it with --prod --yes.'],
    [['dry-run'], [], 'it takes a name with --diff alone: the ejected file to diff.'],
  ])('%j with a %j deploy key', async (args, key, message) => {
    if (key[0]) vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey(key[0]))
    const before = snapshot()
    await upgrade(...args)
    expect(stderr[0]).toBe(`[nuxt-backend] upgrade refused: ${message}`)
    expect(process.exitCode).toBe(2)
    expect(snapshot()).toEqual(before)
    expect(runConvex).not.toHaveBeenCalled()
  })

  /** An AGENTS.md whose section names the version the app was set up with, as `init --agents` writes it. */
  function setUpWith(version: string) {
    writeFileSync(join(dir, 'AGENTS.md'), `# My app\n\n${AGENTS_START}\nThis app runs on [nuxt-backend](https://nuxt-backend.dev) \`${version}\`.\n${AGENTS_END}\n`)
  }

  it.each<{ args: string[] }>([{ args: [] }, { args: ['--dry-run'] }, { args: ['--prod', '--yes'] }])('an app set up before 0.7, and names the version to upgrade it with first: $args', async ({ args }) => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', args.includes('--prod') ? deployKey('prod') : undefined)
    setUpWith('0.6.0')
    const before = snapshot()
    const envelope = await upgradeEnvelope(...args)
    expect(envelope).toMatchObject({ ok: false, errors: [{ code: 'version-too-old', message: expect.stringMatching(/AGENTS\.md says the app was set up with nuxt-backend 0\.6\.0.*`billing sync` and `billing resync` if the app bills/), fix: 'npx nuxt-backend@0.7.2 upgrade' }] })
    expect(process.exitCode).toBe(2)
    expect(snapshot()).toEqual(before)
    expect(runConvex).not.toHaveBeenCalled()
  })

  it('no app set up with 0.7 or later, and none whose AGENTS.md names no version', async () => {
    for (const version of ['0.7.0', '0.7.2', '0.10.0']) {
      setUpWith(version)
      expect(await upgradeEnvelope('--dry-run'), version).toMatchObject({ ok: true, data: { from: version } })
    }
    writeFileSync(join(dir, 'AGENTS.md'), '# My app\n')
    expect(await upgradeEnvelope('--dry-run')).toMatchObject({ ok: true, data: { from: null } })
  })
})
