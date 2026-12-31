import { useRuntimeConfig } from 'nuxt/server'
import { runtimeUrls } from './backend-url'
import { allowPackageSources, appPolicy, type DeploymentUrls, pointAtDeployment, type PolicyExceptions, prerenderedPolicy, type RenderedEvent, type RenderNitroApp, type SecurityNitroApp, urlOrigin } from './csp'

/**
 * The policy nuxt-security is about to write for the page, or `null` when it
 * writes none. Read on `render:html`, which runs before nuxt-security adds the
 * hashes or the nonce and writes the policy wherever the page carries one.
 */
function policyOf(event: RenderedEvent): Record<string, unknown> | null {
  const headers = event.context.security?.rules?.headers
  const policy = headers ? headers.contentSecurityPolicy : null
  return typeof policy === 'object' && policy !== null ? policy as Record<string, unknown> : null
}

/**
 * Gives each page rendered at build time a policy it can start under, in all
 * three places nuxt-security writes it: the header, the page's `<meta>`, and
 * the headers the host serves the file with.
 *
 * - `upgrade-insecure-requests` is left out: the file can't tell where it will
 *   be opened, and Safari would not start it on this machine
 *   ({@link openOnThisMachine}). On an https page a browser asks for
 *   an `<img src>`, sound and video over https by itself, and blocks what else
 *   is named over http.
 * - Its own scripts are trusted (`prerenderedPolicy`). With
 *   `ssg.hashScripts: false` there is no hash to trust in place of
 *   `'strict-dynamic'`, so the script sources stay.
 */
export function openPrerenderedPages(nitroApp: RenderNitroApp): void {
  const assets = urlOrigin((useRuntimeConfig() as { app?: { cdnURL?: string } }).app?.cdnURL)
  nitroApp.hooks.hook('render:html', (_html, { event }) => {
    const policy = policyOf(event)
    const rules = event.context.security?.rules
    if (!policy || !rules?.headers) return
    const { 'upgrade-insecure-requests': _upgrade, ...kept } = policy
    rules.headers.contentSecurityPolicy = rules.ssg && rules.ssg.hashScripts ? prerenderedPolicy(kept, assets) : kept
  })
}

/** A `Host` header that names this machine: `localhost`, a `.localhost` name, or a loopback address, with any port. */
const THIS_MACHINE = /^(?:(?:[\w-]+\.)*localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i

/**
 * Lets a production build open on the machine it runs on (`nuxt preview`).
 * `upgrade-insecure-requests` sends every file of the page to `https://`,
 * where nothing answers. Chrome and Firefox leave this machine's own
 * addresses out of that; Safari does not, so its page had no styles and
 * never started. The rule is left out of a page asked for over plain http at
 * such an address, with no proxy in front: nobody but this machine gets there.
 */
function openOnThisMachine(nitroApp: RenderNitroApp): void {
  nitroApp.hooks.hook('render:html', (_html, { event }) => {
    const policy = policyOf(event)
    if (!policy) return
    const { headers: asked } = event
    if (asked.has('x-forwarded-proto') || asked.has('x-forwarded-for') || !THIS_MACHINE.test(asked.get('host') ?? '')) return
    delete policy['upgrade-insecure-requests']
  })
}

/**
 * The package's one Content Security Policy plugin: on nuxt-security's
 * route rules hook, the app-wide policy lets in what the package's features
 * load (`allowPackageSources`). The module adds it once every module has set
 * up, so it runs after the base module's plugin and finds `connect-src`
 * narrowed to the build's deployment; one the server's env names instead
 * takes its place (`pointAtDeployment`). A page the build writes gets a policy
 * it can start under wherever it is opened ({@link openPrerenderedPages}); one
 * rendered on request keeps `'strict-dynamic'`, beside its nonce, and opens on
 * this machine over plain http in every browser ({@link openOnThisMachine}).
 * `nuxt/server` is its only server import, so the same file runs on Nitro 2 and
 * Nitro 3.
 */
export default function securityPolicyPlugin(nitroApp: SecurityNitroApp): void {
  const renders = nitroApp as unknown as RenderNitroApp
  if (import.meta.prerender) openPrerenderedPages(renders)
  else openOnThisMachine(renders)
  nitroApp.hooks.hook('nuxt-security:routeRules', (rules) => {
    const csp = appPolicy(rules)
    if (!csp) return
    const config = useRuntimeConfig() as { backendPolicy?: Partial<PolicyExceptions>, public: { convex?: DeploymentUrls, backend?: { challengeSiteKey?: string, monitoring?: { dsn?: string } } } }
    const built = { url: config.public.convex?.url, siteUrl: config.public.convex?.siteUrl }
    const { url = built.url, siteUrl = built.siteUrl } = runtimeUrls()
    if (config.backendPolicy?.deployment && (url !== built.url || siteUrl !== built.siteUrl)) pointAtDeployment(csp, built, { url, siteUrl }, { connect: !import.meta.dev })
    const backend = config.public.backend
    allowPackageSources(csp, config.backendPolicy ?? {}, { challengeSiteKey: backend?.challengeSiteKey, dsn: backend?.monitoring?.dsn, bucketEndpoint: process.env.STORAGE_ENDPOINT })
  })
}
