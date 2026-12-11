/** The part of the Nitro app a policy plugin uses: nuxt-security's hook, which Nitro's own types do not name. */
export interface SecurityNitroApp {
  hooks: { hook: (name: 'nuxt-security:routeRules', run: (rules: Record<string, unknown>) => void) => unknown }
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
export function allowOrigin(policy: Record<string, unknown>, chain: readonly string[], origin: string, { ownDirective = false }: { ownDirective?: boolean } = {}): void {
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
}

/** Where a script's permissions come from: `script-src`, which falls back to `default-src`. */
const SCRIPT = ['script-src', 'default-src'] as const

/** Where a frame comes from: `frame-src`, then `child-src`, then `default-src`. */
const FRAME = ['frame-src', 'child-src', 'default-src'] as const

/** Where a worker's script may come from: `worker-src`, then what CSP falls back to, nearest first. */
const WORKER = ['worker-src', 'child-src', 'script-src', 'default-src'] as const

/** Where a browser's reports go: `connect-src`, which falls back to `default-src`. */
const CONNECT = ['connect-src', 'default-src'] as const

/** The source that lets a page compile WebAssembly, and nothing else that `'unsafe-eval'` would. */
export const WASM_SOURCE = '\'wasm-unsafe-eval\''

/** The source that lets a page start a worker from a `blob:` URL. */
export const BLOB_WORKER_SOURCE = 'blob:'

/** Where the challenge's script and frame come from. */
export const CHALLENGE_ORIGIN = 'https://challenges.cloudflare.com'

/** The origin a DSN reports to, its public key left out; `null` for a value that is no URL. */
export function dsnOrigin(dsn: string | undefined): string | null {
  if (!dsn) return null
  try {
    return new URL(dsn).origin
  }
  catch {
    return null
  }
}

/** What the runtime decides: the challenge's site key, and the DSN the browser reports to. */
export interface PolicyInput {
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
  const reports = exceptions.directReports ? dsnOrigin(input.dsn) : null
  if (reports) allowOrigin(policy, CONNECT, reports)
}
