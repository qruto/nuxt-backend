import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { ConnectionReview } from '../../src/convex/agents/index'
import { leaveTo } from '../../src/runtime/core/utils/open-url'
import { registerComponents } from '../helpers/register-components'

// <ConnectApp> over the backend mock: an assistant's request is checked once,
// as the person who is signed in; the page says who asks and what proves it;
// what the person left on, in the workspace they picked, is what is allowed;
// and the browser goes back to the assistant only once they answered.

vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn(), leaveTo: vi.fn() }))

const { ConnectApp } = await registerComponents('ConnectApp')

enableAutoUnmount(afterEach)
afterEach(() => mockBackend().reset())

const QUERY = 'client_id=https%3A%2F%2Fclaude.ai%2Fclient.json&state=s1'
const BACK = 'https://claude.ai/callback?code=c1&state=s1'
type Ask = Extract<ConnectionReview, { kind: 'ask' }>
const ALL = ['strips:read', 'strips:write']
const ASK: Ask = {
  kind: 'ask',
  requestId: 'request-1',
  app: { name: 'Claude', host: 'claude.ai' },
  redirect: { host: 'claude.ai', local: false },
  permissions: [{ name: 'strips:read', label: 'See your strips' }, { name: 'strips:write', label: 'Draw and change strips' }],
  workspaces: [{ id: 'workspace-1', name: 'Personal', permissions: ALL }, { id: 'workspace-2', name: 'Studio', permissions: ALL }],
}

let backend: MockBackend
beforeEach(() => {
  vi.mocked(leaveTo).mockClear()
  backend = mockBackend({
    user: { email: 'ada@example.com' },
    workspaces: [{ id: 'workspace-1', name: 'Personal' }, { id: 'workspace-2', name: 'Studio' }],
    activeWorkspace: 'workspace-2',
  })
  backend.stub('backend:reviewConnection', () => ASK)
  backend.stub('backend:approveConnection', () => ({ url: BACK }))
  backend.stub('backend:declineConnection', () => ({ url: `${BACK}&error=access_denied` }))
})

/** The component as the page shows it, with the request answered by `review` when given. */
async function show(review?: ConnectionReview): Promise<VueWrapper> {
  if (review) backend.stub('backend:reviewConnection', () => review)
  const wrapper = await mountSuspended(ConnectApp!, { props: { query: QUERY }, attachTo: document.body }) as VueWrapper
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-connect="${name}"]`)
const state = (wrapper: VueWrapper) => part(wrapper, 'root').attributes('data-state')
const press = async (wrapper: VueWrapper, name: 'allow' | 'deny') => {
  ;(part(wrapper, name).element as HTMLElement).focus()
  await part(wrapper, name).trigger('click')
  await flushPromises()
}
const allow = (wrapper: VueWrapper) => press(wrapper, 'allow')
const deny = (wrapper: VueWrapper) => press(wrapper, 'deny')

describe('the check of a request', () => {
  it('sends the query of the link, once, and says it is checking meanwhile', async () => {
    backend.stub('backend:reviewConnection', () => new Promise(() => {}))
    const wrapper = await show()
    expect(state(wrapper)).toBe('loading')
    expect(part(wrapper, 'root').attributes('aria-busy')).toBe('true')
    expect(part(wrapper, 'note').attributes('role')).toBe('status')
    expect(part(wrapper, 'form').exists()).toBe(false)
    expect(backend.callsTo('backend:reviewConnection')).toEqual([{ query: QUERY }])
  })

  it('waits for the session, and never runs again for the same page', async () => {
    backend.state.isLoading = true
    const wrapper = await show()
    expect(backend.callsTo('backend:reviewConnection')).toEqual([])
    backend.state.isLoading = false
    await flushPromises()
    expect(state(wrapper)).toBe('ask')
    // A session read again (a token renewed) spends none of the person's tries.
    backend.state.isLoading = true
    await flushPromises()
    backend.state.isLoading = false
    await flushPromises()
    expect(backend.callsTo('backend:reviewConnection')).toHaveLength(1)
  })

  it('never runs for someone signed out', async () => {
    backend.signOut()
    const wrapper = await show()
    expect(state(wrapper)).toBe('loading')
    expect(backend.callsTo('backend:reviewConnection')).toEqual([])
  })

  it('says why it failed, and hands the failure over once', async () => {
    backend.fail('backend:reviewConnection', backendError('rate_limited', { retryAfter: 60_000 }))
    const wrapper = await show()
    expect(state(wrapper)).toBe('error')
    expect(part(wrapper, 'note').attributes('role')).toBe('alert')
    expect(part(wrapper, 'note').text()).not.toBe('')
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(wrapper.emitted('error')![0]).toMatchObject([{ code: 'rate_limited' }])
  })

  it.each([
    ['bad_request', 'This link is not complete.'],
    ['unknown_app', 'We couldn\'t check who is asking'],
    ['redirect_mismatch', 'an address the assistant never named'],
    ['no_workspace', 'You are in no workspace yet'],
  ] as const)('refuses %s in words, with nothing to press', async (reason, words) => {
    const wrapper = await show({ kind: 'refused', reason })
    expect(state(wrapper)).toBe('refused')
    expect(part(wrapper, 'note').attributes('role')).toBe('alert')
    expect(part(wrapper, 'note').text()).toContain(words)
    expect(wrapper.findAll('button')).toHaveLength(0)
    expect(leaveTo).not.toHaveBeenCalled()
  })

  it('takes a request this app can\'t give back to the assistant only when the person says so', async () => {
    const wrapper = await show({ kind: 'return', app: ASK.app, redirect: ASK.redirect, url: `${BACK}&error=invalid_scope` })
    expect(state(wrapper)).toBe('returned')
    expect(part(wrapper, 'note').text()).toBe('Claude asked for something this app can\'t give it, so nothing was connected.')
    expect(leaveTo).not.toHaveBeenCalled()
    await part(wrapper, 'back').trigger('click')
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith(`${BACK}&error=invalid_scope`)
  })
})

describe('what the page says before an answer', () => {
  it('names who asks, the site that proves it, the account, and where the answer goes', async () => {
    const wrapper = await show()
    expect(part(wrapper, 'lead').text()).toBe('Claude wants to use this app for you.')
    expect(part(wrapper, 'lead').get('strong').text()).toBe('Claude')
    expect(part(wrapper, 'origin').text()).toBe('It comes from claude.ai.')
    expect(part(wrapper, 'origin').attributes('data-tone')).toBe('ok')
    expect(part(wrapper, 'account').text()).toBe('You are signed in as ada@example.com.')
    expect(part(wrapper, 'destination').text()).toBe('Your answer goes to claude.ai.')
  })

  it('warns that nobody checked the name of an app that only registered one', async () => {
    const wrapper = await show({ ...ASK, app: { name: 'Your bank', host: null }, redirect: { host: '127.0.0.1:4127', local: true } })
    expect(part(wrapper, 'origin').attributes('data-tone')).toBe('warn')
    expect(part(wrapper, 'origin').text()).toContain('Nobody has checked this name')
    expect(part(wrapper, 'destination').text()).toBe('Your answer goes to a program on this device.')
  })

  it('shows the name an app gives itself as text, never as markup', async () => {
    const wrapper = await show({ ...ASK, app: { name: '<img src=x onerror=alert(1)>', host: null } })
    expect(wrapper.find('img').exists()).toBe(false)
    expect(part(wrapper, 'lead').get('strong').text()).toBe('<img src=x onerror=alert(1)>')
  })

  it('names the only workspace instead of asking for one, and says when it asks for nothing', async () => {
    const wrapper = await show({ ...ASK, permissions: [], workspaces: [{ id: 'workspace-2', name: 'Studio', permissions: [] }] })
    expect(part(wrapper, 'workspace-select').exists()).toBe(false)
    expect(part(wrapper, 'workspace').text()).toBe('It will work in Studio only.')
    expect(part(wrapper, 'permission-input').exists()).toBe(false)
    expect(part(wrapper, 'permissions').text()).toContain('nothing else')
    expect(part(wrapper, 'withheld').exists()).toBe(false)
    await allow(wrapper)
    expect(backend.callsTo('backend:approveConnection')).toEqual([{ requestId: 'request-1', workspaceId: 'workspace-2', permissions: [] }])
  })
})

describe('allowing a request', () => {
  it('gives every permission in the active workspace by default, then goes back to the assistant', async () => {
    const wrapper = await show()
    expect(wrapper.findAll<HTMLInputElement>('[data-connect="permission-input"]').map(box => box.element.checked)).toEqual([true, true])
    expect((part(wrapper, 'workspace-select').element as HTMLSelectElement).value).toBe('workspace-2')
    await allow(wrapper)
    expect(backend.callsTo('backend:approveConnection')).toEqual([{ requestId: 'request-1', workspaceId: 'workspace-2', permissions: ['strips:read', 'strips:write'] }])
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith(BACK)
    expect(state(wrapper)).toBe('allowed')
    expect(wrapper.emitted('allowed')).toHaveLength(1)
    expect(wrapper.emitted('error')).toBeUndefined()
  })

  it('gives only what the person left on, in the workspace they picked', async () => {
    const wrapper = await show()
    await wrapper.findAll('[data-connect="permission-input"]')[1]!.setValue(false)
    await part(wrapper, 'workspace-select').setValue('workspace-1')
    await allow(wrapper)
    expect(backend.callsTo('backend:approveConnection')).toEqual([{ requestId: 'request-1', workspaceId: 'workspace-1', permissions: ['strips:read'] }])
  })

  it('offers only what the person\'s role in that workspace holds, and says so', async () => {
    const wrapper = await show({ ...ASK, workspaces: [{ id: 'workspace-1', name: 'Personal', permissions: ALL }, { id: 'workspace-2', name: 'Studio', permissions: ['strips:read'] }] })
    const offered = () => wrapper.findAll('[data-connect="permission"]').map(label => label.text())
    expect(offered()).toEqual(['See your strips'])
    expect(part(wrapper, 'withheld').text()).toBe('It asked for more than your role in Studio allows, so that is left out.')
    await part(wrapper, 'workspace-select').setValue('workspace-1')
    expect(offered()).toEqual(['See your strips', 'Draw and change strips'])
    expect(part(wrapper, 'withheld').exists()).toBe(false)
    await part(wrapper, 'workspace-select').setValue('workspace-2')
    await allow(wrapper)
    expect(backend.callsTo('backend:approveConnection')).toEqual([{ requestId: 'request-1', workspaceId: 'workspace-2', permissions: ['strips:read'] }])
  })

  it('picks the first workspace on offer when the active one is not', async () => {
    const wrapper = await show({ ...ASK, workspaces: [{ id: 'workspace-7', name: 'Atelier', permissions: ALL }, { id: 'workspace-1', name: 'Personal', permissions: ALL }] })
    expect((part(wrapper, 'workspace-select').element as HTMLSelectElement).value).toBe('workspace-7')
  })

  it('moves focus to the sentence that says it, which links to the list', async () => {
    const wrapper = await show()
    await allow(wrapper)
    expect(part(wrapper, 'note').text()).toBe('Claude is connected. If nothing else opens, close this page and go back to it.')
    expect(document.activeElement).toBe(part(wrapper, 'note').element)
  })

  it('takes a second press for none while the first is on its way', async () => {
    let answer!: (value: { url: string }) => void
    backend.stub('backend:approveConnection', () => new Promise<{ url: string }>((resolve) => {
      answer = resolve
    }))
    const wrapper = await show()
    await allow(wrapper)
    expect(part(wrapper, 'allow').text()).toBe('Connecting…')
    expect(part(wrapper, 'allow').attributes('aria-disabled')).toBe('true')
    await allow(wrapper)
    await deny(wrapper)
    expect(backend.callsTo('backend:approveConnection')).toHaveLength(1)
    expect(backend.callsTo('backend:declineConnection')).toHaveLength(0)
    expect(leaveTo).not.toHaveBeenCalled()
    answer({ url: BACK })
    await flushPromises()
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith(BACK)
  })

  it('asks a person who signed in long ago to confirm it is them, and answers nothing when they don\'t', async () => {
    backend.fail('backend:approveConnection', backendError('reauthentication_required'))
    const wrapper = await show()
    await allow(wrapper)
    await vi.waitFor(async () => {
      await flushPromises()
      expect(document.querySelector('dialog[data-reauthenticate="dialog"]')?.hasAttribute('open')).toBe(true)
    })
    expect(leaveTo).not.toHaveBeenCalled()
    expect(wrapper.emitted('allowed')).toBeUndefined()
    // They close it: the request still stands, to be answered either way.
    ;(document.querySelector('[data-reauthenticate="cancel"]') as HTMLElement).click()
    await flushPromises()
    expect(state(wrapper)).toBe('ask')
    await deny(wrapper)
    expect(state(wrapper)).toBe('declined')
  })

  it('keeps the request to try again after a failure, and says why', async () => {
    backend.fail('backend:approveConnection', new Error('Server unreachable'))
    const wrapper = await show()
    await allow(wrapper)
    expect(state(wrapper)).toBe('ask')
    expect(part(wrapper, 'note').attributes('role')).toBe('alert')
    expect(wrapper.emitted('error')).toHaveLength(1)
    expect(leaveTo).not.toHaveBeenCalled()
    backend.stub('backend:approveConnection', () => ({ url: BACK }))
    await allow(wrapper)
    expect(state(wrapper)).toBe('allowed')
  })

  it('ends a request that ran out: no second press can help it', async () => {
    backend.fail('backend:approveConnection', backendError('invalid_input', { field: 'requestId', reason: 'connect_expired' }))
    const wrapper = await show()
    await allow(wrapper)
    expect(state(wrapper)).toBe('error')
    expect(part(wrapper, 'form').exists()).toBe(false)
    expect(part(wrapper, 'note').text()).toBe('This request ran out. Go back to your assistant and connect it again.')
    expect(document.activeElement).toBe(part(wrapper, 'note').element)
  })
})

describe('refusing a request', () => {
  it('tells the assistant, and gives it nothing', async () => {
    const wrapper = await show()
    await deny(wrapper)
    expect(backend.callsTo('backend:declineConnection')).toEqual([{ requestId: 'request-1' }])
    expect(backend.callsTo('backend:approveConnection')).toEqual([])
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith(`${BACK}&error=access_denied`)
    expect(state(wrapper)).toBe('declined')
    expect(part(wrapper, 'note').text()).toBe('Claude was not connected.')
    expect(part(wrapper, 'manage').exists()).toBe(false)
    expect(wrapper.emitted('declined')).toHaveLength(1)
  })

  it('stays on the page when the request was over already', async () => {
    backend.stub('backend:declineConnection', () => ({ url: null }))
    const wrapper = await show()
    await deny(wrapper)
    expect(state(wrapper)).toBe('declined')
    expect(leaveTo).not.toHaveBeenCalled()
  })
})
