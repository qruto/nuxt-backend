import type { CapabilityName } from '../../convex/core/capabilities'
import type { DoctorContext } from '../context'
import type { PreflightFinding } from '../findings'
import { PREFLIGHT_CHECKS, type PreflightInput } from '../preflight'
import type { Check, Repair } from '../types'
import { deploymentEnvFindings } from './data'
import { liveSiteFindings } from './hosting'
import { servesAiStream, webhookRouteFindings } from './webhooks'

/** A check of the run's context. */
export type DoctorCheck = Check<DoctorContext>

/**
 * A computation whose findings span capabilities, made once per run: each
 * capability registers its own check over it, which keeps the findings
 * about that capability.
 */
function shared(name: string, compute: (context: DoctorContext) => Promise<readonly PreflightFinding[]>) {
  return (capability: CapabilityName, fix?: Repair): DoctorCheck => ({
    id: `${capability}.${name}`,
    capability,
    run: async context => (await context.once(name, () => compute(context))).filter(reported => reported.capability === capability),
    ...(fix ? { fix } : {}),
  })
}

/** What the env checks read in a `doctor` run: the env here, and the deployment's names. */
async function preflightInput(context: DoctorContext): Promise<PreflightInput> {
  const names = await context.deployed()
  return { env: context.env, siteUrlConfigured: Boolean(context.siteUrl), ...(names ? { deployedNames: new Set(names) } : {}) }
}

/**
 * A capability's env check, the one the dev server runs, over the run's
 * context. Under `--prod`, with production's names read, its
 * `deployment-*` findings say what production lacks and how to set it
 * there, so a name this shell lacks is not reported a second time.
 */
export function envCheck(capability: CapabilityName, fix?: Repair): DoctorCheck {
  const check = PREFLIGHT_CHECKS.find(candidate => candidate.capability === capability)
  if (!check) throw new Error(`${capability} has no env check`)
  return {
    id: check.id,
    capability,
    run: async (context) => {
      const input = await preflightInput(context)
      const found = check.run(input)
      return context.prod && input.deployedNames ? found.filter(({ id, status }) => status !== 'warn' || id === 'backend-site-url') : found
    },
    ...(fix ? { fix } : {}),
  }
}

/** The deployment's env names, each reported by the capability it belongs to. */
export const deploymentEnvCheck = shared('deployment-env', async context => deploymentEnvFindings(context.rootDir, await context.deployed(), { prod: context.prod, ...context.route, posture: await context.posture() }))

/**
 * The webhook and stream routes, probed with an unsigned empty POST: a
 * missing route silently drops billing and email events. The site URL
 * derives from the deployment, so the probe usually needs no configuration.
 */
export const webhookRouteCheck = shared('routes', async (context) => {
  const siteUrl = await context.probeSiteUrl()
  return siteUrl ? webhookRouteFindings(siteUrl, { ai: servesAiStream(await context.backendFile()), wants: context.wants, prod: context.prod }) : []
})

/** Under `--prod`, the live site, probed the way a visitor, an agent or an uptime check reaches it. */
export const liveSiteCheck = shared('live-site', async context => context.prod
  ? liveSiteFindings(context.posture(), { appConfig: context.appConfig, deploymentUrl: await context.deploymentUrl(), wants: context.wants })
  : [])
