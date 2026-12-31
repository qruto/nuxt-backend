import { defineEventHandler, type RequestEvent } from 'nuxt/server'
import { readSiteUrl } from './site-url'

// Paths other programs call on the app's own address and the backend
// answers (src/nuxt/program-paths.ts): the endpoint of people's AI
// assistants with its sign-in, and the app's API. The app hands the request on as it came and
// hands the answer back, so a person only ever sees the app's own domain.
//
// Nothing of a browser's session goes along: a program signs in with the
// `Authorization` header it sends.

/** Request headers that stay here: the person's cookies, what belongs to this connection, and what a proxy in front said about it. */
const OWN_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  'cookie', 'host', 'content-length', 'accept-encoding', 'forwarded', 'x-real-ip',
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect',
])

/** Answer headers that stay here: what belongs to the connection to the backend, or was undone when its body was read. */
const OWN_ANSWER_HEADERS: ReadonlySet<string> = new Set([
  'set-cookie', 'content-encoding', 'content-length', 'alt-svc', 'server', 'strict-transport-security',
  'connection', 'keep-alive', 'trailer', 'transfer-encoding', 'upgrade',
])

/** The headers but the ones that stay here. */
function without(headers: Headers, own: ReadonlySet<string>): Headers {
  return new Headers([...headers].filter(([name]) => !own.has(name) && !name.startsWith('x-forwarded-')))
}

/** HTTP's names for the two answers of the app's own. */
const TITLES = { 502: 'Bad Gateway', 503: 'Service Unavailable' } as const

/** An answer of the app's own, when the backend gave none: a problem document (RFC 9457) an API's client reads `code` of, and an OAuth or MCP one `error`. */
function unanswered(status: keyof typeof TITLES): Response {
  const problem = { title: TITLES[status], status, detail: 'The backend can\'t be reached right now. Try again shortly.', code: 'unavailable', error: 'unavailable' }
  return Response.json(problem, { status, headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store', 'Retry-After': '30' } })
}

/** The backend's answer to this request, at the same path. */
export async function forwardToBackend(event: Pick<RequestEvent, 'req'>): Promise<Response> {
  const siteUrl = readSiteUrl()
  if (!siteUrl) return unanswered(503)
  const { method, url, headers } = event.req
  const { pathname, search } = new URL(url)
  const body = method === 'GET' || method === 'HEAD' ? undefined : await event.req.arrayBuffer()
  try {
    // fallow-ignore-next-line security-sinks -- the host is the deployment site URL from runtime config; the caller picks only the path below it, on the routes registered for this handler; verified 2026-12-31
    const answer = await fetch(`${siteUrl.replace(/\/+$/, '')}${pathname}${search}`, { method, headers: without(headers, OWN_REQUEST_HEADERS), body, redirect: 'manual' })
    return new Response(answer.body, { status: answer.status, headers: without(answer.headers, OWN_ANSWER_HEADERS) })
  }
  catch {
    return unanswered(502)
  }
}

export default defineEventHandler(event => forwardToBackend(event))
