/**
 * `nuxt-backend check`: the types, the tests and the setup in one run, for
 * whoever has to know that a change is done, a coding agent above all. It
 * passes only when nothing failed, and names what it could not check, so a
 * pass is never read off a check that did not run. The MCP server's `check`
 * tool answers with the same run.
 */
import type { Outcome } from '../cli/contract'
import { diagnose, doctorOutcome } from '../diagnostics/engine'
import { CHECK_STEPS, failedStep, type CheckStep, type CheckStepName, type StepResult } from './steps'
import { checkTests } from './tests'
import { checkTypes } from './types'

/** What `check --json` puts in its envelope's `data`. */
export interface CheckData {
  /** Each step that ran, in order. */
  steps: CheckStep[]
  /** What the run could not check, without failing for it, one sentence each: no test in the project, no deployment to read. Empty when it checked everything. */
  unchecked: string[]
}

export interface CheckScope {
  /** Read production in the setup step, as `doctor --prod` does. */
  prod?: boolean
  /** The steps to run: all when left out. */
  only?: readonly CheckStepName[]
}

/** What `doctor` fails for, and whether it could read a deployment. */
async function checkSetup(rootDir: string, prod: boolean): Promise<StepResult> {
  const diagnosis = await diagnose(rootDir, { prod })
  const { errors, next, deployment } = doctorOutcome(diagnosis, { prod })
  const warnings = diagnosis.findings.filter(finding => finding.status === 'warn').length
  const doctor = warnings > 0 ? `; ${warnings} ${warnings === 1 ? 'warning' : 'warnings'} in \`npx nuxt-backend doctor\`` : ''
  // The one finding every run without the deployment's names has.
  const unread = diagnosis.findings.some(finding => finding.id === 'deployment-env' && finding.status === 'warn')
  const unchecked = unread ? [deployment.kind === 'none' ? 'The deployment: none is configured, so its variables and functions were not read. `npx nuxt-backend dev` sets one up.' : 'The deployment: it did not answer, so its variables and functions were not read.'] : []
  const step: StepResult = errors.length > 0 ? failedStep('setup', count => `${count} of doctor's checks ${count === 1 ? 'fails' : 'fail'}${doctor}`, errors) : { name: 'setup', status: 'pass', summary: `nothing in it fails${doctor}`, errors: [] }
  return { ...step, unchecked, next, deployment }
}

/** The commands the steps ask for, each once. The types step's own start of the backend stands for the one `doctor` names. */
function nextOf(results: readonly StepResult[]): string[] {
  const start = results.flatMap(result => result.errors).find(({ code }) => code.startsWith('backend-types'))?.fix
  const rest = results.flatMap(result => result.next ?? []).filter(command => !start || command !== 'npx nuxt-backend dev')
  return [...new Set([...start ? [start] : [], ...rest])]
}

/** One step after another: the type check and the tests may both write Nuxt's build directory. */
export async function runCheck(rootDir: string, { prod = false, only = CHECK_STEPS }: CheckScope, print: (line: string) => void): Promise<Outcome<CheckData> & { data: CheckData, results: StepResult[] }> {
  const run: Record<CheckStepName, () => Promise<StepResult>> = {
    types: () => checkTypes(rootDir),
    tests: () => checkTests(rootDir),
    setup: () => checkSetup(rootDir, prod),
  }
  const results: StepResult[] = []
  for (const name of CHECK_STEPS.filter(step => only.includes(step))) {
    print(`Checking the ${name}…`)
    results.push(await run[name]())
  }
  const errors = results.flatMap(result => result.errors)
  return {
    data: {
      steps: results.map(({ name, status, summary }) => ({ name, status, summary })),
      unchecked: results.flatMap(result => result.unchecked ?? []),
    },
    errors,
    next: nextOf(results),
    deployment: results.find(result => result.deployment)?.deployment ?? null,
    results,
  }
}
