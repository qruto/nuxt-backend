import { ConvexCliError, runConvex } from '../convex-cli'
import { deploymentFlags } from '../env-push'
import { BACKEND_MODULE, keepTheStar } from '../backend-file'
import { ERASURE_OVERDUE_COUNTED } from '../convex/core/erasure'
import type { ConfirmChange } from './provider-fix'

// The account deletions whose call never came. Each one waits on a call
// scheduled for the end of its grace period, and Convex runs a scheduled
// action at most once: one that a failure of the platform took leaves the
// account there. `doctor` finds those (`account-deletions`) and
// `doctor --fix` starts them. Safe however often it runs: a deletion that
// was cancelled, or that finished meanwhile, has no row.

/** The app's function that erases, by its path on the deployment. */
const ERASE_ACCOUNT = `${BACKEND_MODULE}:runErasure`

/** How many scheduled deletions are more than a day past their date, their accounts still there; `null` when the deployment cannot be read. */
export async function readOverdueDeletions(rootDir: string, prod: boolean): Promise<number | null> {
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'erasures:overdueDeletions', '{}'])
    const read = JSON.parse(stdout) as unknown
    return Array.isArray(read) ? read.length : null
  }
  catch {
    return null
  }
}

/** `3 accounts`, with "or more" past what is counted. */
export function countOf(count: number, one: string): string {
  return `${count >= ERASURE_OVERDUE_COUNTED ? '1,000 or more' : count} ${count === 1 ? one : `${one}s`}`
}

/** What `doctor --fix` did about them. */
export type ErasuresFixOutcome = 'applied' | 'unchanged' | 'declined' | 'skipped' | 'failed'

/** Erase the overdue accounts, confirmed first like every change `--fix` makes, since it is for good. */
export async function eraseOverdueOnFix(rootDir: string, { prod, confirm, print }: { prod: boolean, confirm: ConfirmChange, print: (line: string) => void }): Promise<ErasuresFixOutcome> {
  const say = (line: string) => print(`[nuxt-backend] doctor --fix: account deletions ${line}`)
  const overdue = await readOverdueDeletions(rootDir, prod)
  if (overdue === null) {
    say('skipped: the deployment could not be read.')
    return 'skipped'
  }
  if (overdue === 0) return 'unchanged'
  if (!await confirm({ description: `Erase ${countOf(overdue, 'account')} whose deletion date has passed, for good, as ${overdue === 1 ? 'its owner' : 'their owners'} asked.` })) return 'declined'
  try {
    await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), ERASE_ACCOUNT, JSON.stringify({ overdue: true })])
  }
  catch (error) {
    const missing = error instanceof ConvexCliError && error.missingFunction
    say(`failed: ${missing ? `the deployment has no ${ERASE_ACCOUNT}: ${keepTheStar(rootDir)}` : error instanceof Error ? error.message : String(error)}.`)
    return 'failed'
  }
  say('started.')
  return 'applied'
}
