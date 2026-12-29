import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useNuxtApp } from '#imports'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { backendError } from '#hub/errors'
import { useReportForm, type UseReportFormReturn } from '../../src/runtime/ai/composables/use-report-form'
import { useContactForm, type UseContactFormReturn } from '../../src/runtime/email/composables/use-contact-form'
import { useSignInAlerts, type UseSignInAlertsReturn } from '../../src/runtime/auth/composables/use-sign-in-alerts'
import type { SignInAlert } from '../../src/runtime/auth/components/account/security-alerts'

// The two headless composables of the UI kit: a signed-in person's report of
// one thing (`useReportForm`, over `reportContent`) and the account's
// sign-in alerts (`useSignInAlerts`, over `listSignInAlerts` and the
// sessions). Each is driven through its bindings, as markup of an app's own
// would drive it.

const { report, notice, revoke, alerts, sessions } = vi.hoisted(() => ({
  report: vi.fn(async (_args: Record<string, unknown>) => null),
  notice: vi.fn(async (_args: Record<string, unknown>) => null),
  revoke: vi.fn(async (_id: string) => {}),
  alerts: { value: undefined as unknown },
  sessions: { value: [] as Array<{ id: string, current: boolean }> },
}))

vi.mock('nuxt-convex-module/client', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  useMutation: () => report,
  useAction: () => notice,
}))
// The page the form is on: a strip's own page unless a test moves it.
mockNuxtImport('useRoute', () => () => route)
mockNuxtImport('useRequestURL', () => () => new URL(`https://panels.example${route.fullPath}#appeal=secret`))
vi.mock('../../src/runtime/protection/composables/use-human-check', () => ({ useHumanCheck: () => ({ token: async () => 'human-token' }) }))
vi.mock('../../src/runtime/core/composables/use-page-path', () => ({ usePagePath: () => computed(() => '/report') }))
vi.mock('../../src/runtime/auth/components/account/security-alerts', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  useSignInAlertsState: () => ({
    alerts: computed(() => alerts.value as SignInAlert[] | undefined),
    isLoading: computed(() => alerts.value === undefined),
    error: computed(() => null),
  }),
}))
vi.mock('../../src/runtime/auth/composables/use-sessions', () => ({
  useSessions: () => ({ sessions: computed(() => sessions.value), revoke }),
}))

const route = reactive({ path: '/s/strip_1', fullPath: '/s/strip_1', query: {} as Record<string, string> })
const signedIn = ref(true)
const sessionLoading = ref(false)

/** Mount a composable inside a component, signed in or out. */
function withComposable<T>(setup: () => T): T {
  let result!: T
  mount(defineComponent({
    setup() {
      result = setup()
      return () => h('div')
    },
  }), { global: { provide: { [ConvexAuthStateKey as symbol]: { isAuthenticated: signedIn, isLoading: sessionLoading } } } })
  return result
}

const strip = { table: 'strips', id: 'strip_1' }
const submit = (form: UseReportFormReturn) => (form.bind.root.onSubmit as (event: Event) => void)(new Event('submit'))
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(route, { path: '/s/strip_1', fullPath: '/s/strip_1', query: {} })
  sessionLoading.value = false
  signedIn.value = true
  alerts.value = undefined
  sessions.value = []
})

const api = { sendNotice: {} as never, reportContent: {} as never }
const type = (bag: Record<string, unknown>, value: string) => (bag.onInput as (event: Event) => void)({ target: { value } } as unknown as Event)

describe('useReportForm: a notice (DSA Art. 16)', () => {
  it('sends the address of the page, the reason, why, the reporter and the good-faith statement, and says it was received', async () => {
    signedIn.value = false
    const form = withComposable(() => useReportForm(strip, { api }))
    expect(form.mode).toBe('notice')
    // The address of the page the form is on, without the fragment an appeal token travels in.
    expect(form.url.value).toBe('https://panels.example/s/strip_1')
    expect(form.bind.urlInput.value).toBe('https://panels.example/s/strip_1')
    ;(form.bind.reason('illegal').onChange as () => void)()
    type(form.bind.details, 'It copies my published book page for page.')
    type(form.bind.nameInput, 'Ada Lovelace')
    type(form.bind.emailInput, 'ada@example.com')
    ;(form.bind.goodFaithInput.onChange as (event: Event) => void)({ target: { checked: true } } as unknown as Event)
    submit(form)
    expect(form.state.value).toBe('pending')
    await flush()
    expect(notice).toHaveBeenCalledWith({
      url: 'https://panels.example/s/strip_1',
      reason: 'illegal',
      details: 'It copies my published book page for page.',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      goodFaith: true,
      subject: strip,
      human: 'human-token',
    })
    expect(report).not.toHaveBeenCalled()
    expect(form.state.value).toBe('sent')
    expect(form.announcement.value).toBe('Thanks. We received your report and will email you our decision.')
  })

  it('asks for a name and an address, except about child sexual abuse material', async () => {
    const form = withComposable(() => useReportForm(strip, { api }))
    form.reason.value = 'abuse'
    form.details.value = 'Threats in every panel.'
    form.goodFaith.value = true
    expect(form.contactRequired.value).toBe(true)
    expect(form.bind.nameInput.required).toBe(true)
    await expect(form.send()).resolves.toBe(false)
    expect(form.errorField.value).toBe('name')
    expect(form.bind.nameInput['aria-invalid']).toBe('true')
    form.reason.value = 'child_abuse'
    expect(form.contactRequired.value).toBe(false)
    await expect(form.send()).resolves.toBe(true)
    expect(notice).toHaveBeenCalledWith(expect.not.objectContaining({ email: expect.anything() }))
    expect(form.announcement.value).toBe('Thanks. We received your report.')
  })

  it('refuses without the good-faith statement, and signs a request about an intimate image', async () => {
    const form = withComposable(() => useReportForm(strip, { api }))
    form.reason.value = 'intimate'
    form.details.value = 'It is me, shared without my consent.'
    form.name.value = 'Ada Lovelace'
    form.email.value = 'ada@example.com'
    expect(form.signatureRequired.value).toBe(true)
    await expect(form.send()).resolves.toBe(false)
    expect(form.errorField.value).toBe('signature')
    form.signature.value = 'Ada Lovelace'
    await expect(form.send()).resolves.toBe(false)
    expect(form.errorField.value).toBe('goodFaith')
    expect(form.labels.errorMessage(form.error.value)).toBe('Confirm that your report is accurate and made in good faith.')
    expect(notice).not.toHaveBeenCalled()
    form.goodFaith.value = true
    await expect(form.send()).resolves.toBe(true)
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ signature: 'Ada Lovelace', goodFaith: true }))
  })

  it('refuses without a reason, naming the field, and sends nothing', async () => {
    const form = withComposable(() => useReportForm(strip, { api }))
    await expect(form.send()).resolves.toBe(false)
    expect(notice).not.toHaveBeenCalled()
    expect(form.state.value).toBe('refused')
    expect(form.errorField.value).toBe('reason')
    expect(form.bind.reasons['aria-invalid']).toBe('true')
    expect(form.labels.errorMessage(form.error.value)).toBe('Give a reason.')
  })

  it('offers the reasons an app picks, in its order, and takes the address an app gives', () => {
    const form = withComposable(() => useReportForm(strip, { reasons: ['spam', 'abuse'], url: 'https://panels.example/s/other', api }))
    expect(form.reasons.value).toEqual(['spam', 'abuse'])
    expect(form.url.value).toBe('https://panels.example/s/other')
  })

  it('carries the honeypot in a hidden wrapper, under a name no browser fills, and promises no decision for it', async () => {
    const form = withComposable(() => useReportForm(strip, { api }))
    form.reason.value = 'abuse'
    form.details.value = 'A bot fills every field.'
    form.name.value = 'Bot'
    form.email.value = 'bot@example.com'
    form.goodFaith.value = true
    form.website.value = 'https://spam.example'
    expect(form.bind.honeypot).toMatchObject({ 'hidden': true, 'aria-hidden': 'true' })
    expect(form.bind.honeypotInput).toMatchObject({ 'name': 'nuxt-backend-trap', 'autocomplete': 'off', 'tabindex': -1, 'aria-hidden': 'true' })
    await form.send()
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ website: 'https://spam.example' }))
    expect(form.announcement.value).toBe('Thanks. We received your report.')
  })

  it('names the address the report page was opened with, and never the report page\'s own', () => {
    Object.assign(route, { path: '/report', fullPath: '/report?url=https%3A%2F%2Fpanels.example%2Fs%2Fstrip_9', query: { url: 'https://panels.example/s/strip_9' } })
    expect(withComposable(() => useReportForm(null, { api })).url.value).toBe('https://panels.example/s/strip_9')
    Object.assign(route, { path: '/report', fullPath: '/report?table=strips&id=strip_9', query: { table: 'strips', id: 'strip_9' } })
    expect(withComposable(() => useReportForm(null, { api })).url.value).toBe('')
    // On an item's own page, a `?url=` in the link someone shared names nothing.
    Object.assign(route, { path: '/s/strip_1', fullPath: '/s/strip_1?url=https%3A%2F%2Fpanels.example%2Fs%2Fstrip_9', query: { url: 'https://panels.example/s/strip_9' } })
    expect(withComposable(() => useReportForm(strip, { api })).url.value).toMatch(/^https:\/\/panels\.example\/s\/strip_1\b/)
  })

  it('follows the page, and the item an app names, as they change', async () => {
    const id = ref('strip_1')
    const form = withComposable(() => useReportForm(() => ({ table: 'strips', id: id.value }), { api }))
    expect(form.url.value).toBe('https://panels.example/s/strip_1')
    Object.assign(route, { path: '/s/strip_2', fullPath: '/s/strip_2' })
    await nextTick()
    expect(form.url.value).toBe('https://panels.example/s/strip_2')
    // A feed shows several strips: each form names its strip's own permalink.
    const feed = withComposable(() => useReportForm(() => ({ table: 'strips', id: id.value }), { url: () => `https://panels.example/s/${id.value}`, api }))
    id.value = 'strip_3'
    await nextTick()
    expect(feed.url.value).toBe('https://panels.example/s/strip_3')
  })

  it('says nothing on the next item\'s form of a report sent for the last one', async () => {
    for (const refused of [false, true]) {
      const id = ref('strip_1')
      const onSent = vi.fn()
      const onError = vi.fn()
      let answer!: () => void
      notice.mockImplementationOnce(() => new Promise((resolve, reject) => {
        answer = () => (refused ? reject(new Error('down')) : resolve(null))
      }))
      const form = withComposable(() => useReportForm(() => ({ table: 'strips', id: id.value }), { api, onSent, onError }))
      form.reason.value = 'child_abuse'
      form.details.value = 'It is abuse.'
      form.goodFaith.value = true
      const sent = form.send()
      await flush()
      id.value = 'strip_2'
      await nextTick()
      answer()
      await expect(sent).resolves.toBe(!refused)
      expect(notice).toHaveBeenLastCalledWith(expect.objectContaining({ subject: strip }))
      expect([form.state.value, form.error.value, form.announcement.value]).toEqual(['ready', null, ''])
      expect(onSent).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
    }
  })

  it('holds the limit\'s wait in seconds after a rate_limited failure, which is no refusal of the report', async () => {
    notice.mockRejectedValueOnce(backendError('rate_limited', { limit: 'report', retryAfter: 120_000 }))
    const form = withComposable(() => useReportForm(strip, { api }))
    form.reason.value = 'child_abuse'
    form.details.value = 'It is abuse.'
    form.goodFaith.value = true
    await expect(form.send()).resolves.toBe(false)
    expect(form.state.value).toBe('error')
    expect(form.retryAfter.value).toBe(120)
  })

  it('tells a failure that may pass on its own from the deployment\'s decision about the report', async () => {
    const outcomes: Array<[unknown, 'error' | 'refused']> = [
      [backendError('unavailable', { service: 'email', reason: 'provider_refused' }), 'error'],
      [backendError('not_ready', { reason: 'no_customer' }), 'error'],
      [new Error('[CONVEX A(moderation:sendNotice)] Server Error'), 'error'],
      [backendError('forbidden', { reason: 'bot_check' }), 'refused'],
      [backendError('unauthenticated', {}), 'refused'],
      [backendError('invalid_input', { field: 'details', reason: 'too_long' }), 'refused'],
    ]
    for (const [failure, state] of outcomes) {
      notice.mockRejectedValueOnce(failure)
      const form = withComposable(() => useReportForm(strip, { api }))
      form.reason.value = 'child_abuse'
      form.details.value = 'It is abuse.'
      form.goodFaith.value = true
      await expect(form.send()).resolves.toBe(false)
      expect(form.state.value, form.error.value?.code).toBe(state)
    }
  })
})

describe('useContactForm', () => {
  const contactApi = { submitContactMessage: {} as never }
  const write = (form: UseContactFormReturn) => {
    form.message.value = 'The export never arrives in my inbox.'
  }

  it('reads a limit, a service that is down and a crash as a failure on the way, and a decision about the message as a refusal', async () => {
    const outcomes: Array<[unknown, 'error' | 'refused']> = [
      [backendError('rate_limited', { limit: 'contact', retryAfter: 60_000 }), 'error'],
      [backendError('unavailable', { service: 'email', reason: 'provider_refused' }), 'error'],
      [new Error('[CONVEX A(email:submitContactMessage)] Server Error'), 'error'],
      [backendError('forbidden', { reason: 'bot_check' }), 'refused'],
      [backendError('invalid_input', { field: 'message', reason: 'too_long' }), 'refused'],
      [backendError('unauthenticated', {}), 'refused'],
    ]
    for (const [failure, state] of outcomes) {
      notice.mockRejectedValueOnce(failure)
      const form = withComposable(() => useContactForm({ api: contactApi }))
      write(form)
      await expect(form.send()).resolves.toBe(false)
      expect(form.state.value, form.error.value?.code).toBe(state)
    }
  })

  it('asks for a visitor\'s fields while the browser hydrates the server\'s render, then knows who is signed in', async () => {
    const nuxtApp = useNuxtApp()
    nuxtApp.isHydrating = true
    try {
      let first: boolean | undefined
      const form = withComposable(() => {
        const contact = useContactForm({ api: contactApi })
        first = contact.isSignedIn.value
        return contact
      })
      expect(first).toBe(false)
      await nextTick()
      expect(form.isSignedIn.value).toBe(true)
    }
    finally {
      nuxtApp.isHydrating = false
    }
  })

  it('holds a limit\'s wait in seconds', async () => {
    notice.mockRejectedValueOnce(backendError('rate_limited', { limit: 'contact', retryAfter: 60_000 }))
    const form = withComposable(() => useContactForm({ api: contactApi }))
    write(form)
    await form.send()
    expect(form.retryAfter.value).toBe(60)
    expect(form.error.value?.message).toBe('Too many requests. Try again in 60 seconds.')
  })
})

describe('useReportForm: a quick report', () => {
  it('files a signed-in person\'s reason and details through reportContent, with no notice fields', async () => {
    const form = withComposable(() => useReportForm(strip, { mode: 'quick', api }))
    form.reason.value = 'spam'
    form.details.value = '  It sells pills.  '
    await expect(form.send()).resolves.toBe(true)
    expect(report).toHaveBeenCalledWith({ subject: strip, reason: 'spam', details: 'It sells pills.' })
    expect(notice).not.toHaveBeenCalled()
    expect(form.announcement.value).toBe('Thanks. A person on our team will look at it.')
  })

  it('points someone signed out at the report page, with the thing in its address', async () => {
    signedIn.value = false
    const form = withComposable(() => useReportForm(strip, { mode: 'quick', api }))
    form.reason.value = 'spam'
    await form.send()
    expect(report).not.toHaveBeenCalled()
    expect(form.error.value?.code).toBe('unauthenticated')
    // The report page fills its link field from the address the link carries.
    expect(form.noticePath.value).toBe('/report?table=strips&id=strip_1&url=https%3A%2F%2Fpanels.example%2Fs%2Fstrip_1')
  })

  it('waits for the session before it decides who is reporting', async () => {
    sessionLoading.value = true
    signedIn.value = false
    const form = withComposable(() => useReportForm(strip, { mode: 'quick', api }))
    expect(form.isLoading.value).toBe(true)
    form.reason.value = 'spam'
    const sent = form.send()
    expect(form.state.value).toBe('pending')
    signedIn.value = true
    sessionLoading.value = false
    await expect(sent).resolves.toBe(true)
    expect(report).toHaveBeenCalledWith({ subject: strip, reason: 'spam' })
  })
})

describe('useSignInAlerts', () => {
  const laptop: SignInAlert = { at: Date.UTC(2026, 10, 3, 9, 12), browser: 'Firefox', os: 'macOS', recovery: false, sessionId: 'session_2' }
  const phone: SignInAlert = { at: Date.UTC(2026, 10, 2), os: 'iOS', recovery: true, sessionId: 'session_1' }

  it('says each alert in one sentence, with its device', () => {
    alerts.value = [laptop, phone]
    const signIns: UseSignInAlertsReturn = withComposable(() => useSignInAlerts())
    expect(signIns.device(laptop)).toBe('Firefox · macOS')
    expect(signIns.device(phone)).toBe('Browser · iOS')
    expect(signIns.sentence(laptop)).toMatch(/^New sign-in from Firefox · macOS, /)
    expect(signIns.sentence(phone)).toMatch(/^Recovery code used on Browser · iOS, /)
    expect(signIns.bind.alert(phone)['data-state']).toBe('recovery')
  })

  it('signs out a session still signed in elsewhere, never this browser\'s', async () => {
    alerts.value = [laptop, phone]
    sessions.value = [{ id: 'session_1', current: true }, { id: 'session_2', current: false }]
    const signIns = withComposable(() => useSignInAlerts())
    expect(signIns.canSignOut(laptop)).toBe(true)
    expect(signIns.canSignOut(phone)).toBe(false)
    const button = signIns.bind.signOut(laptop)
    expect(button['aria-label']).toMatch(/^Sign it out: Firefox · macOS, signed in /)
    await signIns.signOut(laptop)
    expect(revoke).toHaveBeenCalledWith('session_2')
    await signIns.signOut(phone)
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('signs out every session the device opened since, once its first one ended', async () => {
    const back: SignInAlert = { ...laptop, sessionIds: ['session_2', 'session_3', 'session_4'] }
    alerts.value = [back]
    sessions.value = [{ id: 'session_1', current: true }, { id: 'session_3', current: false }, { id: 'session_4', current: false }]
    let signIns = withComposable(() => useSignInAlerts())
    expect(signIns.canSignOut(back)).toBe(true)
    revoke.mockClear()
    await signIns.signOut(back)
    expect(revoke.mock.calls).toEqual([['session_3'], ['session_4']])
    // This browser is one of them: only the others go.
    sessions.value = [{ id: 'session_3', current: true }, { id: 'session_4', current: false }]
    signIns = withComposable(() => useSignInAlerts())
    revoke.mockClear()
    await signIns.signOut(back)
    expect(revoke.mock.calls).toEqual([['session_4']])
    sessions.value = [{ id: 'session_3', current: true }]
    signIns = withComposable(() => useSignInAlerts())
    expect(signIns.canSignOut(back)).toBe(false)
    expect(signIns.sessionOf(back)?.current).toBe(true)
  })

  it('keeps a failed sign-out in error, and rejects with it', async () => {
    alerts.value = [laptop]
    sessions.value = [{ id: 'session_2', current: false }]
    revoke.mockRejectedValueOnce(backendError('rate_limited', { limit: 'auth', retryAfter: 1000 }))
    const signIns = withComposable(() => useSignInAlerts())
    await expect(signIns.signOut(laptop)).rejects.toThrow()
    expect(signIns.error.value?.code).toBe('rate_limited')
    expect(signIns.isPending.value).toBe(false)
  })

  it('says when no new device signed in, in a polite status that stays in the page', () => {
    alerts.value = []
    const signIns = withComposable(() => useSignInAlerts())
    expect(signIns.status.value).toBe('No new device has signed in to your account.')
    expect(signIns.bind.status).toMatchObject({ 'role': 'status', 'aria-live': 'polite' })
    alerts.value = undefined
    expect(signIns.isLoading.value).toBe(true)
    expect(signIns.bind.root['aria-busy']).toBe('true')
  })
})
