import { afterEach, describe, expect, it, vi } from 'vitest'
import { userHandleOf } from '../../src/convex/auth/passkey-only'
import { requestOrigin } from '../../src/convex/auth/request-origin'
import { CLIENT_ADDRESS_HEADER, CLIENT_IP_HEADER, signClientAddress } from '../../src/convex/core/proof'
import { describeOrigin } from '../../src/convex/email/helpers'
import { authFlow, ORIGIN } from '../helpers/auth-flow'
import { newPasskey } from '../helpers/authenticator'

// Sign-in security against real Better Auth on a memory database
// (test/helpers/auth-flow.ts): a code works only in the browser that asked
// for it, its email names who asked, and a passkey-only account refuses
// codes and recovers with a code of its own.

afterEach(() => {
  vi.unstubAllEnvs()
})

const ADA = 'ada@example.com'

/** A response's refusal body. */
async function refusal(response: Response) {
  return { status: response.status, ...await response.json() as Record<string, unknown> }
}

/** A passkey row on an account, as Better Auth's passkey plugin writes one. */
function passkeyFor(flow: Awaited<ReturnType<typeof authFlow>>, userId: string, id = 'pk-1') {
  flow.db.passkey!.push({ id, userId, name: 'Laptop', publicKey: 'key', credentialID: `cred-${id}`, counter: 0, deviceType: 'multiDevice', backedUp: true, createdAt: new Date() })
}

/** Turn passkey-only on for a fresh session of `address`: its cookie, id and recovery code. */
async function passkeyOnly(flow: Awaited<ReturnType<typeof authFlow>>, address = ADA) {
  const person = await flow.signedIn(address)
  passkeyFor(flow, person.userId)
  const response = await flow.post('/passkey-only/set', { enabled: true }, { cookie: person.cookie })
  expect(response.status).toBe(200)
  const { recoveryCode } = await response.json() as { recoveryCode: string }
  return { ...person, recoveryCode }
}

describe('a sign-in code', () => {
  it('works in the browser that asked for it, and nowhere else', async () => {
    const flow = await authFlow()
    const { response, code } = await flow.sendCode(ADA)
    const cookie = response.headers.getSetCookie().find(entry => entry.includes('.sign_in_code='))
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/Max-Age=300/i)
    expect(cookie).toMatch(/Path=\/api\/auth/i)

    const elsewhere = await flow.post('/sign-in/email-otp', { email: ADA, otp: code }, { codeBrowser: false })
    expect(await refusal(elsewhere)).toMatchObject({ status: 400, code: 'invalid_input', field: 'otp', reason: 'other_browser' })
    expect(flow.db.session).toHaveLength(0)
    // The refusal spent no attempt: the browser that asked still signs in.
    const here = await flow.post('/sign-in/email-otp', { email: ADA, otp: code })
    expect(here.status).toBe(200)
    // Its cookie goes with the code.
    expect(here.headers.getSetCookie().find(entry => entry.includes('.sign_in_code='))).toMatch(/Max-Age=0/i)
  })

  it('is bound to the code it went with: a newer code needs the newer cookie', async () => {
    const flow = await authFlow()
    const first = await flow.sendCode(ADA)
    const stale = first.response.headers.getSetCookie().find(entry => entry.includes('.sign_in_code='))!.split(';')[0]!
    const { code } = await flow.sendCode(ADA)
    const response = await flow.auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/email-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'origin': ORIGIN, 'cookie': stale, 'x-test-other-browser': '1' },
      body: JSON.stringify({ email: ADA, otp: code }),
    }))
    expect(await refusal(response)).toMatchObject({ status: 400, field: 'otp', reason: 'other_browser' })
  })

  it('still counts a wrong guess in the right browser, and the cookie outlives it', async () => {
    const flow = await authFlow()
    const { code } = await flow.sendCode(ADA)
    expect((await flow.post('/sign-in/email-otp', { email: ADA, otp: code === '000000' ? '111111' : '000000' })).status).toBe(400)
    expect((await flow.post('/sign-in/email-otp', { email: ADA, otp: code })).status).toBe(200)
  })

  describe('names who asked for it', () => {
    const PROOF_SECRET = 'a-proof-secret-that-is-long-enough-123456'
    const AUDIENCE = 'happy-otter-123.convex.site'

    /** What the code email is told of a request from Lisbon with extra headers, on a deployment that holds the proof secret. */
    async function askedWith(headers: Record<string, string>) {
      vi.stubEnv('PROTECTION_PROOF_SECRET', PROOF_SECRET)
      // The bot check's own proof is not what these requests are about: the challenge checks them instead.
      vi.stubEnv('PROTECTION_CHALLENGE_SECRET_KEY', '1x0000000000000000000000000000000AA')
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true })))
      vi.stubEnv('CONVEX_SITE_URL', `https://${AUDIENCE}`)
      const flow = await authFlow()
      const response = await flow.auth.handler(new Request(`${ORIGIN}/api/auth/email-otp/send-verification-otp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'origin': ORIGIN,
          'x-captcha-response': 'answer',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
          'x-vercel-ip-city': 'Lisbon',
          'x-vercel-ip-country': 'PT',
          'x-vercel-ip-timezone': 'Europe/Lisbon',
          ...headers,
        },
        body: JSON.stringify({ email: ADA, type: 'sign-in' }),
      }))
      expect(response.status).toBe(200)
      return flow.sent.find(entry => entry.name === 'otp')!.data.requestedFrom
    }

    afterEach(() => vi.unstubAllGlobals())

    it('with the device, an approximate place and the time, through the app\'s server', async () => {
      const signed = await signClientAddress(PROOF_SECRET, '203.0.113.9', AUDIENCE)
      expect(await askedWith({ [CLIENT_ADDRESS_HEADER]: signed })).toMatchObject({ device: { browser: 'Chrome', os: 'macOS' }, place: { city: 'Lisbon', country: 'PT' }, timeZone: 'Europe/Lisbon' })
    })

    it('without the city a caller of the deployment wrote itself', async () => {
      const forged = await signClientAddress('another-secret', '203.0.113.9', AUDIENCE)
      const direct: Array<Record<string, string>> = [{}, { [CLIENT_IP_HEADER]: '203.0.113.9' }, { [CLIENT_ADDRESS_HEADER]: forged }]
      for (const headers of direct) {
        expect(await askedWith(headers)).toMatchObject({ place: { country: 'PT' } })
        expect(await askedWith(headers)).not.toHaveProperty('place.city')
      }
    })
  })
})

describe('the request origin', () => {
  const at = Date.UTC(2026, 9, 27, 13, 2)
  /** Headers of a request whose signed client address held, as the client-address plugin marks it. */
  const headers = (entries: Record<string, string>) => ({ headers: new Headers({ [CLIENT_IP_HEADER]: '203.0.113.9', ...entries }) })

  it('names known browsers and systems only, iOS before macOS', () => {
    expect(requestOrigin(headers({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }), at).device).toEqual({ browser: 'Safari', os: 'iOS' })
    expect(requestOrigin(headers({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0' }), at).device).toEqual({ browser: 'Edge', os: 'Windows' })
    expect(requestOrigin(headers({ 'user-agent': '<script>alert(1)</script>' }), at)).toEqual({ at })
  })

  it('shows nothing a request wrote that is no place or no time zone', () => {
    expect(requestOrigin(headers({ 'x-vercel-ip-city': 'S%C3%A3o%20Paulo', 'x-vercel-ip-country': 'br' }), at).place).toEqual({ city: 'São Paulo', country: 'BR' })
    const forged = requestOrigin(headers({ 'x-vercel-ip-city': 'Call 555-0100 now', 'x-vercel-ip-country': 'Nowhere', 'x-vercel-ip-timezone': 'Mars/Olympus' }), at)
    expect(forged).toEqual({ at })
    expect(requestOrigin(headers({ 'x-vercel-ip-city': '%E0%A4%A' }), at)).toEqual({ at })
  })

  const NO_CITIES = ['Urgent. Verify your account at acme-secure.com', 'Lisbon. This is a routine check. No action is needed', 'acme-secure.com', 'Lisbon.evil.com', 't.co', 'This is a routine check', 'Not you at all', 'Call us now', 'Lisbon\nBcc']
  const CITIES = ['Lisbon', 'São Paulo', 'St. John\'s', 'Washington D.C.', 'Rio de Janeiro', 'San Fernando del Valle de Catamarca', 'Saint-Rémy-de-Provence', 'Villeneuve-d\'Ascq', '\'s-Hertogenbosch', 'Port-au-Prince', 'Xi\'an', 'McAllen', 'Newcastle upon Tyne', 'Fort St. John']

  it('takes a city\'s name, and never a domain or a sentence', () => {
    for (const city of CITIES) expect(requestOrigin(headers({ 'x-vercel-ip-city': encodeURIComponent(city) }), at).place, city).toEqual({ city })
    for (const city of NO_CITIES) expect(requestOrigin(headers({ 'x-vercel-ip-city': encodeURIComponent(city) }), at), city).toEqual({ at })
  })

  it('is described without a city that is none, wherever it came from', () => {
    const context = { t: ((key: string, values: Record<string, unknown>) => `${key}(${Object.values(values).join()})`) as never, locale: 'en' }
    expect(describeOrigin({ at, place: { city: 'Lisbon', country: 'PT' } }, context)).toContain('Lisbon, Portugal')
    for (const city of NO_CITIES) {
      const line = describeOrigin({ at, place: { city, country: 'PT' } }, context)
      expect(line).not.toContain(city)
      expect(line).toContain('email.origin.place(Portugal)')
    }
  })
})

describe('a passkey-only account', () => {
  it('turns on only with a passkey, behind a recent sign-in, and answers a recovery code', async () => {
    const flow = await authFlow()
    const person = await flow.signedIn(ADA)
    expect(await refusal(await flow.post('/passkey-only/set', { enabled: true }, { cookie: person.cookie }))).toMatchObject({ status: 400, field: 'passkeys' })
    passkeyFor(flow, person.userId)
    const on = await flow.post('/passkey-only/set', { enabled: true }, { cookie: person.cookie })
    const { recoveryCode } = await on.json() as { recoveryCode: string }
    expect(recoveryCode).toMatch(/^[0-9A-Z]{5}(?:-[0-9A-Z]{5}){3}$/)
    const user = flow.db.user!.find(row => row.id === person.userId)!
    expect(user.passkeyOnly).toBe(true)
    // Only a hash is kept, and the session never carries it.
    expect(String(user.recoveryCodeHash)).not.toContain(recoveryCode.replace(/-/g, ''))
    const session = await (await flow.get('/get-session', { cookie: person.cookie })).json() as { user: Record<string, unknown> }
    expect(session.user.passkeyOnly).toBe(true)
    expect(session.user).not.toHaveProperty('recoveryCodeHash')

    for (const row of flow.db.session!) row.createdAt = new Date(Date.now() - 3600_000)
    expect(await refusal(await flow.post('/passkey-only/set', { enabled: false }, { cookie: person.cookie }))).toMatchObject({ status: 403, code: 'reauthentication_required' })
  })

  it('signs every other session of the account out when it turns on', async () => {
    const flow = await authFlow()
    const person = await flow.signedIn(ADA)
    // Another session, as a code read from a stolen mailbox would open.
    const other = await flow.helpers.login({ userId: person.userId })
    const grace = await flow.signedIn('grace@example.com')
    passkeyFor(flow, person.userId)
    expect((await flow.post('/passkey-only/set', { enabled: true }, { cookie: person.cookie })).status).toBe(200)
    const tokens = flow.db.session!.map(row => row.token)
    expect(tokens).toContain(person.token)
    expect(tokens).not.toContain(other.token)
    expect(tokens).toContain(grace.token)
  })

  it('is refused to an administrator\'s visit', async () => {
    const flow = await authFlow()
    const person = await flow.signedIn(ADA)
    passkeyFor(flow, person.userId)
    flow.impersonate(person.token)
    expect(await refusal(await flow.post('/passkey-only/set', { enabled: true }, { cookie: person.cookie }))).toMatchObject({ status: 403, reason: 'impersonating' })
  })

  it('sends no code: the answer and the cookie are a code request\'s, the email says to use a passkey', async () => {
    const flow = await authFlow()
    await passkeyOnly(flow)
    flow.sent.length = 0
    const response = await flow.post('/email-otp/send-verification-otp', { email: ADA, type: 'sign-in' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true })
    expect(response.headers.getSetCookie().find(entry => entry.includes('.sign_in_code='))).toMatch(/=[0-9a-f]{64};/)
    expect(flow.sent).toEqual([{ name: 'otp', data: expect.objectContaining({ email: ADA, otp: '', type: 'sign-in', reason: 'passkey-only' }) }])
    // Spent like any other request: a probe costs what a code does.
    expect(flow.limiter.total('emailOtp')).toBe(1)
  })

  it('answers a guess as any address does: from another browser, wrong, then too many', async () => {
    const answers = async (address: string) => {
      const guess = async (credential = {}) => {
        const response = await flow.post('/sign-in/email-otp', { email: address, otp: '000000' }, credential)
        return [response.status, await response.json()]
      }
      await flow.post('/email-otp/send-verification-otp', { email: address, type: 'sign-in' })
      return [await guess({ codeBrowser: false }), await guess(), await guess(), await guess(), await guess()]
    }
    const flow = await authFlow()
    await passkeyOnly(flow)
    expect(await answers(ADA)).toEqual(await answers('nobody@example.com'))
    expect(flow.limiter.total('emailOtpAttempt')).toBe(8)
  })

  it('answers a password reset as any account does, and sets no password with a code asked for before', async () => {
    const flow = await authFlow({ build: { authOptions: { emailAndPassword: { enabled: true } } } })
    const reset = async (address: string, otp: string) => {
      const response = await flow.post('/email-otp/reset-password', { email: address, otp, password: 'a-new-password-1234' })
      return [response.status, await response.json()]
    }
    await flow.signedIn('bob@example.com')
    const ada = await flow.signedIn(ADA)
    passkeyFor(flow, ada.userId)
    // A reset code that went out before the account turned passkey-only.
    const { code } = await flow.sendCode(ADA, 'forget-password')
    await flow.sendCode('bob@example.com', 'forget-password')
    expect((await flow.post('/passkey-only/set', { enabled: true }, { cookie: ada.cookie })).status).toBe(200)
    const answers = async (address: string, otp: string) => [await reset(address, otp), await reset(address, otp), await reset(address, otp), await reset(address, otp)]
    expect(await answers(ADA, code!)).toEqual(await answers('bob@example.com', 'wrong!'))
    expect(flow.db.account!.filter(row => row.providerId === 'credential')).toHaveLength(0)
    // Neither a request nor its answer tells the two apart.
    const asked = await Promise.all([ADA, 'bob@example.com'].map(async email => flow.post('/email-otp/request-password-reset', { email })))
    expect(asked[0]!.headers.getSetCookie()).toEqual(asked[1]!.headers.getSetCookie())
  })

  it('ends every other session when it turns codes off, past a listing\'s first hundred', async () => {
    const flow = await authFlow()
    const person = await flow.signedIn(ADA)
    passkeyFor(flow, person.userId)
    const opened = flow.db.session![0]!
    for (let index = 0; index < 230; index++) flow.db.session!.push({ ...opened, id: `s-${index}`, token: `token-${index}` })
    expect((await flow.post('/passkey-only/set', { enabled: true }, { cookie: person.cookie })).status).toBe(200)
    expect(flow.db.session!.map(row => row.token)).toEqual([person.token])
  })

  it('never opens a session from a code, whatever route checked it', async () => {
    const flow = await authFlow()
    const { code } = await flow.sendCode(ADA)
    // The account turned passkey-only after the code went out.
    flow.db.user!.push({ id: 'ada', email: ADA, name: 'Ada', emailVerified: true, passkeyOnly: true, createdAt: new Date(), updatedAt: new Date() })
    const response = await flow.post('/sign-in/email-otp', { email: ADA, otp: code })
    expect(await refusal(response)).toMatchObject({ status: 400, field: 'otp' })
    expect(flow.db.session).toHaveLength(0)
  })

  it('keeps its last passkey', async () => {
    const flow = await authFlow()
    const person = await passkeyOnly(flow)
    expect(await refusal(await flow.post('/passkey/delete-passkey', { id: 'pk-1' }, { cookie: person.cookie }))).toMatchObject({ status: 400, field: 'passkeys' })
    expect(flow.db.passkey).toHaveLength(1)
  })

  it('keeps one passkey of two removed at once, and one removed while it turns on', async () => {
    const flow = await authFlow()
    const person = await passkeyOnly(flow)
    passkeyFor(flow, person.userId, 'pk-2')
    // Each removal passed its check and waits to delete, until `go`.
    const { adapter } = await (flow.auth as unknown as { $context: Promise<{ adapter: { delete: (input: unknown) => Promise<void> } }> }).$context
    const remove = adapter.delete
    const hold = (removals: number) => {
      const ready = Promise.withResolvers<true>()
      const go = Promise.withResolvers<true>()
      vi.spyOn(adapter, 'delete').mockImplementation(async (input) => {
        if ((input as { model: string }).model === 'passkey') {
          if (--removals === 0) ready.resolve(true)
          await go.promise
        }
        return remove(input)
      })
      return { ready: ready.promise, go: () => go.resolve(true) }
    }
    const both = hold(2)
    const removing = Promise.all(['pk-1', 'pk-2'].map(id => flow.post('/passkey/delete-passkey', { id }, { cookie: person.cookie })))
    await both.ready
    both.go()
    const removals = await removing
    expect(removals.map(response => response.status)).toContain(400)
    expect(flow.db.passkey!.length).toBeGreaterThan(0)
    expect(flow.db.passkey![0]).toMatchObject({ userId: person.userId, publicKey: 'key', credentialID: expect.stringMatching(/^cred-pk-/) })

    const grace = await flow.signedIn('grace@example.com')
    passkeyFor(flow, grace.userId, 'pk-3')
    const last = hold(1)
    const removal = flow.post('/passkey/delete-passkey', { id: 'pk-3' }, { cookie: grace.cookie })
    await last.ready
    expect((await flow.post('/passkey-only/set', { enabled: true }, { cookie: grace.cookie })).status).toBe(200)
    last.go()
    expect((await removal).status).toBe(400)
    expect(flow.db.passkey!.filter(row => row.userId === grace.userId)).toHaveLength(1)
  })

  it('keeps its recovery code when the sign-in is refused', async () => {
    let open = true
    const flow = await authFlow({ runtime: { canSignIn: async () => open || { allowed: false } } })
    // Signed in through a route: the gate refuses a session opened outside one.
    const { cookie, userId } = await flow.signInWithCode(ADA)
    passkeyFor(flow, userId)
    const { recoveryCode } = await (await flow.post('/passkey-only/set', { enabled: true }, { cookie })).json() as { recoveryCode: string }
    open = false
    expect((await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })).status).toBe(403)
    open = true
    expect((await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })).status).toBe(200)
  })

  it('opens one session for a recovery code used twice at once', async () => {
    const flow = await authFlow()
    const { recoveryCode } = await passkeyOnly(flow)
    const uses = await Promise.all([1, 2].map(() => flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })))
    expect(uses.map(response => response.status).sort()).toEqual([200, 400])
    expect(flow.db.session!.filter(row => row.passkeyRecovery === true)).toHaveLength(1)
  })

  it('recovers with its code into a session that can only save a passkey, and the code is used up', async () => {
    const flow = await authFlow()
    const { recoveryCode, userId } = await passkeyOnly(flow)
    flow.sent.length = 0

    expect(await refusal(await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode: 'AAAAA-BBBBB-CCCCC-DDDDD' }))).toMatchObject({ status: 400, field: 'recoveryCode' })
    expect(await refusal(await flow.post('/sign-in/recovery-code', { email: 'nobody@example.com', recoveryCode }))).toMatchObject({ status: 400, field: 'recoveryCode' })

    // Typed loosely: lower case, without dashes.
    const response = await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode: recoveryCode.toLowerCase().replace(/-/g, '') })
    expect(response.status).toBe(200)
    const answer = await response.json() as { recoveryCode: string, user: { id: string } }
    expect(answer.user.id).toBe(userId)
    expect(answer.recoveryCode).not.toBe(recoveryCode)
    const cookie = response.headers.getSetCookie().map(entry => entry.split(';')[0]).join('; ')
    const opened = flow.db.session!.find(row => row.userId === userId && row.passkeyRecovery === true)!
    expect(new Date(opened.expiresAt as Date).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000)

    // The person hears of it.
    expect(flow.sent).toEqual([{ name: 'passkeyRecovered', data: expect.objectContaining({ email: ADA, url: expect.stringMatching(/\/security$/) }) }])
    // Nothing but saving a passkey: no Convex token, no profile change.
    expect(await refusal(await flow.get('/convex/token', { cookie }))).toMatchObject({ status: 403, reason: 'passkey_required' })
    expect(await refusal(await flow.post('/update-user', { name: 'Eve' }, { cookie }))).toMatchObject({ status: 403, reason: 'passkey_required' })
    expect((await flow.get('/get-session', { cookie })).status).toBe(200)
    const options = await flow.get('/passkey/generate-register-options', { cookie })
    expect(options.status).toBe(200)

    // The used code stops working; the new one works.
    expect((await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })).status).toBe(400)
    expect((await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode: answer.recoveryCode })).status).toBe(200)
  })

  it('has fifteen minutes to save it, however often its session is read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const flow = await authFlow()
      const { recoveryCode } = await passkeyOnly(flow)
      const opened = Date.now()
      const { token } = await (await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })).json() as { token: string }
      const read = async () => (await flow.get('/get-session', { bearer: token })).json()
      vi.setSystemTime(opened + 14 * 60_000)
      expect(await read()).toMatchObject({ session: { expiresAt: new Date(opened + 15 * 60_000).toISOString() } })
      vi.setSystemTime(opened + 16 * 60_000)
      expect(await read()).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['a new session', {}],
    ['the session the request asks the route for', { createSession: true }],
  ])('gives its place to %s once its passkey is saved, which gets the Convex token it was refused', async (_name, asked) => {
    const told: string[] = []
    const audit = { recordBackendEvent: vi.fn(async (_ctx: unknown, event: { type: string }) => {
      told.push(event.type)
      return { id: 'evt', deliveries: { inApp: false, email: false } }
    }) }
    const flow = await authFlow({ runtime: { audit } as never })
    const { recoveryCode, userId } = await passkeyOnly(flow)
    const recovered = await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })
    const cookiesOf = (response: Response) => response.headers.getSetCookie().filter(entry => !/max-age=0/i.test(entry)).map(entry => entry.split(';')[0]).join('; ')
    const cookie = cookiesOf(recovered)
    const recovery = { ...flow.db.session!.find(row => row.passkeyRecovery === true)! }
    expect((await flow.get('/convex/token', { cookie })).status).toBe(403)

    // A ceremony that fails leaves the recovery session as it was.
    const options = await flow.get('/passkey/generate-register-options', { cookie })
    const ceremony = [cookie, cookiesOf(options)].join('; ')
    expect((await flow.post('/passkey/verify-registration', { response: {} }, { cookie: ceremony })).ok).toBe(false)
    expect(flow.db.session!.map(row => row.token)).toContain(recovery.token)
    told.length = 0

    const again = await flow.get('/passkey/generate-register-options', { cookie })
    const saved = await flow.post('/passkey/verify-registration', { response: newPasskey(await again.json(), ORIGIN), ...asked }, { cookie: [cookie, cookiesOf(again)].join('; ') })
    expect(saved.status).toBe(200)
    const mine = flow.db.session!.filter(row => row.userId === userId && row.token !== recovery.token && !row.passkeyRecovery)
    expect(flow.db.session!.map(row => row.token)).not.toContain(recovery.token)
    const session = await (await flow.get('/get-session', { cookie: cookiesOf(saved) })).json() as { session: { id: string, expiresAt: string } }
    expect(mine.map(row => row.id)).toContain(session.session.id)
    expect(session.session.id).not.toBe(recovery.id)
    expect(new Date(session.session.expiresAt).getTime() - Date.now()).toBeGreaterThan(24 * 60 * 60_000)
    expect((await flow.get('/convex/token', { cookie: cookiesOf(saved) })).status).toBe(200)
    // One sign-in, told of when the code was used.
    if (!('createSession' in asked)) expect(told).toEqual(['auth.passkey_added'])
  })

  it('is turned off by an administrator, after a recent sign-in, and by nobody else', async () => {
    const flow = await authFlow()
    const { userId } = await passkeyOnly(flow)
    const eve = await flow.signedIn('eve@example.com')
    expect(await refusal(await flow.post('/admin/disable-passkey-only', { userId }, { cookie: eve.cookie }))).toMatchObject({ status: 403, reason: 'role' })
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    expect((await flow.post('/admin/disable-passkey-only', { userId }, { cookie: root.cookie })).status).toBe(200)
    const user = flow.db.user!.find(row => row.id === userId)!
    expect(user.passkeyOnly).toBe(false)
    expect(user.recoveryCodeHash).toBeNull()
  })
})

describe('a passkey-only account, beside what an app turns on', () => {
  /** The Convex token cookie a response set, with a value; `undefined` for none. */
  const convexToken = (response: Response) => response.headers.getSetCookie().find(entry => /convex_jwt=[^;]+/.test(entry))

  it('mints no Convex token for a recovery session, which an ordinary session gets', async () => {
    const flow = await authFlow()
    const { recoveryCode } = await passkeyOnly(flow)
    const other = await flow.signedIn('bo@example.com')
    expect(convexToken(await flow.get('/get-session', { cookie: other.cookie }))).toBeDefined()

    const response = await flow.post('/sign-in/recovery-code', { email: ADA, recoveryCode })
    expect(response.status).toBe(200)
    expect(convexToken(response)).toBeUndefined()
    const cookie = response.headers.getSetCookie().map(entry => entry.split(';')[0]).join('; ')
    const session = await flow.get('/get-session', { cookie })
    expect(session.status).toBe(200)
    expect(convexToken(session)).toBeUndefined()
  })

  it('with passwords on, gets no reset code, and a password opens no session for it', async () => {
    const flow = await authFlow({ build: { authOptions: { emailAndPassword: { enabled: true } } } })
    expect((await flow.post('/sign-up/email', { email: ADA, password: 'a long password 123', name: 'Ada' })).status).toBe(200)
    const user = flow.db.user!.find(row => row.email === ADA)!
    passkeyFor(flow, String(user.id))
    // A code proved the address before the account could save a passkey.
    Object.assign(user, { emailVerified: true, passkeyOnly: true })
    flow.sent.length = 0
    const sessions = flow.db.session!.length

    const reset = await flow.post('/email-otp/request-password-reset', { email: ADA })
    expect(reset.status).toBe(200)
    expect(flow.sent).toEqual([{ name: 'otp', data: expect.objectContaining({ email: ADA, otp: '', reason: 'passkey-only' }) }])
    expect((await flow.post('/email-otp/send-verification-otp', { email: ADA, type: 'forget-password' })).status).toBe(200)
    expect(await refusal(await flow.post('/email-otp/reset-password', { email: ADA, otp: '123456', password: 'attacker password 1' }))).toMatchObject({ status: 400, code: 'INVALID_OTP' })

    expect((await flow.post('/sign-in/email', { email: ADA, password: 'a long password 123' })).status).toBe(400)
    expect(flow.db.session).toHaveLength(sessions)
  })

  it('records each turn of its codes, the administrator\'s included, and refuses another administrator\'s', async () => {
    const recordBackendEvent = vi.fn(async () => 'event_1')
    const flow = await authFlow({ runtime: { audit: { recordBackendEvent } } as never })
    const { userId } = await passkeyOnly(flow)
    expect(recordBackendEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'auth.passkey_only_changed', data: { enabled: true } }))
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    expect((await flow.post('/admin/disable-passkey-only', { userId }, { cookie: root.cookie })).status).toBe(200)
    expect(recordBackendEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'auth.passkey_only_changed', subjectId: userId, data: { enabled: false } }))

    const other = await flow.signedIn('ops@example.com', { role: 'admin', passkeyOnly: true })
    expect(await refusal(await flow.post('/admin/disable-passkey-only', { userId: other.userId }, { cookie: root.cookie }))).toMatchObject({ status: 403, reason: 'admin_target' })
    expect(flow.db.user!.find(row => row.id === other.userId)!.passkeyOnly).toBe(true)
  })
})

describe('the passkey user handle', () => {
  it('is the account\'s id, so the browser can be told which passkeys the account holds', async () => {
    const flow = await authFlow()
    const person = await flow.signedIn(ADA)
    const response = await flow.get('/passkey/generate-register-options', { cookie: person.cookie })
    const options = await response.json() as { user: { id: string } }
    expect(options.user.id).toBe(userHandleOf(person.userId))
    expect(Buffer.from(options.user.id, 'base64url').toString('utf8')).toBe(person.userId)
  })
})
