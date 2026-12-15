import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexError } from 'convex/values'
import { flushPromises, mount } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { computed, defineComponent, h, provide } from 'vue'
import { makeFunctionReference } from 'convex/server'
import { ConvexClientKey, ConvexVueClient } from 'nuxt-convex-module/client'
import { silentConnectLogger } from '../helpers/silent-logger'
import { openUrl } from '../../src/runtime/core/utils/open-url'
import type { BillingApi } from '../../src/runtime/billing/composables/use-billing'
import { registerComponents } from '../helpers/register-components'
import { createGiftCheckout } from '../../src/runtime/billing/composables/billing-provider'
import { billingRead, planRead, pricingRead } from '../helpers/billing-reads'

// The page's address, read on the server or in the browser (see the helper).
const { requestURL, serverRequest } = await vi.hoisted(() => import('../helpers/request-url'))
mockNuxtImport('useRequestURL', original => (opts?: Parameters<typeof requestURL>[1]) => requestURL(original, opts))

await registerComponents('BillingCheckoutLink', 'BillingPortalLink', 'PricingEmailOptOut')
// After the registration, as the module registers them: the checkout link renders the soft opt-in part by name.
const { default: BillingCheckoutLink } = await import('../../src/runtime/billing/components/BillingCheckoutLink.vue')
const { default: BillingPortalLink } = await import('../../src/runtime/billing/components/BillingPortalLink.vue')

// The billing links are the package's own, bound to its checkout and portal
// actions: a provider session is created when the link is clicked, never
// when it renders, and a refusal comes back as an `error` event.

// Where the provider's page opens: the same tab by default.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))
// The soft opt-in part reads its words through the app's labels, which would pull in the app's auth client.
vi.mock('nuxt-convex-module/better-auth/client', async () => ({
  resolveAuthRedirect: (await import('../../node_modules/nuxt-convex-module/dist/runtime/better-auth/vue/redirect.js')).resolveAuthRedirect,
  useBetterAuth: () => ({ session: computed(() => ({ data: null })) }),
}))

const pricingRef = makeFunctionReference<'query'>('billing:getPricing')
const checkoutRef = makeFunctionReference<'action'>('billing:createCheckout')
const portalRef = makeFunctionReference<'action'>('billing:createPortal')
const api = { getPricing: pricingRef, createCheckout: checkoutRef, createPortal: portalRef } as unknown as BillingApi

let client: ConvexVueClient

/** Answer `query` with `value` on this test's client, as the deployment would. */
function answer(query: typeof pricingRef, value: unknown) {
  void client.mutation(makeFunctionReference<'mutation'>('seed:default'), {}, { optimisticUpdate: store => store.setQuery(query, {}, value) })
}

beforeEach(() => {
  client = new ConvexVueClient('https://127.0.0.1:3001', { logger: silentConnectLogger })
  // The catalog, which names the plan a product sells: the checkout asks for the plan.
  answer(pricingRef, pricingRead([planRead('pro', { month: 'prod_pro', year: 'prod_pro_year' })]))
})

afterEach(() => {
  serverRequest.current = null
  vi.restoreAllMocks()
  vi.mocked(openUrl).mockClear()
})

/** Render a link inside a tree that provides the backend client. */
function render(component: typeof BillingCheckoutLink | typeof BillingPortalLink, props: Record<string, unknown>) {
  return mount(defineComponent({
    setup() {
      provide(ConvexClientKey, client)
      return () => h(component as never, { api, ...props }, { default: ({ pending }: { pending: boolean }) => (pending ? 'Opening…' : 'Open') })
    },
  }))
}

describe('<BillingCheckoutLink>', () => {
  it('creates the checkout on click only, with the page to return to, and opens it', async () => {
    const action = vi.spyOn(client, 'action').mockResolvedValue({ url: 'https://checkout.test/1' })
    const wrapper = render(BillingCheckoutLink, { productIds: ['prod_pro'], utm: { source: 'newsletter' } })
    await flushPromises()
    expect(action).not.toHaveBeenCalled()
    expect(wrapper.text()).toBe('Open')

    await wrapper.find('a').trigger('click')
    await flushPromises()

    expect(action).toHaveBeenCalledWith(checkoutRef, expect.objectContaining({
      plan: 'pro',
      interval: 'month',
      origin: window.location.origin,
      successUrl: window.location.href,
      utm: { source: 'newsletter' },
    }))
    // The same tab: a tab opened after the wait is what popup blockers stop.
    expect(openUrl).toHaveBeenCalledWith('https://checkout.test/1', { redirect: true })
  })

  it('opens a new tab only when asked', async () => {
    vi.spyOn(client, 'action').mockResolvedValue({ url: 'https://checkout.test/1' })
    const wrapper = render(BillingCheckoutLink, { productIds: ['prod_pro'], redirect: false })
    await wrapper.find('a').trigger('click')
    await flushPromises()
    expect(openUrl).toHaveBeenCalledWith('https://checkout.test/1', { redirect: false })
  })

  it('is busy while the session is created, and ignores a second click', async () => {
    let finish!: (value: unknown) => void
    const action = vi.spyOn(client, 'action').mockReturnValue(new Promise((resolve) => {
      finish = resolve
    }) as never)
    const wrapper = render(BillingCheckoutLink, { productIds: 'prod_pro' })

    await wrapper.find('a').trigger('click')
    await wrapper.find('a').trigger('click')
    expect(wrapper.find('a').attributes('aria-busy')).toBe('true')
    expect(wrapper.text()).toBe('Opening…')
    // The catalog is read first, which names the plan the product sells.
    await vi.waitFor(() => expect(action).toHaveBeenCalled())
    expect(action).toHaveBeenCalledTimes(1)

    finish({ url: 'https://checkout.test/1' })
    await flushPromises()
    expect(wrapper.find('a').attributes('aria-busy')).toBeUndefined()
  })

  it('emits a refusal as its BackendError instead of throwing it', async () => {
    const refusal = new ConvexError({ code: 'forbidden', reason: 'not_billing_manager' })
    vi.spyOn(client, 'action').mockRejectedValue(refusal)
    const wrapper = mount(defineComponent({
      setup(_, { expose }) {
        provide(ConvexClientKey, client)
        const errors: unknown[] = []
        expose({ errors })
        return () => h(BillingCheckoutLink, { api, productIds: ['prod_pro'], onError: (error: unknown) => errors.push(error) })
      },
    }))

    await wrapper.find('a').trigger('click')
    await flushPromises()

    const errors = (wrapper.vm as unknown as { errors: Array<{ cause?: unknown }> }).errors
    expect(errors).toEqual([expect.objectContaining({ code: 'forbidden', data: expect.objectContaining({ reason: 'not_billing_manager' }) })])
    expect(errors[0]!.cause).toBe(refusal)
  })
})

describe('<BillingCheckoutLink> and the catalog', () => {
  it('checks a yearly price out as its plan at the year, and refuses a product the catalog does not sell', async () => {
    const action = vi.spyOn(client, 'action').mockResolvedValue({ url: 'https://checkout.test/1' })
    const yearly = render(BillingCheckoutLink, { productIds: ['prod_pro_year'] })
    await yearly.find('a').trigger('click')
    await flushPromises()
    expect(action.mock.calls.at(-1)![1]).toMatchObject({ plan: 'pro', interval: 'year' })
    expect(action.mock.calls.at(-1)![1]).not.toHaveProperty('productIds')

    const errors: unknown[] = []
    const elsewhere = mount(defineComponent({
      setup() {
        provide(ConvexClientKey, client)
        return () => h(BillingCheckoutLink, { api, productIds: ['prod_elsewhere'], onError: (error: unknown) => errors.push(error) })
      },
    }))
    await elsewhere.find('a').trigger('click')
    await flushPromises()
    expect(action).toHaveBeenCalledTimes(1)
    expect(errors).toEqual([expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(/`prod_elsewhere` is no product of the catalog/) }) })])
  })
})

describe('the origin a checkout returns to', () => {
  /** The `origin` a checkout sends, set up as a render of `request` (`null`: the browser), then clicked. */
  async function checkoutOrigin(request: typeof serverRequest.current): Promise<unknown> {
    const action = vi.spyOn(client, 'action').mockResolvedValue({ url: 'https://checkout.test/1' })
    serverRequest.current = request
    const wrapper = render(BillingCheckoutLink, { productIds: ['prod_pro'] })
    serverRequest.current = null
    await wrapper.find('a').trigger('click')
    await flushPromises()
    wrapper.unmount()
    return (action.mock.calls.at(-1)![1] as { origin: unknown }).origin
  }

  /** The `origin` a gift checkout sends, set up as a render of `request`. */
  async function giftOrigin(request: typeof serverRequest.current): Promise<unknown> {
    const action = vi.spyOn(client, 'action').mockResolvedValue({ url: 'https://checkout.test/gift' })
    let send!: ReturnType<typeof createGiftCheckout>
    serverRequest.current = request
    const wrapper = mount(defineComponent({
      setup() {
        provide(ConvexClientKey, client)
        return () => h(defineComponent({
          setup() {
            send = createGiftCheckout({ createGiftCheckout: makeFunctionReference<'action'>('billing:createGiftCheckout') } as unknown as BillingApi)
            return () => null
          },
        }))
      },
    }))
    serverRequest.current = null
    await send('credits100', { recipientEmail: 'friend@example.com', redirect: false })
    wrapper.unmount()
    return (action.mock.calls.at(-1)![1] as { origin: unknown }).origin
  }

  it('is the same whether the checkout was set up on the server or in the browser', async () => {
    for (const origin of [checkoutOrigin, giftOrigin]) {
      // The server, reached on the host the browser asked for.
      const rendered = await origin({ path: '/pricing', headers: { 'host': window.location.host, 'x-forwarded-proto': window.location.protocol.slice(0, -1) } })
      expect(rendered).toBe(window.location.origin)
      expect(rendered).toBe(await origin(null))
      // An https site whose edge reaches the server over http, on the same host: a host the client forwarded is never read.
      expect(await origin({ path: '/pricing', headers: { 'host': 'panels.app', 'x-forwarded-host': 'elsewhere.example', 'x-forwarded-proto': 'https' } })).toBe('https://panels.app')
    }
  })
})

describe('<BillingPortalLink>', () => {
  it('opens the portal on click only, returning to the given page on the site', async () => {
    const action = vi.spyOn(client, 'action').mockResolvedValue({ url: 'https://portal.test/session' })
    const wrapper = render(BillingPortalLink, { returnUrl: '/app/billing' })
    await flushPromises()
    expect(action).not.toHaveBeenCalled()

    await wrapper.find('a').trigger('click')
    await flushPromises()

    expect(action).toHaveBeenCalledWith(portalRef, { returnUrl: new URL('/app/billing', window.location.href).href })
    expect(openUrl).toHaveBeenCalledWith('https://portal.test/session', { redirect: true })
  })
})

describe('a caller the server says manages no billing', () => {
  it('sees neither link', async () => {
    const billingRef = makeFunctionReference<'query'>('billing:getBilling')
    // What `getBilling` answers a workspace member who is neither its owner nor an admin.
    answer(billingRef, billingRead({ canManage: false }))
    for (const component of [BillingCheckoutLink, BillingPortalLink]) {
      const wrapper = render(component, { productIds: ['prod_pro'], api: { ...api, getBilling: billingRef } })
      await flushPromises()
      expect(wrapper.find('a').exists()).toBe(false)
    }
  })
})
