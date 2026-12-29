import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { makeFunctionReference } from 'convex/server'
import { backendError } from '#hub/errors'
import type { Announcement } from '../../src/convex/email/announcements/index'
import { mockBackend } from 'nuxt-backend/test-utils'
import { useAnnouncements, useAdminAnnouncements, type AnnouncementsApiRefs, type UseAnnouncementsReturn } from '../../src/runtime/email/composables/use-announcements'

// useAnnouncements over the backend mock: the notices an administrator
// published that the signed-in person sees, live, and their dismissal,
// which takes a notice away at once and puts it back when the backend
// refuses; and useAdminAnnouncements without the functions it calls.

enableAutoUnmount(afterEach)
afterEach(() => mockBackend().reset())

const LIST = 'backend:listAnnouncements'
const DAY = 86_400_000

const notice = (id: string, fields: Partial<Announcement> = {}): Announcement => ({ id, message: `Notice ${id}`, expiresAt: Date.now() + DAY, publishedAt: Date.now(), ...fields })

/** Run a composable inside a page of the test's Nuxt app. */
async function inPage<T>(composable: () => T): Promise<T> {
  let result!: T
  await mountSuspended(defineComponent({
    setup() {
      result = composable()
      return () => h('div')
    },
  }))
  return result
}

const ids = (state: UseAnnouncementsReturn) => state.announcements.value.map(item => item.id)

describe('useAnnouncements', () => {
  it('lists what the person has not dismissed and has not expired, live, and nothing once signed out', async () => {
    const backend = mockBackend({ user: {}, queries: { [LIST]: [notice('a'), notice('old', { expiresAt: Date.now() - 1 })] } })
    const state = await inPage(() => useAnnouncements())
    expect(ids(state)).toEqual(['a'])

    // A new one shows without a reload.
    backend.state.queries[LIST] = [notice('b'), notice('a')]
    await nextTick()
    expect(ids(state)).toEqual(['b', 'a'])

    backend.signOut()
    await nextTick()
    expect(ids(state)).toEqual([])
  })

  it('takes each notice away as it expires, with nothing read again', async () => {
    const backend = mockBackend({ user: {}, queries: { [LIST]: [] } })
    const state = await inPage(() => useAnnouncements())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      backend.state.queries[LIST] = [notice('a', { expiresAt: Date.now() + 60_000 }), notice('b', { expiresAt: Date.now() + 120_000 }), notice('c')]
      await nextTick()
      expect(ids(state)).toEqual(['a', 'b', 'c'])
      vi.advanceTimersByTime(60_001)
      expect(ids(state)).toEqual(['b', 'c'])
      vi.advanceTimersByTime(60_001)
      expect(ids(state)).toEqual(['c'])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shows the next account what the last one dismissed', async () => {
    const backend = mockBackend({ user: { id: 'ana' }, queries: { [LIST]: [notice('a')] } })
    backend.stub('backend:dismissAnnouncement', () => null)
    const state = await inPage(() => useAnnouncements())
    await state.dismiss('a')
    expect(ids(state)).toEqual([])
    backend.signOut()
    await nextTick()
    backend.signIn({ id: 'ben' })
    await nextTick()
    expect(ids(state)).toEqual(['a'])
  })

  it('takes a dismissed notice away at once, before the backend answers, and keeps it away', async () => {
    const backend = mockBackend({ user: {}, queries: { [LIST]: [notice('a'), notice('b')] } })
    let land!: () => void
    backend.stub('backend:dismissAnnouncement', () => new Promise((resolve) => {
      land = () => resolve(null)
    }))
    const state = await inPage(() => useAnnouncements())
    const dismissed = state.dismiss('a')
    await nextTick()
    expect(ids(state)).toEqual(['b'])
    expect(state.isPending.value).toBe(true)

    land()
    await dismissed
    expect(state.isPending.value).toBe(false)
    expect(backend.callsTo('backend:dismissAnnouncement')).toEqual([{ id: 'a' }])
    // The read still lists it until the backend's answer reaches it: the page keeps it away meanwhile.
    expect(ids(state)).toEqual(['b'])
  })

  it('puts a notice back when its dismissal is refused, and says why', async () => {
    const backend = mockBackend({ user: {}, queries: { [LIST]: [notice('a')] } })
    backend.fail('backend:dismissAnnouncement', backendError('unavailable', { service: 'backend', reason: 'unexpected' }))
    const state = await inPage(() => useAnnouncements())
    await expect(state.dismiss('a')).rejects.toThrow()
    expect(ids(state)).toEqual(['a'])
    expect(state.error.value).toMatchObject({ code: 'unavailable' })
  })

  it('links a page of the app in place and an https address as leaving it; a notice without a link has none', async () => {
    mockBackend({ user: {} })
    const { linkOf } = await inPage(() => useAnnouncements())
    expect(linkOf(notice('a', { link: { url: '/pricing', label: 'See plans' } }))).toEqual({ href: '/pricing', external: false })
    expect(linkOf(notice('b', { link: { url: 'https://status.example.com' } }))).toEqual({ href: 'https://status.example.com', external: true })
    expect(linkOf(notice('c'))).toBeNull()
  })

  it('reads nothing, and says what is missing on a dismissal, for an app without the dismiss function', async () => {
    const backend = mockBackend({ user: {}, queries: { [LIST]: [notice('a')] } })
    const api: AnnouncementsApiRefs = { listAnnouncements: makeFunctionReference<'query'>(LIST) as AnnouncementsApiRefs['listAnnouncements'] }
    const state = await inPage(() => useAnnouncements({ api }))
    expect(ids(state)).toEqual(['a'])
    await expect(state.dismiss('a')).rejects.toThrow('needs `dismissAnnouncement`')
    expect(ids(state)).toEqual(['a'])
    expect(backend.calls).toEqual([])

    // Without even the list, the notice reads nothing and says nothing.
    const silent = await inPage(() => useAnnouncements({ api: {} }))
    expect(ids(silent)).toEqual([])
  })
})

describe('useAdminAnnouncements', () => {
  it('rejects each change the backend does not export, naming the function to re-export', async () => {
    mockBackend({ user: { role: 'admin' } })
    const admin = await inPage(() => useAdminAnnouncements({ api: {} }))
    await expect(admin.publish({ message: 'x', expiresAt: Date.now() + DAY })).rejects.toThrow('`publishAnnouncement`')
    await expect(admin.end('a')).rejects.toThrow('`endAnnouncement`')
    await expect(admin.preview('a')).rejects.toThrow('`previewAnnouncement`')
    await expect(admin.send('a')).rejects.toThrow('`sendAnnouncement`')
    await expect(admin.cancel('a')).rejects.toThrow('`cancelAnnouncement`')
    expect(admin.error.value).not.toBeNull()
    // Without its read, the console never loads: nothing to wait for.
    expect(admin.isLoading.value).toBe(false)
    expect(admin.announcements.value).toEqual([])
  })

  it('reads nothing for a visitor: no console, no refusal, no error', async () => {
    const backend = mockBackend()
    backend.state.queries['backend:getAdminAnnouncements'] = null
    const admin = await inPage(() => useAdminAnnouncements())
    expect(admin.console.value).toBeNull()
    expect(admin.isLoading.value).toBe(false)
    expect(admin.error.value).toBeNull()
  })

  it('reads as loading while the session does, and answers what each change resolves', async () => {
    const backend = mockBackend({ user: { role: 'admin' }, isLoading: true })
    backend.stub('backend:publishAnnouncement', () => ({ id: 'a1' }))
    backend.stub('backend:endAnnouncement', () => ({ ended: false }))
    backend.stub('backend:sendAnnouncement', () => ({ sendAt: null }))
    backend.stub('backend:cancelAnnouncement', () => ({ cancelled: true }))
    const admin = await inPage(() => useAdminAnnouncements())
    expect(admin.console.value).toBeUndefined()
    expect(admin.isLoading.value).toBe(true)

    backend.state.isLoading = false
    backend.state.queries['backend:getAdminAnnouncements'] = { announcements: [], topics: [], audiences: { accounts: false, waitlist: false }, canBroadcast: false, postalAddress: false }
    await flushPromises()
    expect(admin.isLoading.value).toBe(false)
    expect(await admin.publish({ message: 'Hi', expiresAt: 1 })).toBe('a1')
    expect(await admin.end('a1')).toBe(false)
    expect(await admin.send('a1', 5)).toBeNull()
    expect(backend.callsTo('backend:sendAnnouncement')).toEqual([{ id: 'a1', scheduledAt: 5 }])
    expect(await admin.cancel('a1')).toBe(true)
  })
})
