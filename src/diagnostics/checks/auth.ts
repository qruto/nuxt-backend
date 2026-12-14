import type { AppConfig, DeployedAuthConfig } from '../context'
import { loadedBackendOptions } from '../context'
import { finding, type PreflightFinding } from '../findings'
import { BACKEND_PATH_KEYS, type BackendPaths } from '../../convex/core/paths'
import { backendPathsOf, pathOption } from '../../paths-file'

/** What a path the deployment holds apart from nuxt.config breaks. */
const BROKEN_BY: Readonly<Record<keyof BackendPaths, string>> = {
  auth: 'the auth proxy forwards to routes the deployment does not serve, so nobody signs in',
  acceptInvitation: 'invitees land on a 404',
  keepAccount: 'the "keep my account" link of a scheduled deletion lands on a 404',
  security: 'a recovered passkey-only account\'s notice links to a 404',
  waitlist: 'a waitlist confirmation\'s status link lands on a 404',
  login: 'an admitted person\'s "You\'re in" email links to a 404',
  unsubscribe: 'a topic email\'s unsubscribe and confirmation links land on a 404',
  report: 'a statement of reasons\' appeal link lands on a 404',
  settings: 'the billing emails\' manage links land on a 404',
  privacy: 'an access invitation email\'s privacy link lands on a 404',
}

/**
 * Cross-check each path the deployment links to or serves on against what
 * nuxt.config declares: they differ when the deployed code does not carry
 * the generated paths file (an old push, or an auth.ts or account.ts that
 * does not pass `paths` on). A path the deployment does not report is not
 * checked; nothing when nuxt.config does not load.
 */
export async function pagePathFindings(appConfig: () => Promise<AppConfig | null>, deployed: DeployedAuthConfig): Promise<PreflightFinding[]> {
  const source = await loadedBackendOptions(appConfig)
  if (!source) return []
  const wanted = backendPathsOf(source)
  const keys = BACKEND_PATH_KEYS.filter(key => deployed[key] !== undefined)
  if (keys.length === 0) return []
  const apart = keys.filter(key => deployed[key] !== wanted[key])
  if (apart.length === 0) return [finding('page-paths', 'pass', 'The deployment serves on and links to the paths nuxt.config declares.')]
  return [finding(
    'page-paths',
    'fail',
    `The deployment's paths differ from nuxt.config's: ${apart.map(key => `${key} is ${deployed[key]} there and ${wanted[key]} in ${pathOption(key)}, so ${BROKEN_BY[key]}`).join('; ')}.`,
    'Pass the `paths` of paths.generated.ts to defineBackendAuthConfig (auth.config.ts), setupAuth (auth.ts) and setupAccount (account.ts), then let `npx convex dev` push or deploy.',
  )]
}
