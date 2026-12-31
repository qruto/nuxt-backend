import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import type { ReceivedGift } from '../../src/runtime/billing/composables/use-billing'
import { registerComponents } from '../helpers/register-components'

// The workspaces a received gift may go into: the server takes only one whose
// billing the person manages.

await registerComponents('GiftList')
const { default: GiftList } = await import('../../src/runtime/billing/components/GiftList.vue')

enableAutoUnmount(afterEach)
afterEach(() => mockBackend().reset())

const workspace = (id: string, role: string, permissions?: string[]) => ({ id, name: id, slug: id, role, ...(permissions ? { roles: [{ id: role, name: role, permissions, members: 1, invitations: 0 }] } : {}) })
const WORKSPACES = [workspace('Personal', 'owner'), workspace('Studio', 'admin'), workspace('Client', 'member'), workspace('Books', 'role-books', ['billing:manage']), workspace('Press', 'role-press', ['strips:write'])]

const waiting = { id: 'in-1', purchaserName: 'Grace', pack: 'credits500', productIds: ['p'], status: 'paid', createdAt: 1, deliveredAt: 2 } as unknown as ReceivedGift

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
    expect(await choices()).toEqual(['My personal workspace', 'Personal', 'Studio', 'Books'])
  })

  it('asks nothing of a person who manages one workspace', async () => {
    gifts([WORKSPACES[0]!, WORKSPACES[2]!])
    expect(await choices()).toEqual([])
  })
})
