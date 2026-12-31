import type { EnvelopeDeployment } from '../cli/contract'
import type { Failure } from '../cli/failure'

/** What `check` checks, in the order it does. */
export const CHECK_STEPS = ['types', 'tests', 'setup'] as const

export type CheckStepName = (typeof CHECK_STEPS)[number]

/** How one step of a check ended. */
export interface CheckStep {
  /** `types`, `tests` or `setup`. */
  name: CheckStepName
  /** `skipped` when there was nothing to run, which `summary` explains. */
  status: 'pass' | 'fail' | 'skipped'
  /** What it checked, or what is wrong, in one line. */
  summary: string
}

/** A step with what it leaves for the run: its failures, what it could not look at, and the commands that come next. */
export interface StepResult extends CheckStep {
  errors: Failure[]
  /** What the step could not check, without failing for it: one sentence each. */
  unchecked?: string[]
  next?: readonly string[]
  /** The deployment the step read. */
  deployment?: EnvelopeDeployment
}

/** How many failures of one step are listed: a wrong type in one place can break a hundred others. */
const LISTED = 20

/** How long one failure's message may be. */
const MESSAGE_CHARS = 400

/** How long the type check or the tests may take. */
export const STEP_TIMEOUT = 900_000

/** A message on one line, cut where it runs long. */
export function oneLine(message: string): string {
  const line = message.replace(/\s+/g, ' ').trim()
  return line.length > MESSAGE_CHARS ? `${line.slice(0, MESSAGE_CHARS)}…` : line
}

/** A step that fails with `failures`: the first {@link LISTED} are listed, and the summary counts them all. */
export function failedStep(name: CheckStepName, what: (count: number) => string, failures: readonly Failure[]): StepResult {
  const left = failures.length - LISTED
  return { name, status: 'fail', summary: `${what(failures.length)}${left > 0 ? `, the first ${LISTED} of them listed` : ''}`, errors: failures.slice(0, LISTED) }
}
