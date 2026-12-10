import { computed, type ComputedRef, type MaybeRefOrGetter, readonly, ref, type Ref, shallowRef, toValue } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { useBackendNamespace } from '../../core/utils/namespace'
import { openUrl } from '../../core/utils/open-url'
import { useBillingAccess } from '../utils/billing-access'
import { createCheckout, notConfigured } from './billing-provider'
import type { BillingApi, CheckoutOptions } from './use-billing'

/** What a checkout link sends beside the products: everything `CheckoutOptions` takes but the opt-out, which the link's own box sets. */
export type BillingCheckoutLinkOptions = Omit<CheckoutOptions, 'emailOptOut'>

/**
 * One session a click opens: one at a time, its failure in `error`. The
 * click's default is prevented, so a link opens nothing of its own.
 */
function useSessionOpener(open: () => Promise<unknown>, onError: ((error: BackendError) => void) | undefined) {
  const pending = ref(false)
  const failure = shallowRef<BackendError | null>(null)
  async function run(event?: Event): Promise<void> {
    event?.preventDefault()
    if (pending.value) return
    pending.value = true
    failure.value = null
    try {
      await open()
    }
    catch (thrown) {
      failure.value = failureOf(thrown)
      onError?.(failure.value)
      throw thrown
    }
    finally {
      pending.value = false
    }
  }
  return { isPending: readonly(pending), error: computed(() => failure.value), open: run }
}

export interface UseBillingCheckoutLinkOptions {
  /** The checkout's options: the subscription to upgrade, metadata, discounts, where the buyer lands, and whether to open in this tab. */
  checkout?: MaybeRefOrGetter<BillingCheckoutLinkOptions | undefined>
  /** Override the injected `api.billing` namespace. */
  api?: BillingApi
  /** Called when the session could not be created. */
  onError?: (error: BackendError) => void
}

export interface UseBillingCheckoutLinkReturn {
  /** Whether the person may buy for the active workspace: a member who manages no billing gets no link. */
  canManage: ComputedRef<boolean>
  /** Whether the app asks for the launch-news opt-out beside the link (`billing.emailOptIn: 'soft'`). */
  softOptIn: ComputedRef<boolean>
  /** The opt-out box's value, sent with the checkout while `softOptIn` is on. */
  emailOptOut: Ref<boolean>
  /** `true` while the person's billing access is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has been read: `canManage` and `softOptIn` are the server's. */
  isReady: ComputedRef<boolean>
  /** Whether the session is being created. */
  isPending: Readonly<Ref<boolean>>
  /** Why the last session could not be created, or `null`. */
  error: ComputedRef<BackendError | null>
  /** Create the checkout session and open it. Rejects when it cannot be created, with the failure in `error`. A click's default is prevented; a second call while one runs does nothing. */
  open: (event?: Event) => Promise<void>
}

/**
 * `<BillingCheckoutLink>` without its markup: create a checkout session for
 * the products when the person asks, and open it. The session is created
 * on the click, never ahead, so a link on every page costs nothing.
 *
 * @example
 * ```ts
 * const { open, isPending } = useBillingCheckoutLink('prod_pro')
 * ```
 */
export function useBillingCheckoutLink(productIds: MaybeRefOrGetter<string | string[]>, options: UseBillingCheckoutLinkOptions = {}): UseBillingCheckoutLinkReturn {
  const billing = useBackendNamespace<BillingApi>('billing', 'useBillingCheckoutLink', options.api)
  const checkout = createCheckout(billing)
  const { canManage, softOptIn, isLoading, isReady } = useBillingAccess(billing.getBillingAccess)
  const emailOptOut = ref(false)
  const session = useSessionOpener(() => checkout(toValue(productIds), {
    ...toValue(options.checkout),
    ...(softOptIn.value ? { emailOptOut: emailOptOut.value } : {}),
  }), options.onError)
  return { canManage, softOptIn, emailOptOut, isLoading, isReady, ...session }
}

export interface UseBillingPortalLinkOptions {
  /** Where the provider's portal sends the person back, on the site's own origin. Defaults to the current page. */
  returnUrl?: MaybeRefOrGetter<string | undefined>
  /** Open in the same tab (the default); `false` opens a new tab, which a browser may block. */
  redirect?: MaybeRefOrGetter<boolean | undefined>
  /** Override the injected `api.billing` namespace. */
  api?: BillingApi
  /** Called when the portal could not be opened. */
  onError?: (error: BackendError) => void
}

export interface UseBillingPortalLinkReturn {
  /** Whether the person manages the active workspace's billing: anyone else gets no link. */
  canManage: ComputedRef<boolean>
  /** `true` while the person's billing access is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has been read: `canManage` is the server's. */
  isReady: ComputedRef<boolean>
  /** Whether the portal is being opened. */
  isPending: Readonly<Ref<boolean>>
  /** Why the portal could not be opened, or `null`. */
  error: ComputedRef<BackendError | null>
  /** Create a portal session and open it. Rejects when it cannot be created, with the failure in `error`. A click's default is prevented; a second call while one runs does nothing. */
  open: (event?: Event) => Promise<void>
}

/**
 * `<BillingPortalLink>` without its markup: open the provider's customer
 * portal, where a subscriber manages payment methods and invoices.
 *
 * @example
 * ```ts
 * const { open, canManage } = useBillingPortalLink()
 * ```
 */
export function useBillingPortalLink(options: UseBillingPortalLinkOptions = {}): UseBillingPortalLinkReturn {
  const billing = useBackendNamespace<BillingApi>('billing', 'useBillingPortalLink', options.api)
  const runPortal = billing.generateCustomerPortalUrl ? useAction(billing.generateCustomerPortalUrl) : null
  const { canManage, isLoading, isReady } = useBillingAccess(billing.getBillingAccess)
  const session = useSessionOpener(async () => {
    if (!runPortal) notConfigured('portal')
    const here = typeof window === 'undefined' ? undefined : window.location.href
    const wanted = toValue(options.returnUrl)
    const returnUrl = wanted && typeof window !== 'undefined' ? new URL(wanted, window.location.href).href : here
    const { url } = await runPortal({ returnUrl })
    openUrl(url, { redirect: toValue(options.redirect) })
  }, options.onError)
  return { canManage, isLoading, isReady, ...session }
}
