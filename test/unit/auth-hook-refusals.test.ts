import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendError, getBackendError } from '#hub/errors'
import { authFlow } from '../helpers/auth-flow'

// A hook the app passes to the auth library refuses with `backendError`, as
// its functions do. Better Auth knows only its own error class: without the
// translation a refusal would reach the client as a bare 500.

const ADDRESS = 'new@resend.dev'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Sign a new address up through the code routes, with the app's auth options, and read the answer. */
async function signUp(authOptions: Record<string, unknown>) {
  const flow = await authFlow({ build: { authOptions } as never })
  const { code } = await flow.sendCode(ADDRESS)
  const response = await flow.post('/sign-in/email-otp', { email: ADDRESS, otp: code, name: 'New' })
  const text = await response.text()
  const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>
  return { flow, status: response.status, text, refusal: getBackendError({ error: { status: response.status, ...body } }) }
}

/** A refusal with a field and a sentence of its own. */
const refuse = async () => {
  throw backendError('invalid_input', { field: 'email', message: 'Use your company address.' })
}

describe('a backendError thrown in an auth hook', () => {
  it.each([
    ['databaseHooks', { databaseHooks: { user: { create: { before: refuse } } } }],
    ['hooks.before', { hooks: { before: async (ctx: { path?: string }) => ctx.path === '/sign-in/email-otp' ? refuse() : undefined } }],
  ])('reaches the client with its status, code and sentence: %s', async (_name, authOptions) => {
    const { flow, status, refusal } = await signUp(authOptions)
    expect(status).toBe(400)
    expect(refusal).toEqual({ code: 'invalid_input', data: { field: 'email', message: 'Use your company address.' }, message: 'Use your company address.' })
    expect(flow.db.user).toEqual([])
  })

  it('carries the code\'s label when the hook wrote no sentence', async () => {
    const { status, refusal } = await signUp({ databaseHooks: { user: { create: { before: async () => {
      throw backendError('unavailable', { service: 'directory', reason: 'down' })
    } } } } })
    expect(status).toBe(503)
    expect(refusal).toMatchObject({ code: 'unavailable' })
  })
})

describe('an unexpected error thrown in an auth hook', () => {
  it('is a 500 that shows nothing of its message', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { status, text, refusal } = await signUp({ databaseHooks: { user: { create: { before: async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.7 token=sk_live_hidden')
    } } } } })
    expect(status).toBe(500)
    expect(text).not.toMatch(/ECONNREFUSED|sk_live_hidden/)
    expect(refusal).toBeNull()
    // The developer still reads it in the log.
    expect(logged).toHaveBeenCalled()
  })
})
