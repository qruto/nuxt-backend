import { ConvexCliError, runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'
import { BACKEND_MODULE, keepTheStar } from '../../backend-file'
import { DEPLOY_COMMAND } from '../deploy/host'
import type { ConfirmChange } from '../provider-fix'

// What billing deliveries owed the rest of the app that ran out of tries:
// the outbox's `failed` effects, which `doctor` reports (`billing-effects`)
// and `doctor --fix` puts back to run again. Safe however often it runs: an
// effect keeps the steps it finished and keys what it sends by its id.

/** How many failed effects are counted before it says "or more". */
const FAILED_EFFECTS_READ = 1000

/** How many effects one call puts back: the component's own most. */
const RETRY_BATCH = 100

/** How long the runner's first batch may take before the command stops waiting: the deployment runs it to its end either way. */
const RUNNER_TIMEOUT_MS = 120_000

/** The failed effects, as far as they were counted; `kinds` on dev alone, each with its error code. */
export interface FailedEffects { count: number, kinds?: string }

/**
 * The outbox's failed effects, read with one query that answers no more
 * than it prints: how many, and on dev the kinds and their error codes.
 * The entity, the order and the data of an effect never leave the
 * deployment.
 */
const failedEffectsQuery = (prod: boolean) => `const rows = await ctx.db.query("billingEffects").withIndex("status_nextAttemptAt", q => q.eq("status", "failed")).take(${FAILED_EFFECTS_READ})
return ${prod ? '{ count: rows.length }' : '{ count: rows.length, rows: rows.map(row => ({ kind: row.kind, errorCode: row.errorCode })) }'}`

/** Each kind of failed effect with its error code and how many, the most common first. */
function failedKinds(rows: ReadonlyArray<{ kind: string, errorCode?: string }>): string {
  const kinds = new Map<string, number>()
  for (const { kind, errorCode = 'unexpected' } of rows) {
    const what = `${kind} (${errorCode})`
    kinds.set(what, (kinds.get(what) ?? 0) + 1)
  }
  return [...kinds].sort(([, a], [, b]) => b - a).map(([what, count]) => `${count} ${what}`).join(', ')
}

/** The deployment's failed effects, or `null` when it cannot be read: no answer, or a backend from before the outbox. */
export async function readFailedEffects(rootDir: string, prod: boolean): Promise<FailedEffects | null> {
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', '--inline-query', failedEffectsQuery(prod)])
    const read = JSON.parse(stdout) as { count?: unknown, rows?: Array<{ kind: string, errorCode?: string }> } | null
    if (typeof read?.count !== 'number') return null
    return { count: read.count, ...(read.rows?.length ? { kinds: failedKinds(read.rows) } : {}) }
  }
  catch {
    return null
  }
}

/** `3 billing effects`, with "or more" past what was counted. */
export function effectsCounted(count: number): string {
  return `${count >= FAILED_EFFECTS_READ ? '1,000 or more' : count} billing ${count === 1 ? 'effect' : 'effects'}`
}

/** What `doctor --fix`'s retry of the failed effects came to. */
export type EffectsFixOutcome = 'applied' | 'unchanged' | 'declined' | 'skipped' | 'failed'

/** How many effects were put back, and the error that stopped it short of the last one. */
async function putBack(rootDir: string, prod: boolean): Promise<{ retried: number, error?: unknown }> {
  let retried = 0
  try {
    for (let more = true; more;) {
      const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'pipeline:retryFailedEffects', JSON.stringify({ limit: RETRY_BATCH })])
      const batch = JSON.parse(stdout) as { retried: number, more: boolean }
      retried += batch.retried
      more = batch.more
    }
    return { retried }
  }
  catch (error) {
    return { retried, error }
  }
}

/** An error as a line quotes it. */
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * Wake the runner on what was put back: its first batch, after which it
 * schedules itself while effects are due. Waited for no longer than
 * {@link RUNNER_TIMEOUT_MS}: past it the deployment runs on.
 */
async function wakeRunner(rootDir: string, prod: boolean): Promise<string | null> {
  const runner = `${BACKEND_MODULE}:runBillingEffects`
  try {
    await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), runner], { timeout: RUNNER_TIMEOUT_MS })
    return null
  }
  catch (error) {
    if (error instanceof ConvexCliError && error.timedOut) return null
    const why = error instanceof ConvexCliError && error.missingFunction ? `the deployment has no ${runner}: ${keepTheStar(rootDir)}` : messageOf(error)
    return `${why}. What it has not run waits for the next billing delivery, or \`npx convex run ${[...deploymentFlags({ prod }), runner].join(' ')}\`.`
  }
}

/**
 * `doctor --fix`'s retry of the billing effects that ran out of tries,
 * confirmed like the provider settings, on dev and `--prod` alike: the
 * question counts them (on dev by kind) and says that what they owe goes
 * out now. Then they are put back a batch at a time and the runner is
 * woken. A deployment whose backend cannot put them back (from before the
 * function) is skipped and told to push; one that cannot be read is
 * skipped too.
 */
export async function retryEffectsOnFix(rootDir: string, { prod, confirm, print }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void }): Promise<EffectsFixOutcome> {
  const say = (line: string) => print(`[nuxt-backend] doctor --fix: billing effects ${line}`)
  const failed = await readFailedEffects(rootDir, prod)
  if (!failed) {
    say('skipped: the deployment\'s outbox could not be read.')
    return 'skipped'
  }
  if (failed.count === 0) return 'unchanged'
  const which = `${effectsCounted(failed.count)} that ran out of tries${failed.kinds ? ` (${failed.kinds})` : ''}`
  if (!await confirm({ description: `Run again ${which}: the emails, gifts and \`billing:event\` hooks they still owe go out now.` })) return 'declined'
  const { retried, error } = await putBack(rootDir, prod)
  if (retried === 0 && error instanceof ConvexCliError && error.missingFunction) {
    say(`skipped: the deployment runs a backend that cannot run them again. Push this version first (${prod ? DEPLOY_COMMAND : 'npx nuxt-backend dev'}), then run doctor --fix again.`)
    return 'skipped'
  }
  if (error !== undefined) say(`failed: ${retried} of them were put back, then the deployment refused: ${messageOf(error)}`)
  if (retried === 0) return error === undefined ? 'unchanged' : 'failed'
  const asleep = await wakeRunner(rootDir, prod)
  say(asleep === null ? `run again: ${retried}. One that fails again is tried five times more, and doctor lists it after that.` : `put back: ${retried}, but the runner failed: ${asleep}`)
  return error === undefined && asleep === null ? 'applied' : 'failed'
}
