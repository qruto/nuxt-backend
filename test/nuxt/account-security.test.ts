import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, ref, toValue, type MaybeRefOrGetter } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ConvexError } from 'convex/values'
import { diagnostics } from '../../src/runtime/core/utils/diagnostics'

const user = ref<Record<string, unknown> | null>({ email: 'ada@example.com', emailVerified: false })

// The auth client's answers as better-fetch shapes them: `{ data, error }`.
type Answer = { data?: unknown, error?: Record<string, unknown> | null }
const ok = (data: unknown = { status: true }): Answer => ({ data, error: null })

const client = {
  passkey: {
    addPasskey: vi.fn(async (): Promise<Answer> => ok({ id: 'pk2', name: 'Desk key', createdAt: '2026-02-01' })),
    listUserPasskeys: vi.fn(async (): Promise<Answer> => ok([{ id: 'pk1', name: 'Laptop', createdAt: '2026-01-01' }])),
    updatePasskey: vi.fn(async (): Promise<Answer> => ok()),
    deletePasskey: vi.fn(async (): Promise<Answer> => ok()),
  },
  twoFactor: {
    enable: vi.fn(async (_body: unknown): Promise<Answer> => ok({ totpURI: 'otpauth://totp/App:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=App', backupCodes: ['AAAAA-11111', 'BBBBB-22222'] })),
    verifyTotp: vi.fn(async (_body: unknown): Promise<Answer> => ok({ token: 't', user: {} })),
    disable: vi.fn(async (_body: unknown): Promise<Answer> => ok()),
    generateBackupCodes: vi.fn(async (_body: unknown): Promise<Answer> => ok({ status: true, backupCodes: ['CCCCC-33333'] })),
  },
  revokeOtherSessions: vi.fn(async () => ({})),
  updateUser: vi.fn(async () => ({})),
  deleteUser: vi.fn(async () => ({})),
  signOut: vi.fn(async () => ({})),
  emailOtp: {
    sendVerificationOtp: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
    requestEmailChange: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
    changeEmail: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  },
  signIn: { emailOtp: vi.fn(async () => ({})), passkey: vi.fn(async () => ({})) },
  admin: { checkRolePermission: vi.fn(() => false) },
  // The package's own routes: passkey-only sign-in.
  $fetch: vi.fn(async (_path: string, _options?: unknown): Promise<Answer> => ok({ recoveryCode: null })),
}
const refetchSession = vi.fn(async () => {})

// The live session list: what the `listSessions` query returns (an Error
// for a failed read), and the `revokeSession` mutation. Everything else in
// the client module stays real.
const DAY = 86_400_000
const sessionRows = ref<Array<Record<string, unknown>> | Error | null | undefined>()
const revokeSessionMutation = vi.fn(async (_args: { sessionId: string }): Promise<null> => null)
const sessionsApi = { listSessions: 'auth:listSessions', revokeSession: 'auth:revokeSession' } as never

vi.mock('nuxt-convex-module/client', async original => ({
  ...await original<Record<string, unknown>>(),
  useQuery_experimental: ({ args }: { args: MaybeRefOrGetter<unknown> }) => computed(() => {
    const rows = sessionRows.value
    if (toValue(args) === 'skip' || rows === undefined) return { status: 'pending' }
    return rows instanceof Error ? { status: 'error', error: rows } : { status: 'success', data: rows }
  }),
  useMutation: () => revokeSessionMutation,
}))

vi.mock('nuxt-convex-module/better-auth/client', () => ({
  // What a passkey form loads before the tap (utils/passkey-prompt.ts).
  loadAuthClient: async () => client,
  useBetterAuth: () => ({
    isLoading: computed(() => false),
    isAuthenticated: computed(() => user.value !== null),
    fetchAccessToken: vi.fn(async () => 'token'),
    client,
    session: ref({ data: { session: { token: 'current-token' } }, isPending: false, refetch: refetchSession }),
    user: computed(() => user.value),
    authVersion: computed(() => null),
  }),
}))

const { useAuthSession: useAuth } = await import('#hub/auth-session')
const { useEmailChange } = await import('../../src/runtime/auth/composables/use-email-change')
const { usePasskeys } = await import('../../src/runtime/auth/composables/use-passkeys')
const { useSecuritySettings } = await import('../../src/runtime/auth/composables/use-security-settings')
const { useTwoFactor } = await import('../../src/runtime/auth/composables/use-two-factor')
const { useSessions, describeUserAgent } = await import('../../src/runtime/auth/composables/use-sessions')
const { unwrapAuth } = await import('../../src/runtime/auth/utils/auth-result')
const { ConvexAuthStateKey } = await import('nuxt-convex-module/client')

const mounted: Array<{ unmount: () => void }> = []
function inSetup<T>(runner: () => T): T {
  let result: T
  mounted.push(mount(defineComponent({
    setup() {
      result = runner()
      return () => h('div')
    },
  })))
  return result!
}
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
})

beforeEach(() => {
  vi.clearAllMocks()
  user.value = { email: 'ada@example.com', emailVerified: false }
})

describe('unwrapAuth', () => {
  it('returns data and throws on error envelopes', () => {
    expect(unwrapAuth<number>({ data: 41 })).toBe(41)
    expect(() => unwrapAuth({ error: { message: 'nope' } })).toThrow('nope')
    expect(() => unwrapAuth({ error: { statusText: 'Bad Request' } })).toThrow('Bad Request')
    expect(() => unwrapAuth({ error: {} })).toThrow('Request failed')
  })
})

describe('usePasskeys', () => {
  it('loads on mount and exposes the list', async () => {
    const passkeys = inSetup(() => usePasskeys())
    await flushPromises()
    expect(client.passkey.listUserPasskeys).toHaveBeenCalled()
    expect(passkeys.passkeys.value).toEqual([{ id: 'pk1', name: 'Laptop', createdAt: '2026-01-01' }])
  })

  it('skips the mount load with immediate: false', async () => {
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    await flushPromises()
    expect(client.passkey.listUserPasskeys).not.toHaveBeenCalled()
    expect(passkeys.passkeys.value).toBeUndefined()
  })

  it('rename unwraps, refreshes, and rejects on an error envelope with the failure in error', async () => {
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    await passkeys.rename('pk1', 'Desk key')
    expect(client.passkey.updatePasskey).toHaveBeenCalledWith({ id: 'pk1', name: 'Desk key' })
    expect(client.passkey.listUserPasskeys).toHaveBeenCalled()

    const denied = { status: 403, message: 'denied', statusText: 'Forbidden' }
    client.passkey.deletePasskey.mockResolvedValueOnce({ data: null, error: denied })
    const rejection = await passkeys.remove('pk1').catch((cause: unknown) => cause)
    expect((rejection as Error).cause).toBe(denied)
    // The auth server's English stays on the cause; the person reads the label.
    expect(passkeys.error.value).toMatchObject({ code: 'forbidden', message: 'You don\'t have access to this.' })
  })

  it('add resolves with the new passkey, then refreshes', async () => {
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    await expect(passkeys.add({ name: 'Desk key' })).resolves.toMatchObject({ id: 'pk2', name: 'Desk key' })
    expect(client.passkey.addPasskey).toHaveBeenCalledWith({ name: 'Desk key' })
    expect(client.passkey.listUserPasskeys).toHaveBeenCalled()
  })

  it('never rejects a load: a failed one shows in error, and the next load clears it', async () => {
    client.passkey.listUserPasskeys.mockResolvedValueOnce({ data: null, error: { status: 401, message: 'Unauthorized', statusText: 'Unauthorized' } })
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    await expect(passkeys.refresh()).resolves.toBeUndefined()
    expect(passkeys.passkeys.value).toBeUndefined()
    expect(passkeys.error.value).toMatchObject({ code: 'unauthenticated' })
    expect(passkeys.isLoading.value).toBe(false)

    await passkeys.refresh()
    expect(passkeys.error.value).toBeNull()
    expect(passkeys.passkeys.value).toHaveLength(1)
  })

  it('is pending while an action runs, and loading only while the list loads', async () => {
    let release!: () => void
    client.passkey.updatePasskey.mockImplementationOnce(() => new Promise<Answer>((resolve) => {
      release = () => resolve(ok())
    }))
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    const renaming = passkeys.rename('pk1', 'Desk key')
    expect(passkeys.isPending.value).toBe(true)
    expect(passkeys.isLoading.value).toBe(false)
    release()
    await renaming
    expect(passkeys.isPending.value).toBe(false)
  })

  it('tells the device which passkeys stand only for the account the list is of', async () => {
    const signal = vi.fn(async () => {})
    vi.stubGlobal('PublicKeyCredential', Object.assign(function PublicKeyCredential() {}, { signalAllAcceptedCredentials: signal }))
    user.value = { id: 'ada', email: 'ada@example.com' }
    const mine = { id: 'pk1', userId: 'ada', credentialID: 'cred-ada', createdAt: '2026-01-01' }
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    // Another window changed the session: the list is someone else's.
    client.passkey.listUserPasskeys.mockResolvedValueOnce(ok([{ ...mine, userId: 'grace', credentialID: 'cred-grace' }]))
    await passkeys.refresh()
    client.passkey.listUserPasskeys.mockResolvedValueOnce(ok([]))
    refetchSession.mockImplementationOnce(async () => {
      user.value = { id: 'grace', email: 'grace@example.com' }
    })
    await passkeys.refresh()
    await flushPromises()
    expect(signal).not.toHaveBeenCalled()

    user.value = { id: 'ada', email: 'ada@example.com' }
    await nextTick()
    // A slow first load, landing after the one that knows of a new passkey.
    let slow!: (answer: Answer) => void
    client.passkey.listUserPasskeys.mockImplementationOnce(() => new Promise<Answer>(resolve => (slow = resolve)))
    const first = passkeys.refresh()
    client.passkey.listUserPasskeys.mockResolvedValueOnce(ok([mine, { ...mine, id: 'pk2', credentialID: 'cred-new' }]))
    await passkeys.refresh()
    slow(ok([mine]))
    await first
    await flushPromises()
    expect(passkeys.passkeys.value).toHaveLength(2)
    expect(signal.mock.calls).toEqual([[expect.objectContaining({ allAcceptedCredentialIds: ['cred-ada', 'cred-new'] })]])
    vi.unstubAllGlobals()
  })

  it('drops the list when the account changes, and loads the next one\'s', async () => {
    user.value = { id: 'ada', email: 'ada@example.com' }
    const passkeys = inSetup(() => usePasskeys())
    await flushPromises()
    expect(passkeys.passkeys.value).toHaveLength(1)
    user.value = null
    await nextTick()
    expect(passkeys.passkeys.value).toBeUndefined()
    client.passkey.listUserPasskeys.mockResolvedValueOnce(ok([]))
    user.value = { id: 'grace', email: 'grace@example.com' }
    await flushPromises()
    expect(passkeys.passkeys.value).toEqual([])
  })

  it('drops an action\'s failure on sign-out', async () => {
    const passkeys = inSetup(() => usePasskeys({ immediate: false }))
    client.passkey.deletePasskey.mockResolvedValueOnce({ data: null, error: { status: 400, message: 'nope', statusText: 'Bad Request' } })
    await expect(passkeys.remove('pk1')).rejects.toThrow('nope')
    expect(passkeys.error.value).not.toBeNull()
    user.value = null
    await nextTick()
    expect(passkeys.error.value).toBeNull()
  })
})

describe('useTwoFactor', () => {
  it('reads whether the account has the app turned on', () => {
    const twoFactor = inSetup(() => useTwoFactor())
    expect(twoFactor.enabled.value).toBe(false)
    user.value = { ...user.value, twoFactorEnabled: true }
    expect(twoFactor.enabled.value).toBe(true)
  })

  it('starts with the link, its key and the backup codes, and confirms with the app\'s first code', async () => {
    const twoFactor = inSetup(() => useTwoFactor())
    const setup = await twoFactor.start()
    expect(setup).toMatchObject({ secret: 'JBSWY3DPEHPK3PXP', backupCodes: ['AAAAA-11111', 'BBBBB-22222'] })
    expect(twoFactor.pendingSetup.value?.totpURI).toMatch(/^otpauth:\/\/totp\//)
    await twoFactor.confirm('123 456')
    expect(client.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456' })
    expect(twoFactor.pendingSetup.value).toBeNull()
  })

  it('rejects a wrong first code as an input on twoFactorCode, keeping the setup', async () => {
    const twoFactor = inSetup(() => useTwoFactor())
    await twoFactor.start()
    client.twoFactor.verifyTotp.mockResolvedValueOnce({ data: null, error: { code: 'INVALID_CODE', message: 'Invalid code', status: 401, statusText: 'UNAUTHORIZED' } })
    await expect(twoFactor.confirm('000000')).rejects.toThrow()
    expect(twoFactor.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'twoFactorCode' } })
    expect(twoFactor.pendingSetup.value).not.toBeNull()
  })

  it('drops a setup when the account changes, and one that answers for an account no longer here', async () => {
    user.value = { ...user.value, id: 'ada' }
    const twoFactor = inSetup(() => useTwoFactor())
    await twoFactor.start()
    user.value = { email: 'grace@example.com', id: 'grace' }
    await nextTick()
    expect(twoFactor.pendingSetup.value).toBeNull()

    let answer!: (value: unknown) => void
    client.twoFactor.enable.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)) as never)
    const started = twoFactor.start()
    user.value = null
    await nextTick()
    answer(ok({ totpURI: 'otpauth://totp/App:grace?secret=JBSWY3DPEHPK3PXP', backupCodes: ['DDDDD-44444'] }))
    await started.catch(() => {})
    expect(twoFactor.pendingSetup.value).toBeNull()
  })

  it('turns off, and answers new backup codes', async () => {
    const twoFactor = inSetup(() => useTwoFactor())
    await twoFactor.disable()
    expect(client.twoFactor.disable).toHaveBeenCalled()
    expect(await twoFactor.regenerateBackupCodes()).toEqual(['CCCCC-33333'])
  })
})

describe('useSecuritySettings', () => {
  it('drops a recovery code when the account changes, and one that answers for an account no longer here', async () => {
    user.value = { ...user.value, id: 'ada' }
    client.$fetch.mockResolvedValueOnce(ok({ recoveryCode: 'AAAAA-11111' }))
    const settings = inSetup(() => useSecuritySettings())
    await settings.setPasskeyOnly(true)
    expect(settings.recoveryCode.value).toBe('AAAAA-11111')
    user.value = { id: 'grace', email: 'grace@example.com' }
    await nextTick()
    expect(settings.recoveryCode.value).toBeNull()

    let answer!: (value: Answer) => void
    client.$fetch.mockImplementationOnce(() => new Promise<Answer>(resolve => (answer = resolve)))
    const turning = settings.setPasskeyOnly(true)
    user.value = null
    await nextTick()
    answer(ok({ recoveryCode: 'BBBBB-22222' }))
    await turning.catch(() => {})
    expect(settings.recoveryCode.value).toBeNull()
  })
})

describe('useSessions', () => {
  const now = Date.now()
  const rows = [
    { id: 's-current', userAgent: 'Chrome/142.0 Mac OS X', createdAt: now - DAY * 3, updatedAt: now - DAY, expiresAt: now + DAY * 6, current: true },
    { id: 's-other', userAgent: 'Firefox/142.0 Windows', createdAt: now - DAY * 2, updatedAt: now - DAY, expiresAt: now + DAY * 5, current: false },
    { id: 's-expired', userAgent: 'Safari iPhone', createdAt: now - DAY * 30, updatedAt: now - DAY * 23, expiresAt: now - DAY * 16, current: false },
  ]

  /** Whether the auth state is still reading the session, as on a server render or a first client paint. */
  const authLoading = ref(false)

  function withSessions(api: typeof sessionsApi = sessionsApi) {
    let result!: ReturnType<typeof useSessions>
    mount(defineComponent({
      setup() {
        result = useSessions({ api })
        return () => h('div')
      },
    }), {
      global: {
        provide: {
          [ConvexAuthStateKey as symbol]: {
            isLoading: computed(() => authLoading.value),
            isAuthenticated: computed(() => !authLoading.value && user.value !== null),
            isRefreshing: computed(() => false),
          },
        },
      },
    })
    return result
  }

  beforeEach(() => {
    sessionRows.value = rows
    authLoading.value = false
  })

  it('lists live sessions of any age, drops expired ones and marks the current one', () => {
    const sessions = withSessions()
    expect(sessions.sessions.value?.map(session => session.id)).toEqual(['s-current', 's-other'])
    expect(sessions.current.value?.id).toBe('s-current')
    expect(sessions.isLoading.value).toBe(false)
    expect(sessions.sessions.value?.[0]).not.toHaveProperty('token')
  })

  it('is loading until the first read, and empty for a claimless reply', () => {
    sessionRows.value = undefined
    const sessions = withSessions()
    expect(sessions.isLoading.value).toBe(true)
    sessionRows.value = null
    expect(sessions.sessions.value).toEqual([])
    expect(sessions.isLoading.value).toBe(false)
  })

  // Nobody is signed in while the session is still being read, but nobody is
  // signed out either: an empty list would read as "no sessions".
  it('is unknown and loading, not empty, while the session is still being read', async () => {
    authLoading.value = true
    const sessions = withSessions()
    expect(sessions.sessions.value).toBeUndefined()
    expect(sessions.isLoading.value).toBe(true)
    expect(sessions.error.value).toBeNull()
    authLoading.value = false
    await nextTick()
    expect(sessions.sessions.value?.map(session => session.id)).toEqual(['s-current', 's-other'])
    expect(sessions.isLoading.value).toBe(false)
  })

  it('is empty without querying when signed out', () => {
    user.value = null
    const sessions = withSessions()
    expect(sessions.sessions.value).toEqual([])
    expect(sessions.isLoading.value).toBe(false)
  })

  it('drops an action\'s failure on sign-out, so it never shows to the next sign-in', async () => {
    const sessions = withSessions()
    revokeSessionMutation.mockRejectedValueOnce(new ConvexError({ code: 'invalid_input', field: 'sessionId' }))
    await sessions.revoke('s-gone').catch(() => {})
    expect(sessions.error.value?.code).toBe('invalid_input')
    user.value = null
    await nextTick()
    expect(sessions.error.value).toBeNull()
    user.value = { email: 'ada@example.com', emailVerified: true }
    await nextTick()
    expect(sessions.error.value).toBeNull()
  })

  it('holds an action\'s failure over the list\'s, and falls back to the list\'s after a success', async () => {
    sessionRows.value = new ConvexError({ code: 'unauthenticated' })
    const sessions = withSessions()
    expect(sessions.error.value?.code).toBe('unauthenticated')
    revokeSessionMutation.mockRejectedValueOnce(new ConvexError({ code: 'rate_limited', retryAfter: 1000 }))
    await sessions.revoke('s-other').catch(() => {})
    expect(sessions.error.value?.code).toBe('rate_limited')
    await sessions.revoke('s-other')
    expect(sessions.error.value?.code).toBe('unauthenticated')
  })

  it('says why the list is gone once its read fails after an action did, never the older failure', async () => {
    const sessions = withSessions()
    revokeSessionMutation.mockRejectedValueOnce(new ConvexError({ code: 'rate_limited', retryAfter: 1000 }))
    await sessions.revoke('s-other').catch(() => {})
    expect(sessions.error.value?.code).toBe('rate_limited')
    sessionRows.value = new ConvexError({ code: 'unavailable', service: 'backend', reason: 'unexpected' })
    await nextTick()
    expect(sessions.sessions.value).toBeUndefined()
    expect(sessions.error.value?.code).toBe('unavailable')
  })

  it('keeps an action\'s newer failure while the read re-emits the failure it already had', async () => {
    sessionRows.value = new ConvexError({ code: 'unauthenticated' })
    const sessions = withSessions()
    revokeSessionMutation.mockRejectedValueOnce(new ConvexError({ code: 'rate_limited', retryAfter: 1000 }))
    await sessions.revoke('s-other').catch(() => {})
    expect(sessions.error.value?.code).toBe('rate_limited')
    // The same failure again, as a new object: the read is still failing, nothing new happened to it.
    sessionRows.value = new ConvexError({ code: 'unauthenticated' })
    await nextTick()
    expect(sessions.error.value?.code).toBe('rate_limited')
  })

  it('clears the read\'s failure once it recovers, and takes over again only when it fails anew', async () => {
    sessionRows.value = new ConvexError({ code: 'unauthenticated' })
    const sessions = withSessions()
    expect(sessions.error.value?.code).toBe('unauthenticated')
    sessionRows.value = rows
    await nextTick()
    expect(sessions.error.value).toBeNull()
    expect(sessions.sessions.value?.map(session => session.id)).toEqual(['s-current', 's-other'])
    revokeSessionMutation.mockRejectedValueOnce(new ConvexError({ code: 'rate_limited', retryAfter: 1000 }))
    await sessions.revoke('s-other').catch(() => {})
    expect(sessions.error.value?.code).toBe('rate_limited')
    sessionRows.value = new ConvexError({ code: 'unavailable', service: 'backend', reason: 'unexpected' })
    await nextTick()
    expect(sessions.error.value?.code).toBe('unavailable')
  })

  it('says what to export when revokeSession is missing', async () => {
    const sessions = withSessions({ listSessions: 'auth:listSessions' } as never)
    await expect(sessions.revoke('s-other')).rejects.toThrow('needs `revokeSession`')
    // Production words it for a person; development says what to export.
    expect(sessions.error.value?.message).toBe('Something went wrong. Try again in a moment.')
    diagnostics.enabled = true
    try {
      await expect(sessions.revoke('s-other')).rejects.toThrow('needs `revokeSession`')
      expect(sessions.error.value?.message).toContain('[nuxt-backend] useSessions() needs `revokeSession`, which backend/backend.ts deploys')
    }
    finally {
      diagnostics.enabled = false
    }
  })

  it('puts a failed read in error instead of throwing', () => {
    sessionRows.value = new ConvexError({ code: 'unauthenticated' })
    const sessions = withSessions()
    expect(sessions.sessions.value).toBeUndefined()
    expect(sessions.isLoading.value).toBe(false)
    expect(sessions.error.value).toMatchObject({ code: 'unauthenticated', data: {} })
  })

  it('is pending while an action runs, and only then', async () => {
    const sessions = withSessions()
    let settle!: () => void
    revokeSessionMutation.mockImplementationOnce(() => new Promise<null>((resolve) => {
      settle = () => resolve(null)
    }))
    expect(sessions.isPending.value).toBe(false)
    const revoking = sessions.revoke('s-other')
    expect(sessions.isPending.value).toBe(true)
    settle()
    await revoking
    expect(sessions.isPending.value).toBe(false)

    revokeSessionMutation.mockRejectedValueOnce(new ConvexError({ code: 'invalid_input', field: 'sessionId' }))
    await expect(sessions.revoke('s-gone')).rejects.toBeInstanceOf(ConvexError)
    expect(sessions.isPending.value).toBe(false)
  })

  it('revokes by id and surfaces the message of a refusal', async () => {
    const sessions = withSessions()
    await sessions.revoke('s-other')
    expect(revokeSessionMutation).toHaveBeenCalledWith({ sessionId: 's-other' })

    // What the client hands over: a ConvexError whose message is the platform's
    // wrapper, and whose data is the catalog refusal. The action rejects with
    // it as it came; `error` holds it read.
    const refusal = Object.assign(
      new ConvexError({ code: 'invalid_input', field: 'sessionId' }),
      { message: '[CONVEX M(auth:revokeSession)] Server Error' },
    )
    revokeSessionMutation.mockRejectedValueOnce(refusal)
    await expect(sessions.revoke('s-gone')).rejects.toBe(refusal)
    expect(sessions.error.value).toEqual({ code: 'invalid_input', data: { field: 'sessionId' }, message: 'That session has already ended.' })

    // An app's own ConvexError('text') carries no code: it reads as
    // unavailable, still with its own text, not the wrapper.
    revokeSessionMutation.mockRejectedValueOnce(Object.assign(new ConvexError('That device is already gone.'), { message: '[CONVEX M(auth:revokeSession)] Server Error' }))
    await expect(sessions.revoke('s-gone')).rejects.toBeInstanceOf(ConvexError)
    expect(sessions.error.value).toMatchObject({ code: 'unavailable', data: { service: 'backend', reason: 'unexpected' }, message: 'That device is already gone.' })

    // The next action clears the last failure.
    await sessions.revoke('s-other')
    expect(sessions.error.value).toBeNull()
  })

  it('revokeOthers goes through the auth client and throws on failure', async () => {
    const sessions = withSessions()
    await sessions.revokeOthers()
    expect(client.revokeOtherSessions).toHaveBeenCalled()

    client.revokeOtherSessions.mockResolvedValueOnce({ error: { message: 'nope' } })
    await expect(sessions.revokeOthers()).rejects.toThrow('nope')
    // The auth client's own text stays on what was thrown; `error` words it for the person.
    expect(sessions.error.value?.message).toBe('Something went wrong. Try again in a moment.')

    client.revokeOtherSessions.mockResolvedValueOnce({ error: { status: 429, statusText: 'Too Many Requests', message: 'Too many requests', retryAfter: 5000 } })
    await expect(sessions.revokeOthers()).rejects.toThrow()
    expect(sessions.error.value).toMatchObject({ code: 'rate_limited', data: { retryAfter: 5000 } })
  })
})

describe('describeUserAgent', () => {
  it('labels browser and platform', () => {
    expect(describeUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120 Safari/537')).toBe('Chrome · macOS')
    // Phones: an iPhone says "like Mac OS X", an Android phone "Linux", and each browser on an iPhone has a name of its own.
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
    expect(describeUserAgent(`${iphone} Version/18.0 Mobile/15E148 Safari/604.1`)).toBe('Safari · iOS')
    expect(describeUserAgent(`${iphone} CriOS/142.0.7444.77 Mobile/15E148 Safari/604.1`)).toBe('Chrome · iOS')
    expect(describeUserAgent(`${iphone} FxiOS/142.0 Mobile/15E148 Safari/605.1.15`)).toBe('Firefox · iOS')
    expect(describeUserAgent(`${iphone} Version/18.0 EdgiOS/142.0.3595.66 Mobile/15E148 Safari/604.1`)).toBe('Edge · iOS')
    expect(describeUserAgent('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36')).toBe('Chrome · Android')
    expect(describeUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:142.0) Gecko/20100101 Firefox/142.0')).toBe('Firefox · Linux')
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 OPR/125.0.0.0')).toBe('Opera · Windows')
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0) Gecko Firefox/121')).toBe('Firefox · Windows')
    expect(describeUserAgent('curl/8.4.0')).toBeNull()
    expect(describeUserAgent('Mozilla/5.0 (X11; Linux x86_64) Unknown/1.0')).toBe('Browser · Linux')
  })

  it('reads null for a session without a user agent, so the page words an unknown device', () => {
    expect(describeUserAgent(null)).toBeNull()
    expect(describeUserAgent('')).toBeNull()
    expect(describeUserAgent()).toBeNull()
  })
})

describe('useAuth account additions', () => {
  it('updateUser forwards profile fields', async () => {
    const auth = inSetup(() => useAuth())
    await auth.updateUser({ name: 'Ada L.' })
    expect(client.updateUser).toHaveBeenCalledWith({ name: 'Ada L.' })
  })

  it('offers no link-based email change or verification', () => {
    const auth = inSetup(() => useAuth()) as unknown as Record<string, unknown>
    expect(auth.changeEmail).toBeUndefined()
    expect(auth.sendVerificationEmail).toBeUndefined()
  })
})

describe('useEmailChange', () => {
  beforeEach(() => {
    user.value = { email: 'ada@example.com', emailVerified: true }
    client.emailOtp.sendVerificationOtp.mockClear()
    client.emailOtp.requestEmailChange.mockClear()
    client.emailOtp.changeEmail.mockClear()
  })

  it('takes a code from the current address, then one from the new address', async () => {
    const onChanged = vi.fn()
    const change = inSetup(() => useEmailChange({ onChanged }))
    change.newEmail.value = ' ada@new.example '

    await change.start()
    expect(client.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({ email: 'ada@example.com', type: 'email-verification' })
    expect(change.step.value).toBe('confirm-current')

    change.otp.value = '111111'
    await change.confirmCurrent()
    expect(client.emailOtp.requestEmailChange).toHaveBeenCalledWith({ newEmail: 'ada@new.example', otp: '111111' })
    expect(change.step.value).toBe('verify-new')
    expect(change.otp.value).toBe('')

    change.otp.value = '222222'
    await change.verifyNew()
    expect(client.emailOtp.changeEmail).toHaveBeenCalledWith({ newEmail: 'ada@new.example', otp: '222222' })
    expect(change.step.value).toBe('done')
    expect(onChanged).toHaveBeenCalledWith('ada@new.example')
  })

  it('drops a step on its way on reset: no longer pending, and its late answer moves nothing', async () => {
    const change = inSetup(() => useEmailChange())
    change.newEmail.value = 'ada@new.example'
    await change.start()
    let release!: (answer: { data: unknown, error: unknown }) => void
    client.emailOtp.requestEmailChange.mockImplementationOnce(() => new Promise((resolve) => {
      release = resolve
    }))
    change.otp.value = '111111'
    const confirming = change.confirmCurrent()
    expect(change.isPending.value).toBe(true)
    change.reset()
    expect(change.isPending.value).toBe(false)
    release({ data: { status: true }, error: null })
    await confirming
    expect([change.step.value, change.isPending.value, change.error.value]).toEqual(['enter-email', false, null])
  })

  it('clears a failure on clearError(), where the form clears it as the person types', async () => {
    const change = inSetup(() => useEmailChange())
    change.newEmail.value = 'ADA@example.com'
    await change.start()
    expect(change.error.value?.code).toBe('invalid_input')
    change.clearError()
    expect(change.error.value).toBeNull()
  })

  it('sends nothing for the current address or one validateEmail refuses', async () => {
    const change = inSetup(() => useEmailChange({ validateEmail: email => email.endsWith('@acme.com') || 'Use your Acme address.' }))
    change.newEmail.value = 'ADA@example.com'
    await change.start()
    expect(change.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'email' }, message: 'That is already your email address.' })
    change.newEmail.value = 'ada@other.example'
    await change.start()
    expect(change.error.value?.message).toBe('Use your Acme address.')
    expect(change.emailValid.value).toBe(false)
    expect(client.emailOtp.sendVerificationOtp).not.toHaveBeenCalled()
    expect(change.step.value).toBe('enter-email')
  })

  it('never rejects: a wrong code stays on its step, a rate limit says when to retry', async () => {
    const change = inSetup(() => useEmailChange())
    change.newEmail.value = 'ada@new.example'
    await change.start()

    client.emailOtp.requestEmailChange.mockResolvedValueOnce({ data: null, error: { status: 400, message: 'Invalid OTP', statusText: 'Bad Request' } })
    await expect(change.confirmCurrent()).resolves.toBeUndefined()
    expect(change.step.value).toBe('confirm-current')
    // A body without a code is no refusal the catalog knows: its text is the auth client's, not the person's.
    expect(change.error.value?.message).toBe('Something went wrong. Try again in a moment.')
    expect(change.isPending.value).toBe(false)

    client.emailOtp.requestEmailChange.mockResolvedValueOnce({ data: null, error: { status: 429, retryAfter: 61_000, statusText: 'Too Many Requests' } })
    await change.confirmCurrent()
    expect(change.retryAfter.value).toBe(61)
    expect(change.error.value).toMatchObject({ code: 'rate_limited', message: 'Too many requests. Try again in 61 seconds.' })

    change.reset()
    expect(change.step.value).toBe('enter-email')
    expect(change.newEmail.value).toBe('')
    expect(change.error.value).toBeNull()
  })
})
