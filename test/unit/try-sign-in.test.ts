import { createApp, toWebHandler } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signInEnv } from '../../scripts/try/kit.mjs'
import { PEOPLE } from '../../templates/panels/backend/samplePeople'
import { CODE_ROUTE, ONE_CLICK } from '../../scripts/try/layer/modules/try-kit/runtime/route'
import { codeIn, createCodeHandler } from '../../scripts/try/layer/modules/try-kit/runtime/sign-in'

// "Sign in as" in the try kit: the page asks for a code as any visitor does,
// and the dev server reads it from the local deployment's log. It answers a
// page of the site, for three people of Panels' sample data, on this machine alone.

const OWNER = PEOPLE.find(({ key }) => key === 'owner')!.email
const SENT_AT = 1_798_470_520_500

/** The log's line for a code, as a local deployment prints it, sent `after` milliseconds past SENT_AT. */
const echoed = (email: string, code: string, after = 0) => ({
  timestamp: (SENT_AT + after) / 1000,
  logLines: [`[WARN] '[nuxt-backend] auth.otp_echo: Email OTP (sign-in) for ${email}: ${code}'`],
})

const log = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubGlobal('fetch', log)
})
afterEach(() => {
  log.mockReset()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/** One request to the endpoint, from a page at `origin`. */
async function ask(body: unknown, { dev = true, origin = 'http://localhost:3000', method = 'POST', passedOn = '' } = {}) {
  const handler = createCodeHandler({ emails: [OWNER], log: () => ({ url: 'http://127.0.0.1:3210', adminKey: 'local|key' }), dev })
  return await toWebHandler(createApp().use(CODE_ROUTE, handler))(new Request(`http://localhost:3000${CODE_ROUTE}`, {
    method,
    headers: { 'content-type': 'application/json', origin, 'host': 'localhost:3000', ...(passedOn ? { 'x-forwarded-for': passedOn } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  }))
}

describe('the code in the log', () => {
  it('is the newest one sent to the address since the page asked', () => {
    const page = { newCursor: 1, entries: [echoed(OWNER, '111111', -60_000), echoed(OWNER, '222222', 10), echoed('delivered+other@resend.dev', '333333', 20), { timestamp: SENT_AT / 1000 + 1 }] }
    expect(codeIn(page, OWNER, SENT_AT)).toBe('222222')
    expect(codeIn(page, OWNER, SENT_AT + 1_000)).toBeNull()
    expect(codeIn(page, 'delivered+nobody@resend.dev', 0)).toBeNull()
  })
})

describe('the code endpoint', () => {
  it('reads the log on until the code shows up, with the deployment\'s own key', async () => {
    log.mockResolvedValueOnce(Response.json({ newCursor: 7, entries: [] }))
    log.mockResolvedValueOnce(Response.json({ newCursor: 8, entries: [echoed(OWNER, '424242')] }))
    const response = await ask({ email: OWNER, since: SENT_AT })
    expect(await response.json()).toEqual({ code: '424242' })
    expect(log.mock.calls.map(([url]) => url)).toEqual(['http://127.0.0.1:3210/api/stream_function_logs?cursor=0', 'http://127.0.0.1:3210/api/stream_function_logs?cursor=7'])
    expect(log.mock.calls[0]![1].headers).toEqual({ authorization: 'Convex local|key' })
  })

  it('refuses outside a dev server, a page of another site, and an address that is not one of the three', async () => {
    expect((await ask({ email: OWNER }, { dev: false })).status).toBe(404)
    expect((await ask({ email: OWNER }, { method: 'GET' })).status).toBe(405)
    expect((await ask({ email: OWNER }, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await ask({ email: 'delivered+someone@resend.dev' })).status).toBe(422)
    vi.stubEnv('NODE_ENV', 'production')
    expect((await ask({ email: OWNER })).status).toBe(404)
    expect(log).not.toHaveBeenCalled()
  })

  it('answers through a proxy on this machine, and refuses another machine behind one', async () => {
    log.mockImplementation(async () => Response.json({ newCursor: 1, entries: [echoed(OWNER, '424242')] }))
    for (const passedOn of ['127.0.0.1', '::1', '::ffff:127.0.0.1, ::1']) expect((await ask({ email: OWNER, since: SENT_AT }, { passedOn })).status, passedOn).toBe(200)
    log.mockClear()
    for (const passedOn of ['192.168.1.20', '127.0.0.1, ::ffff:192.168.1.20', '10.127.0.1']) expect((await ask({ email: OWNER, since: SENT_AT }, { passedOn })).status, passedOn).toBe(403)
    expect(log).not.toHaveBeenCalled()
  })

  it('says so when the log refuses the key, or no deployment answers', async () => {
    log.mockResolvedValueOnce(new Response('no', { status: 403 }))
    expect((await ask({ email: OWNER, since: SENT_AT })).status).toBe(504)
    log.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect((await ask({ email: OWNER, since: SENT_AT })).status).toBe(504)
  })
})

describe('where one click signs in', () => {
  const local = { CONVEX_DEPLOYMENT: 'anonymous:anonymous-agent', CONVEX_URL: 'http://127.0.0.1:3210' }

  it('is an app served to this machine alone, with the key of its own local deployment', () => {
    const given = { TRY_KIT_DEPLOYMENT_URL: 'http://127.0.0.1:3210', TRY_KIT_ADMIN_KEY: 'local|key' }
    expect(signInEnv('http://localhost:3000', local, 'local|key')).toEqual(given)
    expect(signInEnv('https://panels.localhost', local, 'local|key')).toEqual(given)
    for (const served of ['https://panels.local', 'https://box.tail1234.ts.net', 'http://192.168.1.20:3000', 'https://localhost.example.com']) {
      expect(signInEnv(served, local, 'local|key'), served).toEqual({})
    }
    expect(signInEnv('http://localhost:3000', local, null)).toEqual({})
  })

  it('signs in the sample data\'s owner, member and admin, never one who has a passkey only', () => {
    const people = ONE_CLICK.map(key => PEOPLE.find(each => each.key === key))
    expect(people.every(person => person && !person.passkeyOnly)).toBe(true)
  })
})
