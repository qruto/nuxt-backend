/**
 * The diagnostics engine: every check `doctor` runs, registered by
 * capability (src/diagnostics/checks/), run against one context that reads
 * each thing once, and the repairs `doctor --fix` makes for them. `doctor`,
 * `deploy`, the DevTools tab and the MCP server render what it returns, and
 * the dev preflight runs its env checks, so none of them disagree. Local
 * files and env, then what the Convex CLI can read from the deployment (env
 * names only, the function spec, the auth config), the webhook route probes
 * and the billing catalog's cross-checks; under `--prod`, production's
 * posture (the values its env names alone cannot say) and live probes of its
 * site. Each degrades to no finding when what it needs is unreachable.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { installedVersion } from '../agents'
import { BACKEND_MODULE } from '../backend-file'
import { CAPABILITY_NAMES, capabilitySummary, detectCapabilities, healthStatus, type CapabilityName, type CapabilityStatus, type CapabilitySwitch, type HealthStatus } from '../convex/core/capabilities'
import { askOnTerminal } from '../cli/ask'
import { envelope, type Envelope } from '../cli/contract'
import type { Failure } from '../cli/failure'
import { DEPLOY_COMMAND } from '../cli/deploy/host'
import { withBillingLaunch } from '../cli/billing/launch'
import type { ProductionPosture } from '../cli/posture'
import { changeConfirmation } from '../cli/provider-fix'
import type { BillingLaunch } from '../convex/billing/launch'
import { computeDeployment } from '../deployment'
import { deploymentBackendEnvironment, type DeploymentTarget } from '../env-push'
import { appMonitoringDsn, monitoringSdkInstalled } from '../monitoring'
import { CHECKS, type DoctorCheck } from './checks'
import { readBillingLaunch } from './checks/billing'
import { createDoctorContext, wantsCapability, type DoctorContext, type DoctorScope } from './context'
import { applyProductionPosture, FINDINGS, type FindingId, type PreflightFinding } from './findings'
import { formatPreflightSummary } from './preflight'
import { REPAIRS } from './repairs'
import type { StatusReport } from './status'
import type { Repair } from './types'

export type { DoctorScope } from './context'

/** The checks a run covers: every capability's, or those `only` names, in report order. */
export function checksFor(only?: readonly CapabilityName[]): DoctorCheck[] {
  return CAPABILITY_NAMES.filter(capability => wantsCapability(only, capability)).flatMap(capability => CHECKS[capability])
}

/** Every check's findings, in report order. */
async function runAll(checks: readonly DoctorCheck[], context: DoctorContext): Promise<PreflightFinding[]> {
  return (await Promise.all(checks.map(async check => check.run(context)))).flat()
}

/**
 * Production posture over the findings: with production's own value read,
 * `BACKEND_ENVIRONMENT` has settled its status (a `sandbox` warns on
 * purpose), and so has billing's launch state: before billing launches, the
 * findings that only say so warn rather than fail (`billing-launch`). The
 * backend's URL in this shell is not production's: once the live site's
 * sign-in proxy reached the deployment, its warning would contradict that.
 */
function productionFindings(findings: PreflightFinding[], { posture, launch }: { posture: ProductionPosture | null, launch: BillingLaunch | null }): PreflightFinding[] {
  const launched = launch ? withBillingLaunch(findings, launch, `${BACKEND_MODULE}:startFreePlan`) : { findings, settled: [] }
  const proxied = findings.some(({ id, status }) => id === 'site-auth-proxy' && status === 'pass')
  const current = proxied ? launched.findings.filter(({ id, status }) => id !== 'backend-site-url' || status === 'pass') : launched.findings
  return applyProductionPosture(current, new Set([...posture ? ['deployment-backend-environment'] : [], ...launched.settled]))
}

/** The findings of one run, with production posture applied under `--prod`. */
async function findingsOf(context: DoctorContext, only: readonly CapabilityName[] | undefined): Promise<PreflightFinding[]> {
  const findings = (await runAll(checksFor(only), context)).filter(reported => wantsCapability(only, reported.capability))
  if (!context.prod) return findings
  return productionFindings(findings, { posture: await context.posture(), launch: await readBillingLaunch(context) })
}

/**
 * Run the checks against the project in `rootDir` and its deployment
 * (production with `prod`), and return their findings. `only` limits the
 * run to those capabilities; `deployedNames` and `posture` are what the
 * caller read already, so they are not read twice.
 */
export async function runDoctorChecks(rootDir: string, scope: DoctorScope): Promise<PreflightFinding[]> {
  return findingsOf(createDoctorContext(rootDir, scope), scope.only)
}

/** The versions a run reports: the range `package.json` asks for, the one installed, and the one the deployment's backend runs, `null` where unknown. */
export interface ProjectVersions {
  /** The range package.json asks for. */
  package: string | null
  /** The version installed. */
  installed: string
  /** The version the deployment's backend runs. */
  backend: string | null
}

/** One run of the engine: the findings, and each capability's state read from them. */
export interface Diagnosis {
  findings: PreflightFinding[]
  report: StatusReport
  project: ProjectVersions
  /** What the run would have read from the deployment and could not: with none configured, or one that did not answer. */
  unread: ReadonlyArray<'variables' | 'functions'>
  /** The capabilities the run was limited to: a repair it suggests is limited to them too. */
  only?: readonly CapabilityName[]
}

/** The range of nuxt-backend the app's package.json asks for. */
function requestedRange(rootDir: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>, devDependencies?: Record<string, string> }
    return manifest.dependencies?.['nuxt-backend'] ?? manifest.devDependencies?.['nuxt-backend'] ?? null
  }
  catch {
    return null
  }
}

/** The switch production's posture read, as detection takes it: one unset or unread is left out. */
function switchesOf(posture: ProductionPosture | null): Partial<Record<CapabilitySwitch, string>> {
  const environment = posture?.environment
  return !environment || environment === 'unset' || environment === 'unread' ? {} : { BACKEND_ENVIRONMENT: environment }
}

/** The switch the deployment sets, read off it: one that could not be read is left out, so detection takes its safe mode. */
async function readSwitches(rootDir: string, target: DeploymentTarget, names: readonly string[]): Promise<Partial<Record<CapabilitySwitch, string>>> {
  if (!names.includes('BACKEND_ENVIRONMENT')) return {}
  const environment = await deploymentBackendEnvironment(rootDir, target)
  return environment === null ? {} : { BACKEND_ENVIRONMENT: environment }
}

/**
 * Run the checks once and detect each capability over their findings: what
 * `doctor` prints, and the MCP server's tools answer. Under `--prod` the
 * switch comes from production's posture, which the checks read too, once;
 * elsewhere it is read off the deployment where it sets one. With `only`,
 * the capabilities are the ones it names.
 */
export async function diagnose(rootDir: string, scope: DoctorScope): Promise<Diagnosis> {
  const context = createDoctorContext(rootDir, scope)
  const names = await context.deployed()
  const [findings, switches] = await Promise.all([
    findingsOf(context, scope.only),
    scope.prod ? context.posture().then(switchesOf) : readSwitches(rootDir, { prod: false }, names ?? []),
  ])
  // The function contract's own read, which the context keeps: no second one.
  const functions = wantsCapability(scope.only, 'data') ? await context.identifiers() : undefined
  const local = computeDeployment(rootDir, context.env)
  const deployment: StatusReport['deployment'] = scope.prod ? { kind: 'production' } : { kind: local.kind, ...(local.id ? { id: local.id } : {}) }
  // The app reports errors once the SDK is wired: installed, with a DSN. Under --prod the env here is not production's: the app's side is unknown.
  const app = { monitoring: !scope.prod && Boolean(appMonitoringDsn(context.env)) && monitoringSdkInstalled(rootDir) }
  const capabilities = detectCapabilities({ env: context.env, deployed: names ? new Set(names) : null, switches, deployment: deployment.kind, findings, prod: scope.prod, app })
    .filter(capability => wantsCapability(scope.only, capability.name))
  const states = capabilities.map(capability => capability.state)
  return {
    findings,
    report: { deployment, status: healthStatus(states), capabilities, summary: capabilitySummary(states) },
    project: { package: requestedRange(rootDir), installed: installedVersion(rootDir), backend: null },
    unread: [...names === null ? ['variables' as const] : [], ...functions === null ? ['functions' as const] : []],
    ...(scope.only?.length ? { only: scope.only } : {}),
  }
}

/** How `doctor --fix` runs: where it prints, whether a person answers, and whether its changes are made without asking (`--yes`, given or implied). */
export interface RepairOptions extends Pick<DoctorScope, 'prod' | 'only'> {
  print: (line: string) => void
  interactive: boolean
  yes: boolean
}

/** What `doctor --fix` did: the repairs it made, the env names it left on the deployment, and the repairs that failed. */
export interface RepairReport {
  repairs: string[]
  /** The deployment's env names after the env push; `null` when no deployment was reached, left out when no push ran. */
  deployedNames?: string[] | null
  failed: string[]
}

/** The repairs the checks of a run name, each once, in the order they run. */
export function repairsFor(only?: readonly CapabilityName[]): Repair[] {
  const named = new Set(checksFor(only).flatMap(check => check.fix === undefined ? [] : [check.fix].flat()))
  return REPAIRS.filter(repair => named.has(repair))
}

/**
 * `doctor --fix`: each repair the run's checks name, once, in order. One
 * that reached no deployment ends the run, since every repair after it
 * needs one. A change nobody spelled out is made with `yes`, confirmed
 * when `interactive`, and otherwise listed and left.
 */
export async function repair(rootDir: string, { prod, only, print, interactive, yes }: RepairOptions): Promise<RepairReport> {
  const report: RepairReport = { repairs: [], failed: [] }
  const confirm = changeConfirmation({ yes, interactive, ask: askOnTerminal, print })
  const context = { rootDir, prod, print, interactive, confirm, wants: (capability: CapabilityName) => wantsCapability(only, capability) }
  for (const next of repairsFor(only)) {
    const outcome = await next.run(context) ?? {}
    report.repairs.push(next.name)
    if (outcome.failed) report.failed.push(next.name)
    if (outcome.deployedNames !== undefined) report.deployedNames = outcome.deployedNames
    if (outcome.deployedNames === null) break
  }
  return report
}

/** A finding as `doctor --json`, the MCP server and the DevTools tab report it. */
export interface Finding {
  /** Stable across releases: a removal or rename follows the deprecation cycle in STABILITY.md. */
  id: string
  /** The capability the finding is about, and the name `--only` selects it by. A finding never moves between capabilities in a minor release. */
  capability: CapabilityName
  /** A short label. Its wording may change in any release. */
  title: string
  /** `fail` breaks the app or a deploy; `warn` is a designed degradation or an unreachable check; `pass` is healthy. */
  status: PreflightFinding['status']
  /** What the check found. Its wording may change in any release. */
  message: string
  /** One command or step that fixes it; `null` when there is none. */
  fix: string | null
  /** The page that explains it. */
  docs: string
  /** Whether `doctor --fix` repairs it. */
  fixable: boolean
}

/** A finding as it is reported. */
export function reportedFinding(finding: PreflightFinding): Finding {
  return {
    id: finding.id,
    capability: finding.capability,
    title: finding.title,
    status: finding.status,
    message: finding.message,
    fix: finding.fixHint || null,
    docs: finding.docsUrl,
    fixable: FINDINGS[finding.id as FindingId]?.fixable === true,
  }
}

/** A capability as it is reported: its docs and its top finding named the way a finding's are. */
export type ReportedCapability = Omit<CapabilityStatus, 'docsUrl' | 'top'> & {
  /** Where its docs start. */
  docs: string
  /** Its first failing finding, else its first warning; `null` when every check passes. */
  top: { id: string, status: PreflightFinding['status'], title: string, message: string, fix: string | null, docs: string } | null
}

/** What `doctor --json` puts in its envelope's `data`. */
export interface DoctorData {
  /** The versions: the range package.json asks for, the one installed, and the one the deployment's backend runs (`null` where unknown). */
  project: ProjectVersions
  /** `ok` while every capability is live or test, `degraded` once one is missing, `failing` once one fails. */
  status: HealthStatus
  /** Each capability the run covers, in console order. */
  capabilities: ReportedCapability[]
  /** Every check that ran, in report order. `--only` limits them to some capabilities. */
  findings: Finding[]
  /** One line: `<n> checks ✓` (`1 check ✓` for one) when every check passes, the count and the ids of the findings that warn or fail when some do (`2 findings: auth-secret, site-url`), and `no checks ran` when none did. */
  summary: string
  /** With `--fix`, the repairs it made, or would make under `--dry-run`. */
  repairs?: string[]
}

/** Each capability as it is reported, by `doctor --json` and the MCP server's `doctor` and `capabilities` tools alike. */
export function reportedCapabilities(capabilities: readonly CapabilityStatus[]): ReportedCapability[] {
  return capabilities.map(({ docsUrl, top, ...capability }) => ({
    ...capability,
    docs: docsUrl,
    top: top ? { id: top.id, status: top.status, title: top.title, message: top.message, fix: top.fixHint || null, docs: top.docsUrl } : null,
  }))
}

/** A run of the engine as `doctor --json` reports it. */
function doctorData({ findings, report, project }: Diagnosis): DoctorData {
  return {
    project,
    status: report.status,
    capabilities: reportedCapabilities(report.capabilities),
    findings: findings.map(reportedFinding),
    summary: formatPreflightSummary(findings),
  }
}

/** What `doctor --json` prints: the envelope, with the run as `data`. */
export type DoctorEnvelope = Envelope<DoctorData>

/**
 * The commands that fix a run's failing findings: `doctor --fix` when it
 * repairs one of them, limited to the capabilities the run covered, and
 * the push the function contract waits for. Without a deployment, the one
 * that sets it up comes first: most checks had nothing to read.
 */
function nextCommands(failing: readonly Finding[], { prod, only, deployment }: { prod: boolean, only: Diagnosis['only'], deployment: StatusReport['deployment'] }): string[] {
  return [
    ...deployment.kind === 'none' ? ['npx nuxt-backend dev'] : [],
    ...failing.some(finding => finding.fixable) ? [`npx nuxt-backend doctor --fix${only ? ` --only ${only.join(',')}` : ''}${prod ? ' --prod --yes' : ''}`] : [],
    ...failing.some(finding => finding.id === 'function-contract') ? [prod ? DEPLOY_COMMAND : 'npx nuxt-backend dev'] : [],
  ]
}

/**
 * A run as `doctor` ends with it: each failing finding is an error, and so
 * is each repair `--fix` made that failed.
 */
export function doctorOutcome(diagnosis: Diagnosis, { prod, repairs, failedRepairs = [] }: { prod: boolean, repairs?: string[] | undefined, failedRepairs?: readonly string[] | undefined }) {
  const data = doctorData(diagnosis)
  const failing = data.findings.filter(finding => finding.status === 'fail')
  return {
    deployment: diagnosis.report.deployment,
    data: { ...data, ...(repairs ? { repairs } : {}) },
    errors: [
      ...failing.map(({ id, message, fix, docs }): Failure => ({ code: id, message, fix, docs })),
      ...failedRepairs.map((name): Failure => ({ code: 'repair-failed', message: `doctor --fix: the ${name} repair failed; its progress lines say why` })),
    ],
    next: nextCommands(failing, { prod, only: diagnosis.only, deployment: diagnosis.report.deployment }),
  }
}

/** {@link doctorOutcome} as the envelope `doctor --json` prints, for the MCP server and the DevTools tab. */
export function doctorEnvelope(diagnosis: Diagnosis, { dryRun, ...options }: { dryRun: boolean } & Parameters<typeof doctorOutcome>[1]): DoctorEnvelope {
  return envelope('doctor', { dryRun, ...doctorOutcome(diagnosis, options) })
}
