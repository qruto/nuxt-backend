import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import StripsPage from '~/pages/strips/index.vue'

// A page over the mock backend: a fake backend and session, no deployment.
afterEach(() => mockBackend().reset())

test('the list shows the workspace\'s strips', async () => {
  mockBackend({
    user: { name: 'Ada' },
    queries: {
      'strips:list': [{ _id: 'strip_1', idea: 'A cat learns to surf', status: 'ready', panels: [] }],
    },
  })
  const page = await mountSuspended(StripsPage)
  expect(page.text()).toContain('A cat learns to surf')
})

test('a strip is deleted from the list by who may, after a second press', async () => {
  const strip = { idea: 'A cat learns to surf', status: 'ready', panels: [] }
  const backend = mockBackend({
    user: { name: 'Ada' },
    queries: {
      'strips:list': [{ ...strip, _id: 'strip_1', canDelete: true }, { ...strip, _id: 'strip_2', canDelete: false }],
    },
  })
  const page = await mountSuspended(StripsPage)
  const buttons = page.findAll('.cards details')
  expect(buttons).toHaveLength(1)
  expect(buttons[0]!.text()).toContain('can\'t be undone')
  expect(backend.callsTo('strips:remove')).toEqual([])
  await buttons[0]!.find('form').trigger('submit')
  await vi.waitFor(() => expect(backend.callsTo('strips:remove')).toEqual([{ id: 'strip_1' }]))
})
