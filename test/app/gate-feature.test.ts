import { beforeEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { ConvexError } from 'convex/values'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import Gate from '../../src/runtime/shell/components/Gate.vue'
import { registerComponents } from '../helpers/register-components'
import GateSlots from '../fixtures/slots/GateSlots.vue'

await registerComponents('Gate')

// <Gate feature> over the backend mock (nuxt-backend/test-utils): the
// real useFeatures reads `backend:getFeatures` from the mock's queries, as
// it would read the deployment's.

let backend: MockBackend

const features = {
  plans: ['prod_pro'],
  benefits: [
    { id: 'g1', benefitId: 'ben_1', type: 'feature_flag', metadata: { managedBy: 'nuxt-backend', key: 'premium' } },
    // A benefit made in the dashboard with no key: its benefit id names it.
    { id: 'g2', benefitId: 'ben_2', type: 'custom', metadata: { note: 'beta' } },
  ],
}

/** Mount the boundary with the three slots it chooses between. */
async function mountBoundary(props: { feature?: string | string[] }, extra: Record<string, (ctx: never) => unknown> = {}) {
  return mountSuspended(Gate, {
    props,
    slots: {
      default: () => h('p', { 'data-slot': 'allowed' }, 'allowed'),
      fallback: () => h('p', { 'data-slot': 'fallback' }, 'fallback'),
      loading: () => h('p', { 'data-slot': 'loading' }, 'loading'),
      ...extra,
    },
  })
}

const shown = (wrapper: { find: Awaited<ReturnType<typeof mountBoundary>>['find'] }) => wrapper.find('[data-slot]').attributes('data-slot')

beforeEach(() => {
  backend = mockBackend({ user: {} })
})

describe('<Gate feature>', () => {
  it('shows the placeholder until the features load', async () => {
    expect(shown(await mountBoundary({ feature: 'premium' }))).toBe('loading')
  })

  it('shows the content for a granted feature, by its key, or by its benefit id when it has none', async () => {
    backend.state.queries['backend:getFeatures'] = features
    expect(shown(await mountBoundary({ feature: 'premium' }))).toBe('allowed')
    expect(shown(await mountBoundary({ feature: ['missing', 'ben_2'] }))).toBe('allowed')
  })

  it('matches one name per benefit, as the server does: never a keyed benefit\'s id, a grant id, a type or another metadata value', async () => {
    backend.state.queries['backend:getFeatures'] = features
    for (const feature of ['ben_1', 'g1', 'g2', 'feature_flag', 'custom', 'nuxt-backend', 'beta']) {
      expect(shown(await mountBoundary({ feature })), feature).toBe('fallback')
    }
  })

  it('shows the fallback for a feature not granted', async () => {
    backend.state.queries['backend:getFeatures'] = features
    expect(shown(await mountBoundary({ feature: 'missing' }))).toBe('fallback')
    expect(shown(await mountBoundary({ feature: ['missing', 'other'] }))).toBe('fallback')
  })

  it('follows the features as they change: a plan bought, then lapsed', async () => {
    backend.state.queries['backend:getFeatures'] = { plans: [], benefits: [] }
    const boundary = await mountBoundary({ feature: 'premium' })
    expect(shown(boundary)).toBe('fallback')

    backend.state.queries['backend:getFeatures'] = features
    await flushPromises()
    expect(shown(boundary)).toBe('allowed')

    backend.state.queries['backend:getFeatures'] = { plans: [], benefits: [] }
    await flushPromises()
    expect(shown(boundary)).toBe('fallback')
  })

  it('swaps one slot\'s button for the next one\'s, its attributes and its handler with it', async () => {
    const wrapper = await mountSuspended(GateSlots)
    const button = () => wrapper.find('button')
    expect(button().attributes()).toEqual({ class: 'skeleton', disabled: '' })

    backend.state.queries['backend:getFeatures'] = { plans: [], benefits: [] }
    await flushPromises()
    expect(button().attributes()).toEqual({ class: 'ghost' })
    await button().trigger('click')
    expect(wrapper.emitted()).toMatchObject({ upgrade: [[]] })

    backend.state.queries['backend:getFeatures'] = features
    await flushPromises()
    expect(button().text()).toBe('Export now')
    expect(button().attributes()).toEqual({ class: 'primary' })
    await button().trigger('click')
    expect(wrapper.emitted('export')).toHaveLength(1)
    expect(wrapper.emitted('upgrade')).toHaveLength(1)

    // The same slot rendered again keeps its element.
    const kept = button().element
    await wrapper.setProps({ word: 'later' })
    expect(button().text()).toBe('Export later')
    expect(button().element).toBe(kept)
  })

  it('keeps the space between two nodes of a slot', async () => {
    const wrapper = await mountSuspended(GateSlots)
    expect(wrapper.text()).toContain('One Two')
  })

  it('shows neither the content nor the upsell when the features cannot be read: nothing, else the error slot', async () => {
    backend.fail('backend:getFeatures', new ConvexError({ code: 'unauthenticated' }))
    expect((await mountBoundary({ feature: 'premium' })).find('[data-slot]').exists()).toBe(false)

    const withError = await mountBoundary({ feature: 'premium' }, {
      error: ({ error }: { error: { code: string } }) => h('p', { 'data-slot': 'error' }, error.code),
    })
    expect(shown(withError)).toBe('error')
    expect(withError.find('[data-slot]').text()).toBe('unauthenticated')
  })
})

describe('<Gate> bound to a feature not known yet', () => {
  it('loads until the feature arrives, then shows the content, never the fallback', async () => {
    backend.state.queries['backend:getFeatures'] = features
    const feature = ref<string>()
    const seen: Array<string | undefined> = []
    const wrapper = await mountSuspended(defineComponent({
      setup: () => () => h(Gate, { feature: feature.value }, {
        default: () => (seen.push('allowed'), h('p', { 'data-slot': 'allowed' }, 'allowed')),
        fallback: () => (seen.push('fallback'), h('p', { 'data-slot': 'fallback' }, 'fallback')),
        loading: () => (seen.push('loading'), h('p', { 'data-slot': 'loading' }, 'loading')),
      }),
    }))
    expect(shown(wrapper)).toBe('loading')
    feature.value = 'premium'
    await flushPromises()
    expect(shown(wrapper)).toBe('allowed')
    expect(seen).not.toContain('fallback')
  })
})
