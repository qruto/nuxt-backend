import { afterEach, describe, expect, it } from 'vitest'
import { type ComputedRef, defineComponent, h, nextTick, ref } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend, resetBackendMock } from 'nuxt-backend/test-utils'
import { useManagedWorkspaces } from '../../src/runtime/auth/utils/managed-workspaces'
import type { Workspace } from '../../src/runtime/auth/composables/use-workspace'
import type { ReceivedGift } from '../../src/runtime/billing/composables/use-billing'
import { registerComponents } from '../helpers/register-components'

// The workspaces a received gift may go into: the server takes an owner's or
// an admin's, and the workspace list names no role, so each is asked for it.

await registerComponents('GiftList')
const { default: GiftList } = await import('../../src/runtime/billing/components/GiftList.vue')

enableAutoUnmount(afterEach)
afterEach(() => resetBackendMock())

const workspace = (id: string, role: string) => ({ id, name: id, slug: id, role })
const WORKSPACES = [workspace('Personal', 'owner'), workspace('Studio', 'admin'), workspace('Client', 'member')]

const waiting = { id: 'in-1', purchaserName: 'Grace', pack: 'credits500', productIds: ['p'], status: 'paid', createdAt: 1, deliveredAt: 2 } as unknown as ReceivedGift

describe('useManagedWorkspaces', () => {
  it('asks for roles only while they are wanted, and leaves out a workspace the person is only a member of', async () => {
    const backend = mockBackend({ user: {}, workspaces: WORKSPACES, activeWorkspace: 'Personal' })
    const wanted = ref(false)
    let managed!: ComputedRef<Workspace[]>
    await mountSuspended(defineComponent({ setup: () => {
      managed = useManagedWorkspaces(() => wanted.value)
      return () => h('p')
    } }))
    await flushPromises()
    expect(managed.value).toEqual([])
    expect(backend.callsTo('organization.getActiveMemberRole')).toEqual([])

    wanted.value = true
    await nextTick()
    await flushPromises()
    expect(managed.value.map(entry => entry.id)).toEqual(['Personal', 'Studio'])
    expect(backend.callsTo('organization.getActiveMemberRole')).toEqual(WORKSPACES.map(({ id }) => ({ query: { organizationId: id } })))
  })
})

describe('<GiftList>', () => {
  const gifts = (workspaces: typeof WORKSPACES) => mockBackend({ user: {}, workspaces, activeWorkspace: 'Personal', queries: { 'backend:listGifts': ({ direction }: { direction: string }) => (direction === 'received' ? [waiting] : []) } })
  const choices = async () => {
    const list = await mountSuspended(GiftList)
    await flushPromises()
    expect(list.find('[data-gift="entry-claim"]').exists()).toBe(true)
    return list.findAll('[data-gift="entry-target-option"]').map(option => option.text())
  }

  it('offers a gift only the workspaces the server takes it into', async () => {
    gifts(WORKSPACES)
    expect(await choices()).toEqual(['My personal workspace', 'Personal', 'Studio'])
  })

  it('asks nothing of a person who manages one workspace', async () => {
    gifts([WORKSPACES[0]!, WORKSPACES[2]!])
    expect(await choices()).toEqual([])
  })
})
