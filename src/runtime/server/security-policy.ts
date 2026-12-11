import { useRuntimeConfig } from 'nuxt/server'
import { allowPackageSources, appPolicy, type PolicyExceptions, type SecurityNitroApp } from './csp'

/**
 * The package's one Content Security Policy plugin: on nuxt-security's
 * route rules hook, the app-wide policy lets in what the package's features
 * load (`allowPackageSources`). The module adds it once every module has set
 * up, so it runs after the base module's plugin and finds `connect-src`
 * narrowed. `nuxt/server` is its only server import, so the same file runs
 * on Nitro 2 and Nitro 3.
 */
export default function securityPolicyPlugin(nitroApp: SecurityNitroApp): void {
  nitroApp.hooks.hook('nuxt-security:routeRules', (rules) => {
    const csp = appPolicy(rules)
    if (!csp) return
    const config = useRuntimeConfig() as { backendPolicy?: Partial<PolicyExceptions>, public: { backend?: { challengeSiteKey?: string, monitoring?: { dsn?: string } } } }
    const backend = config.public.backend
    allowPackageSources(csp, config.backendPolicy ?? {}, { challengeSiteKey: backend?.challengeSiteKey, dsn: backend?.monitoring?.dsn })
  })
}
