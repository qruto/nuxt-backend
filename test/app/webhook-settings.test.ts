import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { OutgoingDelivery } from '../../src/runtime/auth/composables/use-webhook-deliveries'
import type { WebhookEndpoint } from '../../src/runtime/auth/composables/use-webhooks'
import { registerComponents } from '../helpers/register-components'
import { signingSecret } from '../helpers/secrets'

// <WebhookSettings> over the backend mock: the webhooks as an owner reads
// them, the form that adds one, changes it or gives it a new secret, the
// secret shown once, the buttons that act at once, and the log of one.

const { WebhookSettings } = await registerComponents('WebhookSettings')

enableAutoUnmount(afterEach)
afterEach(() => {
  mockBackend().reset()
  vi.unstubAllGlobals()
})

const SECRET = signingSecret()
const AT = Date.parse('2026-10-19T10:00:00.000Z')
const webhook = (id: string, fields: Partial<WebhookEndpoint> = {}): WebhookEndpoint => ({ id, url: `https://hooks.acme.com/${id}`, events: [], description: 'Accounting', createdAt: AT, ...fields })
const delivery = (id: string, fields: Partial<OutgoingDelivery> = {}): OutgoingDelivery => ({ id, endpointId: 'w1', eventId: `msg_${id}`, type: 'strip.finished', status: 'delivered', attempts: [{ at: AT, duration: 240, result: 'ok', status: 200 }], createdAt: AT, ...fields })
const EVENTS = [{ type: 'strip.finished', label: 'A strip is ready' }, { type: 'strip.deleted', label: 'A strip is deleted' }]

let backend: MockBackend
/** The workspace's webhooks, and what was sent to them. */
let webhooks: WebhookEndpoint[]
let deliveries: OutgoingDelivery[]
const page = (fields: object = {}) => ({ endpoints: [...webhooks], events: EVENTS, max: 20, ...fields })
beforeEach(() => {
  webhooks = [webhook('w1')]
  deliveries = []
  backend = mockBackend({ user: { email: 'ada@example.com' }, workspaces: [{ id: 'a1', name: 'Acme', slug: 'acme', role: 'owner' }], activeWorkspace: 'a1' })
  backend.stub('backend:listWebhookEndpoints', () => page())
  backend.stub('backend:listWebhookDeliveries', ({ status }: { status?: string }) => ({ page: deliveries.filter(each => !status || each.status === status), isDone: true, continueCursor: '' }))
  backend.stub('backend:getWebhookDelivery', ({ id }: { id: string }) => ({ ...deliveries.find(each => each.id === id), body: '{"type":"strip.finished","data":{"id":"s1"}}' }))
  backend.stub('backend:addWebhookEndpoint', () => ({ id: 'w2', secret: SECRET }))
  backend.stub('backend:replaceWebhookSecret', () => ({ id: 'w1', secret: SECRET }))
  backend.stub('backend:testWebhookEndpoint', () => ({ deliveryId: 'd9' }))
  for (const name of ['updateWebhookEndpoint', 'setWebhookPaused', 'removeWebhookEndpoint', 'replayWebhookDelivery', 'replayWebhookFailures']) backend.stub(`backend:${name}`, () => null)
})

async function show(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(WebhookSettings!, { props, attachTo: document.body }) as VueWrapper
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-webhooks="${name}"]`)
const logged = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-webhook-log="${name}"]`)
const press = async (button: ReturnType<typeof part>) => {
  ;(button.element as HTMLElement).focus()
  await button.trigger('click')
  await flushPromises()
}
const send = async (wrapper: VueWrapper) => {
  await part(wrapper, 'form').trigger('submit')
  await flushPromises()
}
const focused = () => (document.activeElement as HTMLElement | null)?.dataset

describe('the list', () => {
  it('says of each webhook where it leads, what it hears and how it stands', async () => {
    webhooks = [webhook('w1'), webhook('w2', { description: undefined, events: ['strip.deleted', 'strip.retired'] })]
    const wrapper = await show()
    const [named, plain] = wrapper.findAll('[data-webhooks="webhook"]')
    expect(named!.find('[data-webhooks="webhook-name"]').text()).toBe('Accounting')
    expect(named!.find('[data-webhooks="webhook-url"]').text()).toBe('https://hooks.acme.com/w1')
    expect(named!.find('[data-webhooks="webhook-status"]').text()).toBe('On')
    expect(named!.find('[data-webhooks="webhook-events"]').text()).toBe('Everything, and whatever the app adds later')
    expect(plain!.find('[data-webhooks="webhook-name"]').text()).toBe('hooks.acme.com')
    // An event the app names no more reads as its name.
    expect(plain!.find('[data-webhooks="webhook-events"]').text()).toBe('A strip is deleted · strip.retired')
  })

  it.each([
    [{ failingSince: AT }, 'struggling', 'Not answering', 'nothing since Oct 19, 2026'],
    [{ off: 'gone' }, 'gone', 'Off', 'nothing listens at this address'],
    [{ off: 'failing', failingSince: AT }, 'failing', 'Off', 'nothing for five days'],
    [{ off: 'copied' }, 'copied', 'Off here', 'This is a copy of the app'],
  ] as const)('says what helps one that does not work: %o', async (fields, state, status, hint) => {
    webhooks = [webhook('w1', fields)]
    const wrapper = await show()
    expect(part(wrapper, 'webhook').attributes('data-status')).toBe(state)
    expect(part(wrapper, 'webhook-status').text()).toBe(status)
    expect(part(wrapper, 'webhook-hint').text()).toContain(hint)
  })

  it('renders nothing for a member who may not manage the webhooks, and an alert when they can\'t be read', async () => {
    backend.stub('backend:listWebhookEndpoints', () => null)
    expect(part(await show(), 'root').exists()).toBe(false)
    backend.fail('backend:listWebhookEndpoints', backendError('unavailable', { service: 'auth', reason: 'down' }))
    const wrapper = await show()
    expect(part(wrapper, 'error').attributes('role')).toBe('alert')
    expect(part(wrapper, 'create').exists()).toBe(false)
  })

  it('offers no new webhook once the workspace has its most', async () => {
    backend.stub('backend:listWebhookEndpoints', () => page({ max: 1 }))
    const wrapper = await show()
    expect(part(wrapper, 'create').exists()).toBe(false)
    expect(part(wrapper, 'full').text()).toContain('it can (1)')
  })
})

describe('a new webhook', () => {
  it('hears everything unless the person chooses, and its secret shows until they close it', async () => {
    const wrapper = await show()
    await press(part(wrapper, 'create'))
    expect(focused()).toMatchObject({ webhooks: 'input-url' })
    await part(wrapper, 'input-url').setValue(' https://hooks.acme.com/panels ')
    await send(wrapper)
    expect(backend.callsTo('backend:addWebhookEndpoint')).toEqual([{ url: 'https://hooks.acme.com/panels', events: [] }])
    expect(wrapper.emitted('added')).toEqual([['w2']])
    expect(part(wrapper, 'form').exists()).toBe(false)
    expect(part(wrapper, 'secret').text()).toContain('The secret of “hooks.acme.com”')
    expect((part(wrapper, 'secret-value').element as HTMLInputElement).value).toBe(SECRET)
    expect(focused()).toMatchObject({ webhooks: 'secret-value' })
    await press(part(wrapper, 'dismiss'))
    expect(wrapper.html()).not.toContain(SECRET)
    expect(focused()).toMatchObject({ webhooks: 'create' })
  })

  it('needs an address and an event, before the person is asked to sign in again', async () => {
    const wrapper = await show()
    await press(part(wrapper, 'create'))
    await part(wrapper, 'input-url').setValue('hooks.acme.com')
    await send(wrapper)
    expect(part(wrapper, 'form-error').attributes('role')).toBe('alert')
    expect(part(wrapper, 'input-url').attributes('aria-invalid')).toBe('true')
    expect(part(wrapper, 'input-url').attributes('aria-describedby')).toContain(part(wrapper, 'form-error').attributes('id'))
    await part(wrapper, 'input-url').setValue('https://hooks.acme.com/panels')
    await wrapper.findAll('[data-webhooks="input-every"]')[1]!.setValue(true)
    await send(wrapper)
    expect(part(wrapper, 'events').attributes('aria-invalid')).toBe('true')
    expect(backend.callsTo('backend:addWebhookEndpoint')).toEqual([])
    await wrapper.findAll('[data-webhooks="input-event"]')[1]!.setValue(true)
    await send(wrapper)
    expect(backend.callsTo('backend:addWebhookEndpoint')).toEqual([{ url: 'https://hooks.acme.com/panels', events: ['strip.deleted'] }])
  })

  it('says why the server refused its address, at the field', async () => {
    backend.fail('backend:addWebhookEndpoint', backendError('invalid_input', { field: 'url', reason: 'private_host' }))
    const wrapper = await show()
    await press(part(wrapper, 'create'))
    await part(wrapper, 'input-url').setValue('https://intranet.local/hook')
    await send(wrapper)
    expect(part(wrapper, 'form-error').text()).toContain('internet')
    expect(part(wrapper, 'input-url').attributes('aria-invalid')).toBe('true')
    expect(wrapper.emitted('error')).toHaveLength(1)
  })
})

describe('a webhook that is there', () => {
  it('changes where it leads, what it is called and what it hears', async () => {
    webhooks = [webhook('w1', { events: ['strip.finished', 'strip.retired'] })]
    const wrapper = await show()
    await press(part(wrapper, 'edit'))
    expect((part(wrapper, 'input-url').element as HTMLInputElement).value).toBe('https://hooks.acme.com/w1')
    await part(wrapper, 'input-description').setValue('')
    await send(wrapper)
    // An event the app sends no more goes, and an emptied name is cleared.
    expect(backend.callsTo('backend:updateWebhookEndpoint')).toEqual([{ id: 'w1', url: 'https://hooks.acme.com/w1', events: ['strip.finished'], description: null }])
    expect(part(wrapper, 'message').text()).toBe('“hooks.acme.com” is saved.')
    expect(wrapper.emitted('updated')).toEqual([['w1']])
    expect(focused()).toMatchObject({ webhooks: 'edit' })
  })

  it('gets a new secret, the old one working for as long as chosen', async () => {
    const wrapper = await show()
    await press(part(wrapper, 'replace'))
    expect((wrapper.find('input[value="day"]').element as HTMLInputElement).checked).toBe(true)
    await wrapper.find('input[value="none"]').setValue(true)
    await send(wrapper)
    expect(backend.callsTo('backend:replaceWebhookSecret')).toEqual([{ id: 'w1', overlap: 'none' }])
    expect(part(wrapper, 'secret').text()).toContain('The secret of “Accounting”')
    expect(wrapper.emitted('replaced')).toEqual([['w1']])
  })

  it('is turned off and on at once, and an off one takes no test', async () => {
    const wrapper = await show()
    await press(part(wrapper, 'turn-off'))
    expect(backend.callsTo('backend:setWebhookPaused')).toEqual([{ id: 'w1', paused: true }])
    expect(part(wrapper, 'message').text()).toBe('“Accounting” is off.')
    webhooks = [webhook('w1', { off: 'paused' })]
    backend.stub('backend:listWebhookEndpoints', () => page())
    await flushPromises()
    expect(part(wrapper, 'webhook-hint').exists()).toBe(false)
    expect(part(wrapper, 'test').exists()).toBe(false)
    await press(part(wrapper, 'turn-on'))
    expect(backend.callsTo('backend:setWebhookPaused')).toEqual([{ id: 'w1', paused: true }, { id: 'w1', paused: false }])
    expect(wrapper.emitted('updated')).toHaveLength(2)
  })

  it('goes once confirmed, and its open log with it', async () => {
    const confirm = vi.fn(() => false)
    const wrapper = await show({ confirm })
    await press(part(wrapper, 'log'))
    await press(part(wrapper, 'remove'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Remove “Accounting”?'))
    expect(backend.callsTo('backend:removeWebhookEndpoint')).toEqual([])
    expect(logged(wrapper, 'root').exists()).toBe(true)
    confirm.mockReturnValue(true)
    await press(part(wrapper, 'remove'))
    expect(backend.callsTo('backend:removeWebhookEndpoint')).toEqual([{ id: 'w1' }])
    expect(wrapper.emitted('removed')).toEqual([['w1']])
    expect(part(wrapper, 'message').text()).toBe('“Accounting” is removed.')
    expect(logged(wrapper, 'root').exists()).toBe(false)
  })

  it('says why an action failed, and the next one clears it', async () => {
    backend.fail('backend:testWebhookEndpoint', backendError('not_ready', { reason: 'webhook_off' }))
    const wrapper = await show()
    await press(part(wrapper, 'test'))
    expect(part(wrapper, 'message').attributes()).toMatchObject({ 'role': 'alert', 'data-tone': 'error' })
    expect(part(wrapper, 'message').text()).toMatch(/turn.*on/i)
    await press(part(wrapper, 'turn-off'))
    expect(part(wrapper, 'message').attributes('role')).toBe('status')
  })
})

describe('what was sent', () => {
  it('opens on a test, which says how it went', async () => {
    deliveries = [delivery('d9', { type: 'webhook.test', status: 'pending', attempts: [] })]
    const wrapper = await show()
    await press(part(wrapper, 'test'))
    expect(backend.callsTo('backend:testWebhookEndpoint')).toEqual([{ id: 'w1' }])
    expect(part(wrapper, 'message').text()).toContain('on its way to “Accounting”')
    expect(part(wrapper, 'log').attributes('aria-expanded')).toBe('true')
    expect(part(wrapper, 'log').attributes('aria-controls')).toBe(logged(wrapper, 'root').attributes('id'))
    expect(logged(wrapper, 'delivery-event').text()).toBe('A test')
    expect(logged(wrapper, 'delivery-status').text()).toBe('On its way')
    await press(logged(wrapper, 'details'))
    expect(logged(wrapper, 'delivery-details').text()).toContain('Not tried yet.')
  })

  it('says of each delivery how it stands, and opened, every try and the text', async () => {
    deliveries = [delivery('d1', { status: 'pending', nextTryAt: AT + 60_000, attempts: [{ at: AT, duration: 15_000, result: 'timeout' }, { at: AT + 5000, duration: 240, result: 'status', status: 503 }] })]
    const wrapper = await show()
    await press(part(wrapper, 'log'))
    expect(logged(wrapper, 'delivery-event').text()).toBe('A strip is ready')
    expect(logged(wrapper, 'delivery-detail').text()).toMatch(/^refused \(503\) · next try Oct 19, 2026/)
    await press(logged(wrapper, 'details'))
    const tries = wrapper.findAll('[data-webhook-log="tries"] li').map(each => each.text())
    expect(tries).toHaveLength(2)
    expect(tries[0]).toContain('no answer in 15 seconds · 15 sec')
    expect(logged(wrapper, 'body').text()).toBe(JSON.stringify({ type: 'strip.finished', data: { id: 's1' } }, null, 2))
    await press(logged(wrapper, 'details'))
    expect(logged(wrapper, 'body').exists()).toBe(false)
  })

  it('sends one again, or everything that failed', async () => {
    deliveries = [delivery('d1'), delivery('d2', { status: 'failed', attempts: [{ at: AT, duration: 90, result: 'refused_address' }] })]
    const wrapper = await show()
    await press(part(wrapper, 'log'))
    expect(logged(wrapper, 'resend-failed').exists()).toBe(false)
    await press(logged(wrapper, 'resend'))
    expect(backend.callsTo('backend:replayWebhookDelivery')).toEqual([{ id: 'd1' }])
    expect(logged(wrapper, 'message').text()).toBe('It is on its way again.')

    await logged(wrapper, 'input-filter').setValue(wrapper.findAll('option')[1]!.element.value)
    await flushPromises()
    expect(wrapper.findAll('[data-webhook-log="delivery"]')).toHaveLength(1)
    expect(logged(wrapper, 'delivery-detail').text()).toBe('the address isn\'t public')
    deliveries = [delivery('d1')]
    await press(logged(wrapper, 'resend-failed'))
    expect(backend.callsTo('backend:replayWebhookFailures')).toEqual([{ endpointId: 'w1' }])
    expect(logged(wrapper, 'message').text()).toBe('All that failed is on its way again.')
  })

  it('offers nothing to send again while the webhook is off, and says when nothing was sent', async () => {
    webhooks = [webhook('w1', { off: 'gone' })]
    deliveries = [delivery('d1', { status: 'failed' })]
    const wrapper = await show()
    await press(part(wrapper, 'log'))
    expect(logged(wrapper, 'details').exists()).toBe(true)
    expect(logged(wrapper, 'resend').exists()).toBe(false)
    deliveries = []
    backend.stub('backend:listWebhookDeliveries', () => ({ page: [], isDone: true, continueCursor: '' }))
    await flushPromises()
    expect(logged(wrapper, 'empty').text()).toBe('Nothing was sent in the last 30 days.')
  })
})
