import { useRuntimeConfig } from 'nuxt/server'

/**
 * The Convex site URL (the HTTP actions origin) the auth proxy forwards to:
 * the one the server started with (`backendUrlPlugin` puts it under the name
 * the base module reads), else the one the build put in public runtime
 * config; `null` when neither knows one. The config alone would answer the
 * build's: read without a request, it is older than the plugin.
 */
export function readSiteUrl(): string | null {
  const config = useRuntimeConfig() as { public?: { convex?: { siteUrl?: string } } }
  return process.env.NUXT_PUBLIC_CONVEX_SITE_URL || config.public?.convex?.siteUrl || null
}
