import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { useWithdrawal, type UseWithdrawalReturn } from '../../src/runtime/billing/composables/use-withdrawal'
import { registerComponents } from '../helpers/register-components'
import { inRuntimeLocale } from '../helpers/runtime-locale'

await registerComponents('WithdrawalButton')
const { default: WithdrawalButton } = await import('../../src/runtime/billing/components/WithdrawalButton.vue')

// <WithdrawalButton> over the backend mock: shown only for a purchase inside
// its withdrawal period, "Withdraw from contract here" opens a confirm step, and the
// confirmation is the scaffolded `withdraw` action; then when it was
// received, or why it failed.

enableAutoUnmount(afterEach)
afterEach(() => {
  mockBackend().reset()
  vi.useRealTimers()
})

const DAY = 86_400_000
/** The last whole day of a period: it ends where that day ends last, at UTC-12. */
const lastDay = (endsAt: number) => new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'Etc/GMT+12' }).format(endsAt - 1)

/** A billing manager whose Pro purchase is inside its withdrawal period, which ends at `endsAt`. */
function manager(endsAt = Date.now() + 10 * DAY): MockBackend {
  return mockBackend({
    user: {},
    queries: {
      'backend:getWithdrawal': { periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: Date.now() - 4 * DAY, endsAt }] },
    },
  })
}

async function button(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(WithdrawalButton, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-withdrawal="${name}"]`)

describe('<WithdrawalButton>', () => {
  it('renders nothing while the period loads, with no purchase in one, after it ended, or signed out', async () => {
    const backend = mockBackend({ user: {} })
    const wrapper = await button()
    expect(wrapper.html()).not.toContain('data-withdrawal')

    for (const answer of [null, { periods: [] }, { periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: 0, endsAt: Date.now() - DAY }] }]) {
      backend.state.queries['backend:getWithdrawal'] = answer
      await flushPromises()
      expect(wrapper.html(), JSON.stringify(answer)).not.toContain('data-withdrawal')
    }

    backend.state.queries['backend:getWithdrawal'] = { periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: 0, endsAt: Date.now() + DAY }] }
    await flushPromises()
    expect(part(wrapper, 'root').exists()).toBe(true)
    // A period that cannot be read offers nothing: the server decides who may withdraw.
    backend.fail('backend:getWithdrawal', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    await flushPromises()
    expect(wrapper.html()).not.toContain('data-withdrawal')
    backend.stub('backend:getWithdrawal', () => ({ periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: 0, endsAt: Date.now() + DAY }] }))
    await flushPromises()
    expect(part(wrapper, 'root').exists()).toBe(true)
    backend.signOut()
    await flushPromises()
    expect(wrapper.html()).not.toContain('data-withdrawal')
  })

  it('names the plan and the last day of the period, and opens its confirm step from the button it controls', async () => {
    const endsAt = Date.now() + 10 * DAY
    manager(endsAt)
    const wrapper = await button()
    expect(part(wrapper, 'root').attributes('data-state')).toBe('idle')
    expect(part(wrapper, 'period').text()).toBe(`You can withdraw from Pro until ${lastDay(endsAt)}.`)
    const open = part(wrapper, 'button')
    expect(open.text()).toBe('Withdraw from contract here')
    expect(open.attributes('aria-expanded')).toBe('false')
    const controls = open.attributes('aria-controls')

    await open.trigger('click')
    const confirm = part(wrapper, 'confirm')
    expect(part(wrapper, 'root').attributes('data-state')).toBe('confirming')
    expect(confirm.attributes('id')).toBe(controls)
    expect(confirm.attributes('role')).toBe('group')
    expect(wrapper.find(`#${confirm.attributes('aria-labelledby')}`).text()).toBe('Withdraw from your Pro purchase?')
    expect(part(wrapper, 'confirm-text').text()).toBe('Your plan ends now. We email you a receipt, and refund what is due.')
    expect(part(wrapper, 'button').exists()).toBe(false)
  })

  it('writes its dates in the app\'s language, English here, whatever the visitor\'s runtime default', async () => {
    const endsAt = Date.now() + 10 * DAY
    manager(endsAt)
    const text = await inRuntimeLocale('de-DE', async () => part(await button(), 'period').text())
    expect(text).toBe(`You can withdraw from Pro until ${lastDay(endsAt)}.`)
  })

  it('goes back from the confirm step by its button and by Escape, withdrawing nothing', async () => {
    const backend = manager()
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    await part(wrapper, 'back').trigger('click')
    expect(part(wrapper, 'confirm').exists()).toBe(false)
    await part(wrapper, 'button').trigger('click')
    await part(wrapper, 'confirm').trigger('keydown', { key: 'Escape' })
    expect(part(wrapper, 'confirm').exists()).toBe(false)
    expect(backend.callsTo('backend:withdraw')).toEqual([])
  })

  it('withdraws the purchase in the period, and says when it was received', async () => {
    const backend = manager()
    const at = Date.UTC(2026, 9, 20, 14, 30)
    backend.stub('backend:withdraw', () => ({ withdrawnAt: at }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:withdraw')).toEqual([{ subscriptionId: 'sub_1' }])
    expect(part(wrapper, 'root').attributes('data-state')).toBe('done')
    const done = part(wrapper, 'done')
    expect(done.attributes('role')).toBe('status')
    const time = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' }).format(at)
    expect(done.text()).toBe(`We received your withdrawal on ${time}. A receipt is on its way to your email.`)
    expect(wrapper.emitted('withdrawn')).toEqual([[at]])

    // The receipt stays on screen though the period is over now.
    backend.state.queries['backend:getWithdrawal'] = { periods: [] }
    await flushPromises()
    expect(part(wrapper, 'done').exists()).toBe(true)
  })

  it('keeps its receipt and its confirm step to the workspace they are of', async () => {
    const backend = manager()
    backend.state.activeWorkspace = 'org_a'
    backend.stub('backend:withdraw', () => ({ withdrawnAt: Date.now() }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    expect(part(wrapper, 'done').exists()).toBe(true)

    backend.state.activeWorkspace = 'org_b'
    backend.state.queries['backend:getWithdrawal'] = { periods: [{ kind: 'plan', subscriptionId: 'sub_b', plan: 'pro', name: 'Pro', startedAt: 0, endsAt: Date.now() + DAY }] }
    await flushPromises()
    expect(part(wrapper, 'done').exists()).toBe(false)
    await part(wrapper, 'button').trigger('click')
    expect(part(wrapper, 'confirm').exists()).toBe(true)
    backend.state.activeWorkspace = 'org_c'
    await flushPromises()
    expect(part(wrapper, 'confirm').exists()).toBe(false)
  })

  it('says why the withdrawal failed, as an alert, and keeps the confirm step open for another try', async () => {
    const backend = manager()
    backend.fail('backend:withdraw', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    const error = part(wrapper, 'error')
    expect(error.attributes('role')).toBe('alert')
    expect(wrapper.emitted('error')).toEqual([[expect.objectContaining({ message: error.text() })]])
    expect(part(wrapper, 'confirm').exists()).toBe(true)

    backend.stub('backend:withdraw', () => ({ withdrawnAt: Date.now() }))
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    expect(part(wrapper, 'error').exists()).toBe(false)
    expect(part(wrapper, 'done').exists()).toBe(true)
  })

  it('stays busy and focusable while the withdrawal is on its way, sending it once, and keeps the step open', async () => {
    const backend = manager()
    let land!: () => void
    backend.stub('backend:withdraw', () => new Promise((resolve) => {
      land = () => resolve({ withdrawnAt: Date.now() })
    }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    const confirm = part(wrapper, 'confirm-button')
    expect(confirm.text()).toBe('Withdrawing…')
    expect(confirm.attributes('aria-disabled')).toBe('true')
    expect(confirm.attributes('disabled')).toBeUndefined()
    await confirm.trigger('click')
    await part(wrapper, 'back').trigger('click')
    expect(backend.callsTo('backend:withdraw')).toHaveLength(1)
    expect(part(wrapper, 'confirm').exists()).toBe(true)
    land()
    await flushPromises()
    expect(part(wrapper, 'done').exists()).toBe(true)
  })

  it('takes the button away once the period ends while the page is open', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    manager(Date.now() + 30_000)
    const wrapper = await button()
    expect(part(wrapper, 'button').exists()).toBe(true)
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(wrapper.html()).not.toContain('data-withdrawal')
  })
})

describe('<WithdrawalButton> of a credit pack', () => {
  const pack = (over: Record<string, unknown> = {}) => ({ kind: 'pack', orderId: 'ord_1', pack: 'coins', name: '60 coins', credits: { total: 60, unused: 45 }, refund: 1125, currency: 'eur', startedAt: Date.now() - DAY, endsAt: Date.now() + 10 * DAY, ...over })
  const plan = { kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: Date.now() - 4 * DAY, endsAt: Date.now() + 8 * DAY }
  const holds = (...periods: unknown[]) => mockBackend({
    user: {},
    queries: {
      'backend:getWithdrawal': { periods },
    },
  })

  it('says how many credits are left and what goes back for them, and withdraws by its order', async () => {
    const backend = holds(pack())
    backend.stub('backend:withdraw', () => ({ withdrawnAt: Date.now() }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    expect(part(wrapper, 'choices').exists()).toBe(false)
    expect(part(wrapper, 'confirm-text').text()).toBe('You haven\'t used 45 of 60 credits. They leave your balance now, and €11.25 goes back to your original payment method. We email you a receipt.')
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:withdraw')).toEqual([{ orderId: 'ord_1' }])
    expect(part(wrapper, 'done').exists()).toBe(true)
  })

  it('names a pack that is no longer sold, asking nothing of what is on sale', async () => {
    const backend = holds(pack({ pack: 'lifetime', name: 'Studio for life' }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    expect(part(wrapper, 'confirm-title').text()).toBe('Withdraw from your Studio for life purchase?')
    expect(backend.callsTo('backend:getPricing')).toEqual([])
  })

  it('names a purchase nothing names: a plan as the settings do, a pack by its order', async () => {
    holds(pack({ pack: null, name: null }), { ...plan, plan: null, name: null })
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    expect(wrapper.findAll('[data-withdrawal="choice"]').map(choice => choice.text())).toEqual([
      expect.stringMatching(/^ord_1, until /),
      `Unknown plan, until ${lastDay(plan.endsAt)}`,
    ])
  })

  it('names no amount where an administrator works it out', async () => {
    holds(pack({ refund: null }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    expect(part(wrapper, 'confirm-text').text()).toBe('Your unused credits leave your balance now. We email you a receipt, and refund what is due within 14 days.')
  })

  it('lets a person with several purchases choose which, the newest at first', async () => {
    const backend = holds(pack(), plan)
    backend.stub('backend:withdraw', () => ({ withdrawnAt: Date.now() }))
    const wrapper = await button()
    expect(part(wrapper, 'period').text()).toBe('You can still withdraw from 2 purchases.')
    await part(wrapper, 'button').trigger('click')
    const radios = wrapper.findAll<HTMLInputElement>('[data-withdrawal="choice"] input')
    expect(radios.map(radio => radio.element.checked)).toEqual([true, false])
    expect(wrapper.findAll('[data-withdrawal="choice"]')[1]!.text()).toBe(`Pro, until ${lastDay(plan.endsAt)}`)
    await radios[1]!.setValue()
    expect(part(wrapper, 'confirm-title').text()).toBe('Withdraw from your Pro purchase?')
    await part(wrapper, 'confirm-button').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:withdraw')).toEqual([{ subscriptionId: 'sub_1' }])
    // The receipt shows, and the other purchase can still be withdrawn from.
    expect(part(wrapper, 'done').exists()).toBe(true)
    expect(part(wrapper, 'button').exists()).toBe(true)
    expect(part(wrapper, 'period').text()).not.toContain('2 purchases')
  })

  it('never confirms another purchase than the one it named: the step closes once that one is gone', async () => {
    const backend = holds(pack(), plan)
    backend.stub('backend:withdraw', () => ({ withdrawnAt: Date.now() }))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    // Withdrawn from in another tab.
    backend.state.queries['backend:getWithdrawal'] = { periods: [plan] }
    await flushPromises()
    expect(part(wrapper, 'confirm-button').exists()).toBe(false)
    await part(wrapper, 'button').trigger('click')
    expect(part(wrapper, 'confirm-title').text()).toBe('Withdraw from your Pro purchase?')
    // A newer purchase doesn't take its place either.
    backend.state.queries['backend:getWithdrawal'] = { periods: [pack(), plan] }
    await flushPromises()
    expect(part(wrapper, 'confirm-title').text()).toBe('Withdraw from your Pro purchase?')
    expect(backend.callsTo('backend:withdraw')).toEqual([])
  })

  it('keeps naming the purchase it withdraws from while the read already dropped it', async () => {
    const backend = holds(pack(), plan)
    let answer!: (receipt: { withdrawnAt: number }) => void
    backend.stub('backend:withdraw', () => new Promise(resolve => (answer = resolve)))
    const wrapper = await button()
    await part(wrapper, 'button').trigger('click')
    const title = part(wrapper, 'confirm-title').text()
    await part(wrapper, 'confirm-button').trigger('click')
    backend.state.queries['backend:getWithdrawal'] = { periods: [plan] }
    await flushPromises()
    expect(part(wrapper, 'confirm-title').text()).toBe(title)
    answer({ withdrawnAt: Date.now() })
    await flushPromises()
    expect(part(wrapper, 'done').exists()).toBe(true)
    expect(part(wrapper, 'period').text()).toContain('Pro')
  })
})

describe('useWithdrawal', () => {
  async function withdrawal(): Promise<UseWithdrawalReturn> {
    let state!: UseWithdrawalReturn
    await mountSuspended(defineComponent({
      setup() {
        state = useWithdrawal()
        return () => h('div')
      },
    }))
    await flushPromises()
    return state
  }

  it('says whether a period is open and until when, without the button', async () => {
    const endsAt = Date.now() + 10 * DAY
    manager(endsAt)
    const state = await withdrawal()
    expect(state.isLoading.value).toBe(false)
    expect(state.isOpen.value).toBe(true)
    expect(state.endsAt.value?.getTime()).toBe(endsAt)
    expect(state.period.value).toMatchObject({ subscriptionId: 'sub_1', plan: 'pro' })
  })

  it('is closed without a period, signed out, and once the read failed', async () => {
    const backend = mockBackend({ user: {}, queries: { 'backend:getWithdrawal': { periods: [] } } })
    const state = await withdrawal()
    expect(state.isOpen.value).toBe(false)
    expect(state.endsAt.value).toBeNull()
    backend.fail('backend:getWithdrawal', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    await flushPromises()
    expect(state.period.value).toBeNull()
    expect(state.error.value).toMatchObject({ code: 'unavailable' })
    backend.signOut()
    await flushPromises()
    expect(state.period.value).toBeNull()
    expect(state.isLoading.value).toBe(false)
  })

  it('withdraws the open period\'s subscription, resolving with the receipt\'s time, and rejects with the refusal', async () => {
    const backend = manager()
    const state = await withdrawal()
    backend.stub('backend:withdraw', () => ({ withdrawnAt: 1234 }))
    await expect(state.withdraw()).resolves.toBe(1234)
    expect(state.withdrawnAt.value).toBe(1234)
    expect(backend.callsTo('backend:withdraw')).toEqual([{ subscriptionId: 'sub_1' }])

    backend.fail('backend:withdraw', backendError('invalid_input', { field: 'subscriptionId' }))
    await expect(state.withdraw()).rejects.toThrow()
    expect(state.error.value).toMatchObject({ code: 'invalid_input' })
    expect(state.isPending.value).toBe(false)
  })
})
