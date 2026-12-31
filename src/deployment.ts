/**
 * Derivation of the two Convex URLs from what `npx convex dev` actually
 * writes. Convex's CLI has no Nuxt detection — for a Nuxt app it records
 * `CONVEX_DEPLOYMENT=dev:<slug>` in `.env.local`, and for a local backend
 * (`local:` / `anonymous:`) also the `CONVEX_URL` / `CONVEX_SITE_URL` it
 * listens on — none of which Nuxt itself reads without `--dotenv`
 * (nuxt-convex-module 0.11+ reads the written URLs from `.env.local`, but in
 * development only, and it never derives them from `CONVEX_DEPLOYMENT`). So
 * without derivation the user must copy both `https://<slug>.convex.cloud` /
 * `.site` URLs by hand before anything works. The written URLs are taken as
 * they are; cloud deployment URLs are otherwise a pure function of the slug,
 * so we derive them and the copy-paste step disappears.
 *
 * Pure and injectable for tests: pass `env` and read files under `rootDir`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { siteFromCloudUrl } from './convex/core/urls'
import type { DevtoolsDeployment } from './devtools/rpc-types'

/**
 * Whether a `CONVEX_DEPLOYMENT` id names a dev-class deployment: cloud dev
 * (`dev:`), a CLI-managed local backend (`local:`), or the account-less local
 * backend `convex dev` starts in anonymous mode (`anonymous:`). All three are
 * disposable and never production — the line that decides whether the dev
 * boot may provision env, and whether dev-only variables belong.
 */
export function isDevDeploymentId(deployment: string | null | undefined): deployment is string {
  return /^(?:dev|local|anonymous):/.test(deployment ?? '')
}

/**
 * Whether a `CONVEX_DEPLOYMENT` id names a backend on this machine: its URLs
 * are whatever the CLI wrote beside it, never a cloud origin.
 */
export function isLocalDeploymentId(deployment: string | null | undefined): boolean {
  return /^(?:local|anonymous):/.test(deployment ?? '')
}

/**
 * Whether a local deployment `.env.local` still names has lost its data:
 * someone deleted `.convex`. The Convex CLI then makes an empty one, mostly
 * under the same name. It keeps the data in the app, and kept it in the home
 * directory before.
 */
export function lostLocalData(rootDir: string, deployment: string): boolean {
  const homeFolder = deployment.replace(/^anonymous:/, 'anonymous-convex-backend-state/').replace(/^local:/, 'convex-backend-state/')
  return isLocalDeploymentId(deployment)
    && !existsSync(join(rootDir, '.convex/local/default/config.json'))
    && !existsSync(join(homedir(), '.convex', homeFolder))
}

/**
 * The deployment type of the deploy key the Convex CLI would use, from `env`
 * (`CONVEX_DEPLOY_KEY`, else `CONVEX_DEPLOYMENT_TOKEN`): `prod`, `dev`,
 * `preview` or `project`. A legacy key with no type prefix is a production
 * key. Null when no key is set, or one of the Convex CLI's placeholders
 * stands in for it.
 *
 * Only the prefix before the first `:` is read — the same parse as the
 * Convex CLI's `deploymentTypeFromAdminKey`; the secret after `|` is not.
 */
export function deployKeyType(env: Record<string, string | undefined> = process.env): string | null {
  const key = env.CONVEX_DEPLOY_KEY || env.CONVEX_DEPLOYMENT_TOKEN
  if (!key || key === '<ignore_deploy_key>' || missingDeployKey(env) !== null) return null
  const separator = key.indexOf(':')
  return separator === -1 ? 'prod' : key.slice(0, separator)
}

/** The message in the Convex CLI's `<missing_deploy_key:message>` placeholder, which it stops at; null for any other key, or none. */
export function missingDeployKey(env: Record<string, string | undefined>): string | null {
  return /^<missing_deploy_key:(.+)>$/s.exec(env.CONVEX_DEPLOY_KEY || env.CONVEX_DEPLOYMENT_TOKEN || '')?.[1] ?? null
}

/**
 * Whether the Convex CLI gets a short-lived deploy key from Vercel for each
 * run, in place of any `CONVEX_DEPLOY_KEY`: the Convex integration set
 * `CONVEX_DEPLOY_CONFIG`, and Vercel gave this build or shell its token.
 */
export function mintsDeployKey(env: Record<string, string | undefined>): boolean {
  return Boolean(env.CONVEX_DEPLOY_CONFIG && env.VERCEL_OIDC_TOKEN && !env.CONVEX_SELF_HOSTED_URL && !env.CONVEX_OVERRIDE_ACCESS_TOKEN)
}

export interface DerivedDeploymentUrls {
  /** Client/websocket URL, e.g. `https://<slug>.convex.cloud`. */
  url?: string
  /** HTTP actions origin, e.g. `https://<slug>.convex.site`. */
  siteUrl?: string
  /** Where the derivation came from (for log lines / findings). */
  source: 'self-hosted' | 'deployment'
  /** The deployment slug when derived from `CONVEX_DEPLOYMENT`. */
  deployment?: string
}

/**
 * Minimal dotenv parse — KEY=VALUE lines, surrounding quotes stripped, and an
 * unquoted value ends at the first ` #`: the Convex CLI writes
 * `CONVEX_DEPLOYMENT=dev:<slug> # team: …, project: …`, and the comment is
 * not part of the slug. Line endings of any system, a byte order mark,
 * `export KEY=value` and `KEY: value` read as the Convex CLI reads them: the
 * guards against writing to production look for the deploy key here.
 * Exported for tests.
 *
 * @internal
 */
export function parseEnvFile(content: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of content.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    const match = line.match(/^[ \t]*(?:export[ \t]+)?([A-Z_]\w*)(?:[ \t]*=|:[ \t])(.*)$/i)
    if (!match) continue
    const raw = match[2]!.trim()
    const quoted = raw.match(/^(["'])(.*?)\1/)
    env[match[1]!] = quoted ? quoted[2]! : raw.replace(/\s+#.*$/, '')
  }
  return env
}

/** What the two URLs are resolved from: `url` in nuxt.config, the env, and what the env derives. */
interface UrlSources {
  url?: string
  env: Record<string, string | undefined>
  derived: DerivedDeploymentUrls | null
}

/** The client URL someone wrote: nuxt.config's, then the env's by either name. */
function writtenClientUrl({ url, env }: UrlSources): string | undefined {
  return url || env.NUXT_PUBLIC_BACKEND_URL || env.NUXT_PUBLIC_CONVEX_URL || undefined
}

/** The deployment the app's client talks to: a URL someone wrote, else the derived one. */
export function resolveClientUrl(input: UrlSources): string | undefined {
  return writtenClientUrl(input) ?? input.derived?.url
}

/**
 * The HTTP-actions origin of the deployment the client talks to
 * ({@link resolveClientUrl}): sign-in goes there, and must reach the
 * deployment that serves the data. `NUXT_PUBLIC_BACKEND_SITE_URL` (a custom
 * domain, a self-hosted backend) comes first, then the `.site` twin of a
 * client URL someone wrote. The derived origin counts only while the client
 * URL is the derived one. Undefined for a written URL with no twin, such as
 * a custom domain: another deployment's origin is never a stand-in for it.
 */
export function resolveSiteUrl(input: UrlSources): string | undefined {
  if (input.env.NUXT_PUBLIC_BACKEND_SITE_URL) return input.env.NUXT_PUBLIC_BACKEND_SITE_URL
  const url = resolveClientUrl(input)
  if (!url) return undefined
  const derived = input.derived?.url === url.replace(/\/+$/, '') ? input.derived.siteUrl : undefined
  return derived ?? siteFromCloudUrl(url) ?? undefined
}

/**
 * Derive the Convex URLs from the environment: explicit process env wins over
 * `.env.local` over `.env` (the same precedence Nuxt itself applies).
 *
 * - `CONVEX_SELF_HOSTED_URL` → that origin as `url`; `siteUrl` stays underived
 *   (self-hosted serves HTTP actions on a separate origin the slug can't
 *   predict — set `NUXT_PUBLIC_BACKEND_SITE_URL` explicitly).
 * - `CONVEX_URL` (+ `CONVEX_SITE_URL`) written beside `CONVEX_DEPLOYMENT` →
 *   taken verbatim (a `local:` / `anonymous:` backend on `127.0.0.1:<port>`,
 *   or the `--start` environment); a `.site` twin is mapped from a cloud URL.
 * - `CONVEX_DEPLOYMENT` (`dev:<slug>`, `prod:<slug>`, or a bare slug) → both
 *   cloud URLs. A local id without written URLs derives nothing.
 */
export function deriveDeploymentUrls(
  rootDir: string,
  env: Record<string, string | undefined> = process.env,
): DerivedDeploymentUrls | null {
  const merged: Record<string, string> = {}
  for (const name of ['.env', '.env.local']) {
    const path = join(rootDir, name)
    if (existsSync(path)) Object.assign(merged, parseEnvFile(readFileSync(path, 'utf-8')))
  }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) merged[key] = value
  }

  const selfHosted = merged.CONVEX_SELF_HOSTED_URL
  if (selfHosted) {
    return { url: selfHosted.replace(/\/+$/, ''), source: 'self-hosted' }
  }

  const deployment = merged.CONVEX_DEPLOYMENT
  if (!deployment) return null

  // The CLI writes the deployment's own URLs next to its id — for a local or
  // anonymous backend they are the only way to know the port, and for a
  // cloud one they equal what the slug derives to. Take them when present.
  const written = merged.CONVEX_URL?.replace(/\/+$/, '')
  if (written) {
    const writtenSite = merged.CONVEX_SITE_URL?.replace(/\/+$/, '') ?? siteFromCloudUrl(written) ?? undefined
    return { url: written, ...(writtenSite ? { siteUrl: writtenSite } : {}), source: 'deployment', deployment }
  }
  // A local backend without its written URLs cannot be guessed at.
  if (isLocalDeploymentId(deployment)) return null

  const slug = deployment.includes(':') ? deployment.slice(deployment.lastIndexOf(':') + 1) : deployment
  if (!/^[a-z0-9-]+$/.test(slug)) return null
  return {
    url: `https://${slug}.convex.cloud`,
    siteUrl: `https://${slug}.convex.site`,
    source: 'deployment',
    deployment,
  }
}

/**
 * The deployment the app talks to, from what the dev server sees. The id and
 * URLs are not secrets (the client URL reaches every browser); deploy keys are
 * never read.
 */
export function computeDeployment(rootDir: string, env: Record<string, string | undefined>): DevtoolsDeployment {
  const derived = deriveDeploymentUrls(rootDir, env)
  const id = env.CONVEX_DEPLOYMENT ?? derived?.deployment
  const url = resolveClientUrl({ env, derived })
  const siteUrl = resolveSiteUrl({ env, derived })
  const urls = { ...(url ? { url } : {}), ...(siteUrl ? { siteUrl } : {}) }
  if (derived?.source === 'self-hosted') return { kind: 'self-hosted', ...urls }
  if (!id) return { kind: 'none', ...urls }
  const prefix = id.includes(':') ? id.slice(0, id.indexOf(':')) : ''
  const kind = ({ dev: 'cloud-dev', local: 'local', anonymous: 'anonymous', prod: 'production', preview: 'preview' } as const)[prefix] ?? 'cloud-dev'
  const name = id.slice(id.lastIndexOf(':') + 1)
  const cloud = kind === 'cloud-dev' || kind === 'production' || kind === 'preview'
  return {
    kind,
    id,
    ...urls,
    ...(cloud && /^[a-z0-9-]+$/.test(name) ? { dashboardUrl: `https://dashboard.convex.dev/d/${name}` } : {}),
  }
}

/** Minimal .env parser — enough for KEY=VALUE lines (dotenv-style). */
export function readEnvFiles(rootDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of ['.env', '.env.local']) {
    const path = join(rootDir, name)
    if (!existsSync(path)) continue
    // One parser for both readers, so an inline comment is
    // dropped here too — `CONVEX_DEPLOYMENT=dev:<slug> # team: …` as written.
    Object.assign(env, parseEnvFile(readFileSync(path, 'utf-8')))
  }
  return env
}

/**
 * The app's origin as the env here names it: `SITE_URL`, else the origin of
 * `NUXT_SITE_URL`, the name Nuxt's site config (and the SEO modules on it)
 * reads, so an app that already names its site once is not asked twice. A
 * `NUXT_SITE_URL` that is no URL is passed as it is, for the check to name.
 */
export function localSiteUrl(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env.SITE_URL !== undefined) return env.SITE_URL
  const site = env.NUXT_SITE_URL?.trim()
  if (!site) return undefined
  try {
    return new URL(site).origin
  }
  catch {
    return site
  }
}
