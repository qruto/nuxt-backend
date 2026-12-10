import { beforeEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { ConvexError } from 'convex/values'
import { createBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
import Gate from '../../src/runtime/shell/components/Gate.vue'
import { registerComponents } from '../helpers/register-components'

await registerComponents('Gate')

// <Gate feature> over the backend mock (nuxt-backend/test-utils): the
// real useFeatures reads `billing:getFeatures` from the mock's queries, as
// it would read the deployment's.

let backend: BackendMock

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
  backend = createBackendMock({ user: {} })
})

describe('<Gate feature>', () => {
  it('shows the placeholder until the features load', async () => {
    expect(shown(await mountBoundary({ feature: 'premium' }))).toBe('loading')
  })

  it('shows the content for a granted feature, by its key, or by its benefit id when it has none', async () => {
    backend.state.queries['billing:getFeatures'] = features
    expect(shown(await mountBoundary({ feature: 'premium' }))).toBe('allowed')
    expect(shown(await mountBoundary({ feature: ['missing', 'ben_2'] }))).toBe('allowed')
  })

  it('matches one name per benefit, as the server does: never a keyed benefit\'s id, a grant id, a type or another metadata value', async () => {
    backend.state.queries['billing:getFeatures'] = features
    for (const feature of ['ben_1', 'g1', 'g2', 'feature_flag', 'custom', 'nuxt-backend', 'beta']) {
      expect(shown(await mountBoundary({ feature })), feature).toBe('fallback')
    }
  })

  it('shows the fallback for a feature not granted', async () => {
    backend.state.queries['billing:getFeatures'] = features
    expect(shown(await mountBoundary({ feature: 'missing' }))).toBe('fallback')
    expect(shown(await mountBoundary({ feature: ['missing', 'other'] }))).toBe('fallback')
  })

  it('follows the features as they change: a plan bought, then lapsed', async () => {
    backend.state.queries['billing:getFeatures'] = { plans: [], benefits: [] }
    const boundary = await mountBoundary({ feature: 'premium' })
    expect(shown(boundary)).toBe('fallback')

    backend.state.queries['billing:getFeatures'] = features
    await flushPromises()
    expect(shown(boundary)).toBe('allowed')

    backend.state.queries['billing:getFeatures'] = { plans: [], benefits: [] }
    await flushPromises()
    expect(shown(boundary)).toBe('fallback')
  })

  it('shows neither the content nor the upsell when the features cannot be read: nothing, else the error slot', async () => {
    backend.fail('billing:getFeatures', new ConvexError({ code: 'unauthenticated' }))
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
    backend.state.queries['billing:getFeatures'] = features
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
