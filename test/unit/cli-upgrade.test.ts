import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand } from 'citty'
import { main } from '../../src/cli/main'
import { DEPLOY_COMMAND } from '../../src/cli/deploy/host'
import type { UpgradeEnvelope, UpgradeReport } from '../../src/cli/upgrade'
import { migrateData } from '../../src/cli/upgrade/data'
import { moveManagedFiles } from '../../src/cli/upgrade/layout'
import { repairProjectFiles } from '../../src/cli/repair'
import { scaffoldFindings } from '../../src/diagnostics/checks/data'
import { appConfigLoader } from '../../src/diagnostics/context'
import { backfillPools, POOL_BACKFILL } from '../../src/cli/upgrade/pools'
import { loadGenerated } from '../../src/cli/billing/generated'
import { ConvexCliError, runConvex } from '#hub/convex-cli'
import { PACKAGE_MIGRATIONS, type PackageMigrationStatus } from '../../src/convex/core/package-migrations'
import { packagedFunctions } from '../../src/api-lock'
import { dependencyRange, packageVersion } from '../../src/dirs'
import { MANAGED_FILES } from '../../src/managed-files'
import { BACKEND_FILE_TEMPLATES, MANAGED_FILE_TEMPLATES } from '../../src/templates'
import { schemaErrors } from '../helpers/json-schema'
import { checkoutBaseStarter, checkoutDriftedStarter, CUSTOM, customizeStarter, DRIFT, removeFixture } from '../helpers/upgrade-fixture'

// `nuxt-backend upgrade` on the upgrade fixture (test/fixtures/upgrade/): the
// starter as the last release shipped it, on the 0.6 layout, which upgrade
// moves to backend.ts — with a mount taken out of its convex.config.ts
// (DRIFT) where the scaffold's repair is under test, so a file of the app's
// own has something to repair. It writes the 0.7 files, replaces the files
// that still hold 0.6's scaffold text, deletes nothing, rewrites the lock and
// runs the package's data migrations. A dry run shows each change as a diff
// and writes nothing, the run writes what the dry run showed, and a second
// run changes nothing. The deployment is a stub of `convex run`; the
// migrations themselves run in test/convex-component/package-migrations.test.ts.

/** The files the move writes beside the 0.6 ones, in the order it reports them. */
const NEW_FILES = ['backend.ts', 'config.generated.ts', 'api.lock.json']

/** The 0.6 starter's own files that 0.7 replaces, in the order the report lists them. */
const WIRING_0_6 = ['account.ts', 'admin.ts', 'ai.ts', 'audit.ts', 'auth.ts', 'billing.ts', 'brand.generated.ts', 'email.ts', 'flags.ts', 'functions.ts', 'labels.generated.ts', 'notifications.ts', 'paths.generated.ts', 'rateLimiter.ts', 'webhooks.ts', 'workflows.ts']

/** The line of the edits among the next steps. */
const EDITS = '# Make the edits: https://nuxt-backend.dev/docs/operate/releases/upgrade#from-06-to-070'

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

/** The probe that has the deployment list its component paths. */
const LISTING = ['run', '--component', '__nuxt_backend_component_listing__', '--inline-query', 'return null']

/** The count of the account deletions and retries that lost their call. */
const LOST = ['run', '--component', 'backend', 'erasures:lost', '{"timer":"backend:runErasure"}']

/** The Convex CLI's refusal of an unknown component path, which lists the ones mounted. */
const listed = (components: string[]) => new ConvexCliError('convex run exited with code 1', { code: 1, signal: null, timedOut: false, stderrTail: 'Omit `--component` to target the app root.', components })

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

describe('a 0.6 starter, which upgrade moves to backend.ts', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  it('writes the 0.7 files, replaces the 0.6 scaffold text, deletes nothing, and then does nothing', async () => {
    const before = snapshot()
    const envelope = await upgradeEnvelope()
    expect(envelope).toMatchObject({ schema: 'https://nuxt-backend.dev/schemas/upgrade.json', ok: true, command: 'upgrade', dryRun: false, deployment: { kind: 'none' }, errors: [] })
    expect(Object.keys(envelope.data).sort()).toEqual(['api', 'ejected', 'erasures', 'from', 'layout', 'migrations', 'pools', 'scaffold', 'to'])
    const report = { ...envelope.data, dryRun: envelope.dryRun, next: envelope.next }
    // No dev deployment: the workpools are not asked either.
    expect(report.pools).toMatchObject({ state: 'skipped', pools: [] })
    const after = snapshot()
    expect(Object.keys(after).filter(path => !path.startsWith('backend/') && after[path] !== before[path])).toEqual([])
    expect(report.scaffold.written).toEqual(NEW_FILES.map(file => `backend/${file}`))
    for (const file of NEW_FILES) expect(after[`backend/${file}`], file).toBe(BACKEND_FILE_TEMPLATES[file])
    const managed = MANAGED_FILES.map(file => `backend/${file}`)
    expect(report.layout).toEqual({
      moved: true,
      replaced: managed,
      kept: [],
      delete: WIRING_0_6.map(file => `backend/${file}`),
    })
    for (const file of MANAGED_FILES) expect(after[`backend/${file}`], file).toBe(MANAGED_FILE_TEMPLATES[file])
    // Nothing is deleted, and every other file of the app is as it was.
    for (const path of Object.keys(before).filter(path => ![...managed, 'backend/billing.generated.ts'].includes(path))) expect(after[path], path).toBe(before[path])
    expect(report.api).toEqual({ added: PUBLIC_API, removed: [], changed: [] })
    expect(report.scaffold.changes).toEqual([
      'backend/billing.generated.ts → `products`, the ids by provider (0.6\'s `catalog`, reshaped; no provider was asked)',
      ...managed.map(file => `${file} → the managed file (it held 0.6's scaffold text)`),
      `backend/api.lock.json → ${PUBLIC_API.length} added`,
    ])

    const again = await upgradeJson()
    expect(again.scaffold).toEqual({ written: [], changes: [] })
    expect(again.layout).toEqual({ ...report.layout, moved: false, replaced: [] })
    expect(again.api).toEqual({ added: [], removed: [], changed: [] })
    expect(snapshot()).toEqual(after)
  })

  /** `backend/billing.generated.ts` as 0.6's `billing sync` wrote it: one entry an environment, Polar's ids. */
  const IDS_0_6 = `/* Generated by \`npx nuxt-backend billing sync\` — do not edit. */
import type { BillingCatalogIds } from 'nuxt-backend/billing'

export const catalog: Partial<Record<'sandbox' | 'production', BillingCatalogIds>> = {
  sandbox: {
    products: {
      'pro': 'prod_month',
      'pro:year': 'prod_year',
      'credits500': 'prod_pack',
    },
    meters: {
      credits: {
        meterId: 'meter_1',
        eventName: 'credits',
        property: 'amount',
      },
    },
    currency: 'usd',
    plans: {
      pro: {
        month: 'prod_month',
        year: 'prod_year',
      },
    },
    welcome: {
      meter: 'credits',
      units: 8,
    },
    gifts: {
      credits500: 'prod_gift',
    },
    passes: {
      pro: {
        pass: 'prod_pass',
        trialDays: 14,
        months: {
          '3': 'prod_pass_3',
        },
      },
    },
    packs: ['credits500'],
  },
}
`

  it('reshapes 0.6\'s billing.generated.ts without asking the provider: keyed by provider, every id 0.7 reads kept', async () => {
    const file = join(dir, 'backend/billing.generated.ts')
    writeFileSync(file, IDS_0_6)
    const line = 'backend/billing.generated.ts → `products`, the ids by provider (0.6\'s `catalog`, reshaped; no provider was asked)'
    const planned = await upgradeJson('--dry-run')
    expect(planned.scaffold.changes).toContain(line)
    expect(readFileSync(file, 'utf-8')).toBe(IDS_0_6)
    expect((await upgradeJson()).scaffold.changes).toContain(line)
    const reshaped = readFileSync(file, 'utf-8')
    expect(reshaped).not.toContain('catalog')
    expect(await loadGenerated(dir)).toEqual({ sandbox: { polar: {
      products: { 'pro': 'prod_month', 'pro:year': 'prod_year', 'credits500': 'prod_pack' },
      meters: { credits: { meterId: 'meter_1', eventName: 'credits', property: 'amount' } },
      currency: 'usd',
      plans: { pro: { month: 'prod_month', year: 'prod_year' } },
      welcome: { meter: 'credits', units: 8 },
      // The gift and trial products are gone: the backend grants both itself.
      passes: { pro: { months: { 3: 'prod_pass_3' } } },
      packs: ['credits500'],
    } } })
    expect((await upgradeJson()).scaffold.changes).toEqual([])
    expect(readFileSync(file, 'utf-8')).toBe(reshaped)
  })

  it('writes nothing while billing.generated.ts does not load', async () => {
    writeFileSync(join(dir, 'backend/billing.generated.ts'), 'export const catalog = {\n<<<<<<< ours\n')
    const before = snapshot()
    const envelope = await upgradeEnvelope()
    expect(envelope.ok).toBe(false)
    expect(envelope.errors[0]!.message).toContain('backend/billing.generated.ts does not load')
    expect(snapshot()).toEqual(before)
  })

  it('keeps the streaming component mounted in an app that streams, and takes it from one that does not', async () => {
    const config = () => readFileSync(join(dir, 'backend/convex.config.ts'), 'utf-8')
    expect(config()).toContain('app.use(persistentTextStreaming)')
    writeFileSync(join(dir, 'backend/echo.ts'), 'import { ai } from \'./ai\'\nexport const { start, body } = ai.stream({ name: \'echo\', args: {}, handler: async () => {} })\n')
    expect((await upgradeJson()).layout).toMatchObject({ moved: true, kept: [] })
    expect(config()).toContain('app.use(persistentTextStreaming)\n')
    expect(config()).toMatch(/^\/\/ nuxt-backend: managed /)
    rmSync(join(dir, 'backend/echo.ts'))
    await upgradeJson()
    expect(config()).toBe(MANAGED_FILE_TEMPLATES['convex.config.ts'])
  })

  it('lists every file that calls a 0.6 setup function, whatever its name, and none that stopped calling one', async () => {
    const own = {
      'access.ts': 'import { setupAccess } from \'nuxt-backend/access\'\n',
      'jobs.ts': 'import {\n  defineJobQueue,\n} from \'nuxt-backend/ai\'\n',
      'referrals.ts': 'import { setupReferrals } from "nuxt-backend/billing"\n',
      'storage.ts': 'import { setupStorage } from \'nuxt-backend/storage\'\n',
      'waitlist.ts': 'import { setupWaitlist } from \'nuxt-backend/access\'\n',
    }
    for (const [file, text] of Object.entries(own)) writeFileSync(join(dir, 'backend', file), text)
    expect((await upgradeJson()).layout.delete).toEqual([...WIRING_0_6, ...Object.keys(own)].sort().map(file => `backend/${file}`))
    // 0.7's own `account.ts` and `jobs.ts` import from the package too.
    for (const file of WIRING_0_6) rmSync(join(dir, 'backend', file))
    for (const file of ['access.ts', 'referrals.ts', 'storage.ts', 'waitlist.ts']) rmSync(join(dir, 'backend', file))
    writeFileSync(join(dir, 'backend/account.ts'), 'import { backendError } from \'nuxt-backend/server\'\n')
    writeFileSync(join(dir, 'backend/jobs.ts'), 'import { MINUTE } from \'nuxt-backend/server\'\nimport { jobs } from \'./backend\'\n')
    expect((await upgradeJson()).layout.delete).toEqual([])
  })

  it('keeps a file of the app\'s own that both layouts name, and says what it still reads', async () => {
    const http = `${readFileSync(join(dir, 'backend/http.ts'), 'utf-8')}// routes of our own\n`
    writeFileSync(join(dir, 'backend/http.ts'), http)
    const report = await upgradeJson()
    expect(report.layout.replaced).toEqual(['backend/convex.config.ts', 'backend/auth.config.ts'])
    expect(report.layout.kept).toEqual([{ file: 'backend/http.ts', reads: expect.stringContaining('import \'./backend\'') }])
    expect(readFileSync(join(dir, 'backend/http.ts'), 'utf-8')).toBe(http)
  })

  it('keeps a config.generated.ts that is already there, and creates only the backend.ts it lacks', () => {
    const config = '// written by a build a moment ago\n'
    writeFileSync(join(dir, 'backend/config.generated.ts'), config)
    expect(moveManagedFiles(dir).created).toEqual(['backend/backend.ts'])
    expect(readFileSync(join(dir, 'backend/config.generated.ts'), 'utf-8')).toBe(config)
  })

  // Windows ignores a directory's mode, so nothing there refuses the write.
  it.skipIf(process.platform === 'win32')('fails, and replaces nothing, when the functions directory refuses a new file', () => {
    const http = readFileSync(join(dir, 'backend/http.ts'), 'utf-8')
    chmodSync(join(dir, 'backend'), 0o555)
    try {
      expect(() => moveManagedFiles(dir)).toThrow(/EACCES/)
    }
    finally {
      chmodSync(join(dir, 'backend'), 0o755)
    }
    expect(readFileSync(join(dir, 'backend/http.ts'), 'utf-8')).toBe(http)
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

describe('a 0.6 starter whose convex.config.ts lacks a mount', () => {
  beforeEach(() => {
    dir = checkoutDriftedStarter(parent)
  })

  it('keeps the file as the app\'s own, and mounts what it lacks', async () => {
    const report = await upgradeJson()
    expect(report.layout.kept).toEqual([{ file: 'backend/convex.config.ts', reads: expect.any(String) }])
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
      expect(report.scaffold.written).toEqual(NEW_FILES.map(file => `../${name}/${file}`))
      expect(snapshot(functions)).toEqual(before)
      // Before the fix, the scratch copy's `../<name>` was a folder of the temporary directory itself.
      expect(existsSync(join(tmpdir(), name))).toBe(false)
    }
    finally {
      rmSync(functions, { recursive: true, force: true })
    }
  })

  it('shows the repairs as diffs in a dry run, and lists each new file by name', async () => {
    const before = snapshot()
    const report = await upgradeJson('--dry-run')
    expect(snapshot()).toEqual(before)
    expect(report.scaffold.written).toEqual(NEW_FILES.map(file => `backend/${file}`))
    expect(report.scaffold.diffs?.map(diff => diff.split('\n')[0])).toEqual(['--- a/backend/auth.config.ts', '--- a/backend/billing.generated.ts', '--- a/backend/convex.config.ts', '--- a/backend/http.ts'])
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

  it('needs nothing repaired, moves nothing, and finds its lock current', async () => {
    const report = await upgradeJson('--dry-run')
    expect(report.scaffold).toMatchObject({ written: [], changes: [] })
    expect(report.layout).toEqual({ moved: false, replaced: [], kept: [], delete: [] })
    expect(report.api).toEqual({ added: [], removed: [], changed: [] })
  })
})

describe('a Convex Auth app (test/fixtures/convex-auth)', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(parent, 'convex-auth-'))
    cpSync(join(__dirname, '../../test/fixtures/convex-auth'), dir, { recursive: true, filter: source => !/[/\\](?:node_modules|\.nuxt|\.output|\.env\.local)(?:[/\\]|$)/.test(source) })
  })

  it('is not taken for a 0.6 app: upgrade writes none of the package\'s files, moves nothing and locks nothing', async () => {
    const before = snapshot()
    const planned = await upgradeJson('--dry-run')
    expect(planned.scaffold).toMatchObject({ written: [], changes: [] })
    expect(planned.layout).toEqual({ moved: false, replaced: [], kept: [], delete: [] })
    const report = await upgradeJson()
    expect(report.scaffold).toMatchObject({ written: [], changes: [] })
    expect(report.layout).toMatchObject({ moved: false, replaced: [] })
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

  it('gets the 0.7 files from doctor --fix, its own file kept', async () => {
    const repair = await repairProjectFiles(dir)
    expect(repair.written).toContain('backend/backend.ts')
    expect(readFileSync(join(dir, 'backend/functions.ts'), 'utf-8')).toContain('export const ping')
  })
})

describe('the data migrations', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  it('start on the dev deployment and are followed until done', async () => {
    deployment(statuses('pending'), statuses('done'))
    const report = await upgradeJson()
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args)).toEqual([
      ['run', '--component', 'backend', 'migrations:status', '{}'],
      ['run', '--component', 'backend', 'migrations:run', '{}'],
      LISTING,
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
    // A dry run lists no component: the backfill is pending.
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-2))).toEqual(['migrations:status', 'erasures:lost', 'migrations:status', '--inline-query', 'erasures:lost'])
  })

  it('name billing resync next for an app that bills, once the deployment is migrated, and never run it', async () => {
    // The 0.6 starter bills: its catalog is backend/billing.catalog.ts.
    deployment(statuses('pending'), statuses('done'))
    const report = await upgradeJson()
    expect(report.next).toContain('npx nuxt-backend billing resync')
    expect(vi.mocked(runConvex).mock.calls.flatMap(([, args]) => args).join(' ')).not.toMatch(/resync/i)
  })

  it('come after the install in a preview from a newer CLI, which names every step of the move in order', async () => {
    mkdirSync(join(dir, 'node_modules/nuxt-backend'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/nuxt-backend/package.json'), '{ "name": "nuxt-backend", "version": "0.5.0" }')
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { dependencies: Record<string, string> }
    // Two optional packages under the version this one takes, the first by its installed copy; a third is on it.
    Object.assign(manifest.dependencies, { 'convex-test': '>=0.0.54', '@convex-dev/bundle-analyzer': '^0.1.0', 'ai': '^7.0.129' })
    mkdirSync(join(dir, 'node_modules/convex-test'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/convex-test/package.json'), '{ "name": "convex-test", "version": "0.0.66" }')
    // Two components the app lists itself at 0.6's line; the third is on the package's, and an aggregate is the app's own.
    Object.assign(manifest.dependencies, { '@convex-dev/workflow': '^0.4.10', '@convex-dev/workpool': '~0.4.15', '@convex-dev/rate-limiter': dependencyRange('@convex-dev/rate-limiter'), '@convex-dev/aggregate': '^0.3.0' })
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    deployment(absent())
    const report = await upgradeJson('--dry-run')
    expect(report.to).toBe(packageVersion())
    expect(report.next).toEqual([
      `npm install nuxt-backend@${packageVersion()} convex@latest @convex-dev/workflow@0.5 @convex-dev/workpool@0.5 @convex-dev/bundle-analyzer@0.1.2 convex-test@latest`,
      'npx nuxt-backend upgrade',
      'npx nuxt-backend init --agents',
      EDITS,
      'npx nuxt typecheck',
      'npx nuxt-backend dev',
      'npx nuxt-backend upgrade',
      'npx nuxt-backend billing resync',
      'npx nuxt-backend billing sync',
      'npx nuxt-backend doctor',
    ])
  })

  it('sync before the push on another provider than Polar, whose ids the pushed backend reads', async () => {
    deployment(absent())
    vi.stubEnv('BILLING_PROVIDER', 'stripe')
    const { next } = await upgradeJson()
    expect(next.filter(command => command.includes('billing') || command.endsWith('dev'))).toEqual(['npx nuxt-backend billing sync', 'npx nuxt-backend dev', 'npx nuxt-backend billing resync'])
  })

  it('name no billing resync for an app that does not bill', async () => {
    rmSync(join(dir, 'backend/billing.catalog.ts'))
    deployment(statuses('pending'), statuses('done'))
    expect((await upgradeJson()).next.some(command => command.includes('billing resync'))).toBe(false)
  })

  it('report a failed migration as an error of the envelope', async () => {
    deployment(statuses('failed', { error: 'boom' }), statuses('failed', { error: 'boom' }))
    const envelope = await upgradeEnvelope()
    expect(envelope).toMatchObject({ ok: false, errors: [{ code: 'migrations-failed', message: expect.stringContaining('boom') }] })
  })

  it('wait for a push when the deployment knows only an earlier version\'s migrations, and start none of those', async () => {
    const old = statuses('pending').slice(0, 2)
    old[0] = { ...old[0]!, state: 'done', processed: 3 }
    deployment(old)
    const report = await upgradeJson()
    expect(report.migrations).toMatchObject({ state: 'needs-push', reason: expect.stringContaining('push it first') })
    expect(report.migrations.migrations).toEqual([old[0], ...statuses('pending').slice(1)])
    expect(vi.mocked(runConvex).mock.calls.flatMap(([, args]) => args)).not.toContain('migrations:run')
  })

  it('wait for a push when the deployment runs an older backend', async () => {
    // What the CLI's error keeps of its output: the end of the component's function list.
    deployment(new ConvexCliError('convex run failed', { code: 1, signal: null, timedOut: false, stderrTail: '• webhooks:trim • webhooks:find • webhooks:listRecent' }))
    const report = await upgradeJson()
    expect(report.migrations).toMatchObject({ state: 'needs-push', reason: 'the dev deployment runs a backend older than this version: push it first' })
    expect(report.next).toEqual([
      'npx nuxt-backend init --agents',
      EDITS,
      'npx nuxt typecheck',
      'npx nuxt-backend dev',
      'npx nuxt-backend upgrade',
      'npx nuxt-backend billing resync',
      'npx nuxt-backend billing sync',
      'npx nuxt-backend doctor',
    ])
    expect(process.exitCode).toBeUndefined()
  })

  it('start one that failed again, and fail the command when it fails again', async () => {
    deployment(statuses('failed', { error: 'boom' }), statuses('failed', { error: 'boom' }))
    expect((await upgradeJson()).migrations.state).toBe('failed')
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-2))).toEqual(['migrations:status', 'migrations:run', '--inline-query', 'erasures:lost'])
    expect(process.exitCode).toBe(1)
  })

  it('resume one that failed or was canceled on an earlier run', async () => {
    deployment(statuses('failed', { error: 'canceled' }), statuses('running'), statuses('done'))
    expect(await migrateData(dir, { prod: false, dryRun: false, interval: 0 })).toMatchObject({ state: 'done' })
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args.at(-2))).toEqual(['migrations:status', 'migrations:run', 'migrations:status'])
  })

  it('run on production with --prod --yes and a production key', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey('prod'))
    deployment(statuses('pending'), statuses('done'))
    const report = await upgradeJson('--prod', '--yes')
    expect(report.migrations).toMatchObject({ deployment: 'production', state: 'done' })
    expect(report.next).toContain('npx nuxt-backend billing resync --prod --yes')
    expect(vi.mocked(runConvex).mock.calls.map(([, args]) => args)).toEqual([
      ['run', '--component', 'backend', '--prod', 'migrations:status', '{}'],
      ['run', '--component', 'backend', '--prod', 'migrations:run', '{}'],
      ['run', '--prod', ...LISTING.slice(1)],
      ['run', '--prod', ...LOST.slice(1)],
    ])
  })

  /** A deployment migrated already, which answers the count of its lost erasures, and what it was asked to run. */
  function losing(lost: object | Error) {
    const ran: string[] = []
    deployment()
    vi.mocked(runConvex).mockImplementation(async (_root, args) => {
      if (args.includes('migrations:status')) return { stdout: JSON.stringify(statuses('done')), stderr: '' }
      if (args.includes('__nuxt_backend_component_listing__')) throw listed([])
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

  it('are followed by the account deletions 0.6 scheduled, counted on a dry run and then scheduled again', async () => {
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
    vi.stubEnv('CONVEX_DEPLOY_KEY', deployKey('prod'))
    deployment(new ConvexCliError('convex run failed', { code: 1, signal: null, timedOut: false, stderrTail: 'Could not find function for \'migrations:status\' in \'backend\'. Did you forget to run `npx convex dev`?' }))
    const report = await upgradeJson('--prod', '--yes')
    expect(report.migrations.state).toBe('needs-push')
    // Production's deploy first: the same command again would meet the same backend.
    expect(report.next.slice(-5)).toEqual([DEPLOY_COMMAND, 'npx nuxt-backend upgrade --prod --yes', 'npx nuxt-backend billing resync --prod --yes', 'npx nuxt-backend billing sync --prod --yes', 'npx nuxt-backend doctor --prod'])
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

describe('the workpool backfill', () => {
  beforeEach(() => {
    dir = checkoutBaseStarter(parent)
  })

  /** The deployment's answers: the migrations done, then the listing, then each pool's in turn. */
  function pools(components: string[], ...answers: Array<'started' | Error>) {
    deployment(statuses('done'), listed(components))
    for (const answer of answers) {
      if (answer instanceof Error) vi.mocked(runConvex).mockRejectedValueOnce(answer)
      else vi.mocked(runConvex).mockResolvedValueOnce({ stdout: '', stderr: '' })
    }
  }

  it('starts on every pool the deployment mounts, nested ones included, and asks no batch worker', async () => {
    pools(['backend', 'backend/resend/emailWorkpool', 'backend/resend/emailWorkpool/batchWorker', 'workpool', 'workpool/batchWorker'], absent(), 'started', 'started')
    const report = await upgradeJson()
    expect(report.pools).toEqual({ state: 'started', pools: ['backend/resend/emailWorkpool', 'workpool'], failed: [] })
    expect(vi.mocked(runConvex).mock.calls.slice(1).map(([, args]) => args)).toEqual([
      LISTING,
      ['run', '--component', 'backend', POOL_BACKFILL, '{}'],
      ['run', '--component', 'backend/resend/emailWorkpool', POOL_BACKFILL, '{}'],
      ['run', '--component', 'workpool', POOL_BACKFILL, '{}'],
      LOST,
    ])
    expect(process.exitCode).toBeUndefined()
  })

  it('says none when no pool has the backfill yet, and does not fail', async () => {
    pools(['workpool', 'workpool/batchWorker'], absent())
    expect((await upgradeJson()).pools).toEqual({ state: 'none', pools: [], failed: [] })
    expect(process.exitCode).toBeUndefined()
  })

  it('fails the command when a pool refuses it, and still starts the rest', async () => {
    pools(['workflow/workpool', 'workpool'], new ConvexCliError('convex run exited with code 1', { code: 1, signal: null, timedOut: false, stderrTail: 'Server Error' }), 'started')
    const report = await upgradeJson()
    expect(report.pools).toEqual({ state: 'failed', pools: ['workpool'], failed: [{ component: 'workflow/workpool', reason: 'convex run exited with code 1' }] })
    expect(process.exitCode).toBe(1)
  })

  it('is skipped when the deployment lists no components', async () => {
    deployment(statuses('done'), new Error('network down'))
    expect((await upgradeJson()).pools).toEqual({ state: 'skipped', pools: [], failed: [], reason: 'the deployment did not list its components: network down' })
  })

  it('asks one pool at a time, as each call starts a stopped local deployment, and a dry run asks none', async () => {
    const paths = Array.from({ length: 6 }, (_, index) => `pool${index}`)
    let open = 0
    let most = 0
    const run = vi.fn(async (_root: string, args: string[]) => {
      if (args.includes('--inline-query')) throw listed(paths)
      open++
      most = Math.max(most, open)
      await new Promise(resolve => setTimeout(resolve, 1))
      open--
      return { stdout: '', stderr: '' }
    })
    expect((await backfillPools(dir, { prod: false, dryRun: false }, run)).pools).toEqual(paths)
    expect(most).toBe(1)
    run.mockClear()
    expect(await backfillPools(dir, { prod: false, dryRun: true }, run)).toMatchObject({ state: 'pending', pools: [] })
    expect(run).not.toHaveBeenCalled()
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
})
