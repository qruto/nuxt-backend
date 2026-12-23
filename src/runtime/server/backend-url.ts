import { siteFromCloudUrl } from '../../convex/core/urls.js'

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
 * The render and the server utilities read the runtime config per request,
 * with the environment applied, so setting the names once at start is enough.
 * A Nitro plugin that uses nothing of the Nitro app, so the same file runs on
 * Nitro 2 and Nitro 3.
 */
export default function backendUrlPlugin(): void {
  const env = process.env
  const url = (env.NUXT_PUBLIC_CONVEX_URL || env.NUXT_PUBLIC_BACKEND_URL)?.trim().replace(/\/+$/, '')
  if (url) env.NUXT_PUBLIC_CONVEX_URL ||= url
  const site = env.NUXT_PUBLIC_BACKEND_SITE_URL?.trim().replace(/\/+$/, '')
  const twin = url ? siteFromCloudUrl(url) : null
  if (site) env.NUXT_PUBLIC_CONVEX_SITE_URL = site
  else if (twin) env.NUXT_PUBLIC_CONVEX_SITE_URL ||= twin
}
