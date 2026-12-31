import { runConvex } from '../../convex-cli'
import { type DeploymentUsageLimit, readUsageLimits, type UsageWarning, usageWarningArgs, usageWarnings } from '../../monitoring'
import type { DeployStep } from './run'

// The step of `nuxt-backend deploy` that keeps a runaway bill from being a
// surprise: warnings on production's usage, by email to the Convex team. A
// limit that stops the deployment is never set here: it takes the app down,
// so it is the developer's own choice.

/** Production's usage limits, through the Convex CLI. */
export interface UsageLimitsClient {
  /** The limits set on production; null when they cannot be read. */
  list: () => Promise<DeploymentUsageLimit[] | null>
  /** Create one warning. */
  warn: (warning: UsageWarning) => Promise<void>
}

/** Production's usage limits through the project's Convex CLI. */
export function convexUsageLimits(rootDir: string): UsageLimitsClient {
  return {
    list: () => readUsageLimits(rootDir),
    warn: async (warning) => {
      await runConvex(rootDir, usageWarningArgs(warning))
    },
  }
}

/** Why a deploy goes on without the warnings, and how to set them. */
const unset = (reason: string): Pick<DeployStep, 'outcome' | 'detail'> => ({
  outcome: 'skipped',
  detail: `${reason}: set them in the Convex dashboard, under the deployment's Usage Limits (/docs/operate/monitoring#convex-usage)`,
})

/**
 * Give production each usage warning it has none of. A metric with a warning
 * keeps it, whatever its number, its window, or whether it is switched off.
 * Production is up without them, so a limit that cannot be read or set
 * skips the step and fails nothing.
 */
export async function ensureUsageWarnings(client: UsageLimitsClient, { dryRun, convexGateway }: { dryRun: boolean, convexGateway: boolean }): Promise<Pick<DeployStep, 'outcome' | 'detail'>> {
  const limits = await client.list()
  if (!limits) return unset('production\'s usage limits could not be read')
  const set = new Set(limits.filter(limit => limit.limitType === 'warning').map(limit => limit.metric))
  const missing = usageWarnings({ convexGateway }).filter(warning => !set.has(warning.metric))
  if (missing.length === 0) return { outcome: 'unchanged', detail: 'production warns your Convex team by email before its usage runs away' }
  const said = missing.map(warning => warning.says).join(', ')
  if (dryRun) return { outcome: 'planned', detail: `would have Convex email your team on a day with more than ${said}` }
  try {
    for (const warning of missing) await client.warn(warning)
  }
  catch (error) {
    return unset(`the usage warnings could not be set (${error instanceof Error ? error.message : String(error)})`)
  }
  return { outcome: 'done', detail: `Convex emails your team on a day with more than ${said}. Nothing stops: a limit that does is yours to set (/docs/operate/monitoring#convex-usage)` }
}
