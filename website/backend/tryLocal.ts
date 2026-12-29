/** The marker the try kit (`pnpm try`) sets on the local deployment it seeds, and on no other. */
const LOCAL_MARKER = 'TRY_KIT_LOCAL'

/**
 * Why the kit's personas (personas.ts) and prepared models (tryModels.ts)
 * refuse to run here, or `null` on a local deployment: one serving from a
 * loopback address that the kit marked local. A loopback URL alone is no
 * proof (a self-hosted backend serves from `127.0.0.1` unless its operator
 * says otherwise), so the marker must be there too.
 */
export function localDeploymentRefusal(vars: Readonly<Record<string, string | undefined>>): string | null {
  let host = ''
  try {
    host = new URL(vars.CONVEX_CLOUD_URL ?? '').hostname
  }
  catch { /* no URL: refused below */ }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return 'The try kit seeds local deployments only: this one does not serve from a loopback address.'
  if (vars[LOCAL_MARKER] !== '1') return `The try kit seeds local deployments only: this one lacks the ${LOCAL_MARKER} marker the try kit sets on its local deployment.`
  return null
}
