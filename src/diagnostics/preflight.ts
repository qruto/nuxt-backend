/**
 * Dev-startup environment preflight — the doctor-style checks this module can
 * run from the Nuxt process. Deployment-side values (`AUTH_SECRET`, `EMAIL_*`,
 * `BILLING_*` set via `npx convex env set`) can only be *hinted at* here; the
 * CLI `doctor` command verifies them against the deployment.
 *
 * The env contract has two tiers (see `env` in `src/convex/app.ts`):
 * `AUTH_SECRET` + `SITE_URL` are required (a deploy fails without them);
 * everything else is optional and degrades in a designed way — those findings
 * describe the degradation instead of claiming a deploy will fail.
 *
 * Pure and injectable for tests. URL-shape validation of `url`/`siteUrl`
 * belongs to `nuxt-convex-module` — not duplicated here. Every id comes from
 * the findings registry (src/diagnostics/findings/), every env name from
 * src/convex/core/env-registry.ts.
 */
import { localSiteUrl } from '../deployment'
import { OPTIONAL_DEPLOYMENT_ENV } from '../convex/core/env-registry'
import { finding, type PreflightFinding } from './findings'
import type { Check } from './types'

export type { PreflightFinding } from './findings'
export { OPTIONAL_DEPLOYMENT_ENV, REQUIRED_DEPLOYMENT_ENV } from '../convex/core/env-registry'

export interface PreflightInput {
  /** Environment to inspect (inject `process.env` in real runs). */
  env: Record<string, string | undefined>
  /** Whether the backend site URL is configured (module option or env). */
  siteUrlConfigured: boolean
  /**
   * Env names known to be set on the deployment (`convex env list`, or a clean
   * `env push` run). A name set there but not visible here is not a problem:
   * the value lives where it is used.
   */
  deployedNames?: ReadonlySet<string>
}

const SECRET_PLACEHOLDERS = new Set(['secret', 'changeme', 'change-me', 'your-secret', 'placeholder', 'todo'])

/**
 * A fresh secret, piped in: `convex env set NAME` reads a value it is not
 * given from stdin, so the secret never sits in the process list.
 */
const SET_AUTH_SECRET = 'openssl rand -base64 32 | npx convex env set AUTH_SECRET'

/** Whether a name is set on the deployment but not visible to this process. */
type OnDeployment = (name: string) => boolean

/**
 * The backend site URL. 0.6's `NUXT_PUBLIC_CONVEX_SITE_URL` without the new
 * name is a warning of its own: nothing reads it any more, so the build, the
 * auth proxy and the webhooks fall back to the derived origin, and a custom
 * domain or a self-hosted backend is lost without a word.
 */
function backendSiteUrlFinding(siteUrlConfigured: boolean, env: Record<string, string | undefined>): PreflightFinding {
  const renamed = env.NUXT_PUBLIC_CONVEX_SITE_URL?.trim()
  if (renamed && !env.NUXT_PUBLIC_BACKEND_SITE_URL?.trim()) {
    return finding('backend-site-url', 'warn', `NUXT_PUBLIC_CONVEX_SITE_URL is set (${renamed}), and 0.7.0 renamed it: nothing reads it, so the site URL falls back to the one derived from NUXT_PUBLIC_BACKEND_URL.`, 'Rename NUXT_PUBLIC_CONVEX_SITE_URL to NUXT_PUBLIC_BACKEND_SITE_URL, with the same value, in .env, .env.local, the host\'s env and CI.')
  }
  return siteUrlConfigured
    ? finding('backend-site-url', 'pass', 'Backend site URL configured — the auth proxy can reach the backend HTTP routes.')
    : finding('backend-site-url', 'warn', 'No backend site URL configured; the /api/auth proxy has no target.', 'Set NUXT_PUBLIC_BACKEND_URL (the site origin derives from it); a custom domain in front of the HTTP routes goes in NUXT_PUBLIC_BACKEND_SITE_URL — normally derived for you.')
}

function authSecretFinding(secret: string | undefined, onDeployment: OnDeployment): PreflightFinding {
  if (onDeployment('AUTH_SECRET')) {
    return finding('auth-secret', 'pass', 'AUTH_SECRET is set on the deployment (its value is not visible here).')
  }
  if (secret === undefined) {
    return finding(
      'auth-secret',
      'warn',
      'AUTH_SECRET is not visible here — it is required on the Convex deployment (a deploy fails without it) and cannot be verified from Nuxt.',
      `On a dev deployment \`npx nuxt-backend env push\` generates one; otherwise: ${SET_AUTH_SECRET}`,
    )
  }
  if (secret.length < 32 || SECRET_PLACEHOLDERS.has(secret.toLowerCase())) {
    return finding('auth-secret', 'fail', 'AUTH_SECRET is too short or a placeholder — sessions signed with it are guessable.', SET_AUTH_SECRET)
  }
  return finding('auth-secret', 'pass', 'AUTH_SECRET present and strong.')
}

function siteUrlFinding(siteUrl: string | undefined, onDeployment: OnDeployment): PreflightFinding {
  if (onDeployment('SITE_URL')) {
    return finding('site-url', 'pass', 'SITE_URL is set on the deployment (its value is not visible here).')
  }
  if (siteUrl === undefined) {
    return finding(
      'site-url',
      'warn',
      'SITE_URL is not visible here — it is required on the Convex deployment (invitation and gift emails link to it).',
      'On a dev deployment `npx nuxt-backend env push` sets http://localhost:3000; in production: npx convex env set SITE_URL https://app.example.com',
    )
  }
  if (!isHttpUrl(siteUrl)) {
    // The value is not quoted: no finding repeats what an env var holds.
    return finding('site-url', 'fail', 'SITE_URL is not a valid http(s) URL — auth and invitation/gift links use it as the app origin.', 'Set SITE_URL to your app origin, e.g. https://app.example.com')
  }
  return finding('site-url', 'pass', 'SITE_URL is a valid URL.')
}

/**
 * How BILLING_WEBHOOK_SECRET gets set: `billing sync` creates the provider's
 * endpoint and stores its secret on the deployment, never printed, so it
 * never sits in `.env.local`, where `env push --prod` would carry a sandbox
 * secret to production. Under `--prod`, production's own sync; with no
 * target known, both.
 */
export function billingWebhookSecretHint(prod?: boolean): string {
  const command = prod === undefined
    ? '`npx nuxt-backend billing sync` (with `--prod` for production)'
    : `\`npx nuxt-backend billing sync${prod ? ' --prod --yes' : ''}\``
  return `Run ${command}: it creates the provider webhook for /billing/events and stores its secret on the deployment, never printed. Stripe shows the secret of an endpoint that exists already in its dashboard alone: copy it from there with \`npx convex env set${prod ? ' --prod' : ''} BILLING_WEBHOOK_SECRET\`.`
}

/**
 * The optional tier's capability gates: absence is a designed degradation,
 * not a broken deploy. One finding per gate (transport, webhooks); the
 * fallback-only vars (EMAIL_FROM, BACKEND_ENVIRONMENT) have
 * safe defaults and produce no finding on their own.
 */
const OPTIONAL_GATES = [
  {
    id: 'email-transport',
    name: 'EMAIL_API_KEY',
    on: 'transactional email is on',
    fixHint: 'Add EMAIL_API_KEY to .env.local and run `npx nuxt-backend env push` (EMAIL_FROM has a safe default).',
  },
  {
    id: 'email-webhook-secret',
    name: 'EMAIL_WEBHOOK_SECRET',
    on: 'delivery events verify',
    fixHint: 'Run `npx nuxt-backend email sync`: it creates or finds the provider\'s webhook for /email/events, and stores its signing secret on the deployment.',
  },
  {
    id: 'billing-access',
    name: 'BILLING_ACCESS_TOKEN',
    on: 'billing is on',
    fixHint: 'Add BILLING_ACCESS_TOKEN to .env.local and run `npx nuxt-backend env push` (billing runs in the provider sandbox until BACKEND_ENVIRONMENT is production).',
  },
  {
    id: 'billing-webhook-secret',
    name: 'BILLING_WEBHOOK_SECRET',
    on: 'billing events verify',
    fixHint: billingWebhookSecretHint(),
  },
] as const satisfies ReadonlyArray<{ id: 'email-transport' | 'email-webhook-secret' | 'billing-access' | 'billing-webhook-secret', name: keyof typeof OPTIONAL_DEPLOYMENT_ENV, on: string, fixHint: string }>

const OPTIONAL_GATE_IDS: ReadonlySet<string> = new Set(OPTIONAL_GATES.map(gate => gate.id))

/**
 * Whether the required tier still needs attention: the backend URL,
 * AUTH_SECRET or SITE_URL, which `init` and `dev` take care of. An unset
 * optional service does not count; the app runs without it by design.
 */
export function needsSetup(findings: readonly PreflightFinding[]): boolean {
  return findings.some(finding => finding.status !== 'pass' && !OPTIONAL_GATE_IDS.has(finding.id))
}

function optionalGateFinding(gate: (typeof OPTIONAL_GATES)[number], env: PreflightInput['env'], onDeployment: OnDeployment): PreflightFinding {
  const where = env[gate.name] ? 'visible' : onDeployment(gate.name) ? 'set on the deployment' : null
  return where
    ? finding(gate.id, 'pass', `${gate.name} ${where} — ${gate.on}.`)
    : finding(gate.id, 'warn', `${gate.name} is not set (optional): ${OPTIONAL_DEPLOYMENT_ENV[gate.name]}.`, gate.fixHint)
}

/** A check whose findings the env alone answers, which the dev server runs too: synchronous, and reading nothing else. */
export type PreflightCheck = Omit<Check<PreflightInput>, 'run'> & { run: (input: PreflightInput) => PreflightFinding[] }

/** Each optional gate of one capability, as findings. */
function gateFindings(prefix: 'email-' | 'billing-', { env, deployedNames }: PreflightInput): PreflightFinding[] {
  const onDeployment = deploymentSide(env, deployedNames)
  return OPTIONAL_GATES.filter(gate => gate.id.startsWith(prefix)).map(gate => optionalGateFinding(gate, env, onDeployment))
}

/** Whether a name is set on the deployment and not visible here. */
function deploymentSide(env: PreflightInput['env'], deployedNames: ReadonlySet<string> | undefined): OnDeployment {
  return name => env[name] === undefined && deployedNames?.has(name) === true
}

/** The env checks, per capability: what the dev server says at startup, and `doctor` opens its checks with. */
export const PREFLIGHT_CHECKS: readonly PreflightCheck[] = [
  { id: 'data.backend-url', capability: 'data', run: ({ env, siteUrlConfigured }) => [backendSiteUrlFinding(siteUrlConfigured, env)] },
  {
    id: 'auth.env',
    capability: 'auth',
    run: ({ env, deployedNames }) => {
      const onDeployment = deploymentSide(env, deployedNames)
      return [authSecretFinding(env.AUTH_SECRET, onDeployment), siteUrlFinding(localSiteUrl(env), onDeployment)]
    },
  },
  { id: 'email.env', capability: 'email', run: input => gateFindings('email-', input) },
  { id: 'billing.env', capability: 'billing', run: input => gateFindings('billing-', input) },
]

/** The dev preflight: every env check's findings, in order. */
export function collectPreflightFindings(input: PreflightInput): PreflightFinding[] {
  return PREFLIGHT_CHECKS.flatMap(check => check.run(input))
}

/** Whether `value` parses as an absolute http(s) URL. */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  }
  catch {
    return false
  }
}

/** One line under the findings: `6 checks ✓` when all pass, `2 findings: auth-secret, site-url` when not, `no checks ran` for none. */
export function formatPreflightSummary(findings: ReadonlyArray<Pick<PreflightFinding, 'id' | 'status'>>): string {
  const problems = findings.filter(finding => finding.status !== 'pass')
  if (findings.length === 0) return 'no checks ran'
  if (problems.length === 0) return `${findings.length} check${findings.length === 1 ? '' : 's'} ✓`
  return `${problems.length} finding${problems.length === 1 ? '' : 's'}: ${problems.map(f => f.id).join(', ')}`
}
