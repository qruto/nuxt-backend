import { beforeEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { Subscription } from '#hub/billing-records'
import { billingRead, planRead, pricingRead, subscriptionRead } from '../helpers/billing-reads'
import WorkspaceSettings from '../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue'
import { registerComponents } from '../helpers/register-components'

await registerComponents('WorkspaceSettings', 'CancelFlow')

// The billing section of <WorkspaceSettings> over the backend mock
// (nuxt-backend/test-utils), the way an app tests its settings page: the
// real useBilling and useFeatures read the scaffolded billing functions from
// the mock, so each state is the subscription row the deployment answers,
// and each button is the action the app's backend receives.

let backend: MockBackend

const PRO = { id: 'prod_pro', name: 'Pro' }

/** The billing read of a manager on an active Pro plan unless told otherwise. */
function subscription(fields: Partial<Subscription> = {}, access: { canManage?: boolean, saveOffers?: boolean } = {}) {
  return billingRead({ subscription: subscriptionRead('pro', { id: 'sub_1', currentPeriodEnd: Date.parse('2026-09-01T00:00:00.000Z'), ...fields }), ...access })
}

async function mountSection() {
  const wrapper = await mountSuspended(WorkspaceSettings, { props: { sections: ['billing'] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  backend = mockBackend({
    user: {},
    queries: {
      'backend:getPricing': pricingRead([planRead('pro', { month: 'prod_pro' }), planRead('team', { month: 'prod_team' })]),
      'backend:getBilling': subscription(),
      'backend:getFeatures': { plans: [PRO.id], benefits: [] },
    },
  })
})

describe('the billing section of <WorkspaceSettings>, on the backend mock', () => {
  it('reads every state the subscription can be in, and offers the one action each calls for', async () => {
    const cases: Array<[Partial<Subscription>, string, string]> = [
      [{ status: 'trialing', trialEnd: Date.parse('2099-01-08T00:00:00.000Z') }, 'trialing', 'cancel'],
      [{ status: 'past_due' }, 'past_due', 'portal'],
      [{ status: 'paused', resumesAt: Date.parse('2099-02-01T00:00:00.000Z') }, 'paused', 'resume'],
      [{ cancelAtPeriodEnd: true }, 'canceling', 'uncancel'],
      [{ resumesAt: Date.parse('2099-04-01T00:00:00.000Z') }, 'pausing', 'resume'],
      [{ pendingChange: { plan: 'team', interval: 'month', appliesAt: Date.parse('2099-02-01T00:00:00.000Z') } }, 'changing', 'cancel-change'],
      [{}, 'active', 'cancel'],
    ]
    for (const [fields, state, action] of cases) {
      backend.state.queries['backend:getBilling'] = subscription(fields)
      const wrapper = await mountSection()
      expect(wrapper.find('[data-settings="plan-status"]').attributes('data-state'), state).toBe(state)
      expect(wrapper.find(`[data-settings="${action}"]`).exists(), action).toBe(true)
    }
  })

  it('names the period a scheduled change moves to when it is another one: the plan\'s name alone can be the plan they are on', async () => {
    const appliesAt = Date.parse('2099-02-01T00:00:00.000Z')
    const held = subscription().subscription!
    const to = async (plan: string, interval: 'month' | 'year') => {
      backend.state.queries['backend:getBilling'] = subscription({ pendingChange: { plan, interval, appliesAt } })
      return (await mountSection()).find('[data-settings="plan-status"]').text()
    }
    const other = held.interval === 'year' ? 'month' : 'year'
    expect(await to(held.plan, other)).toMatch(new RegExp(`switches on .*2099 to .+, billed ${other}ly$`))
    expect(await to('team', held.interval as 'month')).toMatch(/ to Team$/)
  })

  it('says when a scheduled pause starts and ends, and takes it back', async () => {
    backend.state.queries['backend:getBilling'] = subscription({ currentPeriodEnd: Date.parse('2099-02-15T00:00:00.000Z'), resumesAt: Date.parse('2099-04-15T00:00:00.000Z') })
    const wrapper = await mountSection()
    expect(wrapper.find('[data-settings="plan-status"]').text()).toMatch(/^Pause scheduled · pauses .*Feb.*2099, resumes .*Apr.*2099$/)
    const undo = wrapper.find('[data-settings="resume"]')
    expect(undo.text()).toBe('Cancel the pause')
    await undo.trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:resumeSubscription')).toEqual([{ subscriptionId: 'sub_1' }])
    expect(wrapper.find('[data-settings="status"]').text()).toBe('The pause is canceled: the plan renews as before.')
  })

  it('sends each action to the scaffolded function', async () => {
    backend.state.queries['backend:getBilling'] = subscription({ status: 'paused' })
    await (await mountSection()).find('[data-settings="resume"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:resumeSubscription')).toEqual([{ subscriptionId: 'sub_1' }])

    backend.state.queries['backend:getBilling'] = subscription({ pendingChange: { plan: 'team', interval: 'month', appliesAt: Date.parse('2099-02-01T00:00:00.000Z') } })
    const changing = await mountSection()
    expect(changing.find('[data-settings="plan-status"]').text()).toMatch(/Plan change scheduled · switches on .*2099 to Team$/)
    await changing.find('[data-settings="cancel-change"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:cancelPlanChange')).toEqual([{ subscriptionId: 'sub_1' }])

    backend.state.queries['backend:getBilling'] = subscription()
    const active = await mountSection()
    await active.find('[data-settings="cancel"]').trigger('click')
    await active.find('[data-settings="confirm-cancel"]').trigger('click')
    await flushPromises()
    // At the period's end, in one step that asked nothing more.
    expect(backend.callsTo('backend:cancelSubscription')).toEqual([{ subscriptionId: 'sub_1', atPeriodEnd: true, offer: false }])
  })

  it('keeps a failed payment set to end from a second cancellation, and offers its way back', async () => {
    backend.state.queries['backend:getBilling'] = subscription({ status: 'past_due', cancelAtPeriodEnd: true })
    const wrapper = await mountSection()
    expect(wrapper.find('[data-settings="plan-status"]').attributes('data-state')).toBe('past_due')
    expect(wrapper.find('[data-settings="cancel"]').exists()).toBe(false)
    await wrapper.find('[data-settings="uncancel"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:uncancelSubscription')).toEqual([{ subscriptionId: 'sub_1' }])
  })

  it('lists the catalog benefits the plan grants, by name and in neutral words', async () => {
    backend.state.queries['backend:getFeatures'] = {
      plans: [PRO.id],
      benefits: [
        { id: 'g1', benefitId: 'b1', type: 'feature_flag', kind: 'feature', name: 'Exports' },
        { id: 'g2', benefitId: 'b2', type: 'meter_credit', kind: 'credits', name: '1,000 credits a month' },
      ],
    }
    const wrapper = await mountSection()
    expect(wrapper.findAll('[data-settings="benefit"]').map(row => row.attributes('data-kind'))).toEqual(['feature', 'credits'])
    expect(wrapper.find('[data-settings="benefit-name"]').text()).toBe('Exports')
  })

  it('shows a member who manages no billing the plan, and no button', async () => {
    backend.state.queries['backend:getBilling'] = subscription({}, { canManage: false })
    const wrapper = await mountSection()
    expect(wrapper.find('[data-settings="plan-status"]').exists()).toBe(true)
    expect(wrapper.find('[data-settings="managed"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-settings="section-billing"] button')).toHaveLength(0)
  })

  it('shows the withdrawal button while a purchase is in its withdrawal period, and its receipt once the plan is gone', async () => {
    expect((await mountSection()).find('[data-withdrawal="root"]').exists()).toBe(false)
    backend.state.queries['backend:getWithdrawal'] = { periods: [{ kind: 'plan', subscriptionId: 'sub_1', plan: 'pro', name: 'Pro', startedAt: Date.now(), endsAt: Date.now() + 864e5 }] }
    backend.stub('backend:withdraw', () => {
      backend.state.queries['backend:getBilling'] = billingRead({ subscription: null })
      backend.state.queries['backend:getWithdrawal'] = { periods: [] }
      return { withdrawnAt: Date.now() }
    })
    const wrapper = await mountSection()
    await wrapper.find('[data-withdrawal="button"]').trigger('click')
    await wrapper.find('[data-withdrawal="confirm-button"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:withdraw')).toEqual([{ subscriptionId: 'sub_1' }])
    expect(wrapper.find('[data-settings="plan-status"]').exists()).toBe(false)
    expect(wrapper.find('[data-withdrawal="done"]').exists()).toBe(true)
  })

  it('tells the listener and the reader when the cancel flow, with save offers on, cancels the plan', async () => {
    backend.state.queries['backend:getBilling'] = subscription({}, { saveOffers: true })
    backend.stub('backend:cancelSubscription', () => ({ canceled: true, endsAt: null }))
    const wrapper = await mountSection()
    await wrapper.find('[data-settings="cancel"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-cancel-flow="cancel"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:cancelSubscription')).toEqual([{ subscriptionId: 'sub_1', atPeriodEnd: true, offer: false }])
    expect(wrapper.emitted('plan-canceled')).toHaveLength(1)
    expect(wrapper.find('[data-settings="message"]').text()).toBe('Subscription set to cancel at period end.')
  })

  it('closes the cancel flow, with save offers on, on Escape, cancelling nothing', async () => {
    backend.state.queries['backend:getBilling'] = subscription({}, { saveOffers: true })
    backend.stub('backend:cancelSubscription', () => ({ canceled: true, endsAt: null }))
    const wrapper = await mountSection()
    await wrapper.find('[data-settings="cancel"]').trigger('click')
    await flushPromises()
    const flow = wrapper.find('[data-cancel-flow="root"]')
    expect(flow.exists()).toBe(true)
    await flow.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('[data-cancel-flow="root"]').exists()).toBe(false)
    expect(backend.callsTo('backend:cancelSubscription')).toEqual([])
  })
})
