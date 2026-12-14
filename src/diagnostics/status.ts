import { styleText } from 'node:util'
import { computeDeployment, readEnvFiles } from '../deployment'
import { DEPLOYMENT_KIND_LABEL } from '../devtools/rpc-types'
import { runDoctorChecks } from './engine'
import { deploymentBackendEnvironment, deploymentEnvNames, type DeploymentTarget } from '../env-push'
import { detectCapabilities, healthStatus, CAPABILITY_NAMES, capabilitySummary, type HealthStatus, type CapabilityDeployment, type CapabilityState, type CapabilityStatus, type CapabilitySwitch } from '../capabilities'
import { appMonitoringDsn, monitoringSdkInstalled } from '../monitoring'
import { readProductionPosture, type ProductionPosture } from '../cli/posture'

/** Each capability's state: what `doctor` opens with, and what the developer MCP's `status` tool answers. */
export interface StatusReport {
  /** The deployment checked: its kind, and its id when `.env.local` names it. */
  deployment: { kind: CapabilityDeployment, id?: string }
  /** `ok` while every capability is live or test, `degraded` once one is missing, `failing` once one fails. */
  status: HealthStatus
  /** Every capability, in console order. */
  capabilities: CapabilityStatus[]
  /** One line: how many capabilities are in each state. */
  summary: string
}

/** doctor's findings, and each capability's state read from them, from one run. */
export interface Diagnosis {
  findings: Awaited<ReturnType<typeof runDoctorChecks>>
  report: StatusReport
}

/**
 * Run doctor's checks on the project in `rootDir` (production's with
 * `prod`) once, against the deployment's env names, read once, then detect
 * each capability over them. No probe of its own beyond the deployment's
 * `BACKEND_ENVIRONMENT`, read off it where it sets one; under `--prod` it
 * comes from production's posture, which doctor's checks read with it (and
 * the live site with it), once. `deployedNames` are the deployment's env
 * names when the caller read them already (`doctor --fix`).
 */
export async function diagnose(rootDir: string, { prod, deployedNames: read }: { prod: boolean, deployedNames?: string[] | null }): Promise<Diagnosis> {
  const env = { ...readEnvFiles(rootDir), ...process.env } as Record<string, string | undefined>
  const deployedNames = read !== undefined ? read : await deploymentEnvNames(rootDir, { prod })
  const posture = prod && deployedNames ? readProductionPosture(rootDir, deployedNames, () => true) : null
  const [findings, switches] = await Promise.all([
    runDoctorChecks(rootDir, { prod, deployedNames, ...posture ? { posture } : {} }),
    posture ? posture.then(switchesOf) : readSwitches(rootDir, { prod }, deployedNames ?? []),
  ])
  const local = computeDeployment(rootDir, env)
  const deployment: StatusReport['deployment'] = prod ? { kind: 'production' } : { kind: local.kind, ...(local.id ? { id: local.id } : {}) }
  // The app reports errors once the SDK is wired: installed, with a DSN.
  // Under --prod the env here is not production's: the app's side is unknown.
  const app = { monitoring: !prod && Boolean(appMonitoringDsn(env)) && monitoringSdkInstalled(rootDir) }
  const capabilities = detectCapabilities({ env, deployed: deployedNames ? new Set(deployedNames) : null, switches, deployment: deployment.kind, findings, prod, app })
  const states = capabilities.map(capability => capability.state)
  return { findings, report: { deployment, status: healthStatus(states), capabilities, summary: capabilitySummary(states) } }
}

/** Every capability's state, with doctor's checks run for it: what the developer MCP's `status` tool answers. */
export async function collectStatus(rootDir: string, { prod }: { prod: boolean }): Promise<StatusReport> {
  return (await diagnose(rootDir, { prod })).report
}

/** The switch production's posture read, as detection takes it: one unset or unread is left out. */
function switchesOf(posture: ProductionPosture): Partial<Record<CapabilitySwitch, string>> {
  const { environment } = posture
  return environment === 'unset' || environment === 'unread' ? {} : { BACKEND_ENVIRONMENT: environment }
}

/**
 * The switch the deployment sets, with the value it was read as. One that
 * could not be read is left out, so detection takes its safe mode.
 */
async function readSwitches(rootDir: string, target: DeploymentTarget, names: readonly string[]): Promise<Partial<Record<CapabilitySwitch, string>>> {
  if (!names.includes('BACKEND_ENVIRONMENT')) return {}
  const environment = await deploymentBackendEnvironment(rootDir, target)
  return environment === null ? {} : { BACKEND_ENVIRONMENT: environment }
}

/** Each state's light: on, half lit, off, and the failure mark doctor prints. */
export const STATE_GLYPH: Record<CapabilityState, string> = { live: '●', test: '◐', missing: '○', failing: '✗' }

/**
 * Whether stdout shows colour: a terminal that has colours, as the terminal
 * itself reports it (which honours `NO_COLOR` and `FORCE_COLOR`). Piped or
 * redirected output stays plain.
 */
export function terminalShowsColor(stream: { isTTY?: boolean, hasColors?: () => boolean } = process.stdout): boolean {
  return stream.isTTY === true && stream.hasColors?.() === true
}

/** Each state's colour, on a terminal that shows colour: the console's three signals and grey. */
const STATE_COLOR = { live: 'green', test: 'yellow', missing: 'gray', failing: 'red' } as const satisfies Record<CapabilityState, string>

/** The name column: as wide as the longest capability name. */
const NAME_WIDTH = Math.max(...CAPABILITY_NAMES.map(name => name.length))

/**
 * The lines `doctor` opens with: the deployment it checked, then a line per
 * capability with its light, state, providers and why, and how many are in
 * each state. The findings `doctor` prints under them say what each needs.
 */
export function formatCapabilities(report: StatusReport, { color = false }: { color?: boolean } = {}): string[] {
  const light = (state: CapabilityState) => color ? styleText(STATE_COLOR[state], STATE_GLYPH[state], { validateStream: false }) : STATE_GLYPH[state]
  const { deployment } = report
  return [
    `nuxt-backend doctor · ${deployment.id ? `${deployment.id} (${DEPLOYMENT_KIND_LABEL[deployment.kind]})` : DEPLOYMENT_KIND_LABEL[deployment.kind]}`,
    '',
    ...report.capabilities.map(capability => `${light(capability.state)} ${capability.name.padEnd(NAME_WIDTH)} ${capability.state.padEnd(10)} ${capability.providers.join(', ')}: ${capability.reason}`),
    '',
    report.summary,
  ]
}
