import { finding, type FindingGroup, type PreflightFinding } from '../findings'
import { billingWebhookSecretHint } from '../preflight'
import { type BackendFile, setsOption } from '../../backend-file'

/**
 * What a webhook route answers an unsigned, empty POST: `mounted` (a 4xx
 * that is no 404 or 503: the signature check refused the probe, as it
 * should), `missing` (404), `fail-closed` (503: no secret), `unexpected`,
 * or `unreachable`. No secret is involved.
 *
 * @internal
 */
export async function probeWebhookRoute(url: string): Promise<{ state: 'mounted' | 'missing' | 'fail-closed' | 'unexpected' | 'unreachable', status?: number }> {
  try {
    // The destination is the deployment's HTTP-actions origin, read from the
    // project's own env files (from the CLI's output under --prod), and the
    // probe sends an empty body: the one thing from a file in the request
    // is that origin, which is where the probe has to go. A local or
    // self-hosted deployment's site port is known from nowhere else.
    // fallow-ignore-next-line security-sink -- the doctor probes the project's own SITE_URL (its env file), from the developer's machine; verified 2026-09-17
    const response = await fetch(
      // codeql[js/file-access-to-http] The URL is the project's own deployment origin from its env file; the body is empty. Reviewed 2026-10-18.
      url,
      { method: 'POST', body: '', signal: AbortSignal.timeout(5000) },
    )
    const status = response.status
    if (status === 404) return { state: 'missing', status }
    if (status === 503) return { state: 'fail-closed', status }
    if (status >= 400 && status < 500) return { state: 'mounted', status }
    return { state: 'unexpected', status }
  }
  catch {
    return { state: 'unreachable' }
  }
}

/**
 * Probe the deployment's webhook routes with an empty-body POST (no secrets
 * involved): 404 means the route isn't mounted in `http.ts`; any other 4xx
 * means it is (signature verification correctly rejected the empty probe).
 */
export async function webhookRouteFindings(siteUrl: string, { ai, wants, prod }: { ai: boolean, wants: (group: FindingGroup) => boolean, prod: boolean }): Promise<PreflightFinding[]> {
  // `group` is also the key of `defineBackend` that turns the route on.
  const routes: Array<{ id: 'billing-webhook-route' | 'email-webhook-route' | 'ai-stream-route', path: string, group: FindingGroup, secret: string | null }> = [
    { id: 'billing-webhook-route', path: '/billing/events', group: 'billing', secret: 'BILLING_WEBHOOK_SECRET' },
    { id: 'email-webhook-route', path: '/email/events', group: 'email', secret: 'EMAIL_WEBHOOK_SECRET' },
    // The stream route only matters once the AI domain is deployed; a project
    // without an `ai` module has nothing to mount. It has no secret.
    ...(ai ? [{ id: 'ai-stream-route', path: '/ai/stream', group: 'ai', secret: null } as const] : []),
  ]
  return Promise.all(routes.filter(route => wants(route.group)).map(async (route): Promise<PreflightFinding> => {
    const url = `${siteUrl.replace(/\/+$/, '')}${route.path}`
    const { state, status } = await probeWebhookRoute(url)
    if (state === 'missing') {
      return finding(route.id, 'fail', `${route.path} is not mounted on the deployment.`, `Keep the managed backend/http.ts, which mounts it once backend.ts sets \`${route.group}\`, and deploy.`)
    }
    if (state === 'fail-closed' && route.secret) {
      // The same designed degradation the *_WEBHOOK_SECRET findings report:
      // fine on a dev deployment that has no provider webhooks yet, a
      // failure under production posture (escalated with the rest).
      return finding(
        route.id,
        'warn',
        `${route.path} is mounted but fail-closed — its webhook secret is not set, so every delivery is rejected (503).`,
        route.secret === 'BILLING_WEBHOOK_SECRET'
          ? billingWebhookSecretHint(prod)
          : `Add ${route.secret} to .env.local and run \`npx nuxt-backend env push${prod ? ' --prod --yes' : ''}\`.`,
      )
    }
    if (state === 'mounted') {
      return finding(route.id, 'pass', `${route.path} is mounted (the unsigned probe was rejected, as expected).`)
    }
    if (state === 'unreachable') {
      return finding(route.id, 'warn', `${url} is unreachable (offline, or the deployment is not running).`, 'Run `npx convex dev` (or deploy), then re-run doctor.')
    }
    return finding(route.id, 'warn', `${route.path} answered with unexpected status ${status}.`, 'Check the deployment logs.')
  }))
}

/** Whether the deployment serves the metered AI stream, so its route is probed: `backend.ts` sets its `ai` key, or cannot be read. */
export function servesAiStream(file: BackendFile | null): boolean {
  return setsOption(file, 'ai') !== false
}
