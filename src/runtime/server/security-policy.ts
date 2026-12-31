import { useRuntimeConfig } from 'nuxt/server'
import { runtimeUrls } from './backend-url'
import { allowPackageSources, appPolicy, type DeploymentUrls, pointAtDeployment, type PolicyExceptions, prerenderedPolicy, type RenderNitroApp, type SecurityNitroApp, urlOrigin } from './csp'

/**
 * Gives each page rendered at build time a policy its own scripts can start
 * under (`prerenderedPolicy`). On `render:html`, which runs before
 * nuxt-security adds the hashes and writes the policy in three places, all
 * from these rules: the header, the page's `<meta>`, and the headers the host
 * serves the file with. With `ssg.hashScripts: false` there is no hash to
 * trust in its place, so the policy stays.
 */
export function trustPrerenderedScripts(nitroApp: RenderNitroApp): void {
  const assets = urlOrigin((useRuntimeConfig() as { app?: { cdnURL?: string } }).app?.cdnURL)
  nitroApp.hooks.hook('render:html', (_html, { event }) => {
    const rules = event.context.security?.rules
    if (!rules?.headers || !rules.ssg || !rules.ssg.hashScripts) return
    const policy = rules.headers.contentSecurityPolicy
    if (typeof policy === 'object' && policy !== null) rules.headers.contentSecurityPolicy = prerenderedPolicy(policy as Record<string, unknown>, assets)
  })
}

/**
 * The package's one Content Security Policy plugin: on nuxt-security's
 * route rules hook, the app-wide policy lets in what the package's features
 * load (`allowPackageSources`). The module adds it once every module has set
 * up, so it runs after the base module's plugin and finds `connect-src`
 * narrowed to the build's deployment; one the server's env names instead
 * takes its place (`pointAtDeployment`). While the build prerenders, it also drops `'strict-dynamic'`
 * from the pages it writes ({@link trustPrerenderedScripts}); a page rendered
 * on request keeps it, beside its nonce. `nuxt/server` is its only server
 * import, so the same file runs on Nitro 2 and Nitro 3.
 */
export default function securityPolicyPlugin(nitroApp: SecurityNitroApp): void {
  if (import.meta.prerender) trustPrerenderedScripts(nitroApp as unknown as RenderNitroApp)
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
