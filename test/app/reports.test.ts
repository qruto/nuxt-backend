import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { backendError } from '#hub/errors'
import { mockBackend } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'

// The app's proof route is the server's; here the deployment checks nobody.
vi.mock('../../src/runtime/protection/composables/use-human-check', () => ({ useHumanCheck: () => ({ mode: computed(() => 'off'), isPending: computed(() => false), error: ref(null), token: async () => null }) }))

await registerComponents('AdminReports', 'ReportNotice', 'ReportAppeal')
const { default: AdminReports } = await import('../../src/runtime/auth/components/admin/AdminReports.vue')
const { default: ReportNotice } = await import('../../src/runtime/ai/components/ReportNotice.vue')
const { default: ReportAppeal } = await import('../../src/runtime/ai/components/ReportAppeal.vue')

// Content duties' screens over the backend mock: the admin console's
// Reports tab (an intimate-image request first with its deadline, the
// notices with their notifiers, an appeal) and the decisions it sends to
// backend/admin.ts; the report page's notice form and the author's appeal.

enableAutoUnmount(afterEach)
afterEach(() => mockBackend().reset())

const HOUR = 60 * 60 * 1000
const notice = { id: 'n1', kind: 'notice', reason: 'intimate', details: 'This is me, shared without my consent.', url: 'https://app.example.com/strips/s1', notifier: { name: 'Grace Hopper', email: 'grace@example.com' }, signature: 'Grace Hopper', crime: null, createdAt: Date.now() - HOUR }
const reports = {
  subjects: [
    { subject: { table: 'strips', id: 's1' }, described: { title: 'A beach photo', url: '/strips/s1', authorId: 'u1' }, author: { id: 'u1', email: 'ada@example.com' }, open: 2, reasons: { intimate: 1, sexual: 1 }, notices: [notice], more: true, deadline: Date.now() + 47 * HOUR, crime: null, heldAt: Date.now() - HOUR, updatedAt: Date.now() },
    { subject: { table: 'strips', id: 's2' }, described: null, author: null, open: 1, reasons: { spam: 1 }, notices: [], more: false, deadline: null, crime: { at: Date.now(), by: 'admin-1' }, heldAt: null, updatedAt: Date.now() },
  ],
  notices: [],
  appeals: [{ id: 'a1', text: 'It is my own photo.', createdAt: Date.now(), decision: { action: 'hidden', reason: 'Nudity.', at: Date.now() - HOUR }, subject: { table: 'strips', id: 's3' }, described: { title: 'Self-portrait' } }],
}

describe('the Reports tab', () => {
  it('lists intimate-image requests with their deadline and sends each decision with its reason', async () => {
    const backend = mockBackend({ user: { role: 'admin' } })
    backend.stub('backend:getAdminReports', () => reports)
    for (const name of ['backend:decideReport', 'backend:flagCrime'] as const) backend.stub(name, () => null)
    let restored = false
    backend.stub('backend:decideAppeal', () => ({ restored }))

    const tab = await mountSuspended(AdminReports, { props: { confirm: () => true } })
    await flushPromises()
    const text = tab.text()
    expect(text).toContain('A beach photo')
    expect(text).toContain('Intimate image without consent (1)')
    expect(text).toContain('By ada@example.com')
    expect(text).toContain('Decide by')
    expect(tab.findAll('[data-admin="reports-held"]').map(line => line.text())).toEqual([expect.stringMatching(/^Hidden since .+, until you decide$/)])
    expect(text).toContain('From Grace Hopper, grace@example.com')
    expect(text).toContain('Signed by Grace Hopper')
    expect(text).toContain('This content is gone.')
    // Only where more reports are open than the tab read.
    expect(tab.findAll('[data-admin="reports-more"]').map(item => item.text())).toEqual(['Not every report is shown here. Your decision closes them all.'])
    expect(text).toContain('Flagged for the authorities')
    expect(text).toContain('Appeal against hiding "Self-portrait"')

    const [first] = tab.findAll('[data-admin="reports-decision"]')
    // No reason, no decision.
    await first!.trigger('submit')
    expect(backend.callsTo('backend:decideReport')).toEqual([])
    await first!.find('textarea').setValue('Shared without consent.')
    await first!.find('select').setValue('illegal')
    await first!.trigger('submit')
    await flushPromises()
    expect(backend.callsTo('backend:decideReport')).toEqual([{ subject: { table: 'strips', id: 's1' }, action: 'hide', reason: 'Shared without consent.', ground: 'illegal' }])
    expect(tab.text()).toContain('Hidden. The people who reported it and its author were told.')

    await tab.findAll('[data-admin="reports-flag"]')[1]!.trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:flagCrime')).toEqual([{ subject: { table: 'strips', id: 's2' } }])

    const appeal = tab.findAll('[data-admin="reports-decision"]').at(-1)!
    await appeal.find('textarea').setValue('It is the author\'s own.')
    await appeal.find('[data-admin="reports-reverse"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:decideAppeal')).toEqual([{ appealId: 'a1', outcome: 'reverse', reason: 'It is the author\'s own.' }])
    // It says whether the content is back, since a report that came later keeps it hidden.
    expect(tab.text()).toContain('The content is still hidden.')
    restored = true
    await appeal.find('textarea').setValue('It is the author\'s own.')
    await appeal.find('[data-admin="reports-reverse"]').trigger('click')
    await flushPromises()
    expect(tab.text()).toContain('Reversed. The content is shown again, and the author was told.')
  })

  it('sorts an intimate-image request it could not place among the reported content by its deadline, and marks it handled', async () => {
    const backend = mockBackend({ user: { role: 'admin' } })
    const unplaced = { ...notice, id: 'n2', url: 'https://elsewhere.example.com/photo', deadline: Date.now() - HOUR }
    const other = { ...notice, id: 'n3', reason: 'spam', url: 'https://elsewhere.example.com/ad', signature: undefined, deadline: null }
    backend.stub('backend:getAdminReports', () => ({ ...reports, appeals: [], notices: [other, unplaced] }))
    backend.stub('backend:decideReport', () => null)
    const tab = await mountSuspended(AdminReports)
    await flushPromises()

    // Overdue first, then the thing due in 47 hours, then the rest; the other notice waits on its own.
    const items = tab.findAll('[data-admin="reports-subjects"] [data-admin="reports-item"]')
    expect(items.map(item => item.attributes('data-state'))).toEqual(['intimate', 'intimate', 'open'])
    expect(items[0]!.find('[data-admin="reports-deadline"]').attributes()).toMatchObject({ 'data-state': 'overdue', 'role': 'alert' })
    expect(items[1]!.text()).toContain('A beach photo')
    expect(tab.findAll('[data-admin="reports-unplaced"] [data-admin="reports-item"]')).toHaveLength(1)

    // A notice on its own hides nothing of the app's: its action says what it does.
    const hide = items[0]!.find('[data-admin="reports-hide"]')
    expect(hide.text()).toBe('Mark handled')
    await items[0]!.find('textarea').setValue('Taken down at the host.')
    await items[0]!.find('form').trigger('submit')
    await flushPromises()
    expect(backend.callsTo('backend:decideReport')).toEqual([{ notice: 'n2', action: 'hide', reason: 'Taken down at the host.', ground: 'terms' }])
    expect(tab.text()).toContain('Marked handled. Its sender was told you acted on it.')
  })

  it('offers to delete every identical copy only on a signed request, never ticked, and asks first', async () => {
    const backend = mockBackend({ user: { role: 'admin' } })
    const [first] = reports.subjects
    const withFiles = { ...first, described: { ...first!.described, files: ['f1'] } }
    const oneClick = { ...withFiles, subject: { table: 'strips', id: 's4' }, notices: [] }
    backend.stub('backend:getAdminReports', () => ({ ...reports, appeals: [], subjects: [withFiles, { ...first, subject: { table: 'strips', id: 's5' } }, oneClick] }))
    backend.stub('backend:decideReport', () => null)
    let answer = false
    const asked: string[] = []
    const tab = await mountSuspended(AdminReports, { props: { confirm: (text: string) => {
      asked.push(text)
      return answer
    } } })
    await flushPromises()

    // Not without files, nor for one-click reports alone.
    expect(tab.findAll('[data-admin="reports-copies"]')).toHaveLength(1)
    const form = tab.find('[data-admin="reports-decision"]')
    const box = form.find('[data-admin="reports-copies"] input')
    expect((box.element as HTMLInputElement).checked).toBe(false)
    await form.find('textarea').setValue('Shared without consent.')
    await box.setValue(true)
    await form.trigger('submit')
    await flushPromises()
    expect(asked).toEqual([expect.stringContaining('every identical one in every account')])
    expect(backend.callsTo('backend:decideReport')).toEqual([])
    answer = true
    await form.trigger('submit')
    await flushPromises()
    expect(backend.callsTo('backend:decideReport')).toEqual([{ subject: { table: 'strips', id: 's1' }, action: 'hide', reason: 'Shared without consent.', ground: 'terms', removeCopies: true }])
  })

  it('links an author to their account in the Users tab', async () => {
    const backend = mockBackend({ user: { role: 'admin' } })
    backend.stub('backend:getAdminReports', () => reports)
    const tab = await mountSuspended(AdminReports)
    await flushPromises()
    expect(tab.find('[data-admin="reports-author"] a').attributes('href')).toBe('?tab=users&user=u1')
  })

  it('tells anyone who is not an administrator so', async () => {
    const backend = mockBackend({ user: { role: 'user' } })
    backend.fail('backend:getAdminReports', backendError('forbidden', { reason: 'admin_only' }))
    const tab = await mountSuspended(AdminReports)
    await flushPromises()
    expect(tab.text()).toContain('Only administrators see reports.')
  })
})

describe('the report page', () => {
  it('sends a notice with what the law asks for, and says it arrived', async () => {
    const backend = mockBackend()
    backend.stub('backend:sendNotice', () => null)
    const form = await mountSuspended(ReportNotice, { attachTo: document.body })
    await form.find('[data-report="input-url"]').setValue('https://app.example.com/strips/s1')
    await form.find('input[value="intimate"]').setValue(true)
    expect(form.text()).toContain('within 48 hours')
    await form.find('[data-report="input-details"]').setValue('This is me.')
    await form.find('[data-report="input-name"]').setValue('Grace Hopper')
    await form.find('[data-report="input-email"]').setValue('grace@example.com')
    await form.find('[data-report="input-signature"]').setValue('Grace Hopper')
    await form.find('input[name="goodFaith"]').setValue(true)
    ;(form.find('button[type="submit"]').element as HTMLElement).focus()
    await form.find('form').trigger('submit')
    await flushPromises()
    expect(backend.callsTo('backend:sendNotice')).toEqual([expect.objectContaining({ url: 'https://app.example.com/strips/s1', reason: 'intimate', details: 'This is me.', name: 'Grace Hopper', email: 'grace@example.com', signature: 'Grace Hopper', goodFaith: true, human: null })])
    expect(form.text()).toContain('We received your report and will email you our decision.')
    // The form is gone: focus is on the sentence that took its place.
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement?.textContent).toContain('We received your report')
  })

  it('shows the decision an appeal link names, and sends the appeal', async () => {
    const backend = mockBackend()
    const decided = { title: 'A fox', action: 'hidden', reason: 'Harassment.', ground: 'terms', at: Date.UTC(2026, 9, 1), until: Date.now() + 100 * 24 * HOUR, appeal: null as object | null }
    backend.stub('backend:getAppeal', () => decided)
    backend.stub('backend:appealDecision', () => {
      backend.stub('backend:getAppeal', () => ({ ...decided, appeal: { status: 'open', createdAt: Date.now(), reason: null } }))
      return null
    })
    const page = await mountSuspended(ReportAppeal, { props: { token: 'a'.repeat(43) }, attachTo: document.body })
    await flushPromises()
    expect(page.text()).toContain('we removed "A fox"')
    expect(page.text()).toContain('Our reason: Harassment.')
    await page.find('[data-report="input-appeal"]').setValue('The fox is mine.')
    ;(page.find('button[type="submit"]').element as HTMLElement).focus()
    await page.find('form').trigger('submit')
    await flushPromises()
    expect(backend.callsTo('backend:appealDecision')).toEqual([{ token: 'a'.repeat(43), text: 'The fox is mine.' }])
    expect(page.find('form').exists()).toBe(false)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('says when an appeal link names no decision', async () => {
    const backend = mockBackend()
    backend.stub('backend:getAppeal', () => null)
    const page = await mountSuspended(ReportAppeal, { props: { token: 'nope' } })
    await flushPromises()
    expect(page.text()).toContain('This appeal link doesn\'t work.')
  })
})

describe('useReportAppeal', () => {
  const decision = { title: 'A fox', action: 'hidden', reason: 'Harassment.', ground: 'terms', at: Date.UTC(2026, 9, 1), until: Date.now() + 100 * 24 * HOUR, appeal: null }

  async function mounted(token?: string | null, hash = '') {
    const { useReportAppeal } = await import('../../src/runtime/ai/composables/use-report-appeal')
    let state: ReturnType<typeof useReportAppeal> | undefined
    await mountSuspended(defineComponent({
      setup() {
        // The address the page opened at: the test app's mount sets its own first.
        if (hash) history.replaceState(null, '', `${location.pathname}${hash}`)
        state = token === undefined ? useReportAppeal() : useReportAppeal(() => token)
        return () => h('div')
      },
    }))
    await flushPromises()
    return state!
  }

  afterEach(() => {
    history.replaceState(null, '', location.pathname)
  })

  it('reads the token from the page\'s #appeal= fragment, shows the decision and sends the appeal', async () => {
    const backend = mockBackend()
    backend.stub('backend:getAppeal', ({ token }: { token: string }) => (token === 'b'.repeat(43) ? decision : null))
    backend.stub('backend:appealDecision', () => null)
    const appeal = await mounted(undefined, `#appeal=${'b'.repeat(43)}`)
    expect(appeal.token.value).toBe('b'.repeat(43))
    expect(appeal.state.value).toBe('form')
    expect(appeal.decision.value?.reason).toBe('Harassment.')
    expect(appeal.formatDate(decision.at)).toContain('2026')
    // Nothing to say: nothing is sent.
    expect(await appeal.send()).toBe(false)
    appeal.text.value = 'The fox is mine.'
    expect(await appeal.send()).toBe(true)
    expect(backend.callsTo('backend:appealDecision')).toEqual([{ token: 'b'.repeat(43), text: 'The fox is mine.' }])
  })

  it('reads a fragment that is not percent-encoded right, from a link cut short, as no token, and never throws', async () => {
    const { appealTokenOf } = await import('../../src/convex/ai/reports/rules')
    expect(appealTokenOf('#appeal=%E0%A4%A')).toBeNull()
    expect(appealTokenOf(`#appeal=${'d'.repeat(43)}`)).toBe('d'.repeat(43))
    expect(appealTokenOf('#appeal=')).toBeNull()
    expect(appealTokenOf('#top')).toBeNull()
    mockBackend().stub('backend:getAppeal', () => decision)
    const appeal = await mounted(undefined, '#appeal=%E0%A4%A')
    expect(appeal.token.value).toBeNull()
    expect(appeal.state.value).toBe('none')
  })

  it('reads none without a token, unknown for a link that names no decision, expired past six months, and an appeal\'s outcome', async () => {
    const backend = mockBackend()
    backend.stub('backend:getAppeal', ({ token }: { token: string }) => ({ old: { ...decision, until: Date.now() - HOUR }, sent: { ...decision, appeal: { status: 'reversed', createdAt: Date.now(), reason: 'Fair.' } } } as Record<string, unknown>)[token] ?? null)
    expect((await mounted(null)).state.value).toBe('none')
    expect((await mounted('nope')).state.value).toBe('unknown')
    expect((await mounted('old')).state.value).toBe('expired')
    const decided = await mounted('sent')
    expect(decided.state.value).toBe('reversed')
    expect(await decided.send()).toBe(false)
  })

  it('says a decision that could not be read, rather than check the link for good', async () => {
    mockBackend().fail('backend:getAppeal', backendError('not_ready', { reason: 'disabled' }))
    const appeal = await mounted('e'.repeat(43))
    expect([appeal.state.value, appeal.error.value?.code]).toEqual(['error', 'not_ready'])
    expect(await appeal.send()).toBe(false)
    const page = await mountSuspended(ReportAppeal, { props: { token: 'e'.repeat(43) } })
    await flushPromises()
    expect(page.find('[role="alert"]').text()).toBe('We couldn\'t open your appeal. Try again later.')
    expect(page.find('[data-report="appeal"]').attributes('aria-busy')).toBeUndefined()
  })

  it('hands a refusal over as a backend error, and never rejects', async () => {
    const backend = mockBackend()
    backend.stub('backend:getAppeal', () => decision)
    backend.fail('backend:appealDecision', backendError('forbidden', { reason: 'already_appealed' }))
    const appeal = await mounted('c'.repeat(43))
    appeal.text.value = 'Again.'
    expect(await appeal.send()).toBe(false)
    expect(appeal.error.value?.code).toBe('forbidden')
    expect(appeal.isPending.value).toBe(false)
  })
})
