import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { backendError, getBackendError } from '#hub/errors'

// "Confirm it's you": useReauthentication over a stand-in auth client and
// live connection, and the dialog that drives it. A refused sensitive action
// waits for the person to sign in again, marked as a re-authentication of
// this browser's session, then runs once more on the new session's token.

type Answer = { data?: unknown, error?: Record<string, unknown> | null }
const ok = (data: unknown = { user: { id: 'u1' } }): Answer => ({ data, error: null })

const user = ref<Record<string, unknown> | null>({ id: 'u1', email: 'ada@example.com' })
/** The live connection: loading while it takes up a new session's token. */
const connecting = ref(false)
const refetch = vi.fn(async () => {
  // The session changed: the connection takes up the new token, which settles a moment later.
  connecting.value = true
  setTimeout(() => (connecting.value = false), 5)
})
const client = {
  signIn: {
    passkey: vi.fn(async (_options?: unknown): Promise<Answer> => ok()),
    emailOtp: vi.fn(async (_options?: unknown): Promise<Answer> => ok()),
  },
  twoFactor: {
    verifyTotp: vi.fn(async (_options?: unknown): Promise<Answer> => ok()),
    verifyBackupCode: vi.fn(async (_options?: unknown): Promise<Answer> => ok()),
  },
  emailOtp: { sendVerificationOtp: vi.fn(async (_options?: unknown): Promise<Answer> => ok({ success: true })) },
  admin: { checkRolePermission: vi.fn(() => false) },
}

vi.mock('nuxt-convex-module/better-auth/client', () => ({
  // What a passkey form loads before the tap (utils/passkey-prompt.ts).
  loadAuthClient: async () => client,
  useBetterAuth: () => ({
    isLoading: computed(() => false),
    isAuthenticated: computed(() => user.value !== null),
    fetchAccessToken: vi.fn(async () => 'token'),
    client,
    session: ref({ data: { session: { id: 's1' }, user: user.value }, isPending: false, refetch }),
    user: computed(() => user.value),
    authVersion: computed(() => 's1'),
  }),
}))

const { useReauthentication } = await import('../../src/runtime/auth/composables/use-reauthentication')
const { registerComponents } = await import('../helpers/register-components')
await registerComponents('ReauthenticateDialog')
const { default: ReauthenticateDialog } = await import('../../src/runtime/auth/components/ReauthenticateDialog.vue')
const { ConvexAuthStateKey } = await import('nuxt-convex-module/client')

const MARKED = { fetchOptions: { headers: { 'x-backend-reauthenticate': '1' } } }
const refusal = () => backendError('reauthentication_required')

/** The live connection the app provides, as the base module's auth plugin does. */
const connection = () => ({ [ConvexAuthStateKey as symbol]: { isLoading: computed(() => connecting.value), isAuthenticated: computed(() => true), isRefreshing: computed(() => false) } })

/**
 * The composable, called in a component under the live connection, as the
 * app does: by default one that asks the person itself (`prompt: true`),
 * as an app's own dialog would.
 */
function setup(options: { prompt?: boolean } = { prompt: true }) {
  let reauth!: ReturnType<typeof useReauthentication>
  const wrapper = mount(defineComponent({
    setup() {
      reauth = useReauthentication(options)
      return () => h('div')
    },
  }), { global: { provide: connection() } })
  return { reauth, wrapper }
}

const mounted: VueWrapper[] = []
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount()
})

beforeEach(() => {
  vi.clearAllMocks()
  user.value = { id: 'u1', email: 'ada@example.com' }
  connecting.value = false
})

describe('useReauthentication', () => {
  it('runs an action that needs nothing, and asks nothing', async () => {
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    expect(await reauth.withReauthentication(async () => 'done')).toBe('done')
    expect(reauth.isRequired.value).toBe(false)
  })

  it('asks for a code to the account\'s own address when the server refuses, then runs the action again on the new token', async () => {
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const action = vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValueOnce('removed')
    const result = reauth.withReauthentication(action)
    await flushPromises()
    expect(reauth.isRequired.value).toBe(true)
    expect(reauth.email.value).toBe('ada@example.com')

    await reauth.sendCode()
    expect(client.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({ email: 'ada@example.com', type: 'sign-in', ...MARKED })
    expect(reauth.step.value).toBe('verify-code')

    reauth.otp.value = ' 123456 '
    const verified = reauth.verifyCode()
    await verified
    expect(client.signIn.emailOtp).toHaveBeenCalledWith({ email: 'ada@example.com', otp: '123456', ...MARKED })
    expect(refetch).toHaveBeenCalledOnce()
    // The action ran again only once the connection had taken up the new token.
    expect(connecting.value).toBe(false)
    expect(await result).toBe('removed')
    expect(action).toHaveBeenCalledTimes(2)
    expect(reauth.isRequired.value).toBe(false)
    expect(reauth.step.value).toBe('choose')
  })

  /** A refused action, and the emailed code answered as for an account with the authenticator app on. */
  async function atTwoFactor() {
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const action = vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValueOnce('removed')
    const result = reauth.withReauthentication(action)
    await flushPromises()
    await reauth.sendCode()
    reauth.otp.value = '123456'
    client.signIn.emailOtp.mockResolvedValueOnce(ok({ twoFactorRedirect: true, twoFactorMethods: ['totp'] }))
    await reauth.verifyCode()
    return { reauth, action, result }
  }

  it('asks an account with an authenticator app for the app\'s code too, before the action runs again', async () => {
    const { reauth, action, result } = await atTwoFactor()
    expect(reauth.step.value).toBe('two-factor')
    expect(reauth.isRequired.value).toBe(true)
    expect(action).toHaveBeenCalledOnce()
    // The session has not changed: the server keeps the old one until this code.
    expect(refetch).not.toHaveBeenCalled()

    await reauth.verifyTwoFactor()
    expect(client.twoFactor.verifyTotp).not.toHaveBeenCalled()
    expect(reauth.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'twoFactorCode', reason: 'required' } })

    reauth.twoFactorCode.value = '123 456'
    await reauth.verifyTwoFactor()
    expect(client.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456', ...MARKED })
    expect(await result).toBe('removed')
    expect(refetch).toHaveBeenCalledOnce()
    expect(reauth.step.value).toBe('choose')
    expect(reauth.twoFactorCode.value).toBe('')
  })

  it('takes a backup code in the app\'s place, and clears the field on a switch and on Back', async () => {
    const { reauth, result } = await atTwoFactor()
    client.twoFactor.verifyTotp.mockResolvedValueOnce({ data: null, error: { code: 'INVALID_CODE', status: 401, message: 'x' } })
    reauth.twoFactorCode.value = '000000'
    await reauth.verifyTwoFactor()
    expect(reauth.step.value).toBe('two-factor')
    expect(reauth.error.value).not.toBeNull()

    reauth.withBackupCode.value = true
    expect(reauth.twoFactorCode.value).toBe('')
    expect(reauth.error.value).toBeNull()
    reauth.back()
    expect([reauth.step.value, reauth.withBackupCode.value]).toEqual(['choose', false])

    client.signIn.emailOtp.mockResolvedValueOnce(ok({ twoFactorRedirect: true }))
    await reauth.sendCode()
    reauth.otp.value = '123456'
    await reauth.verifyCode()
    reauth.withBackupCode.value = true
    reauth.twoFactorCode.value = 'ABCDE-12345'
    await reauth.verifyTwoFactor()
    expect(client.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: 'ABCDE-12345', ...MARKED })
    expect(await result).toBe('removed')
  })

  it('tries the action again while the connection still carries the old token after the sign-in', async () => {
    // As in a real app: the session's refetch returns before the connection starts taking up the new token.
    refetch.mockImplementationOnce(async () => {})
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const action = vi.fn()
      .mockRejectedValueOnce(refusal())
      .mockRejectedValueOnce(refusal())
      .mockRejectedValueOnce(refusal())
      .mockResolvedValueOnce('replayed')
    const result = reauth.withReauthentication(action)
    await flushPromises()
    reauth.otp.value = '123456'
    await reauth.verifyCode()
    expect(await result).toBe('replayed')
    expect(action).toHaveBeenCalledTimes(4)
  })

  it('tries it again where the old session, ended by the sign-in, reads as signed out', async () => {
    refetch.mockImplementationOnce(async () => {})
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const signedOut = () => backendError('unauthenticated')
    const action = vi.fn().mockRejectedValueOnce(refusal()).mockRejectedValueOnce(signedOut()).mockResolvedValueOnce('replayed')
    const result = reauth.withReauthentication(action)
    await flushPromises()
    reauth.otp.value = '123456'
    await reauth.verifyCode()
    expect(await result).toBe('replayed')
    expect(action).toHaveBeenCalledTimes(3)
  })

  it('gives up after a few tries, with the refusal as it came', async () => {
    refetch.mockImplementationOnce(async () => {})
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const action = vi.fn().mockRejectedValue(refusal())
    const result = reauth.withReauthentication(action)
    await flushPromises()
    reauth.otp.value = '123456'
    await reauth.verifyCode()
    await expect(result).rejects.toSatisfy(error => getBackendError(error)?.code === 'reauthentication_required')
    expect(action).toHaveBeenCalledTimes(7)
  })

  it('confirms with a passkey, and keeps another account\'s refusal where the person is', async () => {
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    client.signIn.passkey.mockResolvedValueOnce({ data: null, error: { code: 'forbidden', reason: 'other_account', status: 403, message: 'x' } })
    const result = reauth.withReauthentication(vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValueOnce('saved'))
    await flushPromises()

    await reauth.withPasskey()
    expect(client.signIn.passkey).toHaveBeenCalledWith(MARKED)
    expect(reauth.error.value).toMatchObject({ code: 'forbidden', data: { reason: 'other_account' } })
    expect(reauth.isRequired.value).toBe(true)

    await reauth.withPasskey()
    expect(await result).toBe('saved')
  })

  it('rejects with the first refusal when the person cancels, and leaves the session alone', async () => {
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const first = refusal()
    const result = reauth.withReauthentication(vi.fn().mockRejectedValue(first))
    await flushPromises()
    reauth.cancel()
    await expect(result).rejects.toBe(first)
    expect(refetch).not.toHaveBeenCalled()
  })

  it('refuses at once, saying what to add, when nothing on the page can ask', async () => {
    const { reauth, wrapper } = setup({})
    mounted.push(wrapper)
    const first = refusal()
    const action = vi.fn().mockRejectedValue(first)
    const failure = await reauth.withReauthentication(action).catch((error: Error) => error) as Error
    expect(getBackendError(failure)?.code).toBe('reauthentication_required')
    expect(failure.message).toContain('<AppShell>')
    expect(failure.message).toContain('<ReauthenticateDialog />')
    expect(failure.cause).toBe(first)
    expect(action).toHaveBeenCalledOnce()
    expect(reauth.isRequired.value).toBe(false)
    await expect(reauth.reauthenticate()).rejects.toThrow('<AppShell>')

    // A prompt that came and went leaves nobody to ask either.
    const prompt = setup()
    prompt.wrapper.unmount()
    await expect(reauth.withReauthentication(vi.fn().mockRejectedValue(first))).rejects.toThrow('<AppShell>')
  })

  it('refuses what waits when the last prompt leaves the page', async () => {
    const { reauth, wrapper } = setup()
    const first = refusal()
    const result = reauth.withReauthentication(vi.fn().mockRejectedValue(first))
    await flushPromises()
    expect(reauth.isRequired.value).toBe(true)
    wrapper.unmount()
    await expect(result).rejects.toBe(first)
    expect(reauth.isRequired.value).toBe(false)
  })

  it('passes any other failure through without asking', async () => {
    const { reauth, wrapper } = setup()
    mounted.push(wrapper)
    const other = backendError('forbidden', { reason: 'impersonating' })
    await expect(reauth.withReauthentication(async () => {
      throw other
    })).rejects.toBe(other)
    expect(reauth.isRequired.value).toBe(false)
  })

  it('serves every waiting action with one sign-in, and shares its state across calls', async () => {
    const one = setup()
    const two = setup()
    mounted.push(one.wrapper, two.wrapper)
    const first = one.reauth.withReauthentication(vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValueOnce(1))
    const second = two.reauth.withReauthentication(vi.fn().mockRejectedValueOnce(refusal()).mockResolvedValueOnce(2))
    await flushPromises()
    expect(two.reauth.isRequired.value).toBe(true)
    await one.reauth.withPasskey()
    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(client.signIn.passkey).toHaveBeenCalledOnce()
  })
})

describe('<ReauthenticateDialog>', () => {
  /** A page with a button that starts a sensitive action, and the dialog. */
  function page(dialogs = 1) {
    let reauth!: ReturnType<typeof useReauthentication>
    const wrapper = mount(defineComponent({
      setup() {
        reauth = useReauthentication()
        return () => h('main', [
          h('button', { id: 'opener', type: 'button', onClick: () => reauth.reauthenticate().catch(() => {}) }, 'Remove passkey'),
          ...Array.from({ length: dialogs }, () => h(ReauthenticateDialog)),
        ])
      },
    }), { attachTo: document.body, global: { provide: connection() } })
    mounted.push(wrapper)
    return { wrapper, reauth }
  }

  it('renders nothing until a sensitive action asks', () => {
    const { wrapper } = page()
    expect(wrapper.find('dialog').exists()).toBe(false)
  })

  it('opens on its first control, closes on Escape, and gives focus back to the button that asked', async () => {
    const { wrapper, reauth } = page()
    const opener = wrapper.get<HTMLButtonElement>('#opener')
    opener.element.focus()
    await opener.trigger('click')
    await flushPromises()
    await nextTick()

    const dialog = wrapper.get('dialog[data-reauthenticate="dialog"]')
    expect(dialog.attributes('aria-labelledby')).toBe(wrapper.get('[data-reauthenticate="title"]').attributes('id'))
    expect(document.activeElement).toBe(wrapper.get('[data-reauthenticate="step-choose"] button').element)

    // Escape is the browser's cancel of a modal dialog.
    await dialog.trigger('cancel')
    await flushPromises()
    expect(reauth.isRequired.value).toBe(false)
    expect(wrapper.find('dialog').exists()).toBe(false)
    expect(document.activeElement).toBe(opener.element)
    expect(wrapper.findComponent(ReauthenticateDialog).emitted('canceled')).toHaveLength(1)
  })

  it('moves focus to the code once one was sent, and to Cancel\'s outcome', async () => {
    const { wrapper } = page()
    await wrapper.get('#opener').trigger('click')
    await flushPromises()
    await wrapper.get('[data-reauthenticate="send-code"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(wrapper.get('[data-reauthenticate="input-otp"]').element)
    expect(wrapper.get('[data-reauthenticate="sent-note"]').text()).toContain('ada@example.com')
    await wrapper.get('[data-reauthenticate="cancel"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('dialog').exists()).toBe(false)
  })

  it('asks for the authenticator app\'s code in the dialog, focused and labelled, and for a backup code on a switch', async () => {
    const { wrapper, reauth } = page()
    await wrapper.get('#opener').trigger('click')
    await flushPromises()
    await wrapper.get('[data-reauthenticate="send-code"]').trigger('click')
    await flushPromises()
    client.signIn.emailOtp.mockResolvedValueOnce(ok({ twoFactorRedirect: true }))
    await wrapper.get('[data-reauthenticate="input-otp"]').setValue('123456')
    await wrapper.get('[data-reauthenticate="step-verify-code"]').trigger('submit')
    await flushPromises()
    await nextTick()

    const field = wrapper.get('[data-reauthenticate="input-two-factor-code"]')
    expect(document.activeElement).toBe(field.element)
    expect(field.attributes()).toMatchObject({ autocomplete: 'one-time-code', inputmode: 'numeric' })
    expect(field.attributes('aria-describedby')).toBe(wrapper.get('[data-reauthenticate="two-factor-note"]').attributes('id'))

    await wrapper.get('[data-reauthenticate="two-factor-switch"]').trigger('click')
    expect(wrapper.get('[data-reauthenticate="input-two-factor-code"]').attributes()).toMatchObject({ autocomplete: 'off', inputmode: 'text' })
    await wrapper.get('[data-reauthenticate="input-two-factor-code"]').setValue('ABCDE-12345')
    await wrapper.get('[data-reauthenticate="step-two-factor"]').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => expect(reauth.isRequired.value).toBe(false))
    expect(client.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: 'ABCDE-12345', ...MARKED })
  })

  it('opens one dialog however many are on the page', async () => {
    const { wrapper } = page(2)
    await wrapper.get('#opener').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('dialog')).toHaveLength(1)
  })

  it('shows the bot check\'s widget inside the dialog when it asks for a click, and gives focus back', async () => {
    const { challengeAnswer } = await import('../../src/runtime/protection/challenge')
    let options!: Record<string, (...args: unknown[]) => void>
    const turnstile = { render: vi.fn((_host: HTMLElement, given: typeof options) => (options = given, 'widget-1')), remove: vi.fn() }
    vi.stubGlobal('turnstile', turnstile)
    try {
      const { wrapper } = page()
      await wrapper.get('#opener').trigger('click')
      await flushPromises()
      await nextTick()
      const dialog = wrapper.get('dialog').element
      const sendButton = wrapper.get<HTMLButtonElement>('[data-reauthenticate="send-code"]').element
      sendButton.focus()

      const answer = challengeAnswer('site-key', { caption: 'Confirm you are a person' })
      await flushPromises()
      const host = turnstile.render.mock.calls[0]![0]
      // Outside the open modal dialog, the page is inert: the widget lives inside it.
      expect(host.closest('dialog')).toBe(dialog)
      options['before-interactive-callback']!()
      expect(document.activeElement).toBe(host)

      options.callback!('answer-token')
      expect(await answer).toBe('answer-token')
      expect(host.isConnected).toBe(false)
      expect(document.activeElement).toBe(sendButton)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('says why a step failed, in an alert', async () => {
    const { wrapper } = page()
    client.emailOtp.sendVerificationOtp.mockResolvedValueOnce({ data: null, error: { code: 'rate_limited', retryAfter: 30_000, status: 429 } })
    await wrapper.get('#opener').trigger('click')
    await flushPromises()
    await wrapper.get('[data-reauthenticate="send-code"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-reauthenticate="error"][role="alert"]').text()).toBe('Too many requests. Try again in 30 seconds.')
    expect(getBackendError({ error: { code: 'reauthentication_required', status: 403 } })?.message).toBe('Confirm it\'s you to continue: this needs a recent sign-in.')
  })
})
