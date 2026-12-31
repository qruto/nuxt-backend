import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { getFunctionName } from 'convex/server'
import { defineComponent, h, ref } from 'vue'
import { ConvexError } from 'convex/values'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { mockClient } from '../../src/runtime/test-utils/install'
import { useGate, type UseGateOptions, type UseGateReturn } from '../../src/runtime/shell/composables/use-gate'

// useGate over the backend mock: the real useFeatures reads
// `backend:getFeatures` from the mock's queries.

let backend: MockBackend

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
  backend = mockBackend({ user: {} })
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
    backend.state.queries['backend:getFeatures'] = features
    await flushPromises()
    expect(gate.isReady.value).toBe(true)
    expect(gate.isOpen.value).toBe(true)
    expect(gate.error.value).toBeNull()
  })

  it('stays closed, with the error, when the plan cannot be read', async () => {
    backend.fail('backend:getFeatures', new ConvexError({ code: 'unauthenticated' }))
    const gate = await gateOf({ feature: 'premium' })
    expect(gate.isOpen.value).toBe(false)
    expect(gate.error.value?.code).toBe('unauthenticated')
  })

  it('loads while a feature given as a ref is not known yet, then checks it', async () => {
    backend.state.queries['backend:getFeatures'] = features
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
    backend.state.queries['backend:getFeatures'] = features
    await flushPromises()
    expect(gate.state.value.kind).toBe('fallback')
  })

  it('names no check with null', async () => {
    const gate = await gateOf({ feature: ref<string | null>(null) })
    expect(gate.isOpen.value).toBe(true)
  })

  it('keeps a signed-out visitor loading until the feature is known, then shows the fallback', async () => {
    backend = mockBackend({ user: null })
    const item = ref<{ feature: string }>()
    const gate = await gateOf({ feature: () => item.value?.feature })
    expect(gate.state.value).toEqual({ kind: 'loading', reading: 'plan' })
    item.value = { feature: 'premium' }
    await flushPromises()
    expect(gate.state.value.kind).toBe('fallback')
  })

  describe('by permission', () => {
    const acme = { id: 'acme', name: 'Acme', slug: 'acme', role: 'member', permissions: ['strips:write'] }
    const own = { id: 'own', name: 'Own', slug: 'own', role: 'owner', permissions: ['strips:publish'] }

    it('loads, then opens for whoever\'s role in the active workspace holds it, or any one of several', async () => {
      backend = mockBackend({ user: {}, workspaces: [acme, own], activeWorkspace: 'acme' })
      backend.state.queries['backend:getWorkspaces'] = () => undefined
      const gates = [await gateOf({ permission: 'strips:write' }), await gateOf({ permission: 'strips:publish' }), await gateOf({ permission: ['strips:publish', 'strips:write'] })]
      expect(gates.map(gate => gate.state.value)).toEqual(gates.map(() => ({ kind: 'loading', reading: 'workspace' })))
      delete backend.state.queries['backend:getWorkspaces']
      await flushPromises()
      expect(gates.map(gate => gate.state.value.kind)).toEqual(['content', 'fallback', 'content'])
      // A role changed for them shows at once.
      backend.state.workspaces[0]!.permissions = ['strips:publish']
      await flushPromises()
      expect(gates.map(gate => gate.state.value.kind)).toEqual(['fallback', 'content', 'content'])
    })

    it('counts it in the workspace the content receives, and in none for a visitor or outside every workspace', async () => {
      backend = mockBackend({ user: {}, workspaces: [acme, own], activeWorkspace: 'own' })
      expect((await gateOf({ workspace: true, permission: 'strips:publish' })).state.value).toMatchObject({ kind: 'content', content: { workspace: { id: 'own' } } })
      expect((await gateOf({ workspace: true, permission: 'strips:write' })).state.value.kind).toBe('fallback')
      backend.state.activeWorkspace = null
      expect((await gateOf({ permission: 'strips:publish' })).state.value.kind).toBe('fallback')
      backend.signOut()
      expect((await gateOf({ permission: 'strips:publish' })).state.value.kind).toBe('fallback')
    })

    it('stays closed, with the error, when the role cannot be read', async () => {
      backend.fail('backend:getWorkspaces', new ConvexError({ code: 'unauthenticated' }))
      const gate = await gateOf({ permission: 'strips:write' })
      expect([gate.isOpen.value, gate.state.value.kind, gate.error.value?.code]).toEqual([false, 'error', 'unauthenticated'])
    })

    it('reads the roles only once a check names one', async () => {
      const subscribed = subscriptions()
      const permission = ref<string | null>(null)
      const gate = await gateOf({ signedIn: true, permission })
      expect(gate.isOpen.value).toBe(true)
      expect(subscribed()).not.toContain('backend:getWorkspaces')
      permission.value = 'strips:write'
      await flushPromises()
      expect(subscribed()).toContain('backend:getWorkspaces')
    })
  })

  it('subscribes to the plan only once a check names it', async () => {
    const subscribed = subscriptions()
    const feature = ref<string | null>(null)
    const gate = await gateOf({ role: () => 'user', feature })
    expect(gate.isOpen.value).toBe(true)
    expect(subscribed()).not.toContain('backend:getFeatures')
    feature.value = 'premium'
    await flushPromises()
    expect(subscribed()).toContain('backend:getFeatures')
  })
})
