import { describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { computed, createApp, ref } from 'vue'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { useNuxtApp, useRouter } from '#imports'
import { entitlementSync, failedCheckout, finishCheckoutReturn, finishingCheckout, withoutCheckoutReturn } from '../../src/runtime/billing/utils/checkout-return'

// The return from checkout: the server sends a plan or pack checkout back
// with `?checkout_return=`, and the client takes it off the address, then refreshes
// the entitlements once while `useBilling().isFinishingCheckout` says so.
// First the steps on their own, then the plugin file on the test's own Nuxt
// app and router, with the backend's refresh standing in.

const sync = vi.hoisted(() => ({ calls: [] as Array<{ args: unknown, finishing: boolean }> }))
/** A router the plugin starts with in place of the test app's, while one is set. */
const appRouter = vi.hoisted(() => ({ current: undefined as unknown }))
mockNuxtImport('useRouter', original => () => (appRouter.current as Router | undefined) ?? (original as () => Router)())

vi.mock('../../src/runtime/core/utils/namespace', () => ({ useBackendNamespace: () => ({ syncEntitlements: {} }) }))
vi.mock('nuxt-convex-module/client', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  useAction: () => async (args: unknown) => {
    const { finishingCheckout: finishing } = await import('../../src/runtime/billing/utils/checkout-return')
    sync.calls.push({ args, finishing: finishing.value })
    return null
  },
}))

describe('finishing a return from checkout', () => {
  it('takes the parameter off the address, keeping the rest, and refreshes once, busy while it runs', async () => {
    const strip = vi.fn()
    let during: boolean | undefined
    const refresh = vi.fn(async () => {
      during = finishingCheckout.value
    })
    expect(await finishCheckoutReturn({ query: { tab: 'plan', checkout_return: 'chk_a', customer_session_token: 'polar_cst_secret' }, strip, sync: refresh })).toBe(true)
    // The provider's customer-session token, a key to the billing portal, comes off with it.
    expect(strip).toHaveBeenCalledWith({ tab: 'plan' })
    expect(during).toBe(true)
    expect(finishingCheckout.value).toBe(false)
    // The same checkout again (a back button, a second tab of the page): no second refresh.
    expect(await finishCheckoutReturn({ query: { checkout_return: 'chk_a' }, strip, sync: refresh })).toBe(false)
    expect(strip).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenCalledTimes(1)
    // With the checkout's id: a gift bought in it is settled first.
    expect(refresh).toHaveBeenCalledWith('chk_a')
  })

  it('does nothing on an address without the parameter, and leaves a failed refresh to the webhooks', async () => {
    const strip = vi.fn()
    expect(await finishCheckoutReturn({ query: { tab: 'plan' }, strip, sync: vi.fn() })).toBe(false)
    expect(strip).not.toHaveBeenCalled()
    expect(await finishCheckoutReturn({ query: { checkout_return: 'chk_b' }, strip, sync: () => Promise.reject(new Error('offline')) })).toBe(false)
    expect(finishingCheckout.value).toBe(false)
    // An empty id (the placeholder the provider did not fill) refreshes nothing.
    expect(await finishCheckoutReturn({ query: { checkout_return: '' }, strip, sync: vi.fn() })).toBe(false)
  })
})

describe('a return from a payment that failed', () => {
  /** What a return with this address says while it refreshes and after, and whether it refreshed. */
  async function returning(query: Record<string, string>) {
    const said: Array<[finishing: boolean, failed: boolean]> = []
    const say = () => said.push([finishingCheckout.value, failedCheckout.value])
    const refresh = vi.fn(async () => {
      say()
    })
    const strip = vi.fn()
    await finishCheckoutReturn({ query, strip, sync: refresh })
    say()
    return { said, stripped: strip.mock.calls[0]?.[0], refreshed: refresh.mock.calls.length }
  }

  it('says so when Dodo adds status=failed, never that it is finishing, and takes it off; the records are read all the same', async () => {
    expect(await returning({ tab: 'plan', checkout_return: 'ret_declined', subscription_id: 'sub_1', status: 'failed', email: 'buyer@example.com' })).toEqual({ said: [[false, true], [false, true]], stripped: { tab: 'plan' }, refreshed: 1 })
    // The next checkout's return takes it back.
    expect(await returning({ checkout_return: 'ret_paid', subscription_id: 'sub_2', status: 'active' })).toEqual({ said: [[true, false], [false, false]], stripped: {}, refreshed: 1 })
  })

  it('says nothing for any other status, the app\'s own one, or a return the provider signed', async () => {
    for (const status of ['succeeded', 'active', 'pending', 'processing', 'FAILED', '']) expect((await returning({ checkout_return: `ret_${status}`, status })).said.at(-1), status).toEqual([false, false])
    // Before the package's parameter it is the app's.
    expect((await returning({ status: 'failed', checkout_return: 'ret_own' })).said.at(-1)).toEqual([false, false])
    expect((await returning({ checkout_return: 'ret_signed', status: 'failed', signature: 'sig' })).said.at(-1)).toEqual([false, false])
  })
})

describe('the refresh a return makes', () => {
  /** The refresh, in an app whose session is `loading` and then signed in or not. */
  function refreshIn(session: { loading: boolean, signedIn: boolean }) {
    const app = createApp({})
    app.provide(ConvexAuthStateKey, {
      isLoading: computed(() => session.loading),
      isAuthenticated: computed(() => session.signedIn),
      isRefreshing: computed(() => false),
    })
    return app.runWithContext(entitlementSync)
  }

  it('refreshes nothing for a signed-out visitor', async () => {
    const before = sync.calls.length
    await finishCheckoutReturn({ query: { checkout_return: 'chk_out' }, strip: vi.fn(), sync: refreshIn({ loading: false, signedIn: false }) })
    expect(sync.calls).toHaveLength(before)
    expect(finishingCheckout.value).toBe(false)
  })

  it('waits for the session to settle, then refreshes for a signed-in person', async () => {
    const before = sync.calls.length
    const loading = ref(true)
    const app = createApp({})
    app.provide(ConvexAuthStateKey, { isLoading: computed(() => loading.value), isAuthenticated: computed(() => !loading.value), isRefreshing: computed(() => false) })
    const finishing = finishCheckoutReturn({ query: { checkout_return: 'chk_in' }, strip: vi.fn(), sync: app.runWithContext(entitlementSync) })
    await flushPromises()
    expect(sync.calls).toHaveLength(before)
    expect(finishingCheckout.value).toBe(true)
    loading.value = false
    expect(await finishing).toBe(true)
    expect(sync.calls).toHaveLength(before + 1)
    expect(sync.calls.at(-1)!.args).toEqual({ checkoutId: 'chk_in' })
    expect(finishingCheckout.value).toBe(false)
  })

  it('gives up when the session never settles, and says it is finishing no longer', async () => {
    vi.useFakeTimers()
    try {
      const before = sync.calls.length
      const finishing = finishCheckoutReturn({ query: { checkout_return: 'chk_stuck' }, strip: vi.fn(), sync: refreshIn({ loading: true, signedIn: false }) })
      await vi.advanceTimersByTimeAsync(9_000)
      expect(finishingCheckout.value).toBe(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await finishing).toBe(false)
      expect(finishingCheckout.value).toBe(false)
      expect(sync.calls).toHaveLength(before)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('the checkout-return plugin', () => {
  it('strips what a return adds from the address as it is, a provider token left behind alone included', () => {
    expect(withoutCheckoutReturn({ tab: 'plan', checkout_return: 'chk_a', customer_session_token: 'polar_cst_secret' })).toEqual({ tab: 'plan' })
    // A page took `checkout_return` off itself: the portal key still goes.
    expect(withoutCheckoutReturn({ tab: 'plan', customer_session_token: 'polar_cst_secret' })).toEqual({ tab: 'plan' })
    // Nothing to take off: no navigation.
    expect(withoutCheckoutReturn({ tab: 'plan', checkout_id: 'chk_mine' })).toBeNull()
  })

  it('strips what Dodo appends after the package\'s parameter, and keeps the app\'s own and a signed return\'s', () => {
    // The app's own `filter` comes before the package's parameter, so it stays; Dodo's id, status, key and email go.
    expect(withoutCheckoutReturn({ filter: 'mine', checkout_return: 'pay_1', payment_id: 'pay_1', status: 'succeeded', license_key: 'LK-1', email: 'buyer@example.com' })).toEqual({ filter: 'mine' })
    expect(withoutCheckoutReturn({ tab: 'plan', checkout_return: 'sub_1', subscription_id: 'sub_1', status: 'active', email: 'buyer@example.com' })).toEqual({ tab: 'plan' })
    // Creem signs what it appends: an app may verify it, so it stays.
    expect(withoutCheckoutReturn({ checkout_return: 'ch_1', checkout_id: 'ch_1', subscription_id: 'sub_1', signature: 'sig' })).toEqual({ checkout_id: 'ch_1', subscription_id: 'sub_1', signature: 'sig' })
    // The app's own `signature`, before the package's parameter, is no Creem return: Dodo's email still goes.
    expect(withoutCheckoutReturn({ signature: 'app-state', checkout_return: 'pay_1', payment_id: 'pay_1', email: 'buyer@example.com' })).toEqual({ signature: 'app-state' })
  })

  it('finishes a return on the page it lands on, once, and loads nothing on any other page', async () => {
    const { default: plugin } = await import('../../src/runtime/plugins/checkout-return')
    const nuxtApp = useNuxtApp()
    const router = useRouter()
    const before = sync.calls.length
    await router.push('/settings?tab=plan')
    await nuxtApp.runWithContext(() => (plugin as unknown as (app: typeof nuxtApp) => unknown)(nuxtApp))
    await nuxtApp.callHook('app:mounted', nuxtApp.vueApp)
    await flushPromises()
    expect(sync.calls).toHaveLength(before)

    await router.push('/settings?tab=plan&checkout_return=chk_1&customer_session_token=polar_cst_secret#billing')
    await nuxtApp.callHook('app:mounted', nuxtApp.vueApp)
    await vi.waitFor(() => expect(sync.calls).toHaveLength(before + 1), { timeout: 15_000 })
    // Refreshed with no arguments, while the page said it is finishing the purchase.
    expect(sync.calls[before]).toEqual({ args: { checkoutId: 'chk_1' }, finishing: true })
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/settings?tab=plan#billing'))
    expect(finishingCheckout.value).toBe(false)
  })

  it('stops at a strip a guard refuses, rather than trying it again forever, and finishes a return a later navigation brings', async () => {
    // A router of the app's own: the test app's matches no page, and never reports a refused navigation.
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/guarded', component: { render: () => null } }] })
    let refused = 0
    const stopGuard = router.beforeEach((to, from) => {
      // A guard that keeps the page as it is: the strip is a navigation like any.
      if (from.path === '/guarded' && !to.query.checkout_return) {
        refused++
        return false
      }
    })
    await router.push('/guarded?checkout_return=chk_guarded')
    const { default: plugin } = await import('../../src/runtime/plugins/checkout-return')
    const nuxtApp = useNuxtApp()
    appRouter.current = router
    try {
      await nuxtApp.runWithContext(() => (plugin as unknown as (app: typeof nuxtApp) => unknown)(nuxtApp))
    }
    finally {
      appRouter.current = undefined
    }
    await nuxtApp.callHook('app:mounted', nuxtApp.vueApp)
    await vi.waitFor(() => expect(refused).toBeGreaterThan(0))
    await new Promise(resolve => setTimeout(resolve, 100))
    await flushPromises()
    expect(refused).toBe(1)
    expect(router.currentRoute.value.fullPath).toBe('/guarded?checkout_return=chk_guarded')

    // Without the guard, a navigation that lands with a return, from a page of the app, is finished.
    stopGuard()
    await router.push('/guarded?checkout_return=chk_later&customer_session_token=polar_cst_secret')
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/guarded'))
  })

  it('leaves an app\'s own checkout_id on the address', async () => {
    const nuxtApp = useNuxtApp()
    const router = useRouter()
    const before = sync.calls.length
    await router.push('/settings?checkout_id=chk_mine')
    await nuxtApp.callHook('app:mounted', nuxtApp.vueApp)
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings?checkout_id=chk_mine')
    expect(sync.calls).toHaveLength(before)
  })
})
