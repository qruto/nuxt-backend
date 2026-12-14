import { emailSyncFindings, runEmailSync } from '../../cli/email'
import type { PreflightFinding } from '../findings'
import { BACKEND_MODULE } from '../../backend-file'

/** The email setup as the deployment's own email sync reads it, as a dry run; nothing when it cannot run, or the deployment has no `backend:syncEmail`. */
export async function emailSetupFindings(rootDir: string, { prod, reachable, identifiers }: { prod: boolean, reachable: boolean, identifiers: ReadonlySet<string> | null | undefined }): Promise<PreflightFinding[]> {
  if (!reachable || !identifiers?.has(`${BACKEND_MODULE}:syncEmail`)) return []
  try {
    const report = await runEmailSync(rootDir, { prod, dryRun: true })
    return report ? emailSyncFindings(report, { prod }) : []
  }
  catch {
    return []
  }
}
