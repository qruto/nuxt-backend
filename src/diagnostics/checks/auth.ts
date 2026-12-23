import type { AppConfig, DeployedAuthConfig } from '../context'
import { loadedBackendOptions } from '../context'
import { finding, type PreflightFinding } from '../findings'
import { countOf, readOverdueDeletions } from '../../cli/erasures'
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
 * the generated paths (an old push, or a `defineBackend` or `defineAuthConfig` call without `config`). A path the deployment does not report is not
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
    'Keep `config` of config.generated.ts in the defineBackend call (backend.ts) and in defineAuthConfig (auth.config.ts), then push the backend: `npx nuxt-backend dev`, or deploy.',
  )]
}

/**
 * `account-deletions`: the accounts people asked to delete that are still
 * there a day past their date. The call that erases one runs at its date,
 * so it was lost: 0.7 moved every function, and one scheduled under its
 * 0.6 name never runs. The count only, never whose they are. Nothing when
 * the deployment cannot be read.
 */
export async function overdueDeletionFindings(rootDir: string, { prod }: { prod: boolean }): Promise<PreflightFinding[]> {
  const overdue = await readOverdueDeletions(rootDir, prod)
  if (overdue === null) return []
  if (overdue === 0) return [finding('account-deletions', 'pass', 'Every account deletion whose date passed was carried out.')]
  const flag = prod ? ' --prod' : ''
  return [finding(
    'account-deletions',
    'warn',
    `${countOf(overdue, 'account')} ${overdue === 1 ? 'was' : 'were'} to be erased more than a day ago, and ${overdue === 1 ? 'is' : 'are'} still there with ${overdue === 1 ? 'its' : 'their'} data. Nothing on the deployment will erase ${overdue === 1 ? 'it' : 'them'}: an earlier release scheduled the call under a function name this version no longer deploys, or the call failed.`,
    `Run npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''} once the backend is pushed, or npx nuxt-backend doctor --fix${flag}: both schedule them again, and an account past its date is erased at once, for good. If it comes back, look for \`account.\` lines in the deployment's logs (npx convex logs${flag}).`,
  )]
}
