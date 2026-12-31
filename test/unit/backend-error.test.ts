import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConvexError } from 'convex/values'
import { backendError } from '#hub/errors'
import { failureOf, getBackendError, isTransient, isUnexpected, isUnworded, type BackendError } from '../../src/runtime/core/utils/backend-error'
import { diagnostics, logOriginal } from '../../src/runtime/core/utils/diagnostics'

const GENERIC = 'Something went wrong. Try again in a moment.'
const UNEXPECTED = { code: 'unavailable', data: { service: 'backend', reason: 'unexpected' } }

/** What an auth call rejects with: the envelope's error as the cause (`unwrapAuth`). */
const authError = (body: Record<string, unknown>) => new Error(String(body.message ?? 'Request failed'), { cause: body })

/** A value read as `nuxt dev` reads it. */
function inDevelopment<T>(read: () => T): T {
  diagnostics.enabled = true
  try {
    return read()
  }
  finally {
    diagnostics.enabled = false
  }
}

afterEach(() => {
  diagnostics.enabled = false
  vi.restoreAllMocks()
})

describe('failureOf', () => {
  it('reads a catalog refusal as it is, in both builds', () => {
    const refusal = backendError('forbidden', { reason: 'not_member' })
    const expected = { code: 'forbidden', data: { reason: 'not_member' }, message: 'You\'re not a member of this workspace.' }
    expect(failureOf(refusal)).toEqual(expected)
    expect(inDevelopment(() => failureOf(refusal))).toEqual(expected)
  })

  it('reads an auth code the catalog knows as its catalog code, never in the auth client\'s words', () => {
    const cases: Array<[Record<string, unknown>, Partial<BackendError>]> = [
      [{ status: 400, statusText: 'BAD_REQUEST', code: 'INVALID_OTP', message: 'Invalid OTP' }, { code: 'invalid_input', message: 'That code isn\'t right. Check it, or ask for a new one.' }],
      [{ status: 403, statusText: 'FORBIDDEN', code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION', message: 'User is not a member of the organization' }, { code: 'forbidden', message: 'You\'re not a member of this workspace.' }],
      [{ status: 401, statusText: 'UNAUTHORIZED', code: 'SESSION_REQUIRED', message: 'Passkey registration requires an authenticated session' }, { code: 'unauthenticated', message: 'Sign in to continue.' }],
      [{ status: 403, statusText: 'FORBIDDEN', code: 'SESSION_NOT_FRESH', message: 'Session is not fresh' }, { code: 'reauthentication_required' }],
      [{ status: 429, statusText: 'TOO_MANY_REQUESTS', message: 'Too many requests. Please try again later.', retryAfter: 5000 }, { code: 'rate_limited', message: 'Too many requests. Try again in 5 seconds.' }],
    ]
    for (const [body, expected] of cases) {
      for (const failure of [failureOf(authError(body)), inDevelopment(() => failureOf(authError(body)))]) {
        expect(failure, String(body.code ?? body.status)).toMatchObject(expected)
        expect(failure.message).not.toBe(body.message)
      }
    }
  })

  it('reads an auth code the catalog has no entry for as unexpected: the catalog\'s sentence in production, the auth client\'s text in development', () => {
    const bodies = [
      { status: 400, statusText: 'BAD_REQUEST', code: 'INVITATION_NOT_FOUND', message: 'Invitation not found' },
      { status: 400, statusText: 'BAD_REQUEST', code: 'YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER', message: 'You cannot leave the organization as the only owner' },
      { status: 500, statusText: 'INTERNAL_SERVER_ERROR', code: 'FAILED_TO_CREATE_USER', message: 'Failed to create user' },
      // A body with no code and no status, as a proxy or a mock answers.
      { message: 'Database down' },
    ]
    for (const body of bodies) {
      expect(failureOf(authError(body)), body.message).toEqual({ ...UNEXPECTED, message: GENERIC })
      // The envelope itself, which a composable may hand over unwrapped.
      expect(failureOf({ data: null, error: body }), body.message).toEqual({ ...UNEXPECTED, message: GENERIC })
      expect(inDevelopment(() => failureOf(authError(body))), body.message).toEqual({ ...UNEXPECTED, message: body.message })
    }
  })

  it('keeps the package\'s setup message for a developer: development only', () => {
    const setup = new Error('[nuxt-backend] Revoking a session needs `revokeSession`: re-export it from convex/auth.ts.')
    expect(failureOf(setup)).toEqual({ ...UNEXPECTED, message: GENERIC })
    expect(inDevelopment(() => failureOf(setup))).toEqual({ ...UNEXPECTED, message: setup.message })
  })

  it('never carries a crash\'s own message, the platform\'s text, in either build', () => {
    for (const crash of [new Error('[CONVEX A(billing:generateCheckoutLink)] [Request ID: 1f] Server Error'), new TypeError('Cannot read properties of undefined'), 'a string', null, undefined, 42]) {
      expect(failureOf(crash)).toEqual({ ...UNEXPECTED, message: GENERIC })
      expect(inDevelopment(() => failureOf(crash))).toEqual({ ...UNEXPECTED, message: GENERIC })
    }
  })

  it('keeps the sentence an app\'s own ConvexError wrote for the person, in both builds', () => {
    for (const own of [new ConvexError('Card declined'), new ConvexError({ message: 'Card declined' })]) {
      expect(failureOf(own)).toEqual({ ...UNEXPECTED, message: 'Card declined' })
      expect(inDevelopment(() => failureOf(own))).toEqual({ ...UNEXPECTED, message: 'Card declined' })
    }
  })

  it('carries the original error as a cause that neither compares nor serializes', () => {
    const crash = new Error('boom')
    const failure = failureOf(crash)
    expect((failure as { cause?: unknown }).cause).toBe(crash)
    expect(Object.keys(failure)).toEqual(['code', 'data', 'message'])
    expect(JSON.parse(JSON.stringify(failure))).toEqual({ ...UNEXPECTED, message: GENERIC })
  })
})

describe('isUnexpected and isUnworded', () => {
  it('tells a failure with no code from a refusal, and one with no sentence of its own from one an app worded', () => {
    const crash = failureOf(new Error('boom'))
    const own = failureOf(new ConvexError('Card declined'))
    const refusal = failureOf(backendError('unavailable', { service: 'email', reason: 'provider_refused' }))
    expect([isUnexpected(crash), isUnexpected(own), isUnexpected(refusal)]).toEqual([true, true, false])
    expect([isUnworded(crash), isUnworded(own), isUnworded(refusal)]).toEqual([true, false, false])
    // Development's text is a sentence of its own too: a component's fallback does not hide it.
    expect(isUnworded(inDevelopment(() => failureOf(authError({ message: 'Database down' }))))).toBe(false)
  })
})

describe('isTransient', () => {
  const failure = (error: unknown) => failureOf(error)

  it('is true for what may pass on its own: a service down or not ready, a wait, a crash', () => {
    expect(isTransient(failure(backendError('unavailable', { service: 'email', reason: 'provider_refused' })))).toBe(true)
    expect(isTransient(failure(backendError('not_ready', { reason: 'no_customer' })))).toBe(true)
    expect(isTransient(failure(backendError('rate_limited', { limit: 'contact', retryAfter: 60_000 })))).toBe(true)
    expect(isTransient(failure(new Error('[CONVEX M(x:y)] Server Error')))).toBe(true)
    expect(isTransient(failure(authError({ status: 429, statusText: 'TOO_MANY_REQUESTS' })))).toBe(true)
  })

  it('is false for the deployment\'s decision about the request', () => {
    const refusals = [
      backendError('unauthenticated', {}),
      backendError('forbidden', { reason: 'bot_check' }),
      backendError('reauthentication_required', {}),
      backendError('no_workspace', {}),
      backendError('insufficient_credits', { balance: 1, need: 5 }),
      backendError('feature_required', { feature: 'export', plans: ['pro'], packs: [] }),
      backendError('quota_exceeded', { quota: 'projects', limit: 3, used: 3, amount: 1, plans: ['pro'] }),
      backendError('invalid_input', { field: 'email' }),
    ]
    for (const refusal of refusals) expect(isTransient(failure(refusal)), getBackendError(refusal)?.code).toBe(false)
  })
})

describe('logOriginal', () => {
  it('logs an original error once, in development only', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const crash = new Error('boom')
    logOriginal('[nuxt-backend] query failed:', crash)
    expect(logged).not.toHaveBeenCalled()

    diagnostics.enabled = true
    logOriginal('[nuxt-backend] query failed:', crash)
    logOriginal('[nuxt-backend] unexpected failure:', crash)
    logOriginal('[nuxt-backend] unexpected failure:', null)
    logOriginal('[nuxt-backend] unexpected failure:', undefined)
    expect(logged.mock.calls).toEqual([['[nuxt-backend] query failed:', crash]])
  })
})
