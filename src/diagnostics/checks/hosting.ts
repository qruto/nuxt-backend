import type { AppConfig } from '../context'
import { servesAgentDocs } from '../context'
import type { FindingGroup, PreflightFinding } from '../findings'
import { backendPathsOf, pathsSourceOf } from '../../paths-file'
import { probedOrigin, unprobedReason, type ProductionPosture } from '../../cli/posture'
import { siteProbeFindings, unprobedSiteFindings } from '../../cli/probes'

/**
 * Under --prod, the live site at production's SITE_URL, probed the way a
 * visitor, an agent or an uptime check reaches it (src/cli/probes.ts),
 * once production's posture says where it is. Without an https site to
 * probe, nothing is asked, and a run whose own findings do not say why
 * (`doctor --only auth`, say) gets one warning on its first probe, so a
 * scoped run never looks clean.
 */
export async function liveSiteFindings(posture: Promise<ProductionPosture | null>, { appConfig, deploymentUrl, wants }: { appConfig: () => Promise<AppConfig | null>, deploymentUrl: string | null, wants: (group: FindingGroup) => boolean }): Promise<PreflightFinding[]> {
  const read = await posture
  const origin = read ? probedOrigin(read) : null
  if (!origin) {
    // What says why otherwise: auth's site-url-origin or deployment-site-url,
    // or deployment-env when production's names could not be read.
    const explained = read ? wants('auth') : wants('deployment')
    const reason = explained ? null : unprobedReason(read)
    return reason ? unprobedSiteFindings(reason.why, reason.fixHint, wants) : []
  }
  const config = await appConfig()
  const paths = backendPathsOf(config ? pathsSourceOf(config) : undefined)
  // Without nuxt.config nothing says where the app's pages are: the two probes that ask for one are left out.
  const probes = (group: FindingGroup) => wants(group) && (group !== 'auth' || config !== null)
  return siteProbeFindings({
    origin,
    backendUrl: deploymentUrl,
    gatedPath: paths.settings,
    loginPath: paths.login,
    authRoute: paths.auth,
    llms: servesAgentDocs(config),
    wants: probes,
  })
}
