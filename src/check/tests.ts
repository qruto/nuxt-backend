// The tests half of `check`: one `vitest run`, read from Vitest's JSON
// report, so a failure is named by its file and test, not by a screen of output.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { Failure } from '../cli/failure'
import { outputTail, projectBin, runProjectBin } from '../project-bin'
import { failedStep, oneLine, STEP_TIMEOUT, type StepResult } from './steps'

/** The part of Vitest's JSON report this file reads. */
export interface VitestReport {
  numTotalTests: number
  numPassedTests: number
  testResults: ReadonlyArray<{
    name: string
    status: string
    /** Why the file itself failed to load. */
    message?: string
    assertionResults: ReadonlyArray<{ fullName: string, status: string, failureMessages?: readonly string[] | null }>
  }>
}

/** Each failed test, and each file that failed before its tests ran. */
export function testFailures(report: VitestReport, rootDir: string): Failure[] {
  return report.testResults.flatMap(({ name, status, message, assertionResults }) => {
    const file = relative(rootDir, name).split(sep).join('/')
    const failed = assertionResults.filter(result => result.status === 'failed')
    if (failed.length === 0 && status === 'failed') return [{ code: 'test-failed', message: oneLine(`${file}: ${firstLines(message)}`) }]
    return failed.map(({ fullName, failureMessages }) => ({ code: 'test-failed', message: oneLine(`${file} › ${fullName}: ${firstLines(failureMessages?.[0])}`) }))
  })
}

/** What an error says, without its stack. */
function firstLines(message: string | undefined): string {
  return stripVTControlCharacters(message ?? 'it failed without a message').split(/\n\s+at /)[0]!
}

function readReport(file: string): VitestReport | null {
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as VitestReport
  }
  catch {
    return null
  }
}

/** What a test project needs: Vitest, with what runs functions (the first three) and pages (the rest). */
const TEST_PACKAGES = 'vitest convex-test @edge-runtime/vm @nuxt/test-utils @vue/test-utils happy-dom'

const skipped = (reason: string): StepResult => ({ name: 'tests', status: 'skipped', summary: reason, errors: [], unchecked: [`Tests: ${reason}.`] })

/** A run without a failure. A test marked to be skipped, or still to be written, did not run: it is counted as unchecked. */
function passedStep(report: VitestReport | null): StepResult {
  if (!report?.numTotalTests) return skipped('Vitest found no test')
  const { numPassedTests: passed, numTotalTests: total } = report
  if (passed === 0) return skipped(`${total === 1 ? 'the one test is' : `all ${total} tests are`} marked to be skipped, so no test ran`)
  const left = total - passed
  return { name: 'tests', status: 'pass', summary: `${passed} of ${total} tests passed`, errors: [], ...left > 0 ? { unchecked: [`Tests: ${left} of ${total} ${left === 1 ? 'is' : 'are'} marked to be skipped and did not run.`] } : {} }
}

/** Run the app's Vitest tests once. Skipped in an app without Vitest, and in one where no test ran. */
export async function checkTests(rootDir: string): Promise<StepResult> {
  const cli = projectBin(rootDir, 'vitest')
  if (!cli) return skipped(`Vitest is not installed, so no test ran (npm install -D ${TEST_PACKAGES} adds what function and page tests need)`)
  const dir = mkdtempSync(join(tmpdir(), 'nuxt-backend-check-'))
  try {
    const file = join(dir, 'vitest.json')
    const { ok, timedOut, output } = await runProjectBin(rootDir, cli, ['run', '--passWithNoTests', '--reporter=default', '--reporter=json', `--outputFile.json=${file}`], { timeout: STEP_TIMEOUT })
    const report = readReport(file)
    if (ok) return passedStep(report)
    const failures = report && !timedOut ? testFailures(report, rootDir) : []
    if (failures.length > 0) return failedStep('tests', count => `${count} failed`, failures)
    // Vitest fails a run for an error outside its tests too, which its report leaves out.
    return failedStep('tests', () => 'Vitest failed', [{ code: 'test-run-failed', message: timedOut ? `Vitest did not end within ${STEP_TIMEOUT / 60_000} minutes.` : `Vitest failed: ${outputTail(output)}` }])
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
