import { selectedDeployment } from '../env-push'

/**
 * Why the panel does not ask the deployment a Convex CLI call would act on,
 * or null when it may: a dev one alone. A deploy key counts before
 * `CONVEX_DEPLOYMENT`, as it does for the CLI. `unconfigured` says that no
 * deployment is named at all, which the diagnostics report on their own.
 */
export async function panelRefusal(rootDir: string): Promise<{ reason: string, unconfigured: boolean } | null> {
  const { kind, why } = await selectedDeployment(rootDir)
  if (kind === 'none') return { reason: 'No deployment is configured yet (CONVEX_DEPLOYMENT).', unconfigured: true }
  return why ? { reason: `The panel asks a dev deployment only. ${why}`, unconfigured: false } : null
}
