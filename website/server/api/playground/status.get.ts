import { defineEventHandler, setResponseHeader } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { backendLive } from '../../../shared/backend-probe'

// Whether the playground's deployment answers: the header's Playground LED.
// It asks Better Auth's own `GET /api/auth/ok` on the deployment's HTTP
// actions (shared/backend-probe.ts, the probe the offline middleware runs
// too), so a deployment with the app's functions on it reads live, and one
// that is down, paused or empty does not. One upstream request a minute
// per server instance, whatever the traffic. The edge may serve an answer up
// to a minute past its age while it asks again (`stale-while-revalidate=60`),
// and nothing else does: this server never answers with an older one, so a
// playground that went down long ago is not shown as live.
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'public, s-maxage=60, stale-while-revalidate=60')
  const { siteUrl } = (useRuntimeConfig(event).public.convex ?? {}) as { siteUrl?: string }
  return { live: siteUrl ? await backendLive(siteUrl, $fetch as never) : false }
})
