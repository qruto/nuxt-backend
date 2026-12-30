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
const tunnel = defineEventHandler(event => event.req.method === 'POST' ? answerTunnel?.(event.req as Request) : undefined)

/**
 * Puts the tunnel ahead of everything that handles a request. Nitro runs the
 * files in an app's `server/middleware` before any handler a module adds, so
 * a middleware there that turns anonymous visitors away would refuse their
 * reports, and a security module would count them towards its rate limit.
 * The layers of Nitro 2's h3 app are the one place before both.
 */
export default function tunnelPlugin(nitroApp: { h3App: { stack: { route: string, handler: unknown }[] } }): void {
  nitroApp.h3App.stack.unshift({ route: '/', handler: tunnel })
}
