/** The rules nuxt-security resolved for one request: a copy of its own, which it writes the headers from. */
interface RequestRules { headers?: { contentSecurityPolicy?: unknown } | false, ssg?: { hashScripts?: boolean } | false }

/** The part of the Nitro app a policy plugin uses: nuxt-security's hook, which Nitro's own types do not name. */
export interface SecurityNitroApp {
  hooks: { hook: (name: 'nuxt-security:routeRules', run: (rules: Record<string, unknown>) => void) => unknown }
}

/** The request a page is rendered for, with the rules nuxt-security keeps on it. */
export interface RenderedEvent {
  headers: Headers
  context: { security?: { rules?: RequestRules } }
}

/** The same app while it renders a page: Nuxt's hook. */
export interface RenderNitroApp {
  hooks: { hook: (name: 'render:html', run: (html: unknown, context: { event: RenderedEvent }) => void) => unknown }
}

/** The app-wide policy nuxt-security holds in its `/**` rule; `null` when the app turned it off or wrote none. */
export function appPolicy(rules: Record<string, unknown>): Record<string, unknown> | null {
  const csp = (rules['/**'] as { headers?: { contentSecurityPolicy?: unknown } } | undefined)?.headers?.contentSecurityPolicy
  return typeof csp === 'object' && csp !== null ? csp as Record<string, unknown> : null
}

/** A directive's sources, from the array or the space-separated string nuxt-security takes; `null` when unset. */
function sourcesOf(value: unknown): string[] | null {
  if (Array.isArray(value)) return value.map(String)
  return typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : null
}

/**
 * Let an origin through one directive: added to the first directive of its
 * chain (the directive, then what CSP falls back to, nearest first) the
 * policy sets, so it applies where the browser looks. When that is a
 * fallback (`default-src`), the directive itself is written, from the
 * fallback's sources and the origin, so nothing else the fallback governs
 * is opened. `child-src` takes the origin in place, unless `ownDirective`
 * asks for the directive itself there too: frames and workers both fall
 * back to it, so a source only workers need stays out of frames. A chain
 * the policy never sets already allows it.
 */
function allowOrigin(policy: Record<string, unknown>, chain: readonly string[], origin: string, { ownDirective = false }: { ownDirective?: boolean } = {}): void {
  const [own] = chain
  for (const name of chain) {
    const sources = sourcesOf(policy[name])
    if (!sources) continue
    if (new Set(sources).has(origin)) return
    // `'none'` stands alone: with an origin beside it, it would be ignored anyway.
    policy[name === 'child-src' && !ownDirective ? name : own!] = [...sources.filter(source => source !== '\'none\''), origin]
    return
  }
}

/** A deployment, by its client URL and its HTTP routes' origin. */
export interface DeploymentUrls { url?: string, siteUrl?: string }

/** A deployment's origins for a page's files and requests, and with `sockets` for its live connection. */
function originsOf({ url, siteUrl }: DeploymentUrls, sockets: boolean): string[] {
  const origins = [urlOrigin(url), urlOrigin(siteUrl)].filter(origin => origin !== null)
  return [...new Set(sockets ? origins.flatMap(origin => [origin, origin.replace(/^http/, 'ws')]) : origins)]
}

/** The directives the base module lets the deployment through, with what each holds when the app wrote none. */
const DEPLOYMENT_DIRECTIVES = { 'connect-src': ['\'self\''], 'img-src': ['\'self\'', 'data:'], 'media-src': ['\'self\''] } as const

/**
 * Point the policy at the deployment the server started with. The base
 * module wrote it for the one the build knew (`built`), or left it alone
 * when the build knew none: a page would then talk to a deployment its own
 * policy blocks, or to anyone. The build's origins give way to `current`'s,
 * and a directive nobody wrote starts as the base module starts it, with what
 * `default-src` allows. `connect-src` stays as it is with `connect: false`
 * (development, where the base module leaves it open).
 */
export function pointAtDeployment(policy: Record<string, unknown>, built: DeploymentUrls, current: DeploymentUrls, { connect }: { connect: boolean }): void {
  for (const [name, baseline] of Object.entries(DEPLOYMENT_DIRECTIVES)) {
    const sockets = name === 'connect-src'
    if (policy[name] === false || (sockets && !connect)) continue
    const old = new Set(originsOf(built, sockets))
    const inherited = () => (sourcesOf(policy['default-src']) ?? []).filter(source => source === '\'self\'' || !source.startsWith('\''))
    const sources = sourcesOf(policy[name])?.filter(source => !old.has(source)) ?? [...baseline, ...inherited()]
    policy[name] = [...new Set([...sources, ...originsOf(current, sockets)])]
  }
}

/**
 * The exceptions to the policy the build found reason for, each its own
 * switch (`runtimeConfig.backendPolicy`, server only): the rest of the
 * plugin's input is read at runtime.
 */
export interface PolicyExceptions {
  /** `@nuxt/content` is installed: its SQLite runs as WebAssembly in the browser. */
  wasm: boolean
  /** `heic-to` is installed: its decoder runs in a worker started from a `blob:` URL. */
  blobWorkers: boolean
  /** The browser's error reports go straight to the DSN's ingest. */
  directReports: boolean
  /** The base module lets the deployment through (not with `convex.security: false`), so the policy follows the one the server starts with. */
  deployment: boolean
}

/** Where a script's permissions come from: `script-src`, which falls back to `default-src`. */
const SCRIPT = ['script-src', 'default-src'] as const

/** Where a frame comes from: `frame-src`, then `child-src`, then `default-src`. */
const FRAME = ['frame-src', 'child-src', 'default-src'] as const

/** Where a worker's script may come from: `worker-src`, then what CSP falls back to, nearest first. */
const WORKER = ['worker-src', 'child-src', 'script-src', 'default-src'] as const

/** Where a browser's reports go: `connect-src`, which falls back to `default-src`. */
const CONNECT = ['connect-src', 'default-src'] as const

/** Where a page's pictures, and its video and sound, come from. */
const IMAGES = ['img-src', 'default-src'] as const
const MEDIA = ['media-src', 'default-src'] as const

/** The source that lets a page compile WebAssembly, and nothing else that `'unsafe-eval'` would. */
export const WASM_SOURCE = '\'wasm-unsafe-eval\''

/** The source that lets a page start a worker from a `blob:` URL. */
export const BLOB_WORKER_SOURCE = 'blob:'

/** Where the challenge's script and frame come from. */
const CHALLENGE_ORIGIN = 'https://challenges.cloudflare.com'

/** A URL's origin, and nothing else of it (a DSN holds a public key); `null` for a value that is no URL. */
export function urlOrigin(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  }
  catch {
    return null
  }
}

/** What the runtime decides: the challenge's site key, the DSN the browser reports to, and the bucket large files go to. */
export interface PolicyInput {
  /** `STORAGE_ENDPOINT`: a page sends files there, and shows them from there. */
  bucketEndpoint?: string
  challengeSiteKey?: string
  dsn?: string
}

/**
 * Let in what the package's features load, through the policy the app and
 * the base module wrote:
 *
 * - `'wasm-unsafe-eval'` in `script-src` with Content, which queries its
 *   collections through SQLite built to WebAssembly. It allows WebAssembly
 *   alone, never `eval()` of JavaScript.
 * - `blob:` in a `worker-src` of its own with `heic-to`, whose `heic-to/csp`
 *   build decodes a HEIC in a worker started from a `blob:` URL. Frames read
 *   `child-src` too, so they are not opened to it. That build runs libheif as
 *   plain JavaScript, so `script-src` needs nothing more.
 * - The challenge's origin in `script-src` and `frame-src`, with a site key.
 * - The DSN's origin in `connect-src`, which the base module narrows to the
 *   deployment in production, when reports go straight to the ingest.
 * - The storage bucket's origin in `connect-src`, `img-src` and `media-src`,
 *   once the server's env names one.
 *
 * Each joins the first directive of its chain the policy sets (`allowOrigin`).
 * The worker's source goes first: a `worker-src` it writes is copied from the
 * policy's own fallback, before WebAssembly or the challenge join that.
 */
export function allowPackageSources(policy: Record<string, unknown>, exceptions: Partial<PolicyExceptions>, input: PolicyInput): void {
  if (exceptions.blobWorkers) allowOrigin(policy, WORKER, BLOB_WORKER_SOURCE, { ownDirective: true })
  if (exceptions.wasm) allowOrigin(policy, SCRIPT, WASM_SOURCE)
  if (input.challengeSiteKey) {
    allowOrigin(policy, SCRIPT, CHALLENGE_ORIGIN)
    allowOrigin(policy, FRAME, CHALLENGE_ORIGIN)
  }
  const reports = exceptions.directReports ? urlOrigin(input.dsn) : null
  if (reports) allowOrigin(policy, CONNECT, reports)
  const bucket = urlOrigin(input.bucketEndpoint)
  if (bucket) for (const chain of [CONNECT, IMAGES, MEDIA]) allowOrigin(policy, chain, bucket)
}

/** The directives that say which scripts a page may load. */
const SCRIPT_DIRECTIVES = ['script-src', 'script-src-elem'] as const

/** The source that trusts what a trusted script loads, and makes the browser ignore `'self'`, hosts and schemes. */
const STRICT_DYNAMIC = '\'strict-dynamic\''

/**
 * A source that names no site: a bare scheme (`https:`), `*` and
 * `'unsafe-inline'`. Beside `'strict-dynamic'` they are for browsers that
 * don't know it; without it, they would let any site's script in.
 */
const OPEN_SOURCE = /^(?:[a-z][a-z\d+.-]*:|\*|'unsafe-inline')$/i

/**
 * The policy of a page rendered at build time. Such a page has no nonce: its
 * policy lists the hashes of its scripts. Under `'strict-dynamic'`, Chrome
 * trusts those scripts and refuses what they import, so the app never starts,
 * or ends as Nuxt's error page. (A page that also preloads its entry file
 * does start, but whether a page does is up to how the build splits the
 * code.) Here its scripts come from the app's own files (`'self'`, and
 * `assets`, the origin of `app.cdnURL`), the hashes and the hosts the policy
 * names instead.
 *
 * Only a directive with `'strict-dynamic'` changes.
 */
export function prerenderedPolicy(policy: Record<string, unknown>, assets: string | null = null): Record<string, unknown> {
  const next = { ...policy }
  for (const directive of SCRIPT_DIRECTIVES) {
    const sources = sourcesOf(policy[directive])
    if (!sources?.includes(STRICT_DYNAMIC)) continue
    next[directive] = sources.filter(source => source !== STRICT_DYNAMIC && !OPEN_SOURCE.test(source))
    if (assets) allowOrigin(next, [directive], assets)
  }
  return next
}
