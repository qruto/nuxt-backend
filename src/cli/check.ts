import { CHECK_STEPS, type CheckStepName, type StepResult } from '../check/steps'
import { runCheck, type CheckData } from '../check/run'
import { type Outcome, withContract } from './contract'
import { refusal } from './failure'

/** `--only types,tests`: the steps to run, or `undefined` for all. */
function parseOnly(raw: string | undefined): CheckStepName[] | undefined {
  if (raw === undefined) return undefined
  const names = raw.split(',').map(name => name.trim().toLowerCase()).filter(Boolean)
  if (names.length === 0 || names.some(name => !(CHECK_STEPS as readonly string[]).includes(name))) throw refusal(`--only takes ${CHECK_STEPS.join(', ')}, not "${raw}".`)
  return names as CheckStepName[]
}

const ICON = { pass: '✓', fail: '✗', skipped: '–' } as const

/** The lines `check` prints at a terminal: each step with its failures, then what went unchecked, then the verdict. */
function formatCheck(results: readonly StepResult[], unchecked: readonly string[]): string[] {
  const failed = results.filter(result => result.status === 'fail').map(result => result.name)
  return [
    ...results.flatMap(({ name, status, summary, errors }) => [
      `${ICON[status]} ${name}: ${summary}`,
      ...errors.flatMap(({ message, fix }) => [`    ${message}`, ...fix ? [`      ↳ ${fix}`] : []]),
    ]),
    '',
    ...unchecked.length > 0 ? ['Not checked:', ...unchecked.map(line => `  ${line}`), ''] : [],
    `[nuxt-backend] ${failed.length > 0 ? `check failed: ${failed.join(', ')}` : unchecked.length > 0 ? 'nothing failed, and the list above was not checked' : 'check passed'}`,
  ]
}

export const check = withContract('check', {
  sideEffects: ['reads only'],
  data: '`{ steps: [{ name, status, summary }], unchecked }`: `name` is `types`, `tests` or `setup`, `status` is `pass`, `fail` or `skipped`, and `unchecked` says what the run left out without failing for it. Backend types it could not check are in `errors`, as `backend-types-missing` or `backend-types-stale`',
  exitCodes: {
    0: 'nothing failed; `unchecked` says what the run left out',
    1: 'a type error, a failed test or a failing finding, or `backend/_generated/` is missing or behind, so the backend\'s types were not checked',
  },
}, {
  meta: { name: 'check', description: 'Check that a change is done: `nuxt typecheck` over the app and the backend, the Vitest tests, and what `doctor` fails for. It names what it could not check, and passes only when nothing failed. It changes nothing itself; Nuxt writes its build directory, and your tests do what they do' },
  args: {
    only: { type: 'string', description: `Run only these steps, comma-separated: ${CHECK_STEPS.join(', ')}` },
  },
  async run({ args, rootDir, print }): Promise<Outcome<CheckData>> {
    const only = parseOnly(args.only)
    const { results, ...outcome } = await runCheck(rootDir, { ...only ? { only } : {} }, print)
    return { ...outcome, lines: formatCheck(results, outcome.data.unchecked) }
  },
})
