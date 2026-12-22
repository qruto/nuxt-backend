import { ConvexCliError, runConvex } from '../convex-cli'
import { deploymentFlags } from '../env-push'
import { liveSweeps, type SweepName } from '../api-doctor'
import { BACKEND_MODULE, keepTheStar } from '../backend-file'
import { ERASURE_LOST_COUNTED, ERASURE_OVERDUE_MS } from '../convex/core/erasure'
import { DEPLOY_COMMAND } from './deploy/host'
import type { ConfirmChange } from './provider-fix'

// The calls Convex scheduled under a function name the app no longer
// deploys. It keeps the name a call was scheduled with, so the one that
// erases an account at the end of its grace period, up to 30 days ahead by
// default, never runs once a release moves the function: 0.7 moved every
// one. `upgrade` schedules them again after each push, and hands the
// component the handles its sweeps wake the app by; `doctor` finds the
// deletions nobody scheduled again (`account-deletions`), and
// `doctor --fix` schedules them. Safe however often it runs: the component
// notes each call, and a deletion cancelled meanwhile has no row.

/** The app's function the erasures wait on, by its path on the deployment. */
const ERASE_ACCOUNT = `${BACKEND_MODULE}:runErasure`

/** How long scheduling them may take: as long as a Convex action runs. */
const RESCHEDULE_TIMEOUT_MS = 10 * 60_000

/** The erasures whose call is lost, counted: never whose they are. */
export interface LostErasures {
  /** Scheduled deletions nothing will run. */
  deletions: number
  /** Those of them whose date has passed: their accounts are erased as soon as they are scheduled again. */
  due: number
  /** Erasures the billing or email provider refused, whose next try nothing will run. */
  retries: number
}

/**
 * The deployment's erasures whose call is lost, as its own component counts
 * them; `needs-push` when it runs a backend from before that, whose calls
 * still run; `null` when it cannot be read.
 */
async function readLostErasures(rootDir: string, prod: boolean): Promise<LostErasures | 'needs-push' | null> {
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'erasures:lost', JSON.stringify({ timer: ERASE_ACCOUNT })])
    const read = JSON.parse(stdout) as Partial<LostErasures> | null
    return typeof read?.deletions === 'number' && typeof read.due === 'number' && typeof read.retries === 'number' ? { deletions: read.deletions, due: read.due, retries: read.retries } : null
  }
  catch (error) {
    return error instanceof ConvexCliError && error.missingFunction ? 'needs-push' : null
  }
}

/** How many scheduled deletions are more than a day past their date, their accounts still there; `null` when the deployment cannot be read. */
export async function readOverdueDeletions(rootDir: string, prod: boolean): Promise<number | null> {
  const query = `const rows = await ctx.db.query("accountDeletions").filter(q => q.lt(q.field("deletesAt"), Date.now() - ${ERASURE_OVERDUE_MS})).take(${ERASURE_LOST_COUNTED})
return { overdue: rows.length }`
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', '--inline-query', query])
    const read = JSON.parse(stdout) as { overdue?: unknown } | null
    return typeof read?.overdue === 'number' ? read.overdue : null
  }
  catch {
    return null
  }
}

/** `3 account deletions`, with "or more" past what was counted. */
export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${count >= ERASURE_LOST_COUNTED ? '1,000 or more' : count} ${count === 1 ? one : many}`
}

/** Whether any erasure lost its call. */
const anyLost = ({ deletions, retries }: LostErasures): boolean => deletions + retries > 0

/** What scheduling them again does, for the line or the question that comes before it. */
export function describeLost({ deletions, due, retries }: LostErasures): string {
  const later = deletions - due
  const what = [
    ...due > 0 ? [`${countOf(due, 'account')} whose deletion date has passed ${due === 1 ? 'is' : 'are'} erased for good now`] : [],
    ...later > 0 ? [`${countOf(later, 'account')} ${later === 1 ? 'is' : 'are'} erased on ${later === 1 ? 'its' : 'their'} deletion ${later === 1 ? 'date' : 'dates'}`] : [],
    ...retries > 0 ? [`${countOf(retries, 'erasure')} a provider refused ${retries === 1 ? 'is' : 'are'} tried again`] : [],
  ]
  return `schedule again the account deletions people asked for: ${what.join('; ')}. A deletion that was cancelled stays cancelled`
}

/** An error as a line quotes it: a function the deployment lacks, by how the app exports it. */
function messageOf(rootDir: string, fn: string, error: unknown): string {
  if (error instanceof ConvexCliError && error.missingFunction) return `the deployment has no ${fn}: ${keepTheStar(rootDir)}`
  return error instanceof Error ? error.message : String(error)
}

/** Run one of the app's functions on the deployment; why it did not, or undefined. */
async function runOnDeployment(rootDir: string, prod: boolean, fn: string, args: Record<string, unknown>, timeout?: number): Promise<string | undefined> {
  try {
    await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), fn, JSON.stringify(args)], timeout ? { timeout } : {})
    return undefined
  }
  catch (error) {
    return messageOf(rootDir, fn, error)
  }
}

/** Schedule them again, and read that none is left without its call; why it did not, or undefined. */
async function scheduleAgain(rootDir: string, prod: boolean): Promise<string | undefined> {
  const refused = await runOnDeployment(rootDir, prod, ERASE_ACCOUNT, { reschedule: true }, RESCHEDULE_TIMEOUT_MS)
  if (refused !== undefined) return refused
  const left = await readLostErasures(rootDir, prod)
  if (!left || left === 'needs-push' || !anyLost(left)) return undefined
  return `the deployment still counts ${countOf(left.deletions + left.retries, 'erasure')} that nothing will run`
}

/** What `upgrade` did about the calls scheduled under an earlier release's names. */
export interface ErasuresReport extends LostErasures {
  /**
   * `rescheduled`: every erasure that lost its call has one again; `none`:
   * none had lost it; `pending`: a dry run, with the counts; `skipped`: the
   * deployment was not reached; `needs-push`: it runs an older backend,
   * whose calls still run; `failed`: production could not be read, or the
   * deployment refused.
   */
  state: 'rescheduled' | 'none' | 'pending' | 'skipped' | 'needs-push' | 'failed'
  /** The component's sweeps (`gift`, `referral`) that wake this version's functions again. */
  sweeps: SweepName[]
  /** Why it was skipped, or what failed. */
  reason?: string
}

const NOTHING: LostErasures = { deletions: 0, due: 0, retries: 0 }

/** The report of a deployment that answered nothing. */
export function erasuresUnread(state: 'skipped' | 'needs-push' | 'failed', reason: string): ErasuresReport {
  return { state, ...NOTHING, sweeps: [], reason }
}

/** Hand the component the handle of each sweep it wakes the app by, again: the ones that took, and why another did not. */
async function registerSweeps(rootDir: string, prod: boolean): Promise<{ sweeps: SweepName[], failed: string[] }> {
  const sweeps: SweepName[] = []
  const failed: string[] = []
  for (const { name, fn } of await liveSweeps(rootDir, prod)) {
    const refused = await runOnDeployment(rootDir, prod, fn, { op: 'register' })
    if (refused === undefined) sweeps.push(name)
    else failed.push(`the ${name} sweep was not registered: ${refused}`)
  }
  return { sweeps, failed }
}

/**
 * Schedule again every erasure whose call an earlier release's function
 * name took with it, and register the component's sweeps under this
 * version's: what `upgrade` and `deploy` run once the new backend is up.
 * It says what it will erase before it does. A dry run counts them.
 */
export async function rescheduleErasures(rootDir: string, { prod, dryRun, command = 'upgrade', print }: { prod: boolean, dryRun: boolean, command?: string | undefined, print?: ((line: string) => void) | undefined }): Promise<ErasuresReport> {
  const deployment = prod ? 'production' : 'dev'
  const lost = await readLostErasures(rootDir, prod)
  if (!lost) return erasuresUnread(prod ? 'failed' : 'skipped', `the ${deployment} deployment's account deletions could not be read`)
  if (lost === 'needs-push') return erasuresUnread('needs-push', `the ${deployment} deployment runs a backend older than this version, which still runs them: push it first, and they are counted then`)
  if (dryRun) return { state: anyLost(lost) ? 'pending' : 'none', ...lost, sweeps: [] }
  let refused: string | undefined
  if (anyLost(lost)) {
    print?.(`[nuxt-backend] ${command} will now ${describeLost(lost)}.`)
    refused = await scheduleAgain(rootDir, prod)
  }
  const { sweeps, failed } = await registerSweeps(rootDir, prod)
  const reasons = [...refused === undefined ? [] : [refused], ...failed]
  return { state: reasons.length > 0 ? 'failed' : anyLost(lost) ? 'rescheduled' : 'none', ...lost, sweeps, ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}) }
}

/** What `doctor --fix` did about them. */
export type ErasuresFixOutcome = 'applied' | 'unchanged' | 'declined' | 'skipped' | 'failed'

/**
 * `doctor --fix`'s half, for an app whose upgrade never ran it: the same
 * scheduling, confirmed first like every change `--fix` makes, since it
 * erases accounts for good.
 */
export async function rescheduleErasuresOnFix(rootDir: string, { prod, confirm, print }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void }): Promise<ErasuresFixOutcome> {
  const say = (line: string) => print(`[nuxt-backend] doctor --fix: account deletions ${line}`)
  const lost = await readLostErasures(rootDir, prod)
  if (!lost) {
    say('skipped: the deployment could not be read.')
    return 'skipped'
  }
  if (lost === 'needs-push') {
    say(`skipped: the deployment runs a backend that cannot schedule them again. Push this version first (${prod ? DEPLOY_COMMAND : 'npx nuxt-backend dev'}), then run doctor --fix again.`)
    return 'skipped'
  }
  if (!anyLost(lost)) return 'unchanged'
  const what = describeLost(lost)
  if (!await confirm({ description: `${what[0]!.toUpperCase()}${what.slice(1)}.` })) return 'declined'
  const refused = await scheduleAgain(rootDir, prod)
  say(refused === undefined ? 'scheduled again.' : `failed: ${refused}.`)
  return refused === undefined ? 'applied' : 'failed'
}
