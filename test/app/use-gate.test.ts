import { beforeEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { ConvexError } from 'convex/values'
import { createBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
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

  it('checks a feature that arrives after the gate was set up, and stays closed while it is not granted', async () => {
    backend.state.queries['billing:getFeatures'] = features
    const feature = ref<string | undefined>()
    const gate = await gateOf({ feature })
    expect(gate.isOpen.value).toBe(true)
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

  it('subscribes to no plan for a role gate given as a value', async () => {
    const gate = await gateOf({ role: 'user' })
    expect(gate.isOpen.value).toBe(true)
    expect(backend.callsTo('billing:getFeatures')).toEqual([])
  })
})
