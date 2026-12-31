/**
 * What `dev` says when Convex set up no deployment. In a cloud sandbox the
 * usual reason is a network that lets out only to an allowed list of hosts,
 * and the Convex CLI's own line ("Failed to fetch latest backend version")
 * names none of them: whoever runs it, a coding agent above all, needs the
 * whole list at once, to ask for it once.
 */
import { runProjectBin } from './project-bin'

/** The hosts a new deployment needs, the one to try first: Convex's own list (`convex/docs/auth.md`), and for a local backend where its download comes from. */
const HOSTS = {
  local: ['version.convex.dev', 'github.com', '*.githubusercontent.com'],
  cloud: ['api.convex.dev', 'auth.convex.dev', 'version.convex.dev', '*.convex.cloud', '*.convex.site'],
} as const

/** Exits 0 once the host itself answered, whatever it says; a proxy that refuses it fails the request, or answers 403 or 407. */
const PROBE = 'fetch(process.argv[1]).then(({ status }) => process.exit(status === 403 || status === 407 ? 1 : 0), () => process.exit(1))'

/**
 * Whether this machine reaches `host` over HTTPS, within ten seconds. Asked
 * from a Node process of its own, the one way to have `fetch` take the proxy
 * the environment names, as the Convex CLI does.
 */
export async function reachesHost(rootDir: string, host: string): Promise<boolean> {
  return (await runProjectBin(rootDir, '-e', [PROBE, `https://${host}`], { timeout: 10_000, env: { NODE_USE_ENV_PROXY: '1' } })).ok
}

/** Why there is no deployment to start on, and what to do about it. `local` for an account-free one on this machine. */
export async function noDeploymentMessage(local: boolean, reaches: (host: string) => Promise<boolean>): Promise<string> {
  const hosts = HOSTS[local ? 'local' : 'cloud']
  const list = hosts.join(', ')
  if (!await reaches(hosts[0])) {
    return `Convex set up no deployment, and this machine cannot reach ${hosts[0]}. In a cloud sandbox or behind a firewall, allow all of these hosts in its network settings, then run this again: ${list}.`
  }
  return `Convex set up no deployment, so there is nothing to start: its lines above say why. Then run this again${local ? '' : ', or `npx nuxt-backend dev --anonymous` to start on this machine without a Convex account'}. If they name a host this machine cannot reach, allow all of these in its network settings first: ${list}.`
}
