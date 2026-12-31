import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { h } from 'vue'
import { useNuxtApp } from '#imports'
import { mockBackend } from 'nuxt-backend/test-utils'
import { startNextVisitAfresh } from '../../src/runtime/test-utils/fresh-visit'

// The page guard between two tests of one file: a real router, and a guard
// that decides by who is signed in now.

afterEach(() => mockBackend().reset())

/** An app's router with a private page, on that page, opened while signed in. */
async function onPrivatePage() {
  const page = { render: () => null }
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: page }, { path: '/login', component: page }, { path: '/notes', component: page }] })
  let signedIn = true
  const visits: string[] = []
  router.beforeEach((to, from) => {
    visits.push(`${from.matched.length ? from.path : 'nowhere'} to ${to.path}`)
    return to.path === '/notes' && !signedIn ? '/login' : true
  })
  await router.replace('/notes')
  visits.length = 0
  signedIn = false
  return { router, visits }
}

describe('the visit after a reset', () => {
  it('runs the page guard, on the page the last test ended on too', async () => {
    const { router, visits } = await onPrivatePage()
    // What a router does with the page it is on: nothing, so the page stays open.
    await router.replace('/notes')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(visits).toEqual([])

    startNextVisitAfresh(router)
    startNextVisitAfresh(router)
    // The page still mounted sees no change until the next visit starts.
    expect(router.currentRoute.value.path).toBe('/notes')
    await router.replace('/notes')
    expect(visits).toEqual(['nowhere to /notes', 'nowhere to /login'])
    expect(router.currentRoute.value.path).toBe('/login')
    // One reset, one fresh visit.
    await router.replace('/login')
    expect(visits).toHaveLength(2)
  })

  it('leaves the router of an app without pages alone, which asks its middleware every time', async () => {
    const router = useNuxtApp().$router
    const { replace } = router
    await mountSuspended({ render: () => h('p') }, { route: '/notes' })
    mockBackend().reset()
    expect(router.replace).toBe(replace)
    expect(router.currentRoute.value.path).toBe('/notes')
  })
})
