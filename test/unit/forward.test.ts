import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forwardToBackend } from '../../src/runtime/server/forward'

// The app's own address in front of the backend's (src/runtime/server/forward.ts):
// what a program sends reaches the backend as it came, but for what belongs
// to a browser or to the connection, and the answer comes back the same way.

const site = vi.hoisted(() => ({ url: 'https://happy-otter-123.convex.site' as string | undefined }))
vi.mock('nuxt/server', () => ({
  defineEventHandler: (handler: unknown) => handler,
  useRuntimeConfig: () => ({ public: { convex: { siteUrl: site.url } } }),
}))

const backend = vi.fn<typeof fetch>()

beforeEach(() => {
  site.url = 'https://happy-otter-123.convex.site'
  backend.mockReset().mockImplementation(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', backend)
  vi.stubEnv('NUXT_PUBLIC_CONVEX_SITE_URL', undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** Hand on a request to the app. */
const forward = (path: string, init?: RequestInit) => forwardToBackend({ req: new Request(`https://app.example${path}`, init) } as Parameters<typeof forwardToBackend>[0])

/** What the backend received. */
function received() {
  const [url, init] = backend.mock.calls.at(-1)!
  return { url, ...init, headers: new Headers(init?.headers), body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : null }
}

describe('a request handed on', () => {
  it('goes to the same path and query on the backend, with its method, its body and the headers of the call', async () => {
    await forward('/api/v1/strips?cursor=a%20b', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer key', 'Idempotency-Key': 'once', 'Content-Type': 'application/json', 'Mcp-Method': 'tools/call' },
      body: '{"title":"One"}',
    })
    const { url, method, headers, body, redirect } = received()
    expect(url).toBe('https://happy-otter-123.convex.site/api/v1/strips?cursor=a%20b')
    expect(method).toBe('POST')
    expect(body).toBe('{"title":"One"}')
    expect(Object.fromEntries(headers)).toEqual({ 'authorization': 'Bearer key', 'idempotency-key': 'once', 'content-type': 'application/json', 'mcp-method': 'tools/call' })
    expect(redirect, 'a redirect is the caller\'s to follow').toBe('manual')
  })

  it('leaves the browser\'s cookies behind, and what a proxy said about the connection', async () => {
    await forward('/mcp', { headers: { 'Cookie': 'better-auth.session_token=s', 'X-Forwarded-For': '203.0.113.7', 'X-Forwarded-Host': 'evil.example', 'X-Real-IP': '203.0.113.7', 'Forwarded': 'for=203.0.113.7', 'Accept': 'text/event-stream' } })
    expect(Object.fromEntries(received().headers)).toEqual({ accept: 'text/event-stream' })
    expect(received().body).toBeNull()
  })

  it('takes a site URL that ends with a slash', async () => {
    site.url = 'https://happy-otter-123.convex.site/'
    await forward('/mcp')
    expect(received().url).toBe('https://happy-otter-123.convex.site/mcp')
  })
})

describe('the answer', () => {
  it('comes back with its status, its body and its headers', async () => {
    backend.mockResolvedValue(new Response('{"error":"rate_limited"}', { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '12', 'WWW-Authenticate': 'Bearer', 'Idempotent-Replayed': 'true' } }))
    const answer = await forward('/mcp')
    expect(answer.status).toBe(429)
    expect(await answer.text()).toBe('{"error":"rate_limited"}')
    expect(Object.fromEntries(answer.headers)).toEqual({ 'content-type': 'application/json', 'retry-after': '12', 'www-authenticate': 'Bearer', 'idempotent-replayed': 'true' })
  })

  it('sets no cookie on the app\'s domain, and drops what described the connection to the backend', async () => {
    backend.mockResolvedValue(new Response('{}', { headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'a=b', 'Content-Encoding': 'br', 'Content-Length': '99', 'Strict-Transport-Security': 'max-age=1', 'Server': 'x', 'Alt-Svc': 'h3' } }))
    expect(Object.fromEntries((await forward('/mcp')).headers)).toEqual({ 'content-type': 'application/json' })
  })

  it('passes an answer without a body on', async () => {
    backend.mockResolvedValue(new Response(null, { status: 202 }))
    const answer = await forward('/mcp', { method: 'POST', body: '{}' })
    expect(answer.status).toBe(202)
    expect(await answer.text()).toBe('')
  })

  it('is the app\'s own, to try again later, when the backend can\'t be reached or isn\'t known', async () => {
    backend.mockRejectedValue(new TypeError('fetch failed'))
    const unreachable = await forward('/mcp')
    expect(unreachable.status).toBe(502)
    expect(unreachable.headers.get('retry-after')).toBe('30')
    expect(unreachable.headers.get('cache-control')).toBe('no-store')
    expect(unreachable.headers.get('content-type')).toBe('application/problem+json')
    expect(await unreachable.json()).toEqual({ title: 'Bad Gateway', status: 502, detail: expect.any(String), code: 'unavailable', error: 'unavailable' })
    site.url = undefined
    expect(await (await forward('/mcp')).json()).toMatchObject({ title: 'Service Unavailable', status: 503, code: 'unavailable' })
  })
})
