import { defineCommand } from 'citty'
import { CAPABILITY_NAMES, type CapabilityName } from '../convex/core/capabilities'
import { diagnose, doctorEnvelope, repair, repairsFor, type Diagnosis, type RepairReport } from '../diagnostics/engine'
import { formatPreflightSummary } from '../diagnostics/preflight'
import { formatCapabilities, terminalShowsColor } from '../diagnostics/status'
import { devPushRefusal } from '../env-push'
import { canPrompt, cwdArg, progress, projectRoot, withContract } from './contract'
import { refuseNonProductionKey } from './target'

/**
 * Refuse `doctor --fix` without `--prod`, a push to the dev deployment,
 * when the deploy key the Convex CLI will use selects another deployment
 * (see `devPushRefusal`; `env push` asks it through `deployKeyRefusal`).
 * True when refused.
 */
function refuseDevFixKey(rootDir: string): boolean {
  const refusal = devPushRefusal(rootDir)
  if (!refusal) return false
  console.error(`[nuxt-backend] doctor --fix refused: ${refusal}`)
  process.exitCode = 1
  return true
}

/**
 * Whether the run is refused before it reads anything: `--prod` with a
 * deploy key for another deployment, or a repair of the dev deployment with
 * a key for another one. The refusal is printed.
 */
function refused(rootDir: string, args: { 'prod': boolean, 'fix': boolean, 'dry-run': boolean }): boolean {
  if (refuseNonProductionKey(args.prod, rootDir)) return true
  return args.fix && !args['dry-run'] && !args.prod && refuseDevFixKey(rootDir)
}

/**
 * `--only billing,email`: the capabilities to check, or `undefined` for all.
 * Null (with the error printed) when a name isn't a capability.
 */
function parseOnly(raw: unknown): CapabilityName[] | undefined | null {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  const names = raw.split(',').map(name => name.trim().toLowerCase()).filter(Boolean)
  const unknown = names.filter(name => !(CAPABILITY_NAMES as string[]).includes(name))
  if (unknown.length > 0) {
    console.error(`[nuxt-backend] doctor --only: ${unknown.join(', ')} is not a capability. Capabilities: ${CAPABILITY_NAMES.join(', ')}.`)
    process.exitCode = 1
    return null
  }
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
function runRepairs(rootDir: string, scope: { prod: boolean, only?: CapabilityName[] }, args: { json: boolean, yes: boolean }): Promise<RepairReport> {
  const person = canPrompt()
  return repair(rootDir, { ...scope, print: progress(args.json), interactive: person && !args.json, yes: args.yes || (!person && !scope.prod) })
}

export const doctor = withContract('doctor', {
  sideEffects: ['reads only'],
  byFlag: {
    '--fix': ['writes project files', 'writes the dev deployment', 'writes provider accounts'],
    '--fix --prod': ['writes project files', 'writes production', 'writes provider accounts'],
  },
  json: '`{ schema, ok, command, version, dryRun, deployment, data: { project, status, capabilities, findings, summary, repairs? }, errors: [{ code, message, fix, docs }], next }`, described by https://nuxt-backend.dev/schemas/doctor.json; each finding is `{ id, capability, title, status, message, fix, docs, fixable }`; with `--fix`, `data.repairs` names the repairs made, and their progress goes to stderr',
  exitCodes: {
    0: 'no finding failed (warnings allowed)',
    1: 'a finding failed, a repair `--fix` made failed, or refused: an unknown capability in `--only`, or a deploy key for another deployment',
  },
}, defineCommand({
  meta: { name: 'doctor', description: 'Show each capability\'s state — live, test, missing or failing — and the versions, then check the project, the deployment and the providers' },
  args: {
    ...cwdArg,
    'json': { type: 'boolean', description: 'Print one JSON document: the envelope, with the run as `data`', default: false },
    'fix': { type: 'boolean', description: 'Repair what the checks can: the scaffold files, mounts and routes, the env (`env push`), at a terminal the first administrator, then `email sync`, the provider settings the billing findings recommend and a webhook endpoint turned back on, each confirmed at a terminal', default: false },
    'yes': { type: 'boolean', description: 'With --fix: make the changes without asking; implied without a terminal, in CI and under a coding agent, except on production, where it is spelled out. --json does not imply it: at a terminal, doctor --fix --json lists the changes and makes none', default: false },
    'dry-run': { type: 'boolean', description: 'With --fix: name the repairs it would make, and make none', default: false },
    'prod': { type: 'boolean', description: 'Check the production deployment: missing email/billing config becomes a failure, its switches and email are read, and its live site is probed', default: false },
    'only': { type: 'string', description: `Check only these capabilities, comma-separated: ${CAPABILITY_NAMES.join(', ')}` },
  },
  async run({ args }) {
    const rootDir = projectRoot(args)
    const only = parseOnly(args.only)
    if (only === null || refused(rootDir, args)) return
    const scope = { prod: args.prod, ...(only ? { only } : {}) }
    const repaired = args.fix && !args['dry-run'] ? await runRepairs(rootDir, scope, args) : undefined
    const repairs = args.fix ? repaired?.repairs ?? repairsFor(only).map(planned => planned.name) : undefined
    const diagnosis = await diagnose(rootDir, repaired?.deployedNames === undefined ? scope : { ...scope, deployedNames: repaired.deployedNames })
    if (args.json) console.log(JSON.stringify(doctorEnvelope(diagnosis, { prod: args.prod, dryRun: args['dry-run'], repairs, failedRepairs: repaired?.failed }), null, 2))
    else console.log(formatDoctor(diagnosis, { only, planned: repaired ? undefined : repairs }).join('\n'))
    if (repaired?.failed.length || diagnosis.findings.some(finding => finding.status === 'fail')) process.exitCode = 1
  },
}))
