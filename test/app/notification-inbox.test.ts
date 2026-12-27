import axe from 'axe-core'
import { beforeEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { mockBackend } from 'nuxt-backend/test-utils'
import { backendError } from '#hub/errors'
import NotificationInbox from '../../src/runtime/email/components/NotificationInbox.vue'
import type { NotificationEntry } from 'nuxt-backend/email'
import { registerComponents } from '../helpers/register-components'

await registerComponents('NotificationInbox')

// <NotificationInbox> over the backend mock, the way an app tests a header
// with a bell: the reads answer what the deployment would, the page is the
// framework's own paginated query, and the words come from the labels.

const entry = (id: string, fields: Partial<NotificationEntry> = {}): NotificationEntry => ({
  id,
  type: 'workspace.member_role_changed',
  at: Date.parse('2026-08-02T10:00:00.000Z'),
  readAt: null,
  channels: ['app'],
  actor: { kind: 'user', name: 'Grace' },
  workspace: { id: 'w1', name: 'Acme' },
  entity: null,
  targetId: null,
  link: null,
  data: { role: 'admin' },
  ...fields,
})

/** What the deployment keeps, newest first: the mock reads this ref, so a change moves every query. */
const rows = ref<NotificationEntry[]>([])

/** While set, a page past the first has not answered yet. */
const holding = ref(false)

const unread = () => rows.value.filter(row => row.readAt === null).length

/** Mark rows read the way the deployment's mutation does. */
function mark(ids: string[] | undefined, all: boolean | undefined) {
  const before = unread()
  rows.value = rows.value.map(row => (all || ids?.includes(row.id)) && row.readAt === null ? { ...row, readAt: Date.now() } : row)
  return { marked: before - unread(), done: true }
}

beforeEach(() => {
  holding.value = false
  rows.value = [
    entry('n4', { type: 'app.other', data: {}, actor: { kind: 'app', name: null }, workspace: null }),
    entry('n3', { type: 'billing.credits_low', actor: { kind: 'app', name: null }, entity: 'workspace', data: { balance: 10, threshold: 20 } }),
    entry('n2', { type: 'app.strip_ready', link: '/strips/s1', data: {}, actor: { kind: 'app', name: null }, workspace: null }),
    entry('n1', { type: 'auth.passkey_added', readAt: 1, data: {}, actor: { kind: 'you', name: 'Ada' }, workspace: null }),
  ]
  const backend = mockBackend({ user: { name: 'Ada' } })
  backend.stub('backend:listNotifications', ({ paginationOpts }: { paginationOpts: { numItems: number, cursor: string | null } }) => {
    const start = paginationOpts.cursor ? Number(paginationOpts.cursor) : 0
    if (start > 0 && holding.value) return undefined
    const page = rows.value.slice(start, start + paginationOpts.numItems)
    const end = start + page.length
    return { page, isDone: end >= rows.value.length, continueCursor: String(end) }
  })
  backend.stub('backend:getUnreadCount', () => ({ count: unread(), more: false }))
  backend.stub('backend:markNotificationsRead', ({ ids, all }: { ids?: string[], all?: boolean }) => mark(ids, all))
})

describe('<NotificationInbox>, on the backend mock', () => {
  it('names several credits in a title that shows no number, and counts them in the body that shows one', async () => {
    rows.value = [entry('n1', { type: 'billing.credits_low', actor: { kind: 'app', name: null }, entity: 'workspace', data: { balance: 1, threshold: 20 } })]
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    expect(inbox.get('[data-notifications="title"]').text()).toBe('Running low on credits')
    expect(inbox.get('[data-notifications="body"]').text()).toBe('Acme has 1 credit left.')
  })

  it('names the button with the unread count, and lists the notifications worded, newest first', async () => {
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    const bell = inbox.get('button[data-notifications="bell"]')
    expect(bell.text()).toContain('Notifications, 3 unread')
    expect(bell.get('[data-notifications="count"]').attributes('aria-hidden')).toBe('true')
    expect(bell.attributes('popovertarget')).toBe(inbox.get('[data-notifications="panel"]').attributes('id'))
    expect(inbox.findAll('[data-notifications="title"]').map(title => title.text())).toEqual(['New activity', 'Running low on credits', 'New activity', 'A passkey was added'])
    expect(inbox.findAll('[data-notifications="body"]').map(body => body.text())).toEqual(['Acme has 10 credits left.', 'If this was not you, remove it in your security settings.'])
    expect(inbox.findAll('[data-notifications="item"]').map(item => item.attributes('data-state'))).toEqual(['unread', 'unread', 'unread', 'read'])
  })

  it('links a package kind to the ready-made page it belongs to, and a kind of the app\'s own to the path it made', async () => {
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    const target = (link: { attributes: (name: string) => string | undefined }) => link.attributes('to') ?? link.attributes('href')
    expect(inbox.findAll('a[data-notifications="link"]').map(target)).toEqual(['/settings', '/strips/s1', '/security'])
    // The one without a place to go is a button.
    expect(inbox.findAll('button[data-notifications="link"]')).toHaveLength(1)
  })

  it('words a billing kind about the person\'s own account as theirs, never as "a workspace"', async () => {
    rows.value = [
      entry('n6', { type: 'billing.plan_changed', actor: { kind: 'administrator', name: null }, workspace: null, entity: 'account', data: {} }),
      entry('n5', { type: 'billing.subscription_created', actor: { kind: 'app', name: null }, workspace: null, entity: 'account', data: {} }),
      entry('n4', { type: 'billing.credits_low', actor: { kind: 'app', name: null }, workspace: null, entity: 'account', data: { balance: 10, threshold: 20 } }),
    ]
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    expect(inbox.findAll('[data-notifications="title"]').map(title => title.text())).toEqual(['Your plan changed', 'A subscription started', 'Running low on credits'])
    // A part with no workspace in it keeps its one set of words.
    expect(inbox.findAll('[data-notifications="body"]').map(body => body.text())).toEqual(['An administrator changed the subscription.', 'Your plan is active.', 'You have 10 credits left.'])
  })

  describe('an override of a kind the package words for the reader\'s own account', () => {
    /** The title the inbox shows for one notification, with `labels` over `kind`. */
    async function titleWith(kind: string, labels: Record<string, string>): Promise<string> {
      rows.value = [entry('n7', { type: `billing.${kind}`, actor: { kind: 'app', name: null }, workspace: null, entity: 'account', data: {} })]
      const inbox = await mountSuspended(NotificationInbox, { props: { labels: { billing: { [kind]: labels } } as never } })
      await flushPromises()
      return inbox.get('[data-notifications="title"]').text()
    }

    it('keeps the packaged words over an override of `title`: `titleYours` goes first', async () => {
      expect(await titleWith('plan_changed', { title: 'New plan' })).toBe('Your plan changed')
    })

    it('reads `titleYours` once it is overridden too', async () => {
      expect(await titleWith('plan_changed', { title: 'New plan', titleYours: 'Your new plan' })).toBe('Your new plan')
    })

    it('shows an override of `title` for a kind the package gives no `titleYours`', async () => {
      expect(await titleWith('subscription_past_due', { title: 'Payment failed' })).toBe('Payment failed')
    })
  })

  it('words a kind of the app\'s own from its labels', async () => {
    const inbox = await mountSuspended(NotificationInbox, { props: { labels: { strip_ready: { title: 'Your strip is ready', body: 'Open it to read and share it.' } } as never } })
    await flushPromises()
    expect(inbox.findAll('[data-notifications="title"]').map(title => title.text())).toContain('Your strip is ready')
    expect(inbox.findAll('[data-notifications="body"]').map(body => body.text())).toContain('Open it to read and share it.')
  })

  it('marks one read when it is followed, and the count follows', async () => {
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    await inbox.get('a[data-notifications="link"][href="/strips/s1"]').trigger('click')
    await flushPromises()
    expect(rows.value.find(row => row.id === 'n2')!.readAt).not.toBeNull()
    expect(inbox.get('button[data-notifications="bell"]').text()).toContain('Notifications, 2 unread')
  })

  it('marks a notification without a place to go read from its own button, keeping the list open', async () => {
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    await inbox.get('button[data-notifications="link"]').trigger('click')
    await flushPromises()
    expect(rows.value.find(row => row.id === 'n4')!.readAt).not.toBeNull()
    expect(inbox.findAll('[data-notifications="item"]')[0]!.attributes('data-state')).toBe('read')
  })

  it('marks every notification read at once, and the button loses its count', async () => {
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    await inbox.get('button[data-notifications="mark-all"]').trigger('click')
    await flushPromises()
    expect(unread()).toBe(0)
    expect(inbox.get('button[data-notifications="bell"]').text()).toBe('Notifications')
    expect(inbox.get('button[data-notifications="mark-all"]').attributes('aria-disabled')).toBe('true')
  })

  it('loads older notifications on request', async () => {
    rows.value = Array.from({ length: 30 }, (_, n) => entry(`n${n}`, { data: {}, type: 'auth.passkey_added', workspace: null }))
    const inbox = await mountSuspended(NotificationInbox, { props: { limit: 20 } })
    await flushPromises()
    expect(inbox.findAll('[data-notifications="item"]')).toHaveLength(20)
    await inbox.get('button[data-notifications="more"]').trigger('click')
    await flushPromises()
    expect(inbox.findAll('[data-notifications="item"]')).toHaveLength(30)
    expect(inbox.find('button[data-notifications="more"]').exists()).toBe(false)
  })

  it('keeps the list and its button while an older page loads, the button pending', async () => {
    rows.value = Array.from({ length: 30 }, (_, n) => entry(`n${n}`, { data: {}, type: 'auth.passkey_added', workspace: null }))
    holding.value = true
    const inbox = await mountSuspended(NotificationInbox, { props: { limit: 20 } })
    await flushPromises()
    await inbox.get('button[data-notifications="more"]').trigger('click')
    await flushPromises()
    expect(inbox.findAll('[data-notifications="item"]')).toHaveLength(20)
    expect(inbox.get('button[data-notifications="more"]').attributes('data-state')).toBe('pending')
    holding.value = false
    await flushPromises()
    expect(inbox.findAll('[data-notifications="item"]')).toHaveLength(30)
    expect(inbox.find('button[data-notifications="more"]').exists()).toBe(false)
  })

  it('says "99+" past the count it keeps exactly, and shows an empty inbox in a polite status', async () => {
    const backend = mockBackend({ user: { name: 'Ada' } })
    backend.stub('backend:listNotifications', () => ({ page: [], isDone: true, continueCursor: '' }))
    backend.stub('backend:getUnreadCount', () => ({ count: 99, more: true }))
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    expect(inbox.get('[data-notifications="count"]').text()).toBe('99+')
    expect(inbox.get('button[data-notifications="bell"]').text()).toContain('Notifications, more than 99 unread')
    expect(inbox.get('[data-notifications="empty"]').attributes('role')).toBe('status')
  })

  it('renders nothing for a visitor who is signed out', async () => {
    mockBackend({ user: null })
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    expect(inbox.find('[data-notifications="root"]').exists()).toBe(false)
  })

  it('renders nothing while an administrator acts as the account, and reads nothing the deployment would refuse', async () => {
    const backend = mockBackend({ user: { name: 'Ada' }, session: { impersonatedBy: 'admin-1' } })
    const refused = backendError('forbidden', { reason: 'impersonating' }, 'An administrator acting as this account cannot do this.')
    backend.fail('backend:listNotifications', refused)
    backend.fail('backend:getUnreadCount', refused)
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    expect(inbox.find('[data-notifications="root"]').exists()).toBe(false)
  })

  it('marks every notification read, however many calls it takes', async () => {
    let left = 6000
    const backend = mockBackend({ user: { name: 'Ada' } })
    backend.stub('backend:listNotifications', () => ({ page: [entry('n1')], isDone: true, continueCursor: '' }))
    backend.stub('backend:getUnreadCount', () => ({ count: Math.min(left, 99), more: left > 99 }))
    backend.stub('backend:markNotificationsRead', () => {
      const marked = Math.min(left, 200)
      left -= marked
      return { marked, done: left === 0 }
    })
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    await inbox.get('button[data-notifications="mark-all"]').trigger('click')
    await flushPromises()
    expect(left).toBe(0)
    expect(backend.callsTo('backend:markNotificationsRead')).toHaveLength(30)
  })

  it('is reached by keyboard alone: only buttons and links, the bell first, none taken out of the tab order', async () => {
    const inbox = await mountSuspended(NotificationInbox)
    await flushPromises()
    const controls = inbox.findAll('button, a')
    expect(controls.every(control => ['BUTTON', 'A'].includes(control.element.tagName))).toBe(true)
    expect(controls.slice(0, 2).map(control => control.attributes('data-notifications'))).toEqual(['bell', 'mark-all'])
    for (const control of controls) expect(control.attributes('tabindex')).toBeUndefined()
  })

  // axe-core runs in happy-dom: every WCAG A and AA rule it can decide, contrast aside.
  it('passes axe-core\'s WCAG 2.2 A and AA rules, contrast aside', async () => {
    const inbox = await mountSuspended(NotificationInbox, { attachTo: document.body })
    await flushPromises()
    const results = await axe.run(inbox.element, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, rules: { 'color-contrast': { enabled: false } } })
    expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.html.slice(0, 80)).join(' | ')}`)).toEqual([])
    inbox.unmount()
  })
})
