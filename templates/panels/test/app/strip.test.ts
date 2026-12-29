import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import { afterEach, expect, test } from 'vitest'
import { clearNuxtData } from '#imports'
import StripPage from '~/pages/strips/[id].vue'

// Sharing is the author's, reporting everyone else's: the page offers each only
// where the backend takes it.
afterEach(() => {
  mockBackend().reset()
  // The read of one test is not the next one's: Nuxt keeps it by the query and its arguments.
  clearNuxtData()
})

test.each([
  { reader: 'its author', authorId: 'user_ada', share: true, report: false },
  { reader: 'another member', authorId: 'user_grace', share: false, report: true },
])('a finished strip offers $reader what they may do', async ({ authorId, share, report }) => {
  mockBackend({
    user: { id: 'user_ada', name: 'Ada' },
    queries: {
      'strips:get': { _id: 'strip_1', idea: 'A cat learns to surf', status: 'ready', panels: [], authorId },
      'demo:status': { demo: false, sharing: true },
    },
  })
  const page = await mountSuspended(StripPage)
  expect(page.text().includes('Turn on a link')).toBe(share)
  expect(page.text().includes('Report this strip')).toBe(report)
})

test.each([
  { reader: 'an administrator', role: 'admin', text: 'It is hidden from everyone else.' },
  { reader: 'anyone else', role: 'user', text: 'No strip here' },
])('a strip of another workspace shows $reader what is theirs to see', async ({ role, text }) => {
  mockBackend({
    user: { id: 'user_ada', name: 'Ada', role },
    queries: {
      'strips:get': null,
      'strips:review': { idea: 'A cat learns to surf', hidden: true, photoUrl: null, panels: [] },
      'demo:status': { demo: false, sharing: true },
    },
  })
  const page = await mountSuspended(StripPage)
  await expect.poll(() => page.text()).toContain(text)
  expect(page.text().includes('A cat learns to surf')).toBe(role === 'admin')
})

test.each([
  { reader: 'an administrator', role: 'admin', text: 'It is hidden from everyone else.' },
  { reader: 'anyone else', role: 'user', text: 'No strip here' },
])('a strip of another workspace is loading, not missing, until the page knows it reads to $reader', async ({ role, text }) => {
  const backend = mockBackend({
    user: { id: 'user_ada', name: 'Ada', role },
    isLoading: true,
    queries: {
      'strips:get': null,
      'strips:review': { idea: 'A cat learns to surf', hidden: true, photoUrl: null, panels: [] },
      'demo:status': { demo: false, sharing: true },
    },
  })
  const page = await mountSuspended(StripPage)
  expect(page.get('[role="status"]').text()).toBe('Loading…')
  expect(page.text()).not.toContain('No strip here')
  backend.state.isLoading = false
  await expect.poll(() => page.text()).toContain(text)
  expect(page.text()).not.toContain('Loading…')
})

test('a strip an administrator opens is loading until the backend answers', async () => {
  const backend = mockBackend({
    user: { id: 'user_ada', name: 'Ada', role: 'admin' },
    queries: { 'strips:get': null, 'demo:status': { demo: false, sharing: true } },
  })
  const page = await mountSuspended(StripPage)
  await expect.poll(() => page.find('[role="status"]').exists()).toBe(true)
  expect(page.get('[role="status"]').text()).toBe('Loading…')
  backend.state.queries['strips:review'] = null
  await expect.poll(() => page.text()).toContain('No strip here')
  expect(page.text()).not.toContain('Loading…')
})

test('an administrator with no workspace open reads a reported strip too', async () => {
  const backend = mockBackend({
    user: { id: 'user_ada', name: 'Ada', role: 'admin' },
    queries: { 'strips:review': { idea: 'A cat learns to surf', hidden: false, photoUrl: null, panels: [] }, 'demo:status': { demo: false, sharing: true } },
  })
  backend.fail('strips:get', { code: 'no_workspace' })
  const page = await mountSuspended(StripPage)
  await expect.poll(() => page.text()).toContain('A cat learns to surf')
  expect(page.find('[role="alert"]').exists()).toBe(false)
})

test('an administrator the backend refuses reads why, not an empty page', async () => {
  const backend = mockBackend({ user: { id: 'user_ada', name: 'Ada', role: 'admin' }, queries: { 'strips:get': null, 'demo:status': { demo: true, sharing: false } } })
  backend.fail('strips:review', { code: 'forbidden' })
  const page = await mountSuspended(StripPage)
  await expect.poll(() => page.find('[role="alert"]').exists()).toBe(true)
  expect(page.find('[role="alert"]').text()).not.toBe('')
})

test('an administrator the backend stops answering reads why, not the strip it answered before', async () => {
  const backend = mockBackend({
    user: { id: 'user_ada', name: 'Ada', role: 'admin' },
    queries: {
      'strips:get': null,
      'strips:review': { idea: 'A cat learns to surf', hidden: true, photoUrl: null, panels: [] },
      'demo:status': { demo: false, sharing: true },
    },
  })
  const page = await mountSuspended(StripPage)
  await expect.poll(() => page.text()).toContain('A cat learns to surf')
  backend.fail('strips:review', { code: 'forbidden' })
  await expect.poll(() => page.find('[role="alert"]').exists()).toBe(true)
  expect(page.text()).not.toContain('A cat learns to surf')
})
