import { siteFromCloudUrl } from '../../convex/core/urls.js'

/** A URL as the env holds it, without the spaces and slashes at its end. */
const clean = (url: string | undefined): string | undefined => url?.trim().replace(/\/+$/, '') || undefined

/**
 * The deployment the server's env names, under the package's names or the
 * base module's: the client URL and the HTTP routes' origin, each absent
 * where the env says nothing of it and the build's stands.
 */
export function runtimeUrls(env: NodeJS.ProcessEnv = process.env): { url?: string, siteUrl?: string } {
  const url = clean(env.NUXT_PUBLIC_CONVEX_URL) ?? clean(env.NUXT_PUBLIC_BACKEND_URL)
  const siteUrl = clean(env.NUXT_PUBLIC_BACKEND_SITE_URL) ?? clean(env.NUXT_PUBLIC_CONVEX_SITE_URL) ?? (url && siteFromCloudUrl(url)) ?? undefined
  return { url, siteUrl }
}

/**
 * The deployment's URLs at runtime. The package names them
 * `NUXT_PUBLIC_BACKEND_URL` and `NUXT_PUBLIC_BACKEND_SITE_URL`; the base
 * module reads its own `NUXT_PUBLIC_CONVEX_URL` and
 * `NUXT_PUBLIC_CONVEX_SITE_URL`, and the server render's auth-token prefetch
 * fails ("Failed to prefetch auth token for SSR") without the site one. A
 * server that starts with the package's names gets the base module's here:
 * the client URL, and the HTTP routes' origin, which is
 * `NUXT_PUBLIC_BACKEND_SITE_URL` (a custom domain in front of them) or else
 * the client URL's `.convex.site` twin. A client URL the base module's own
 * name already holds wins.
 *
 * The render and the auth proxy read the runtime config per request, with
 * the environment applied then, so they get the names set here. The config
 * read without a request is not one of them: Nitro builds it before any
 * plugin runs, and it keeps the build's URLs. What reads that one takes the
 * env first (`readSiteUrl`, the policy plugin). A Nitro plugin that uses nothing of the Nitro app, so the same file runs on
 * Nitro 2 and Nitro 3.
 */
export default function backendUrlPlugin(): void {
  const { url, siteUrl } = runtimeUrls()
  if (url) process.env.NUXT_PUBLIC_CONVEX_URL = url
  if (siteUrl) process.env.NUXT_PUBLIC_CONVEX_SITE_URL = siteUrl
}
