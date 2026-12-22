/**
 * `nuxt-backend upgrade`'s data half: the package's own data migrations
 * (src/convex/core/package-migrations.ts), run on the selected deployment through
 * the `backend` component's `migrations:status` and `migrations:run`, with
 * `convex run --component backend`. A deployment runs the code it was last
 * pushed, so one that predates them has neither function yet: the new
 * backend has to be pushed first.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { ConvexCliError, runConvex } from '../../convex-cli'
import { PACKAGE_MIGRATIONS, type PackageMigrationStatus } from '../../convex/core/package-migrations'
import { configuredDeployment, deployKeyType, deploymentFlags } from '../../env-push'
import { readEnvFiles } from '../../deployment'
import { type ErasuresReport, erasuresUnread, rescheduleErasures } from '../erasures'
import { backfillPools, type PoolsReport } from './pools'

/**
 * Where the data half ended: every migration `done`, some still `running`
 * on the deployment's scheduler, or `pending` (a dry run); `none` when the
 * package has none; `skipped` when no deployment answered; `needs-push`
 * when the deployment runs an older backend; `failed` when a migration
 * stopped on an error.
 */
export type DataState = 'done' | 'running' | 'pending' | 'none' | 'skipped' | 'needs-push' | 'failed'

/** What the data half did, on which deployment. */
export interface DataReport {
  deployment: 'dev' | 'production'
  state: DataState
  /** Why it was skipped, needs a push, or failed. */
  reason?: string
  /** Each package migration and where the deployment is with it; the registry's, unread, when the deployment did not answer. */
  migrations: PackageMigrationStatus[]
}

/** The component the scaffold mounts, whose functions the migrations are. */
const COMPONENT = 'backend'

/**
 * A `convex run` that found no such function: the deployment runs a backend
 * older than the migrations. The CLI says "Could not find function …" and
 * then lists the component's functions, one `• module:name` a line; the
 * error keeps the last lines of its output, which are that list.
 */
function missingFunction(error: unknown): boolean {
  const text = error instanceof ConvexCliError ? error.stderrTail : String(error)
  return /could not find function|•\s*[\w/.-]+:\w+/i.test(text)
}

/** One of the component's migration functions, run on the deployment. */
async function call(rootDir: string, fn: 'status' | 'run', prod: boolean): Promise<PackageMigrationStatus[]> {
  const { stdout } = await runConvex(rootDir, ['run', '--component', COMPONENT, ...deploymentFlags({ prod }), `migrations:${fn}`, '{}'], { timeout: 60_000 })
  return JSON.parse(stdout) as PackageMigrationStatus[]
}

/** The state a set of migrations is in, together. */
function overall(migrations: readonly PackageMigrationStatus[]): DataState {
  if (migrations.length === 0) return 'none'
  if (migrations.some(migration => migration.state === 'failed')) return 'failed'
  if (migrations.every(migration => migration.state === 'done')) return 'done'
  return migrations.some(migration => migration.state === 'running') ? 'running' : 'pending'
}

/** The registry's migrations, as a deployment that did not answer is reported. */
function unread(): PackageMigrationStatus[] {
  return PACKAGE_MIGRATIONS.map(({ name, since, does }) => ({ name, since, does, state: 'pending', processed: 0 }))
}

export interface DataOptions {
  prod: boolean
  /** Read where each migration stands, and start none. */
  dryRun: boolean
  /** How long to follow the migrations once started, in milliseconds; they go on after it. */
  wait?: number
  /** How often to read their state while following them. */
  interval?: number
  print?: (line: string) => void
  /** The command its progress lines name: `upgrade`, or `deploy` and `deploy --build`, which run the migrations after their push. */
  command?: string
}

/** Whether a set of migrations is at rest: all done, none to run, or one failed. */
const settled = (state: DataState) => state === 'done' || state === 'none' || state === 'failed'

/** Where the deployment is with each migration; a report instead when it did not tell. */
async function readStatus(rootDir: string, options: DataOptions): Promise<PackageMigrationStatus[] | DataReport> {
  const deployment = options.prod ? 'production' : 'dev'
  if (!options.prod && !configuredDeployment(rootDir) && deployKeyType({ ...readEnvFiles(rootDir), ...process.env }) === null) {
    return { deployment, state: 'skipped', reason: 'no dev deployment is configured: `npx nuxt-backend dev` sets one up', migrations: unread() }
  }
  const older = (known: PackageMigrationStatus[]): DataReport => ({ deployment, state: 'needs-push', reason: `the ${deployment} deployment runs a backend older than this version: push it first`, migrations: unread().map(migration => known.find(({ name }) => name === migration.name) ?? migration) })
  try {
    const status = await call(rootDir, 'status', options.prod)
    // A backend that lacks one of this version's migrations is an earlier version's, and its own are left to the one that has them all.
    return PACKAGE_MIGRATIONS.every(({ name }) => status.some(migration => migration.name === name)) ? status : older(status)
  }
  catch (error) {
    if (missingFunction(error)) return older([])
    return { deployment, state: options.prod ? 'failed' : 'skipped', reason: `the ${deployment} deployment did not answer: ${error instanceof Error ? error.message : String(error)}`, migrations: unread() }
  }
}

/** Follow started migrations until they settle or `wait` runs out; a read that fails is tried again. */
async function follow(rootDir: string, started: PackageMigrationStatus[], options: DataOptions): Promise<PackageMigrationStatus[]> {
  let migrations = started
  const deadline = Date.now() + (options.wait ?? 120_000)
  while (!settled(overall(migrations)) && Date.now() < deadline) {
    options.print?.(`[nuxt-backend] ${options.command ?? 'upgrade'}: ${migrations.filter(migration => migration.state === 'done').length} of ${migrations.length} package migrations done…`)
    await sleep(options.interval ?? 1_500)
    migrations = await call(rootDir, 'status', options.prod).catch(() => migrations)
  }
  return migrations
}

/**
 * Run the package migrations the deployment has not finished, and follow
 * them until they are done, one fails, or `wait` runs out (they go on, on
 * the deployment's scheduler). One that failed or was canceled on an earlier
 * run is started again, and resumes where it stopped. A dry run reads where
 * they stand.
 */
export async function migrateData(rootDir: string, options: DataOptions): Promise<DataReport> {
  const deployment = options.prod ? 'production' : 'dev'
  const status = await readStatus(rootDir, options)
  if (!Array.isArray(status)) return status
  const before = overall(status)
  if (options.dryRun || before === 'done' || before === 'none') return { deployment, state: before, migrations: status }
  let started: PackageMigrationStatus[]
  try {
    started = await call(rootDir, 'run', options.prod)
  }
  catch (error) {
    return { deployment, state: 'failed', reason: `starting the migrations failed: ${error instanceof Error ? error.message : String(error)}`, migrations: status }
  }
  const migrations = await follow(rootDir, started, options)
  const state = overall(migrations)
  return { deployment, state: state === 'pending' ? 'running' : state, migrations }
}

/** What {@link migrateDeployment} did on the deployment: the data migrations, the workpool backfill, then the calls an earlier release scheduled. */
export interface DeploymentMigrations {
  data: DataReport
  pools: PoolsReport
  erasures: ErasuresReport
}

/**
 * The package's data migrations, then the workpool backfill on the same
 * deployment, then the account deletions and sweeps an earlier release
 * scheduled under names this one moved: what `upgrade` runs after its
 * repairs, and `deploy` and `deploy --build` after their push. A
 * deployment that did not answer the migrations is asked for neither; a
 * migration that failed holds no deletion back.
 */
export async function migrateDeployment(rootDir: string, options: DataOptions): Promise<DeploymentMigrations> {
  const data = await migrateData(rootDir, options)
  const pools: PoolsReport = data.state === 'skipped'
    ? { state: 'skipped', pools: [], failed: [], ...(data.reason ? { reason: data.reason } : {}) }
    : await backfillPools(rootDir, { prod: options.prod, dryRun: options.dryRun })
  const erasures = data.state === 'skipped'
    ? erasuresUnread('skipped', data.reason ?? 'the deployment was not reached')
    : await rescheduleErasures(rootDir, { prod: options.prod, dryRun: options.dryRun, command: options.command, print: options.print })
  return { data, pools, erasures }
}
