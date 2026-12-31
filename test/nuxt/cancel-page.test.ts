import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { backendError } from '#hub/errors'
import { LABELS } from '#hub/labels'

// The `cancel` page (§ 312k BGB) in a browser: what it asks and what it
// doesn't, what it sends, and what it leaves the person with. What becomes
// of a cancellation is test/convex-component/commerce-suite.ts's.

const { requestCancellation, token } = vi.hoisted(() => ({
  requestCancellation: vi.fn(async (_args: Record<string, unknown>) => ({ receivedAt: Date.UTC(2027, 0, 5, 10) })),
  token: vi.fn(async (_action: string, _subject?: string) => 'human-token'),
}))

vi.mock('nuxt-convex-module/client', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  useAction: () => requestCancellation,
}))
vi.mock('../../src/runtime/protection/composables/use-human-check', () => ({ useHumanCheck: () => ({ token }) }))
// Nobody is signed in: the page asks nobody to be.
vi.mock('nuxt-convex-module/better-auth/client', async () => {
  const { ref } = await import('vue')
  return {
    resolveAuthRedirect: (_redirect: unknown, fallback: string) => fallback,
    useBetterAuth: () => ({ isLoading: ref(false), isAuthenticated: ref(false), client: {}, session: ref({ data: null, isPending: false }), user: ref(null), authVersion: ref(null) }),
  }
})

const { BackendApiKey } = await import('../../src/runtime/core/utils/namespace')
const { default: CancelPage } = await import('../../src/runtime/pages/cancel.vue')

const labels = LABELS.cancelPage

async function page() {
  const wrapper = await mountSuspended(CancelPage, { attachTo: document.body, global: { provide: { [BackendApiKey as symbol]: { billing: { requestCancellation: 'billing:requestCancellation' } } } } })
  const fill = (field: string, value: string) => wrapper.find(`[data-cancel="input-${field}"]`).setValue(value)
  const send = async () => {
    wrapper.find<HTMLButtonElement>('[data-cancel="send"]').element.focus()
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('form').attributes('aria-busy')).toBeUndefined(), 1000).catch(() => {})
  }
  return { wrapper, fill, send }
}

/** The page with what everyone has to say filled in. */
async function filled() {
  const opened = await page()
  await opened.fill('name', ' Ada Lovelace ')
  await opened.fill('email', ' ada@example.com ')
  await opened.fill('contract', 'Pro')
  return opened
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('the cancel page', () => {
  it('asks what the law lists and nothing else', async () => {
    const { wrapper } = await page()
    expect(wrapper.find('h1').text()).toBe(labels.title)
    expect(wrapper.findAll('input, textarea, select').map(input => input.attributes('name'))).toEqual(['kind', 'kind', 'name', 'email', 'contract', 'when', 'when'])
    expect(wrapper.findAll('button').map(button => button.text())).toEqual([labels.send])
  })

  it('sends the declaration, trimmed, and shows when it came and what it said', async () => {
    const { wrapper, send } = await filled()
    await send()
    expect(token).toHaveBeenCalledWith('cancellation', 'ada@example.com')
    expect(requestCancellation).toHaveBeenCalledExactlyOnceWith({ kind: 'ordinary', name: 'Ada Lovelace', email: 'ada@example.com', contract: 'Pro', human: 'human-token' })
    const sent = wrapper.find('[data-cancel="sent"]')
    expect(sent.text()).toMatch(/^We received your cancellation on January 5, 2027/)
    // The form is gone: focus is on the sentence that says so.
    expect(wrapper.find('form').exists()).toBe(false)
    await vi.waitFor(() => expect(document.activeElement).toBe(sent.element))
    expect(wrapper.findAll('[data-cancel="answer"]').map(answer => answer.text())).toEqual([labels.kinds.ordinary, 'Ada Lovelace', 'ada@example.com', 'Pro', labels.earliest])
  })

  it('asks for the reason of a cancellation for cause, and for the date somebody wants', async () => {
    const { wrapper, fill, send } = await filled()
    await wrapper.find('input[name="kind"][value="cause"]').setValue()
    await wrapper.find('input[name="when"][value="date"]').setValue()
    await fill('reason', 'The service was down for a week.')
    await fill('date', '2027-03-31')
    await send()
    expect(requestCancellation).toHaveBeenCalledWith(expect.objectContaining({ kind: 'cause', reason: 'The service was down for a week.', endsOn: '2027-03-31' }))
    expect(wrapper.findAll('[data-cancel="answer"]').map(answer => answer.text())).toEqual([labels.kinds.cause, 'The service was down for a week.', 'Ada Lovelace', 'ada@example.com', 'Pro', 'March 31, 2027'])
  })

  it('saves a copy that says when it was sent, and with which button', async () => {
    const files: Blob[] = []
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(file => (files.push(file as Blob), 'blob:copy'))
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      const { wrapper, send } = await filled()
      await send()
      await wrapper.find('[data-cancel="save"]').trigger('click')
      expect(click).toHaveBeenCalledOnce()
      const text = await files[0]!.text()
      expect(text).toMatch(/^Cancellation sent on January 5, 2027.* with the “Cancel now” button on /)
      expect(text).toContain(`${labels.contract}\nPro`)
      expect(text).toContain(`${labels.email}\nada@example.com`)
      expect(revoke).toHaveBeenCalledWith('blob:copy')
    }
    finally {
      for (const spy of [create, revoke, click]) spy.mockRestore()
    }
  })

  it('keeps what was typed when the backend refuses it, and names the field', async () => {
    requestCancellation.mockRejectedValueOnce(backendError('invalid_input', { field: 'email' }))
    const { wrapper, send } = await filled()
    await send()
    expect(wrapper.find('[role="alert"]').text()).toBe('Enter a valid email address.')
    expect(wrapper.find('[data-cancel="input-email"]').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[data-cancel="input-name"]').attributes('aria-invalid')).toBeUndefined()
    expect((wrapper.find('[data-cancel="input-contract"]').element as HTMLInputElement).value).toBe('Pro')
    await send()
    expect(wrapper.find('[data-cancel="receipt"]').exists()).toBe(true)
  })
})
