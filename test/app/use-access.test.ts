import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#app'
import { backendError } from '#hub/errors'
import { mockBackend } from 'nuxt-backend/test-utils'
import { useAdminAccess, useAccessPhase, useInvite, useMemberTicket } from '../../src/runtime/access/composables/use-access'
import { forgetInvite, keepInvite, keptInvite } from '../../src/runtime/access/utils/kept-invite'
import { diagnostics } from '../../src/runtime/core/utils/diagnostics'
import { unawaited } from '../helpers/unawaited'

// The launch-access composables over the backend mock: the phase a page
// offers its sign-up by, an invite check with nothing to check and with no
// function to check it, and the Access tab's data without the functions it
// writes through.

// The page's address, read on the server or in the browser (see the helper).
const { requestURL, serverRequest } = await vi.hoisted(() => import('../helpers/request-url'))
mockNuxtImport('useRequestURL', original => (opts?: Parameters<typeof requestURL>[1]) => requestURL(original, opts))

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  forgetInvite()
  serverRequest.current = null
})
afterEach(() => {
  mockBackend().reset()
  diagnostics.enabled = false
})

/** Run a composable inside a page of the test's Nuxt app. */
async function inPage<T>(composable: () => T): Promise<T> {
  let result!: T
  await mountSuspended(defineComponent({
    setup() {
      result = composable()
      return () => h('div')
    },
  }))
  return typeof result === 'object' && result !== null && 'then' in result ? unawaited(result) : result
}

describe('useAccessPhase', () => {
  it('reads the launch phase for anyone, signed in or not, and follows it live', async () => {
    const backend = mockBackend({ queries: { 'backend:getAccessPhase': { phase: 'invite-only' } } })
    const access = await inPage(() => useAccessPhase())
    await flushPromises()
    expect(access.phase.value).toBe('invite-only')
    expect(access.isPublic.value).toBe(false)
    expect(access.isLoading.value).toBe(false)

    backend.state.queries['backend:getAccessPhase'] = { phase: 'public' }
    await flushPromises()
    expect(access.phase.value).toBe('public')
    expect(access.isPublic.value).toBe(true)
  })

  it('is loading, with no error, until the phase is read', async () => {
    const backend = mockBackend()
    const access = await inPage(() => useAccessPhase())
    await flushPromises()
    expect([access.phase.value, access.isLoading.value, access.error.value]).toEqual([undefined, true, null])

    backend.state.queries['backend:getAccessPhase'] = { phase: 'early-access' }
    await flushPromises()
    expect([access.phase.value, access.isLoading.value, access.error.value]).toEqual(['early-access', false, null])
  })

  it('says why the phase could not be read, never throwing, and is done loading', async () => {
    const backend = mockBackend()
    backend.fail('backend:getAccessPhase', backendError('unavailable', { service: 'backend', reason: 'unexpected' }))
    const access = await inPage(() => useAccessPhase())
    await flushPromises()
    expect(access.phase.value).toBeUndefined()
    expect(access.error.value).toMatchObject({ code: 'unavailable' })
    expect(access.isLoading.value).toBe(false)
  })

  it('reads an app without backend/access.ts as public', async () => {
    const backend = mockBackend()
    const access = await inPage(() => useAccessPhase({ api: {} }))
    expect([access.phase.value, access.isPublic.value, access.isLoading.value, access.error.value]).toEqual(['public', true, false, null])
    expect(backend.calls).toEqual([])
  })
})

describe('useInvite', () => {
  it('answers `unknown` for nothing to check, without asking the backend', async () => {
    const backend = mockBackend()
    const invite = await inPage(() => useInvite())
    expect(await invite.check('   ')).toBe('unknown')
    expect(invite.status.value).toBe('unknown')
    expect(invite.isKept.value).toBe(false)
    expect(backend.callsTo('backend:checkInvite')).toEqual([])
  })

  it('checks the code this tab keeps when given none, and forgets it on request', async () => {
    const backend = mockBackend()
    backend.stub('backend:checkInvite', () => ({ status: 'valid' }))
    keepInvite('KEPT1-CODE2')
    const invite = await inPage(() => useInvite())
    expect(invite.isKept.value).toBe(true)
    expect(await invite.check()).toBe('valid')
    expect(backend.callsTo('backend:checkInvite')).toEqual([{ code: 'KEPT1-CODE2' }])

    invite.forget()
    expect(invite.isKept.value).toBe(false)
    expect(keptInvite()).toBeNull()
  })

  it('keeps the code and says what is missing when the app exports no check', async () => {
    mockBackend()
    const invite = await inPage(() => useInvite({ api: {} }))
    expect(await invite.check('7KQ2M-XW9PA')).toBeNull()
    // Production words it for a person; development says what to export.
    expect(invite.error.value?.message).toBe('Something went wrong. Try again in a moment.')
    diagnostics.enabled = true
    expect(await invite.check('7KQ2M-XW9PA')).toBeNull()
    expect(invite.error.value?.message).toContain('`checkInvite`')
    // Nothing answered that the code admits nobody: it stays for the sign-in.
    expect(keptInvite()).toBe('7KQ2M-XW9PA')
    expect(invite.isKept.value).toBe(true)
  })
})

describe('useAdminAccess', () => {
  it('rejects each change the backend does not export, naming the function to re-export', async () => {
    mockBackend({ user: { role: 'admin' } })
    const admin = await inPage(() => useAdminAccess({ api: {} }))
    await expect(admin.setPhase('public')).rejects.toThrow('`setAccessPhase`')
    await expect(admin.createInvite({ kind: 'code', label: 'x', maxUses: 1 })).rejects.toThrow('`createInvite`')
    await expect(admin.revoke('i1')).rejects.toThrow('`revokeInvite`')
    await expect(admin.admit(['ada@example.org'])).rejects.toThrow('`admitEmails`')
    // Production words it for a person; development says what to export.
    expect(admin.error.value?.message).toBe('Something went wrong. Try again in a moment.')
    diagnostics.enabled = true
    await expect(admin.admit(['ada@example.org'])).rejects.toThrow('`admitEmails`')
    expect(admin.error.value?.message).toContain('`admitEmails`')
    // No read to wait for.
    expect(admin.isLoading.value).toBe(false)
  })

  it('waits on the session, then shows a visitor no console, no refusal and no error', async () => {
    const backend = mockBackend({ isLoading: true })
    backend.state.queries['backend:getAdminAccess'] = null
    const admin = await inPage(() => useAdminAccess())
    expect(admin.console.value).toBeUndefined()
    expect(admin.isLoading.value).toBe(true)

    backend.state.isLoading = false
    await flushPromises()
    expect(admin.console.value).toBeNull()
    expect(admin.isLoading.value).toBe(false)
    expect(admin.error.value).toBeNull()
  })
})

describe('useMemberTicket', () => {
  const issued = { state: 'issued' as const, token: '0123456789ABCDEFGHJKMNPQRS', uses: 3, left: 2, expiresAt: 1_900_000_000_000 }

  it('reads the ticket of the member and the link to share, on the invite page', async () => {
    mockBackend({ user: { name: 'Ada' }, queries: { 'backend:getMemberTicket': issued } })
    const ticket = await inPage(() => useMemberTicket())
    await flushPromises()
    expect(ticket.ticket.value).toEqual(issued)
    expect(ticket.link.value).toMatch(/\/invite#0123456789ABCDEFGHJKMNPQRS$/)
    expect([ticket.isLoading.value, ticket.error.value]).toEqual([false, null])
  })

  it('carries the token alone, never a referral code: the ticket says who let a friend in, not the link', async () => {
    // A deployment from before answering a code with the ticket.
    mockBackend({ user: { name: 'Ada' }, queries: { 'backend:getMemberTicket': { ...issued, referral: 'ADA23456' } } })
    const ticket = await inPage(() => useMemberTicket())
    await flushPromises()
    expect(ticket.link.value).toBe(`${window.location.origin}/invite#0123456789ABCDEFGHJKMNPQRS`)
  })

  it('builds the same link on the server as in the browser, so it hydrates unchanged', async () => {
    mockBackend({ user: { name: 'Ada' }, queries: { 'backend:getMemberTicket': issued } })
    const linked = async (request: typeof serverRequest.current) => {
      serverRequest.current = request
      const ticket = await inPage(() => useMemberTicket())
      serverRequest.current = null
      await flushPromises()
      return ticket.link.value
    }
    // The server, reached on the host the browser asked for.
    const rendered = await linked({ path: '/invite', headers: { 'host': window.location.host, 'x-forwarded-proto': window.location.protocol.slice(0, -1) } })
    expect(rendered).toBe(`${window.location.origin}/invite#0123456789ABCDEFGHJKMNPQRS`)
    expect(rendered).toBe(await linked(null))
    // An https site whose edge reaches the server over http, on the same host: a host the client forwarded is never read.
    expect(await linked({ path: '/invite', headers: { 'host': 'panels.app', 'x-forwarded-host': 'elsewhere.example', 'x-forwarded-proto': 'https' } })).toBe('https://panels.app/invite#0123456789ABCDEFGHJKMNPQRS')
  })

  it('mints one on issue, and shows it until the live read catches up', async () => {
    const backend = mockBackend({ user: { name: 'Ada' }, queries: { 'backend:getMemberTicket': { state: 'none', uses: 3 } } })
    backend.stub('backend:issueMemberTicket', () => issued)
    const ticket = await inPage(() => useMemberTicket())
    await flushPromises()
    expect(ticket.link.value).toBeNull()
    expect(await ticket.issue()).toEqual(issued)
    expect(ticket.ticket.value).toEqual(issued)
    expect(ticket.link.value).toContain('#0123456789ABCDEFGHJKMNPQRS')
  })

  it.each([['off'], ['open']] as const)('takes the server\'s word over the minted one: %s', async (state) => {
    const backend = mockBackend({ user: { name: 'Ada' }, queries: { 'backend:getMemberTicket': { state: 'none', uses: 3 } } })
    backend.stub('backend:issueMemberTicket', () => issued)
    const ticket = await inPage(() => useMemberTicket())
    await flushPromises()
    await ticket.issue()
    backend.state.queries['backend:getMemberTicket'] = { state }
    await flushPromises()
    expect(ticket.ticket.value).toEqual({ state })
    expect(ticket.link.value).toBeNull()
  })

  it('shows the next person no ticket of the last one\'s, one still on its way included', async () => {
    const backend = mockBackend({ user: { name: 'Ada' }, queries: { 'backend:getMemberTicket': { state: 'none', uses: 3 } } })
    let answer!: (ticket: typeof issued) => void
    backend.stub('backend:issueMemberTicket', () => issued)
    const ticket = await inPage(() => useMemberTicket())
    await flushPromises()
    await ticket.issue()
    backend.stub('backend:issueMemberTicket', () => new Promise(resolve => (answer = resolve)))
    const late = ticket.issue()
    const ada = backend.state.user
    backend.state.user = null
    await flushPromises()
    backend.state.user = { ...ada!, id: 'grace' }
    await flushPromises()
    answer(issued)
    await late.catch(() => undefined)
    expect(ticket.ticket.value).toEqual({ state: 'none', uses: 3 })
    expect(ticket.link.value).toBeNull()
  })

  it('reads nothing for a visitor, and names the function an app without it re-exports', async () => {
    mockBackend()
    const visitor = await inPage(() => useMemberTicket())
    await flushPromises()
    expect(visitor.ticket.value).toBeNull()
    mockBackend({ user: { name: 'Ada' } })
    const bare = await inPage(() => useMemberTicket({ api: {} }))
    await expect(bare.issue()).rejects.toThrow('`issueMemberTicket`')
  })
})
