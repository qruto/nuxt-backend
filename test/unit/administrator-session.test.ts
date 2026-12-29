import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionClaims } from '../../src/convex/auth/better-auth-options'
import type { AuthFlowOptions } from '../helpers/auth-flow'
import { authFlow } from '../helpers/auth-flow'

// Whether a session is an administrator's own, as the server says it to the
// client: `user.administrator` on /get-session, and the token's
// `administrator` claim for the server render. Both follow the app's
// `adminRoles` and `adminUserIds`, which a role name compared in the
// browser would miss.

afterEach(() => {
  vi.unstubAllEnvs()
})

type Flow = Awaited<ReturnType<typeof authFlow>>

/** What the client reads of a session: the session's answer, and the claims of the token minted for it. */
async function said(flow: Flow, cookie: string) {
  const { user } = await (await flow.get('/get-session', { cookie })).json() as { user: Record<string, unknown> }
  const { token } = await (await flow.get('/convex/token', { cookie })).json() as { token: string }
  const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>
  return { session: user.administrator, claim: claims.administrator, user }
}
const withAdmin = (admin: NonNullable<AuthFlowOptions['build']>['admin'], more: AuthFlowOptions = {}) => authFlow({ ...more, build: { admin } })

describe('a session of an administrator', () => {
  it('says so for the default `admin` role, and for nobody else', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    const ada = await flow.signedIn('ada@example.com')
    expect(await said(flow, root.cookie)).toMatchObject({ session: true, claim: true })
    const visitor = await said(flow, ada.cookie)
    expect(visitor.session).toBe(false)
    expect(visitor.claim).toBeUndefined()
    // The rest of the answer is Better Auth's own.
    expect(visitor.user).toMatchObject({ email: 'ada@example.com', role: 'user' })
  })

  it('follows `adminRoles`: a role of the app\'s own is one, and `admin` is not once it is left out', async () => {
    const flow = await withAdmin({ adminRoles: ['support'] })
    const support = await flow.signedIn('support@example.com', { role: 'support' })
    const former = await flow.signedIn('former@example.com', { role: 'admin' })
    expect(await said(flow, support.cookie)).toMatchObject({ session: true, claim: true })
    expect(await said(flow, former.cookie)).toMatchObject({ session: false, claim: undefined })
  })

  it('follows `adminUserIds`, whatever the account\'s role', async () => {
    const first = await authFlow()
    const ada = await first.signedIn('ada@example.com')
    const flow = await withAdmin({ adminUserIds: [ada.userId] }, { db: first.db })
    expect(await said(flow, ada.cookie)).toMatchObject({ session: true, claim: true, user: { role: 'user' } })
  })

  it('says it needs a passkey only where administrators use one, until the session has it', async () => {
    const flow = await authFlow()
    const root = await flow.signedIn('root@example.com', { role: 'admin', passkeyOnly: true })
    const ada = await flow.signedIn('ada@example.com')
    const needs = async (cookie: string) => (await said(flow, cookie)).user.administratorNeedsPasskey
    const signedInWith = (method: string) => {
      for (const row of flow.db.session!.filter(session => session.token === root.token)) row.signInMethod = method
    }
    signedInWith('email-otp')
    expect(await needs(root.cookie)).toBe(false)
    vi.stubEnv('BACKEND_ENVIRONMENT', 'preview')
    vi.stubEnv('EMAIL_DEV_INBOX', '1')
    expect(await needs(root.cookie)).toBe(true)
    expect(await needs(ada.cookie)).toBe(false)
    signedInWith('passkey')
    expect(await needs(root.cookie)).toBe(false)
  })

  it('never says so during a visit, though the visitor is an administrator', async () => {
    const flow = await withAdmin({ adminRoles: ['admin', 'support'] })
    const ada = await flow.signedIn('ada@example.com')
    const root = await flow.signedIn('root@example.com', { role: 'admin' })
    expect(await said(flow, root.cookie)).toMatchObject({ session: true, claim: true })
    const visit = await flow.post('/admin/impersonate-user', { userId: ada.userId }, { cookie: root.cookie })
    expect(visit.status).toBe(200)
    // As a browser keeps them: the last value of each name, and none that was cleared.
    const jar = new Map(visit.headers.getSetCookie().map(line => line.split(';')[0]!.split(/=(.*)/s) as [string, string]))
    const cookie = [...jar].filter(([, value]) => value).map(([name, value]) => `${name}=${value}`).join('; ')
    expect(await said(flow, cookie)).toMatchObject({ session: false, claim: undefined, user: { email: 'ada@example.com' } })
    // Nor for a visit of an account made an administrator since: the rule alone would say yes.
    expect(sessionClaims({ user: { id: 'u1', role: 'admin' }, session: { impersonatedBy: 'root' } }, { roles: ['admin'], userIds: ['u1'] })).not.toHaveProperty('administrator')
  })

  it('takes no word from an app\'s own user field of that name', async () => {
    const flow = await authFlow({ build: { authOptions: { user: { additionalFields: { administrator: { type: 'boolean', required: false, defaultValue: true } } } } } })
    const ada = await flow.signedIn('ada@example.com')
    expect(await said(flow, ada.cookie)).toMatchObject({ session: false, claim: undefined })
    expect(sessionClaims({ user: { id: 'u1', role: 'user', administrator: true }, session: {} }, { roles: ['admin'], userIds: [] })).not.toHaveProperty('administrator')
  })

  it('answers nobody signed in as before', async () => {
    const flow = await authFlow()
    expect(await (await flow.get('/get-session')).json()).toBeNull()
  })
})
