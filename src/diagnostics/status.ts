import { styleText } from 'node:util'
import { DEPLOYMENT_KIND_LABEL } from '../convex/core/capabilities/types'
import { CAPABILITY_NAMES, type CapabilityDeployment, type CapabilityState, type CapabilityStatus, type HealthStatus } from '../convex/core/capabilities'

/** Each capability's state: what `doctor` opens with. */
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
