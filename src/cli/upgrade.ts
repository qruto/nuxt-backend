import { agentsMdVersion } from '../agents'
import { type LockDifference, packagedFunctions } from '../api-lock'
import { packageVersion } from '../dirs'
import { deploymentOf, envelope, type Envelope, type Outcome, withContract } from './contract'
import { DEPLOY_COMMAND } from './deploy/host'
import { type Failure, refusal } from './failure'
import { type ProjectRepairs, repairProjectFiles } from './repair'
import { type DataReport, migrateDeployment } from './upgrade/data'
import { unifiedDiff } from './upgrade/diff'
import { ejectedChanges, type EjectedChange, formatEjected } from './upgrade/ejected'
import { formatUpgrade } from './upgrade/format'
import type { ErasuresReport } from './erasures'
import { nextCommands } from './upgrade/next'
import { planRepairs } from './upgrade/scaffold'

/** What `upgrade` did, or under `--dry-run` would do: the `data` of its envelope. */
export interface UpgradeData {
  /** The version the app was set up with, as its AGENTS.md section names it; `null` when it names none. */
  from: string | null
  /** This command's own version, which the app upgrades to: a preview runs before it is installed. */
  to: string
  /** The repairs `doctor --fix` makes: the files written, a line per change, and with `--dry-run` the diffs. */
  scaffold: { written: string[], changes: string[], diffs?: string[] }
  /** How `api.lock.json` changed: each public function this version adds (with its kind and domain), removes or changes. */
  api: { added: Array<{ name: string, kind: string, domain: string }>, removed: string[], changed: string[] }
  /** The ejected files whose stamp names an older version, with the count of upstream changes since. */
  ejected: EjectedChange[]
  /** The package's data migrations on the deployment. */
  migrations: DataReport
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

/** The lock's change as the report carries it: each added function with its kind and domain. */
function lockReport(difference: LockDifference | undefined): UpgradeData['api'] {
  const byName = new Map(packagedFunctions().map(fn => [fn.name, fn]))
  return {
    added: (difference?.added ?? []).map(name => ({ name, kind: byName.get(name)?.kind ?? 'function', domain: byName.get(name)?.domain ?? '' })),
    removed: difference?.removed ?? [],
    changed: difference?.changed ?? [],
  }
}

/**
 * The last release that moves an app from before 0.7: its files, its stored
 * data and its billing. Its migrations clear the fields this version's schema
 * dropped (Convex refuses a push while a row holds one), and its `billing
 * resync` carries over the credits and passes this version would not find.
 */
const LAST_BEFORE = 'nuxt-backend@0.7.2'

/** Refuse an app set up with a release before 0.7, which this version has no move for. */
function refuseOlderApp(from: string | undefined): void {
  if (!from || !/^0\.[0-6](?:\.|$)/.test(from)) return
  throw refusal(`AGENTS.md says the app was set up with nuxt-backend ${from}, and this version upgrades an app from 0.7 on: ${LAST_BEFORE} is the last one that moves an older app's files, data and billing. Run \`npx ${LAST_BEFORE} upgrade\` first and take every step it names, in production too: \`billing sync\` and \`billing resync\` if the app bills. Convex refuses to deploy this version over data that was not migrated, and credits that were not carried over are lost. \`init --agents\` then puts the new version in AGENTS.md.`, { code: 'version-too-old', fix: `npx ${LAST_BEFORE} upgrade` })
}

/**
 * Upgrade the app in `rootDir` to this version: `doctor --fix`'s repairs
 * of the scaffold, then the package's data migrations on the deployment. It
 * rewrites none of the app's code. A dry run plans the repairs on a scratch
 * copy, writes nothing, and reads where the migrations stand. An app from
 * before 0.7 is refused before anything is read or written.
 */
export async function runUpgrade(rootDir: string, options: UpgradeOptions): Promise<UpgradeReport> {
  const from = agentsMdVersion(rootDir)
  refuseOlderApp(from)
  const to = packageVersion()
  let scaffold: UpgradeReport['scaffold']
  let lock: ProjectRepairs['lock']
  if (options.dryRun) {
    const planned = await planRepairs(rootDir)
    // A new file's diff would be the whole template: it is listed by name.
    scaffold = { written: planned.written, changes: planned.changes, diffs: planned.files.filter(file => !planned.written.includes(file.path)).map(file => unifiedDiff(file.path, file.before, file.after)) }
    lock = planned.lock
  }
  else {
    options.print('[nuxt-backend] upgrade: the repairs doctor --fix makes, and the lock…')
    const repairs = await repairProjectFiles(rootDir, undefined, { lock: true })
    scaffold = { written: repairs.written, changes: repairs.changes }
    lock = repairs.lock
  }
  const api = lockReport(lock)

  const ejected = await ejectedChanges(rootDir)
  options.print(`[nuxt-backend] upgrade: the package's data migrations, ${options.prod ? 'production' : 'dev'} deployment…`)
  const { data: migrations, erasures } = await migrateDeployment(rootDir, { prod: options.prod, dryRun: options.dryRun, print: options.print })
  const report = { from: from ?? null, to, dryRun: options.dryRun, scaffold, api, ejected, migrations, erasures }
  return { ...report, next: nextCommands(rootDir, report, options.prod) }
}

/** Why account deletions are still without a call: refused, or production runs the older backend and the migrations did not say so already. */
function erasureErrors({ erasures }: UpgradeReport, prod: boolean, unmigrated: boolean): Failure[] {
  if (erasures.state === 'failed') return [{ code: 'erasures-failed', message: erasures.reason ?? 'the account deletions were not scheduled again', fix: `npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}` }]
  if (prod && erasures.state === 'needs-push' && !unmigrated) return [{ code: 'production-unmigrated', message: erasures.reason ?? 'production runs an older backend', fix: DEPLOY_COMMAND }]
  return []
}

/** What failed: a migration, an account deletion left unscheduled, or production left unmigrated. None when the run did what it could. */
function upgradeErrors(report: UpgradeReport, prod: boolean): Failure[] {
  const { migrations } = report
  const errors: Failure[] = []
  if (migrations.state === 'failed') errors.push({ code: 'migrations-failed', message: migrations.reason ?? migrations.migrations.filter(migration => migration.state === 'failed').map(migration => `${migration.name}: ${migration.error ?? 'failed'}`).join('; '), fix: `npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}` })
  else if (prod && !['done', 'none', 'running', 'pending'].includes(migrations.state)) errors.push({ code: 'production-unmigrated', message: migrations.reason ?? `production's data is ${migrations.state}`, fix: migrations.state === 'needs-push' ? DEPLOY_COMMAND : null })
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
  data: '`{ from, to, scaffold: { written, changes, diffs }, api: { added: [{ name, kind, domain }], removed, changed }, ejected: [{ target, file, from, to, changes }], migrations: { deployment, state, reason, migrations }, erasures: { state, deletions, due, retries, sweeps, reason } }`.\n\n`migrations.state` is `done`, `running`, `pending`, `none`, `skipped`, `needs-push` or `failed`. `erasures.state` is `rescheduled`, `none`, `pending`, `skipped`, `needs-push` or `failed`. `erasures` counts accounts and never names one, and its counts are 0 until the deployment is read. `scaffold.diffs` is there with `--dry-run` only.\n\nWith `--diff`, `data` is `{ ejected: [{ target, file, from, to, changes, diff }] }`',
  exitCodes: {
    0: 'the scaffold is repaired, and account deletions an earlier release left without a call are scheduled again. The data is migrated, still migrating, waiting for a push, or skipped because there is no dev deployment',
    1: 'a data migration failed, an account deletion could not be scheduled again, or production could not be migrated (`--prod`)',
    2: 'the app was set up before 0.7 (`version-too-old`): upgrade it to 0.7.2 first',
  },
}, {
  meta: { name: 'upgrade', description: 'Move the app to the installed version: repair the scaffold as doctor --fix does, rewrite api.lock.json, run the package\'s data migrations, and schedule again the account deletions an earlier release left without a call. It rewrites none of the app\'s code, and names the steps left in order, billing resync among them, without running them' },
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
    // Without --diff the name would be dropped, and the whole upgrade run.
    if (args.name) throw refusal('it takes a name with --diff alone: the ejected file to diff.', { code: 'usage' })
    const report = await runUpgrade(rootDir, { dryRun, prod: args.prod, print })
    return { ...upgradeOutcome(report, args.prod), lines: formatUpgrade(report) }
  },
})
