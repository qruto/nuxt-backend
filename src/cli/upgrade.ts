import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { agentsMdVersion, installedVersion } from '../agents'
import { type LockDifference, packagedFunctions } from '../api-lock'
import { deployKeyType, nonProductionDeployKey } from '../env-push'
import { readEnvFiles } from '../deployment'
import { resolveFunctionsDir } from '../functions-dir'
import { deploymentOf, envelope, type Envelope, type Outcome, withContract } from './contract'
import { DEPLOY_COMMAND } from './deploy/host'
import { type Failure, refusal } from './failure'
import { type ProjectRepairs, repairProjectFiles } from './repair'
import { type DataReport, migrateDeployment } from './upgrade/data'
import { unifiedDiff } from './upgrade/diff'
import { ejectedChanges, type EjectedChange, formatEjected } from './upgrade/ejected'
import { formatUpgrade } from './upgrade/format'
import type { PoolsReport } from './upgrade/pools'
import type { ErasuresReport } from './erasures'
import type { LayoutMove } from './upgrade/layout'
import { leftoverFiles } from '../layout'
import { planRepairs } from './upgrade/scaffold'

/** What `upgrade` did, or under `--dry-run` would do: the `data` of its envelope. */
export interface UpgradeData {
  /** The version the app was set up with, as its AGENTS.md section names it; `null` when it names none. */
  from: string | null
  /** The version installed, which the app upgrades to. */
  to: string
  /** The repairs `doctor --fix` makes: the files written, a line per change, and with `--dry-run` the diffs. */
  scaffold: { written: string[], changes: string[], diffs?: string[] }
  /** The move from 0.6's layout: what became of the three files both layouts name, and the 0.6 files left to delete by hand. */
  layout: LayoutMove & { delete: string[] }
  /** How `api.lock.json` changed: each public function this version adds (with its kind and domain), removes or changes. */
  api: { added: Array<{ name: string, kind: string, domain: string }>, removed: string[], changed: string[] }
  /** The ejected files whose stamp names an older version, with the count of upstream changes since. */
  ejected: EjectedChange[]
  /** The package's data migrations on the deployment. */
  migrations: DataReport
  /** The workpool backfill, on every pool the deployment mounts. */
  pools: PoolsReport
  /** The account deletions and sweeps an earlier release scheduled under names this one moved, scheduled again. */
  erasures: ErasuresReport
}

/** A run of `upgrade`: its data, whether it was a dry run, and the commands to run next, in order. */
export interface UpgradeReport extends UpgradeData {
  dryRun: boolean
  next: string[]
}

interface UpgradeOptions {
  dryRun: boolean
  prod: boolean
  print: (line: string) => void
}

/** Whether the app bills: a catalog in its functions directory. */
function bills(rootDir: string): boolean {
  return existsSync(join(rootDir, resolveFunctionsDir(rootDir), 'billing.catalog.ts'))
}

/**
 * The commands to run next, in order. Once the deployment is migrated, an
 * app that bills reads its customers' billing again from the provider:
 * `billing resync`, which `upgrade` names and never runs itself.
 */
function nextCommands(rootDir: string, report: Omit<UpgradeReport, 'next'>, prod: boolean): string[] {
  const next: string[] = []
  // Either half may be the one that says the deployment runs an older backend.
  const state = report.erasures.state === 'needs-push' ? 'needs-push' : report.migrations.state
  if (report.dryRun) next.push(`npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}`)
  if (!report.dryRun && state === 'needs-push') next.push(...prod ? [DEPLOY_COMMAND, 'npx nuxt-backend upgrade --prod --yes'] : ['npx nuxt-backend dev', 'npx nuxt-backend upgrade'])
  if (!report.dryRun && ['done', 'running', 'none'].includes(state) && bills(rootDir)) next.push(`npx nuxt-backend billing resync${prod ? ' --prod --yes' : ''}`)
  if (report.from !== report.to) next.push('npx nuxt-backend init --agents')
  next.push(`npx nuxt-backend doctor${prod ? ' --prod' : ''}`, 'npx nuxt typecheck')
  return [...new Set(next)]
}

/**
 * Upgrade the app in `rootDir` to the installed version: `doctor --fix`'s
 * repairs of the scaffold, then the package's data migrations on the
 * deployment. It rewrites none of the app's code. A dry run plans the
 * repairs on a scratch copy, writes nothing, and reads where the
 * migrations stand.
 */
/** The lock's change as the report carries it: each added function with its kind and domain. */
function lockReport(difference: LockDifference | undefined): UpgradeData['api'] {
  const byName = new Map(packagedFunctions().map(fn => [fn.name, fn]))
  return {
    added: (difference?.added ?? []).map(name => ({ name, kind: byName.get(name)?.kind ?? 'function', domain: byName.get(name)?.domain ?? '' })),
    removed: difference?.removed ?? [],
    changed: difference?.changed ?? [],
  }
}

export async function runUpgrade(rootDir: string, options: UpgradeOptions): Promise<UpgradeReport> {
  const to = installedVersion(rootDir)
  let scaffold: UpgradeReport['scaffold']
  let repairs: Pick<ProjectRepairs, 'layout' | 'lock'>
  if (options.dryRun) {
    const planned = await planRepairs(rootDir)
    // A new file's diff would be the whole template: it is listed by name.
    scaffold = { written: planned.written, changes: planned.changes, diffs: planned.files.filter(file => !planned.written.includes(file.path)).map(file => unifiedDiff(file.path, file.before, file.after)) }
    repairs = planned
  }
  else {
    options.print('[nuxt-backend] upgrade: the repairs doctor --fix makes, the 0.7 layout and the lock…')
    const { written, changes, ...rest } = await repairProjectFiles(rootDir, undefined, { move: true, lock: true })
    scaffold = { written, changes }
    repairs = rest
  }
  const layout = { ...repairs.layout ?? { moved: false, replaced: [], kept: [] }, delete: leftoverFiles(rootDir) }
  const api = lockReport(repairs.lock)

  const ejected = await ejectedChanges(rootDir)
  options.print(`[nuxt-backend] upgrade: the package's data migrations, ${options.prod ? 'production' : 'dev'} deployment…`)
  const { data: migrations, pools, erasures } = await migrateDeployment(rootDir, { prod: options.prod, dryRun: options.dryRun, print: options.print })
  const report = { from: agentsMdVersion(rootDir) ?? null, to, dryRun: options.dryRun, scaffold, layout, api, ejected, migrations, pools, erasures }
  return { ...report, next: nextCommands(rootDir, report, options.prod) }
}

/**
 * Why the flags may not run: a deploy key the Convex CLI would follow to
 * another deployment than the one they name. Undefined when they may.
 */
export function upgradeRefusal(rootDir: string, prod: boolean): string | undefined {
  const env = { ...readEnvFiles(rootDir), ...process.env }
  const foreign = prod ? nonProductionDeployKey(env) : deployKeyType(env)
  if (prod && foreign) return `CONVEX_DEPLOY_KEY is a ${foreign} deploy key, and the Convex CLI would migrate that deployment instead of production. Use the production deploy key.`
  if (!prod && foreign !== null && foreign !== 'dev') return `CONVEX_DEPLOY_KEY is a ${foreign} deploy key, and the Convex CLI follows it whatever the flags say, so the dev data migrations would run on that deployment. Unset it to migrate the dev deployment, or run with --prod --yes for production.`
  return undefined
}

/** Why account deletions are still without a call: refused, or production runs the older backend and the migrations did not say so already. */
function erasureErrors({ erasures }: UpgradeReport, prod: boolean, unmigrated: boolean): Failure[] {
  if (erasures.state === 'failed') return [{ code: 'erasures-failed', message: erasures.reason ?? 'the account deletions were not scheduled again', fix: `npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}` }]
  if (prod && erasures.state === 'needs-push' && !unmigrated) return [{ code: 'production-unmigrated', message: erasures.reason ?? 'production runs an older backend', fix: DEPLOY_COMMAND }]
  return []
}

/** What failed: a migration, a pool's backfill, an account deletion left unscheduled, or production left unmigrated. None when the run did what it could. */
function upgradeErrors(report: UpgradeReport, prod: boolean): Failure[] {
  const { migrations, pools } = report
  const errors: Failure[] = []
  if (migrations.state === 'failed') errors.push({ code: 'migrations-failed', message: migrations.reason ?? migrations.migrations.filter(migration => migration.state === 'failed').map(migration => `${migration.name}: ${migration.error ?? 'failed'}`).join('; '), fix: `npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}` })
  else if (prod && !['done', 'none', 'running', 'pending'].includes(migrations.state)) errors.push({ code: 'production-unmigrated', message: migrations.reason ?? `production's data is ${migrations.state}`, fix: migrations.state === 'needs-push' ? DEPLOY_COMMAND : null })
  if (pools.state === 'failed') errors.push({ code: 'pools-failed', message: pools.failed.map(({ component, reason }) => `${component}: ${reason}`).join('; '), fix: `npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}` })
  return [...errors, ...erasureErrors(report, prod, errors.some(error => error.code === 'production-unmigrated'))]
}

/** What `upgrade --json` prints: the envelope, with the run as `data`. */
export type UpgradeEnvelope = Envelope<UpgradeData>

/** A run as `upgrade` ends with it. */
function upgradeOutcome(report: UpgradeReport, prod: boolean) {
  const { dryRun, next, ...data } = report
  return { dryRun, data, errors: upgradeErrors(report, prod), next }
}

/** A run as the envelope reports it, for the MCP server. */
export function upgradeEnvelope(rootDir: string, report: UpgradeReport, prod: boolean): UpgradeEnvelope {
  return envelope('upgrade', { deployment: deploymentOf(rootDir, prod), ...upgradeOutcome(report, prod) })
}

export const upgrade = withContract('upgrade', {
  sideEffects: ['writes project files', 'writes the dev deployment'],
  byFlag: {
    '--diff': ['reads only'],
    '--prod --yes': ['writes project files', 'writes production'],
  },
  confirms: 'the production data is migrated, and the accounts whose deletion an earlier release left past its date are erased',
  data: '`{ from, to, scaffold: { written, changes, diffs }, layout: { moved, replaced, kept: [{ file, reads }], delete }, api: { added: [{ name, kind, domain }], removed, changed }, ejected: [{ target, file, from, to, changes }], migrations: { deployment, state, reason, migrations }, pools: { state, pools, failed: [{ component, reason }], reason }, erasures: { state, deletions, due, retries, sweeps, reason } }`: `migrations.state` is `done`, `running`, `pending`, `none`, `skipped`, `needs-push` or `failed`; `pools.state` is `started`, `none`, `pending`, `skipped` or `failed`; `erasures.state` is `rescheduled`, `none`, `pending`, `skipped`, `needs-push` or `failed`, and it counts accounts, never names one; `scaffold.diffs` comes with `--dry-run` only; with `--diff`, `{ ejected: [{ target, file, from, to, changes, diff }] }`',
  exitCodes: {
    0: 'done: the scaffold repaired; the data migrated, still migrating, waiting for a push, or skipped with no dev deployment; the workpool backfill started on every pool, or none needs it; the account deletions an earlier release left without a call scheduled again',
    1: 'a data migration or a pool\'s backfill failed, an account deletion could not be scheduled again, or with `--prod`, production could not be migrated',
  },
}, {
  meta: { name: 'upgrade', description: 'Move the app to the installed version: repair the scaffold as doctor --fix does, move a 0.6 app to backend.ts (writing the new files, deleting none), rewrite api.lock.json, run the package\'s data migrations, start the workpool backfill on every pool, and schedule again the account deletions an earlier release left without a call. It rewrites none of the app\'s code, and names billing resync for an app that bills without running it' },
  args: {
    'dry-run': { type: 'boolean', description: 'Show what the scaffold repairs would change, as diffs, and where the data migrations stand; write nothing', default: false },
    // A flag and a positional, not a string flag: `--diff --json` must not read `--json` as the name.
    'diff': { type: 'boolean', description: 'Print the upstream changes to each ejected file, or to the one named after it (`--diff PricingTable`), as a unified diff; write nothing', default: false },
    'name': { type: 'positional', description: 'With --diff: the ejected file to diff', required: false },
    'prod': { type: 'boolean', description: 'Run the data migrations on the production deployment', default: false },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<UpgradeData | Pick<UpgradeData, 'ejected'>>> {
    if (args.diff) {
      // Reads only: the upstream diffs of the ejected files, nothing else runs.
      const ejected = await ejectedChanges(rootDir, { diff: true, only: args.name || undefined })
      return { dryRun: true, deployment: null, data: { ejected }, lines: ejected.length ? formatEjected(ejected) : ['No ejected file names an older version.'] }
    }
    const refused = upgradeRefusal(rootDir, args.prod)
    if (refused) throw refusal(refused)
    const report = await runUpgrade(rootDir, { dryRun, prod: args.prod, print })
    return { ...upgradeOutcome(report, args.prod), lines: formatUpgrade(report) }
  },
})
