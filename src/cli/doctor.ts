import { CAPABILITY_NAMES, type CapabilityName } from '../convex/core/capabilities'
import { diagnose, doctorOutcome, type DoctorData, repair, repairsFor, type Diagnosis, type RepairReport } from '../diagnostics/engine'
import { formatPreflightSummary } from '../diagnostics/preflight'
import { formatCapabilities, terminalShowsColor } from '../diagnostics/status'
import { devPushRefusal } from '../env-push'
import { canPrompt, type Outcome, withContract } from './contract'
import { refusal } from './failure'
import { targetKeyRefusal } from './target'

/**
 * Why the run may not read or repair the deployment the flags name, or
 * undefined: a deploy key the Convex CLI would follow to another one. A run
 * on dev that only reads takes any key.
 */
function keyRefusal(rootDir: string, { prod, repairs }: { prod: boolean, repairs: boolean }): string | undefined {
  if (prod) return targetKeyRefusal(rootDir, true)
  return repairs ? devPushRefusal(rootDir) ?? undefined : undefined
}

/** `--only billing,email`: the capabilities to check, or `undefined` for all. A name that is none is refused. */
function parseOnly(raw: string | undefined): CapabilityName[] | undefined {
  if (!raw?.trim()) return undefined
  const names = raw.split(',').map(name => name.trim().toLowerCase()).filter(Boolean)
  const unknown = names.filter(name => !(CAPABILITY_NAMES as string[]).includes(name))
  if (unknown.length > 0) throw refusal(`--only: ${unknown.join(', ')} is not a capability. Capabilities: ${CAPABILITY_NAMES.join(', ')}.`)
  return names as CapabilityName[]
}

/**
 * The lines `doctor` prints at a terminal: a run of every check opens with
 * the deployment, the versions and each capability's state; then every
 * finding and the summary. Under `--fix --dry-run`, the repairs it would
 * make come first.
 */
function formatDoctor({ findings, report, project }: Diagnosis, { only, planned }: { only: readonly string[] | undefined, planned: readonly string[] | undefined }): string[] {
  const icon = { pass: '✓', warn: '⚠', fail: '✗' } as const
  const [heading, ...states] = formatCapabilities(report, { color: terminalShowsColor() })
  const opening = only ? [] : [heading!, `nuxt-backend ${project.installed} installed${project.package ? `, ${project.package} in package.json` : ''}`, ...states, '']
  return [
    ...planned ? [`doctor --fix --dry-run would run: ${planned.join(', ') || 'no repair'}`, ''] : [],
    ...opening,
    ...findings.map(finding => `${icon[finding.status]} ${finding.title}: ${finding.message}${finding.fixHint ? `\n    ↳ ${finding.fixHint}` : ''}`),
    '',
    formatPreflightSummary(findings),
  ]
}

/**
 * `--fix` without `--dry-run`: the repairs, asking at a terminal, and with
 * `--yes` implied where nobody can answer, except on production. `--json`
 * asks nothing and implies nothing, so without `--yes` its changes are
 * listed and left.
 */
function runRepairs(rootDir: string, scope: { prod: boolean, only?: CapabilityName[] }, { json, yes, print }: { json: boolean, yes: boolean, print: (line: string) => void }): Promise<RepairReport> {
  const person = canPrompt()
  return repair(rootDir, { ...scope, print, interactive: person && !json, yes: yes || (!person && !scope.prod) })
}

export const doctor = withContract('doctor', {
  sideEffects: ['reads only'],
  byFlag: {
    '--fix': ['writes project files', 'writes the dev deployment', 'writes provider accounts'],
    '--fix --prod --yes': ['writes project files', 'writes production', 'writes provider accounts'],
  },
  data: '`{ project, status, capabilities, findings, summary, repairs? }`: each finding is `{ id, capability, title, status, message, fix, docs, fixable }`; with `--fix`, `repairs` names the repairs made',
  exitCodes: {
    0: 'no capability fails: missing and test are allowed',
    1: 'one fails, since one of its findings does, or a repair `--fix` made failed',
  },
}, {
  meta: { name: 'doctor', description: 'Show each capability\'s state — live, test, missing or failing — and the versions, then check the project, the deployment and the providers' },
  args: {
    'fix': { type: 'boolean', description: 'Repair what the checks can: the scaffold files, mounts and routes, the env (`env push`), at a terminal the first administrator, then `email sync`, the provider settings the billing findings recommend and a webhook endpoint turned back on, each confirmed at a terminal', default: false },
    'yes': { type: 'boolean', description: 'With --fix: make the changes without asking; implied without a terminal, in CI and under a coding agent, except on production, where it is spelled out. --json does not imply it: at a terminal, doctor --fix --json lists the changes and makes none', default: false },
    'dry-run': { type: 'boolean', description: 'With --fix: name the repairs it would make, and make none', default: false },
    'prod': { type: 'boolean', description: 'Check the production deployment: missing email/billing config becomes a failure, its switches and email are read, and its live site is probed', default: false },
    'only': { type: 'string', description: `Check only these capabilities, comma-separated: ${CAPABILITY_NAMES.join(', ')}` },
  },
  async run({ args, rootDir, json, dryRun, print }): Promise<Outcome<DoctorData>> {
    const only = parseOnly(args.only)
    const refused = keyRefusal(rootDir, { prod: args.prod, repairs: args.fix && !dryRun })
    if (refused) throw refusal(refused)
    const scope = { prod: args.prod, ...(only ? { only } : {}) }
    const repaired = args.fix && !dryRun ? await runRepairs(rootDir, scope, { json, yes: args.yes, print }) : undefined
    const repairs = args.fix ? repaired?.repairs ?? repairsFor(only).map(planned => planned.name) : undefined
    const diagnosis = await diagnose(rootDir, repaired?.deployedNames === undefined ? scope : { ...scope, deployedNames: repaired.deployedNames })
    return {
      ...doctorOutcome(diagnosis, { prod: args.prod, repairs, failedRepairs: repaired?.failed }),
      lines: formatDoctor(diagnosis, { only, planned: repaired ? undefined : repairs }),
    }
  },
})
