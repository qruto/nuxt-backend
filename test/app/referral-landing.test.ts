import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, provide, reactive } from 'vue'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { makeFunctionReference } from 'convex/server'
import { backendError } from '#hub/errors'
import type { ReferralPreview } from '#hub/referrals'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { unawaited } from '../helpers/unawaited'
import type { UseReferralInviteOptions, UseReferralInviteReturn } from '../../src/runtime/billing/composables/use-referral-invite'
import { BackendApiKey } from '../../src/runtime/core/utils/namespace'
import { registerComponents } from '../helpers/register-components'

// The page a referral link opens, `/r/<code>`: the test app has no pages, so
// the route the link opens is stood in for, with its code and query.
const route = reactive<{ path: string, fullPath: string, params: Record<string, string | string[]>, query: Record<string, string> }>({ path: '/r/ADA123', fullPath: '/r/ADA123', params: { code: 'ADA123' }, query: {} })
mockNuxtImport('useRoute', () => () => route)

// The namespaces asked for with no fallback: in development, each one the app
// lacks warns that its backend file is missing.
const required = vi.hoisted(() => [] as string[])
vi.mock('../../src/runtime/core/utils/namespace', async (original) => {
  const actual = await original<typeof import('../../src/runtime/core/utils/namespace')>()
  return {
    ...actual,
    useBackendNamespace: (name: string, composable: string, api?: unknown) => {
      if (api === undefined && actual.useApiNamespace(name) === undefined) required.push(name)
      return actual.useBackendNamespace(name, composable, api)
    },
  }
})

await registerComponents('ReferralLanding')
const { default: ReferralLanding } = await import('../../src/runtime/billing/components/ReferralLanding.vue')
const { useReferralInvite } = await import('../../src/runtime/billing/composables/use-referral-invite')

// <ReferralLanding> over the backend mock, built on useReferralInvite: who
// invited the visitor and what they get, the sign-up that brings them back
// to claim, the claim itself (once on its own after that sign-up, else by
// the button), and each way it settles.

enableAutoUnmount(afterEach)
beforeEach(() => {
  Object.assign(route, { path: '/r/ADA123', fullPath: '/r/ADA123', params: { code: 'ADA123' }, query: {} })
})
afterEach(() => mockBackend().reset())

const PREVIEW: ReferralPreview = { inviter: 'Ada', program: { referred: { kind: 'discount', name: '20% off' }, referrer: { kind: 'months', months: 1 }, holdDays: 30, caps: { perReferrer: null, perMonth: null } } }

/** The backend of a public app (the phase read) with this link's preview. */
function backendWith(preview: ReferralPreview | null = PREVIEW, user?: Record<string, unknown>): MockBackend {
  const backend = mockBackend({ ...(user ? { user } : {}), queries: { 'backend:getAccessPhase': { phase: 'public' }, 'backend:getReferralPreview': (args: { code: string }) => (args.code === 'ADA123' ? preview : null) } })
  backend.stub('backend:claimReferral', () => ({ claimed: true }))
  return backend
}

async function landing(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(ReferralLanding)
  await flushPromises()
  return wrapper
}

/** The composable as an app's own page calls it. */
async function withInvite(options?: UseReferralInviteOptions): Promise<UseReferralInviteReturn> {
  let invite: UseReferralInviteReturn
  await mountSuspended(defineComponent({
    setup() {
      invite = useReferralInvite(options)
      return () => null
    },
  }))
  await flushPromises()
  return unawaited(invite!)
}

describe('useReferralInvite', () => {
  it('is not ready for another link\'s code until its preview lands', async () => {
    const backend = backendWith()
    const invite = await withInvite()
    expect([invite.isLoading.value, invite.isReady.value, invite.preview.value?.inviter]).toEqual([false, true, 'Ada'])

    backend.state.queries['backend:getReferralPreview'] = (args: { code: string }) => (args.code === 'ADA123' ? PREVIEW : undefined)
    Object.assign(route, { path: '/r/GRACE1', fullPath: '/r/GRACE1', params: { code: 'GRACE1' } })
    await flushPromises()
    expect([invite.isLoading.value, invite.isReady.value]).toEqual([true, false])

    backend.state.queries['backend:getReferralPreview'] = (args: { code: string }) => (args.code === 'GRACE1' ? { ...PREVIEW, inviter: 'Grace' } : PREVIEW)
    await flushPromises()
    expect([invite.isLoading.value, invite.isReady.value, invite.preview.value?.inviter]).toEqual([false, true, 'Grace'])
  })
})

const part = (wrapper: VueWrapper, name: string) => wrapper.find<HTMLElement>(`[data-referral="${name}"]`)
const state = (wrapper: VueWrapper) => part(wrapper, 'landing').attributes('data-state')

describe('the referral link\'s page', () => {
  it('checks the link first, as a busy status', async () => {
    const backend = mockBackend({ queries: { 'backend:getAccessPhase': { phase: 'public' } } })
    const wrapper = await landing()
    expect(state(wrapper)).toBe('checking')
    expect(part(wrapper, 'landing').attributes('aria-busy')).toBe('true')
    expect(part(wrapper, 'landing-status').attributes('role')).toBe('status')
    expect(part(wrapper, 'landing-status').text()).toBe('Checking the link…')
    backend.state.queries['backend:getReferralPreview'] = PREVIEW
    await flushPromises()
    expect(state(wrapper)).toBe('ready')
    expect(part(wrapper, 'landing').attributes('aria-busy')).toBeUndefined()
  })

  it('tells a visitor who invited them and what they get, and signs them up through a sign-in that returns here to claim', async () => {
    const backend = backendWith()
    const wrapper = await landing()
    expect(state(wrapper)).toBe('ready')
    expect(part(wrapper, 'landing-from').text()).toBe('Ada invited you.')
    expect(part(wrapper, 'landing-offer').text()).toBe('Sign up through this link and you get 20% off on your first payment.')
    expect(part(wrapper, 'landing-sign-up').attributes('href')).toBe(`/login?redirect=${encodeURIComponent('/r/ADA123?claim=1')}`)
    expect(part(wrapper, 'landing-claim').exists()).toBe(false)
    // Nothing is claimed for a visitor.
    expect(backend.callsTo('backend:claimReferral')).toEqual([])
  })

  it('tells a visitor while the app is closed that signing up takes an invite, and offers the ways in that come back here', async () => {
    const backend = backendWith()
    backend.state.queries['backend:getAccessPhase'] = { phase: 'early-access' }
    const wrapper = await landing()
    expect(state(wrapper)).toBe('ready')
    expect(part(wrapper, 'landing').attributes('data-closed')).toBe('true')
    expect(part(wrapper, 'landing-closed').text()).toBe('Signing up takes an invite right now. Once you have an account, come back to this link within a day to claim it.')
    // The invite page carries the code: the sign-in it leads to comes back here to claim.
    expect(part(wrapper, 'landing-invite').attributes('href')).toBe('/invite?ref=ADA123')
    expect(part(wrapper, 'landing-waitlist').attributes('href')).toBe('/waitlist')
    expect(part(wrapper, 'landing-sign-in').attributes('href')).toBe(`/login?redirect=${encodeURIComponent('/r/ADA123?claim=1')}`)
    // Only an account from the last day can still claim (`too_late` after it): the sign-in promises no more.
    expect(part(wrapper, 'landing-sign-in').text()).toBe('Signed up less than a day ago? Sign in to claim')
    expect(part(wrapper, 'landing-sign-up').exists()).toBe(false)

    // Invite only, the waitlist takes nobody new.
    backend.state.queries['backend:getAccessPhase'] = { phase: 'invite-only' }
    await flushPromises()
    expect(part(wrapper, 'landing-waitlist').exists()).toBe(false)
    expect(part(wrapper, 'landing-invite').exists()).toBe(true)

    // Public, the sign-up is the way in again.
    backend.state.queries['backend:getAccessPhase'] = { phase: 'public' }
    await flushPromises()
    expect(part(wrapper, 'landing').attributes('data-closed')).toBeUndefined()
    expect(part(wrapper, 'landing-sign-up').exists()).toBe(true)
    expect(part(wrapper, 'landing-closed').exists()).toBe(false)
  })

  it('offers a visitor no way in while the phase loads, neither the sign-up nor a ticket, and says it is checking', async () => {
    const backend = backendWith()
    delete backend.state.queries['backend:getAccessPhase']
    const wrapper = await landing()
    expect(state(wrapper)).toBe('ready')
    expect(part(wrapper, 'landing-from').text()).toBe('Ada invited you.')
    expect(part(wrapper, 'landing').attributes('aria-busy')).toBe('true')
    // Busy with words: a screen reader hears why there is no way in yet.
    expect(part(wrapper, 'landing-status').attributes('role')).toBe('status')
    expect(part(wrapper, 'landing-status').text()).toBe('Checking the link…')
    expect(part(wrapper, 'landing').attributes('data-closed')).toBeUndefined()
    for (const name of ['landing-sign-up', 'landing-closed', 'landing-invite', 'landing-waitlist', 'landing-sign-in']) expect(part(wrapper, name).exists()).toBe(false)

    backend.state.queries['backend:getAccessPhase'] = { phase: 'invite-only' }
    await flushPromises()
    expect(part(wrapper, 'landing').attributes('aria-busy')).toBeUndefined()
    expect(part(wrapper, 'landing-closed').exists()).toBe(true)
    expect(part(wrapper, 'landing-sign-up').exists()).toBe(false)
    expect(part(wrapper, 'landing-status').exists()).toBe(false)
  })

  it('offers the sign-up once the phase is still unread after a few seconds, as when it could not be read', async () => {
    // Time still runs for the page's own ticks; the wait is skipped ahead.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      const backend = backendWith()
      delete backend.state.queries['backend:getAccessPhase']
      const wrapper = await landing()
      expect(part(wrapper, 'landing-sign-up').exists()).toBe(false)
      // A connection that never opens leaves no visitor without a way in: the sign-up's own check still holds one without a ticket.
      await vi.advanceTimersByTimeAsync(5000)
      await flushPromises()
      expect(part(wrapper, 'landing').attributes('aria-busy')).toBeUndefined()
      expect(part(wrapper, 'landing-status').exists()).toBe(false)
      expect(part(wrapper, 'landing-sign-up').exists()).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('says whether the app is closed, for a page of the app\'s own, and lets a signed-in person claim whatever the phase', async () => {
    const backend = backendWith(PREVIEW, {})
    delete backend.state.queries['backend:getAccessPhase']
    const invite = await withInvite()
    // Not read yet: neither open nor closed.
    expect(invite.closed.value).toBeUndefined()
    backend.state.queries['backend:getAccessPhase'] = { phase: 'invite-only' }
    await flushPromises()
    expect(invite.closed.value).toBe(true)
    expect(invite.state.value).toBe('claimable')
    backend.state.queries['backend:getAccessPhase'] = { phase: 'public' }
    await flushPromises()
    expect(invite.closed.value).toBe(false)
  })

  it('reads a phase that could not be read as open, so the sign-up stays on offer', async () => {
    const backend = backendWith()
    delete backend.state.queries['backend:getAccessPhase']
    backend.fail('backend:getAccessPhase', backendError('unavailable', { service: 'backend', reason: 'unexpected' }))
    const wrapper = await landing()
    expect(part(wrapper, 'landing-sign-up').exists()).toBe(true)
    expect(part(wrapper, 'landing-closed').exists()).toBe(false)
  })

  it('offers the sign-up in an app without backend/access.ts, and warns of no missing file: such an app is open', async () => {
    backendWith()
    required.length = 0
    // The app's function tree with its referral program and no access functions.
    const api = { referrals: { getReferralPreview: makeFunctionReference('backend:getReferralPreview'), claimReferral: makeFunctionReference('backend:claimReferral') } }
    const wrapper = await mountSuspended(defineComponent({
      setup() {
        provide(BackendApiKey, api)
        return () => h(ReferralLanding)
      },
    }))
    await flushPromises()
    expect(part(wrapper, 'landing-sign-up').exists()).toBe(true)
    expect(part(wrapper, 'landing-closed').exists()).toBe(false)
    expect(required).toEqual([])
  })

  it('says a link no longer works in an app without backend/referrals.ts, instead of checking it forever', async () => {
    backendWith()
    const wrapper = await mountSuspended(defineComponent({
      setup() {
        provide(BackendApiKey, {})
        return () => h(ReferralLanding)
      },
    }))
    await flushPromises()
    expect(state(wrapper)).toBe('invalid')
    expect(part(wrapper, 'landing-status').text()).toBe('This link no longer works.')
  })

  it('words a trial, an offer of nothing, and an inviter without a name', async () => {
    backendWith({ inviter: null, program: { ...PREVIEW.program, referred: { kind: 'trial', days: 14 } } })
    const trial = await landing()
    expect(part(trial, 'landing-from').text()).toBe('A friend invited you.')
    expect(part(trial, 'landing-offer').text()).toBe('Sign up through this link and you get 14 days free before your first payment.')
    trial.unmount()

    backendWith({ inviter: 'Ada', program: { ...PREVIEW.program, referred: null } })
    const nothing = await landing()
    expect(part(nothing, 'landing-offer').text()).toBe('Sign up through this link and they will know it came from them.')
  })

  it('says a link that is no referral no longer works', async () => {
    route.params = { code: 'NOPE' }
    backendWith()
    const wrapper = await landing()
    expect(state(wrapper)).toBe('invalid')
    expect(part(wrapper, 'landing-status').text()).toBe('This link no longer works.')
    expect(part(wrapper, 'landing-sign-up').exists()).toBe(false)
  })

  it('says a link that cannot be read no longer works, and keeps the reason', async () => {
    const backend = backendWith()
    backend.fail('backend:getReferralPreview', backendError('rate_limited'))
    const wrapper = await landing()
    expect(state(wrapper)).toBe('invalid')
    expect(part(wrapper, 'landing-status').text()).toBe('This link no longer works.')
    const invite = await withInvite()
    expect(invite.state.value).toBe('invalid')
    expect(invite.preview.value).toBeNull()
    expect(invite.isLoading.value).toBe(false)
    expect(invite.error.value).toMatchObject({ code: 'rate_limited' })
  })

  it('reports loading and the claim as it runs, for a page of the app\'s own', async () => {
    backendWith(PREVIEW, {})
    const invite = await withInvite()
    expect(invite.isLoading.value).toBe(false)
    expect(invite.preview.value).toEqual(PREVIEW)
    expect(invite.error.value).toBeNull()
    const claimed = invite.claim()
    expect(invite.isPending.value).toBe(true)
    await claimed
    expect(invite.isPending.value).toBe(false)
    expect(invite.state.value).toBe('claimed')
  })

  it('reads another backend through `api`', async () => {
    const backend = mockBackend({ queries: { 'partners:getReferralPreview': () => PREVIEW } })
    const invite = await withInvite({ api: { getReferralPreview: makeFunctionReference<'query'>('partners:getReferralPreview') } as never })
    expect(invite.preview.value).toEqual(PREVIEW)
    expect(backend.callsTo('backend:getReferralPreview')).toEqual([])
  })

  it('lets a signed-in person claim with a button, then go on', async () => {
    const backend = backendWith(PREVIEW, {})
    const wrapper = await landing()
    expect(state(wrapper)).toBe('claimable')
    await part(wrapper, 'landing-claim').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:claimReferral')).toEqual([{ code: 'ADA123' }])
    expect(state(wrapper)).toBe('claimed')
    expect(part(wrapper, 'landing-status').text()).toBe('Done. The invitation is yours.')
    expect(part(wrapper, 'landing-continue').attributes('href')).toBe('/settings')
  })

  it.each([['claimed', { claimed: true }], ['own', { claimed: false, reason: 'own_code' }], ['ignored', { claimed: false, reason: 'already_claimed' }]])('puts focus on how the claim went once its button goes: %s', async (outcome, answer) => {
    backendWith(PREVIEW, {}).stub('backend:claimReferral', () => answer)
    const wrapper = await mountSuspended(ReferralLanding, { attachTo: document.body })
    await flushPromises()
    part(wrapper, 'landing-claim').element.focus()
    await part(wrapper, 'landing-claim').trigger('click')
    await flushPromises()
    expect(state(wrapper)).toBe(outcome)
    expect(document.activeElement).toBe(part(wrapper, 'landing-status').element)
  })

  it('says a person\'s own link is theirs, and any other refusal that the invitation could not be used', async () => {
    const backend = backendWith(PREVIEW, {})
    backend.stub('backend:claimReferral', () => ({ claimed: false, reason: 'own_code' }))
    const own = await landing()
    await part(own, 'landing-claim').trigger('click')
    await flushPromises()
    expect(state(own)).toBe('own')
    expect(part(own, 'landing-status').text()).toBe('This is your own link.')
    own.unmount()

    backend.stub('backend:claimReferral', () => ({ claimed: false, reason: 'already_claimed' }))
    const used = await landing()
    await part(used, 'landing-claim').trigger('click')
    await flushPromises()
    expect(state(used)).toBe('ignored')
    expect(part(used, 'landing-status').attributes('role')).toBe('status')
    expect(part(used, 'landing-status').text()).toBe('This invitation couldn\'t be used. You can go on without it.')
    expect(part(used, 'landing-continue').exists()).toBe(true)
  })

  it('says why a claim failed, as an alert, and lets the person go on', async () => {
    const backend = backendWith(PREVIEW, {})
    backend.fail('backend:claimReferral', backendError('unavailable', { service: 'backend', reason: 'unexpected' }))
    const wrapper = await landing()
    await part(wrapper, 'landing-claim').trigger('click')
    await flushPromises()
    expect(state(wrapper)).toBe('ignored')
    expect(part(wrapper, 'landing-status').attributes('role')).toBe('alert')
    expect(part(wrapper, 'landing-status').text()).not.toBe('This invitation couldn\'t be used. You can go on without it.')
  })

  it('claims once on its own when the sign-in it sent the visitor to returns here', async () => {
    route.query = { claim: '1' }
    const backend = backendWith()
    const wrapper = await landing()
    expect(backend.callsTo('backend:claimReferral')).toEqual([])

    backend.signIn()
    await flushPromises()
    expect(backend.callsTo('backend:claimReferral')).toEqual([{ code: 'ADA123', fromSignIn: true }])
    expect(state(wrapper)).toBe('claimed')
    // Never twice, whatever reads again.
    backend.state.queries['backend:getReferralPreview'] = { ...PREVIEW }
    await flushPromises()
    expect(backend.callsTo('backend:claimReferral')).toHaveLength(1)
  })

  it('leaves the claim to the button when no sign-in just happened here, without a word of failure', async () => {
    route.query = { claim: '1' }
    const backend = backendWith(PREVIEW, {})
    let first = true
    backend.stub('backend:claimReferral', () => {
      if (!first) return { claimed: true }
      first = false
      throw backendError('reauthentication_required')
    })
    const wrapper = await landing()
    expect(backend.callsTo('backend:claimReferral')).toEqual([{ code: 'ADA123', fromSignIn: true }])
    expect(state(wrapper)).toBe('claimable')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    await part(wrapper, 'landing-claim').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:claimReferral')[1]).toEqual({ code: 'ADA123' })
    expect(state(wrapper)).toBe('claimed')
  })
})
