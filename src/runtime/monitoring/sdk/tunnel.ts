// Answers the browser's reports on the managed tunnel, as a request of the
// app: the package's server start leaves them to it (`intercept: false`,
// ./start-server.ts). The SDK's own answer comes before the app's request
// handler runs, so a Vercel function never learns that the request is over
// and stays open until its time limit, five minutes for each report.
// Registered only where the tunnel is (src/nuxt/monitoring.ts).
import * as Sentry from '@sentry/nuxt'
import { defineEventHandler } from 'nuxt/server'

/** `handleTunnelRequestIfMatched`: on the server's SDK, which the types the browser shares leave out. */
const { handleTunnelRequestIfMatched: answerTunnel } = Sentry as unknown as {
  handleTunnelRequestIfMatched?: (request: Request) => Promise<Response> | undefined
}

/** Forward a report posted to the tunnel's path to the ingest; any other request goes on to the app. */
export default defineEventHandler(event => event.req.method === 'POST' ? answerTunnel?.(event.req as Request) : undefined)
