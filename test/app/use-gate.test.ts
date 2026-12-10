import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { getFunctionName } from 'convex/server'
import { defineComponent, h, ref } from 'vue'
import { ConvexError } from 'convex/values'
import { createBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
import { mockClient } from '../../src/runtime/test-utils/install'
import { useGate, type UseGateOptions, type UseGateReturn } from '../../src/runtime/shell/composables/use-gate'

// useGate over the backend mock: the real useFeatures reads
// `billing:getFeatures` from the mock's queries.

let backend: BackendMock

const features = {
  plans: ['prod_pro'],
  benefits: [{ id: 'g1', benefitId: 'ben_1', type: 'feature_flag', metadata: { managedBy: 'nuxt-backend', key: 'premium' } }],
}

async function gateOf(options: UseGateOptions): Promise<UseGateReturn> {
  let gate!: UseGateReturn
  await mountSuspended(defineComponent({
    setup() {
      gate = useGate(options)
      return () => h('p')
    },
  }))
  await flushPromises()
  return gate
}

beforeEach(() => {
  backend = createBackendMock({ user: {} })
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** The live queries subscribed to, by name. */
function subscriptions() {
  const watched = vi.spyOn(mockClient, 'watchQuery')
  return () => watched.mock.calls.map(([query]) => getFunctionName(query as never))
}

describe('useGate', () => {
  it('loads, then opens for a granted feature, and is ready', async () => {
    const gate = await gateOf({ feature: 'premium' })
    expect(gate.isLoading.value).toBe(true)
    expect(gate.isOpen.value).toBe(false)
    backend.state.queries['billing:getFeatures'] = features
    await flushPromises()
    expect(gate.isReady.value).toBe(true)
    expect(gate.isOpen.value).toBe(true)
    expect(gate.error.value).toBeNull()
  })

  it('stays closed, with the error, when the plan cannot be read', async () => {
    backend.fail('billing:getFeatures', new ConvexError({ code: 'unauthenticated' }))
    const gate = await gateOf({ feature: 'premium' })
    expect(gate.isOpen.value).toBe(false)
    expect(gate.error.value?.code).toBe('unauthenticated')
  })

  it('loads while a feature given as a ref is not known yet, then checks it', async () => {
    backend.state.queries['billing:getFeatures'] = features
    const feature = ref<string | undefined>()
    const gate = await gateOf({ feature })
    expect(gate.state.value).toEqual({ kind: 'loading', reading: 'plan' })
    feature.value = 'locked'
    await flushPromises()
    expect(gate.isOpen.value).toBe(false)
    expect(gate.state.value.kind).toBe('fallback')
    feature.value = 'premium'
    await flushPromises()
    expect(gate.isOpen.value).toBe(true)
  })

  it('waits for the plan when the feature arrives before it', async () => {
    const feature = ref<string | undefined>()
    const gate = await gateOf({ feature: () => feature.value })
    feature.value = 'locked'
    await flushPromises()
    expect(gate.state.value).toEqual({ kind: 'loading', reading: 'plan' })
    backend.state.queries['billing:getFeatures'] = features
    await flushPromises()
    expect(gate.state.value.kind).toBe('fallback')
  })

  it('names no check with null', async () => {
    const gate = await gateOf({ feature: ref<string | null>(null) })
    expect(gate.isOpen.value).toBe(true)
  })

  it('keeps a signed-out visitor loading until the feature is known, then shows the fallback', async () => {
    backend = createBackendMock({ user: null })
    const item = ref<{ feature: string }>()
    const gate = await gateOf({ feature: () => item.value?.feature })
    expect(gate.state.value).toEqual({ kind: 'loading', reading: 'plan' })
    item.value = { feature: 'premium' }
    await flushPromises()
    expect(gate.state.value.kind).toBe('fallback')
  })

  it('subscribes to the plan only once a check names it', async () => {
    const subscribed = subscriptions()
    const feature = ref<string | null>(null)
    const gate = await gateOf({ role: () => 'user', feature })
    expect(gate.isOpen.value).toBe(true)
    expect(subscribed()).not.toContain('billing:getFeatures')
    feature.value = 'premium'
    await flushPromises()
    expect(subscribed()).toContain('billing:getFeatures')
  })
})
