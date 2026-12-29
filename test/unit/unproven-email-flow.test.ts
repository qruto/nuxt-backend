import { afterEach, describe, expect, it, vi } from 'vitest'
import { authFlow } from '../helpers/auth-flow'

// An app that turns passwords on, on real Better Auth routes: an account
// whose address no code has proven opens no session, holds no passkey and no
// authenticator app, and hands none to the person who proves the address.

afterEach(() => {
  vi.unstubAllEnvs()
})

const ADA = 'ada@resend.dev'
const password = 'a-long-enough-password-1'

const flowWith = (emailAndPassword: Record<string, unknown> = {}) => authFlow({ build: { authOptions: { emailAndPassword: { enabled: true, ...emailAndPassword } } } })

const body = async (response: Response) => ({ status: response.status, ...await response.json() as Record<string, unknown> })

describe('an account made with a password', () => {
  it('opens no session until the emailed code proves its address', async () => {
    const flow = await flowWith()
    const signedUp = await flow.post('/sign-up/email', { email: ADA, name: 'Ada', password })
    expect(await body(signedUp)).toMatchObject({ status: 200, token: null })
    expect(flow.db.session).toHaveLength(0)
    expect(await body(await flow.post('/sign-in/email', { email: ADA, password }))).toMatchObject({ status: 403, code: 'EMAIL_NOT_VERIFIED' })
    const otp = flow.codeFor(ADA, 'email-verification')
    expect((await flow.post('/email-otp/verify-email', { email: ADA, otp })).status).toBe(200)
    expect((await flow.post('/sign-in/email', { email: ADA, password })).status).toBe(200)
  })

  it('saves no passkey and turns no authenticator app on before that, where the app opens a session anyway', async () => {
    const flow = await flowWith({ requireEmailVerification: false })
    const { token } = await (await flow.post('/sign-up/email', { email: ADA, name: 'Ada', password })).json() as { token: string }
    const refusal = { status: 403, code: 'forbidden', reason: 'email_unverified' }
    expect(await body(await flow.get('/passkey/generate-register-options', { bearer: token }))).toMatchObject(refusal)
    expect(await body(await flow.post('/passkey/verify-registration', { response: {} }, { bearer: token }))).toMatchObject(refusal)
    expect(await body(await flow.post('/passkey-only/set', { enabled: true }, { bearer: token }))).toMatchObject(refusal)
    expect(await body(await flow.post('/two-factor/enable', { password }, { bearer: token }))).toMatchObject(refusal)
  })

  it('leaves no passkey or authenticator app behind when a sign-in code first proves its address', async () => {
    const flow = await flowWith({ requireEmailVerification: false })
    const { user } = await (await flow.post('/sign-up/email', { email: ADA, name: 'Eve', password })).json() as { user: { id: string } }
    flow.db.passkey!.push({ id: 'pk_1', userId: user.id, credentialID: 'cred_1' }, { id: 'pk_2', userId: 'someone-else', credentialID: 'cred_2' })
    flow.db.twoFactor!.push({ id: 'tf_1', userId: user.id, secret: 's', backupCodes: 'b' })
    Object.assign(flow.db.user![0]!, { twoFactorEnabled: true })
    const { response, userId } = await flow.signInWithCode(ADA)
    expect(response.status).toBe(200)
    expect(userId).toBe(user.id)
    expect(flow.db.passkey!.map(row => row.id)).toEqual(['pk_2'])
    expect(flow.db.twoFactor).toHaveLength(0)
    expect(flow.db.user![0]).toMatchObject({ emailVerified: true, twoFactorEnabled: false })
  })

  it('leaves none behind when the code of the sign-up proves it either', async () => {
    const flow = await flowWith()
    await flow.post('/sign-up/email', { email: ADA, name: 'Eve', password })
    const userId = flow.db.user!.find(row => row.email === ADA)!.id as string
    flow.db.passkey!.push({ id: 'pk_1', userId, credentialID: 'cred_1' })
    flow.db.twoFactor!.push({ id: 'tf_1', userId, secret: 's', backupCodes: 'b' })
    expect((await flow.post('/email-otp/verify-email', { email: ADA, otp: flow.codeFor(ADA, 'email-verification') })).status).toBe(200)
    expect(flow.db.passkey).toHaveLength(0)
    expect(flow.db.twoFactor).toHaveLength(0)
  })

  it('keeps the passkeys of a proven account at every later sign-in', async () => {
    const flow = await flowWith()
    const { userId } = await flow.signInWithCode(ADA)
    flow.db.passkey!.push({ id: 'pk_1', userId, credentialID: 'cred_1' })
    await flow.signInWithCode(ADA)
    expect(flow.db.passkey).toHaveLength(1)
  })
})
