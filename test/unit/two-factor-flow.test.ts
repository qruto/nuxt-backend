import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBackendError } from '#hub/errors'
import { authFlow, ORIGIN } from '../helpers/auth-flow'
import { appCode, secretOf } from '../helpers/totp'

// The authenticator app on a Better Auth app, through its routes: turned on
// after a recent sign-in, asked for after every sign-in code (never after a
// passkey, a second factor of its own), and turned off again.

afterEach(() => {
  vi.unstubAllEnvs()
})

const ADA = 'ada@example.com'

/** The cookies an answer set, as the next request's `Cookie` header, merged over `jar`. */
function cookiesOf(response: Response, jar = ''): string {
  const pairs = new Map(jar.split('; ').filter(Boolean).map(pair => [pair.split('=')[0]!, pair]))
  for (const entry of response.headers.getSetCookie()) {
    const pair = entry.split(';')[0]!
    const name = pair.split('=')[0]!
    if (/max-age=0/i.test(entry)) pairs.delete(name)
    else pairs.set(name, pair)
  }
  return [...pairs.values()].join('; ')
}

/** Turn the app on for a signed-in session: its link, its backup codes and the session's cookie after it. */
async function turnOn(flow: Awaited<ReturnType<typeof authFlow>>, cookie: string) {
  const enabled = await flow.post('/two-factor/enable', {}, { cookie })
  expect(enabled.status).toBe(200)
  const { totpURI, backupCodes } = await enabled.json() as { totpURI: string, backupCodes: string[] }
  const secret = secretOf(totpURI)
  const verified = await flow.post('/two-factor/verify-totp', { code: appCode(secret) }, { cookie })
  expect(verified.status).toBe(200)
  return { secret, backupCodes, cookie: cookiesOf(verified, cookie) }
}

/** What is told of a sign-in: the trail's events, and `device` for each check of its device. */
function telling() {
  const told: string[] = []
  const runtime = {
    audit: {
      recordBackendEvent: async (_ctx: unknown, event: { type: string }) => {
        told.push(event.type)
        return { id: 'evt', deliveries: { inApp: false, email: false } }
      },
      forgetSubject: async () => {},
    },
    devices: async () => {
      told.push('device')
      return { alert: false, email: false }
    },
  } as unknown as NonNullable<Parameters<typeof authFlow>[0]>['runtime']
  return { told, runtime }
}

describe('the authenticator app', () => {
  it('is waited for before the trail and the new-device check tell of a sign-in, but not on a trusted browser', async () => {
    const { told, runtime } = telling()
    const flow = await authFlow({ runtime })
    const { cookie } = await flow.signInWithCode(ADA)
    const { secret } = await turnOn(flow, cookie)
    told.length = 0
    const first = await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code })
    expect(told).toEqual([])
    const trusted = await flow.post('/two-factor/verify-totp', { code: appCode(secret), trustDevice: true }, { cookie: cookiesOf(first) })
    expect(told.sort()).toEqual(['auth.signed_in', 'device'])

    told.length = 0
    const browser = cookiesOf(trusted).split('; ').filter(pair => pair.includes('trust_device')).join('; ')
    await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code }, { cookie: browser })
    expect(told.sort()).toEqual(['auth.signed_in', 'device'])
  })

  it('is on the trail when it is turned on and off, and neither is a sign-in', async () => {
    const { told, runtime } = telling()
    const flow = await authFlow({ runtime })
    const { cookie } = await flow.signInWithCode(ADA)
    told.length = 0
    const { cookie: on, secret } = await turnOn(flow, cookie)
    expect(told.filter(type => type !== 'device')).toEqual(['auth.two_factor_changed'])
    // The app's code again, with the app on already: a check, no change.
    expect((await flow.post('/two-factor/verify-totp', { code: appCode(secret) }, { cookie: on })).status).toBe(200)
    expect((await flow.post('/two-factor/disable', {}, { cookie: on })).status).toBe(200)
    expect(told.filter(type => type !== 'device')).toEqual(['auth.two_factor_changed', 'auth.two_factor_changed'])
  })

  it('opens no session from a step a sign-in reached before the account went passkey-only, and still turns on there', async () => {
    const flow = await authFlow()
    const { cookie, userId } = await flow.signInWithCode(ADA)
    const { secret, cookie: home } = await turnOn(flow, cookie)
    const challenge = cookiesOf(await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code }))
    flow.db.passkey!.push({ id: 'pk-1', userId, name: 'Laptop', publicKey: 'key', credentialID: 'cred-1', counter: 0, deviceType: 'multiDevice', backedUp: true, createdAt: new Date() })
    expect((await flow.post('/passkey-only/set', { enabled: true }, { cookie: home })).status).toBe(200)
    const refused = await flow.post('/two-factor/verify-totp', { code: appCode(secret) }, { cookie: challenge })
    expect(refused.status).toBe(400)
    expect(flow.db.session).toHaveLength(1)
    const off = await flow.post('/two-factor/disable', {}, { cookie: home })
    await turnOn(flow, cookiesOf(off, home))
    expect(flow.db.user!.find(row => row.id === userId)).toMatchObject({ twoFactorEnabled: true, passkeyOnly: true })
  })

  it('turns on without a password, then a sign-in code opens no session until the app\'s code', async () => {
    const flow = await authFlow()
    const { cookie, userId } = await flow.signInWithCode(ADA)
    const { secret } = await turnOn(flow, cookie)
    expect(flow.db.user!.find(row => row.id === userId)).toMatchObject({ twoFactorEnabled: true })

    const { code } = await flow.sendCode(ADA)
    const first = await flow.post('/sign-in/email-otp', { email: ADA, otp: code })
    expect(await first.json()).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['totp'] })
    expect(first.headers.getSetCookie().some(entry => /session_token=[^;]+/.test(entry) && !/max-age=0/i.test(entry))).toBe(false)
    const challenge = cookiesOf(first)

    const wrong = await flow.post('/two-factor/verify-totp', { code: '000000' }, { cookie: challenge })
    expect(wrong.status).toBe(401)
    const right = await flow.post('/two-factor/verify-totp', { code: appCode(secret) }, { cookie: challenge })
    expect(right.status).toBe(200)
    const session = await (await flow.get('/get-session', { cookie: cookiesOf(right) })).json() as { user: { id: string }, session: { signInMethod?: string } }
    expect(session.user.id).toBe(userId)
    expect(session.session.signInMethod).toBe('email-otp')
  })

  it('takes a backup code in the app\'s place, once', async () => {
    const flow = await authFlow()
    const { cookie } = await flow.signInWithCode(ADA)
    const { backupCodes } = await turnOn(flow, cookie)
    const signIn = async () => {
      const { code } = await flow.sendCode(ADA)
      return cookiesOf(await flow.post('/sign-in/email-otp', { email: ADA, otp: code }))
    }
    expect((await flow.post('/two-factor/verify-backup-code', { code: backupCodes[0] }, { cookie: await signIn() })).status).toBe(200)
    expect((await flow.post('/two-factor/verify-backup-code', { code: backupCodes[0] }, { cookie: await signIn() })).status).toBe(401)
  })

  it('needs a recent sign-in to turn on, and is refused to an administrator visiting the account', async () => {
    const flow = await authFlow()
    const stale = await flow.signedIn(ADA)
    // A session opened outside a sign-in route has no recent sign-in to show.
    for (const row of flow.db.session!) row.createdAt = new Date(Date.now() - 60 * 60_000)
    const refused = await flow.post('/two-factor/enable', {}, { cookie: stale.cookie })
    expect(refused.status).toBe(403)
    expect(getBackendError({ error: { ...await refused.json() as object, status: 403 } })).toMatchObject({ code: 'reauthentication_required' })

    const visited = await flow.signInWithCode('bob@example.com', 'Bob')
    flow.impersonate(visited.token)
    expect((await flow.post('/two-factor/enable', {}, { cookie: visited.cookie })).status).toBe(403)
  })

  it('skips the step on a browser the person trusted, and only there', async () => {
    const flow = await authFlow()
    const { cookie } = await flow.signInWithCode(ADA)
    const { secret } = await turnOn(flow, cookie)
    const first = await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code })
    const trusted = await flow.post('/two-factor/verify-totp', { code: appCode(secret), trustDevice: true }, { cookie: cookiesOf(first) })
    expect(trusted.status).toBe(200)
    const browser = cookiesOf(trusted).split('; ').filter(pair => pair.includes('trust_device')).join('; ')
    expect(browser).not.toBe('')

    const again = await (await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code }, { cookie: browser })).json() as { token?: string, twoFactorRedirect?: boolean }
    expect(again.twoFactorRedirect).toBeUndefined()
    expect(typeof again.token).toBe('string')
    const elsewhere = await (await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code })).json()
    expect(elsewhere).toMatchObject({ twoFactorRedirect: true })
  })

  describe('forgets the browsers the person trusted', () => {
    type Flow = Awaited<ReturnType<typeof authFlow>>

    /** Ada at home, signed in with the app on, and another browser she trusted once. */
    async function trustedElsewhere() {
      const flow = await authFlow()
      const { cookie, userId } = await flow.signInWithCode(ADA)
      const { secret, cookie: home } = await turnOn(flow, cookie)
      const first = await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code })
      const trusted = await flow.post('/two-factor/verify-totp', { code: appCode(secret), trustDevice: true }, { cookie: cookiesOf(first) })
      const { token } = await trusted.json() as { token: string }
      const browser = cookiesOf(trusted).split('; ').filter(pair => pair.includes('trust_device')).join('; ')
      return { flow, userId, home, browser, token }
    }
    const trustedBrowsers = (flow: Flow) => flow.db.verification!.filter(row => String(row.identifier).startsWith('trust-device-'))
    /** What the other browser gets for an emailed code alone. */
    const signInThere = async (flow: Flow, browser: string) => (await flow.post('/sign-in/email-otp', { email: ADA, otp: (await flow.sendCode(ADA)).code }, { cookie: browser })).json()

    it.each([
      ['signs that device out', '/revoke-session'],
      ['signs every other device out', '/revoke-other-sessions'],
      ['signs out everywhere', '/revoke-sessions'],
    ])('when the person %s', async (_name, path) => {
      const { flow, home, browser, token } = await trustedElsewhere()
      expect((await flow.post(path, path === '/revoke-session' ? { token } : {}, { cookie: home })).status).toBe(200)
      expect(await signInThere(flow, browser)).toMatchObject({ twoFactorRedirect: true })
    })

    it('when the person turns the app off and sets it up again', async () => {
      const { flow, home, browser } = await trustedElsewhere()
      const off = await flow.post('/two-factor/disable', {}, { cookie: home })
      expect(off.status).toBe(200)
      expect(trustedBrowsers(flow)).toEqual([])
      await turnOn(flow, cookiesOf(off, home))
      expect(await signInThere(flow, browser)).toMatchObject({ twoFactorRedirect: true })
    })

    it('when the person makes the account passkey-only', async () => {
      const { flow, userId, home } = await trustedElsewhere()
      flow.db.passkey!.push({ id: 'pk-1', userId, name: 'Laptop', publicKey: 'key', credentialID: 'cred-1', counter: 0, deviceType: 'multiDevice', backedUp: true, createdAt: new Date() })
      expect((await flow.post('/passkey-only/set', { enabled: true }, { cookie: home })).status).toBe(200)
      expect(trustedBrowsers(flow)).toEqual([])
    })

    it('and leaves the account\'s other codes and links', async () => {
      const { flow, userId, home } = await trustedElsewhere()
      flow.db.verification!.push({ id: 'v-1', identifier: 'delete-account-abc', value: userId, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() })
      expect((await flow.post('/revoke-sessions', {}, { cookie: home })).status).toBe(200)
      expect(trustedBrowsers(flow)).toEqual([])
      expect(flow.db.verification!.map(row => row.id)).toContain('v-1')
    })

    it.each([
      ['signs one of their devices out', '/admin/revoke-user-session'],
      ['signs all of their devices out', '/admin/revoke-user-sessions'],
      ['bans them', '/admin/ban-user'],
    ])('when an administrator %s', async (_name, path) => {
      const { flow, userId, browser, token } = await trustedElsewhere()
      const root = await flow.signInWithCode('root@example.com', 'Root')
      for (const row of flow.db.user!) if (row.id === root.userId) row.role = 'admin'
      expect((await flow.post(path, path === '/admin/revoke-user-session' ? { sessionToken: token } : { userId }, { cookie: root.cookie })).status).toBe(200)
      for (const row of flow.db.user!) if (row.id === userId) row.banned = false
      expect(await signInThere(flow, browser)).toMatchObject({ twoFactorRedirect: true })
    })

    it('and never on an ordinary sign-out, nor when someone else signs a device out', async () => {
      const { flow, browser, token } = await trustedElsewhere()
      const bob = await flow.signInWithCode('bob@example.com', 'Bob')
      expect((await flow.post('/revoke-other-sessions', {}, { cookie: bob.cookie })).status).toBe(200)
      expect((await flow.post('/sign-out', {}, { bearer: token })).status).toBe(200)
      expect(await signInThere(flow, browser)).toMatchObject({ token: expect.any(String) })
    })
  })

  it('stays on, and opens no session, when a proven address is verified again', async () => {
    const flow = await authFlow({ build: { authOptions: { emailVerification: { autoSignInAfterVerification: true } } } })
    const { cookie, userId } = await flow.signInWithCode(ADA)
    await turnOn(flow, cookie)
    const { code } = await flow.sendCode(ADA, 'email-verification')
    const verified = await flow.post('/email-otp/verify-email', { email: ADA, otp: code })
    expect(await verified.json()).toMatchObject({ status: true, token: null })
    expect(verified.headers.getSetCookie().some(entry => /session_token=[^;]+/.test(entry) && !/max-age=0/i.test(entry))).toBe(false)
    expect(flow.db.twoFactor).toHaveLength(1)
    expect(flow.db.user!.find(row => row.id === userId)).toMatchObject({ twoFactorEnabled: true })
  })

  it('is turned on and off without leaving the workspace the person is in, unless they no longer belong to it', async () => {
    const flow = await authFlow()
    const { cookie, userId } = await flow.signInWithCode(ADA)
    const personal = flow.db.organization![0]!.id
    flow.db.organization!.push({ id: 'team-1', name: 'Team', slug: 'team', createdAt: new Date() })
    flow.db.member!.push({ id: 'member-team-1', organizationId: 'team-1', userId, role: 'admin', createdAt: new Date() })
    flow.db.session![0]!.activeOrganizationId = 'team-1'
    const actives = () => flow.db.session!.map(row => row.activeOrganizationId)

    const on = await turnOn(flow, cookie)
    expect(actives()).toEqual(['team-1'])
    const off = await flow.post('/two-factor/disable', {}, { cookie: on.cookie })
    expect(actives()).toEqual(['team-1'])

    flow.db.member = flow.db.member!.filter(row => row.id !== 'member-team-1')
    await turnOn(flow, cookiesOf(off, on.cookie))
    expect(actives()).toEqual([personal])
  })

  it('turned off, a sign-in code opens the session on its own again', async () => {
    const flow = await authFlow()
    const { cookie } = await flow.signInWithCode(ADA)
    const on = await turnOn(flow, cookie)
    expect((await flow.post('/two-factor/disable', {}, { cookie: on.cookie })).status).toBe(200)
    const { code } = await flow.sendCode(ADA)
    const answer = await (await flow.post('/sign-in/email-otp', { email: ADA, otp: code })).json() as { token?: string }
    expect(typeof answer.token).toBe('string')
  })
})

describe('confirming a session of an account with the authenticator app', () => {
  type Flow = Awaited<ReturnType<typeof authFlow>>

  /** A POST marked as a re-authentication, as `useReauthentication` sends it. */
  const confirm = (flow: Flow, path: string, body: Record<string, unknown>, headers: Record<string, string>) => flow.auth.handler(new Request(`${ORIGIN}/api/auth${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'origin': ORIGIN, 'x-backend-reauthenticate': '1', ...headers },
    body: JSON.stringify(body),
  }))

  /** Ada, signed in an hour ago with the app on, in a workspace she picked, and the emailed code just checked. */
  async function halfway(runtime?: Parameters<typeof authFlow>[0]) {
    const flow = await authFlow(runtime)
    const { cookie, userId } = await flow.signInWithCode(ADA)
    const on = await turnOn(flow, cookie)
    const [old] = flow.db.session!.filter(row => row.userId === userId)
    old!.createdAt = new Date(Date.now() - 60 * 60_000)
    flow.db.organization!.push({ id: 'team-1', name: 'Team', slug: 'team', createdAt: new Date() })
    flow.db.member!.push({ id: 'member-team-1', organizationId: 'team-1', userId, role: 'admin', createdAt: new Date() })
    old!.activeOrganizationId = 'team-1'
    await confirm(flow, '/email-otp/send-verification-otp', { email: ADA, type: 'sign-in' }, { cookie: on.cookie })
    const first = await confirm(flow, '/sign-in/email-otp', { email: ADA, otp: flow.codeFor(ADA) }, { cookie: on.cookie })
    expect(await first.json()).toMatchObject({ twoFactorRedirect: true })
    return { flow, userId, on, old: old!, first, cookie: cookiesOf(first, on.cookie) }
  }

  const sessionOf = async (flow: Flow, cookie: string) => await (await flow.get('/get-session', { cookie })).json() as { user: { id: string } } | null

  it('keeps the person signed in until the app\'s code, so closing the dialog signs nobody out', async () => {
    const { flow, userId, old, first, cookie } = await halfway()
    expect(first.headers.getSetCookie().filter(entry => /session_(?:token|data)/.test(entry))).toEqual([])
    expect(flow.db.session!.map(row => row.token)).toEqual([old.token])
    expect((await sessionOf(flow, cookie))?.user.id).toBe(userId)
    // Still the old sign-in: the emailed code alone confirms nothing.
    expect((await flow.post('/two-factor/disable', {}, { cookie })).status).toBe(403)
  })

  it.each(['the app\'s code', 'a backup code'])('opens a fresh session with %s, in the same workspace, and signs the old one out', async (kind) => {
    const { flow, userId, on, old, cookie } = await halfway()
    const answer = kind === 'a backup code'
      ? await confirm(flow, '/two-factor/verify-backup-code', { code: on.backupCodes[0] }, { cookie })
      : await confirm(flow, '/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie })
    expect(answer.status).toBe(200)
    const sessions = flow.db.session!.filter(row => row.userId === userId)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.token).not.toBe(old.token)
    expect(sessions[0]!.activeOrganizationId).toBe('team-1')
    expect((await flow.post('/two-factor/disable', {}, { cookie: cookiesOf(answer, cookie) })).status).toBe(200)
  })

  it('does so for a client that sends its session as a Bearer token', async () => {
    const { flow, userId, on, old, cookie } = await halfway()
    const challenge = cookie.split('; ').filter(pair => !/session_(?:token|data)/.test(pair)).join('; ')
    const answer = await confirm(flow, '/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie: challenge, authorization: `Bearer ${old.token as string}` })
    expect(answer.status).toBe(200)
    expect(flow.db.session!.filter(row => row.userId === userId).map(row => row.token)).not.toContain(old.token)
  })

  it('keeps the old session after a wrong code, and takes the right one next', async () => {
    const { flow, userId, on, old, cookie } = await halfway()
    expect((await confirm(flow, '/two-factor/verify-totp', { code: '000000' }, { cookie })).status).toBe(401)
    expect(flow.db.session!.map(row => row.token)).toEqual([old.token])
    expect((await sessionOf(flow, cookie))?.user.id).toBe(userId)
    expect((await confirm(flow, '/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie })).status).toBe(200)
  })

  it('confirms nothing with the app\'s code alone, or with another account\'s emailed code', async () => {
    const { flow, on, old, cookie } = await halfway()
    const alone = await confirm(flow, '/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie: on.cookie })
    expect(getBackendError({ error: { ...await alone.json() as object, status: alone.status } })).toMatchObject({ code: 'invalid_input', data: { reason: 'two_factor_expired' } })

    const bob = await flow.signInWithCode('bob@example.com', 'Bob')
    const mixed = [bob.cookie, ...cookie.split('; ').filter(pair => pair.includes('two_factor'))].join('; ')
    const crossed = await confirm(flow, '/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie: mixed })
    expect(crossed.status).toBe(403)
    expect(await crossed.json()).toMatchObject({ reason: 'other_account' })
    expect(flow.db.session!.map(row => row.token).sort()).toEqual([old.token, bob.token].sort())
  })

  it('leaves a sign-in without the mark as it was: the app\'s code on a live session opens no new one', async () => {
    const { flow, on, old, cookie } = await halfway()
    expect((await flow.post('/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie })).status).toBe(200)
    expect(flow.db.session!.map(row => row.token)).toEqual([old.token])
  })

  it('is told of once, by the trail and the new-device check, when the app\'s code checked', async () => {
    const { told, runtime } = telling()
    const { flow, on, cookie } = await halfway({ runtime })
    expect(told).not.toContain('auth.reauthenticated')
    const before = told.length
    await confirm(flow, '/two-factor/verify-totp', { code: appCode(on.secret) }, { cookie })
    expect(told.slice(before).sort()).toEqual(['auth.reauthenticated', 'device'])
  })
})
