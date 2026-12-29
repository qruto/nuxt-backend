import { afterEach, describe, expect, it } from 'vitest'
import { createRouter, createWebHistory } from 'vue-router'
import { takeFragment } from '../../src/runtime/core/utils/tab-keep'

// A link's token leaves the address for good: over the real router, which
// keeps the address it opened in the history entry's state and writes it
// back as the page is left.

const page = { render: () => null }
afterEach(() => window.history.replaceState(null, '', '/'))

async function openedAt(address: string) {
  window.history.replaceState(null, '', address)
  const router = createRouter({ history: createWebHistory(), routes: [{ path: '/invite', component: page }, { path: '/pricing', component: page }] })
  await router.replace(address)
  return router
}

describe('takeFragment', () => {
  it('leaves the token in no history entry, state or route, also once the person moves on', async () => {
    const router = await openedAt('/invite?ref=ada#Secret-Token')
    const entries: string[] = []
    const { pushState, replaceState } = window.history
    const record = (method: typeof pushState): typeof pushState => function (this: History, state, unused, url) {
      entries.push(JSON.stringify([state, url]))
      return method.call(this, state, unused, url)
    }
    window.history.pushState = record(pushState)
    window.history.replaceState = record(replaceState)
    try {
      expect(takeFragment(router)).toBe('Secret-Token')
      // Off the address before anything else runs.
      expect(window.location.href).toMatch(/\/invite\?ref=ada$/)
      await router.isReady()
      await new Promise(resolve => setTimeout(resolve))
      expect(router.currentRoute.value.fullPath).toBe('/invite?ref=ada')
      await router.push('/pricing')
    }
    finally {
      Object.assign(window.history, { pushState, replaceState })
    }
    expect(entries.length).toBeGreaterThan(1)
    expect(entries.join('\n')).not.toContain('Secret-Token')
  })

  it('reads nothing where the address has no fragment', async () => {
    const router = await openedAt('/invite')
    expect(takeFragment(router)).toBeNull()
  })
})
