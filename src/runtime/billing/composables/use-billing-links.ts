import { computed, type ComputedRef, type MaybeRefOrGetter, readonly, ref, type Ref, shallowRef, toValue } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { useBackendNamespace } from '../../core/utils/namespace'
import { openUrl } from '../../core/utils/open-url'
import { useBillingAccess } from '../utils/billing-access'
import { useDigitalConsent } from '../utils/digital-consent'
import { createCheckout, notConfigured } from './billing-provider'
import type { BillingApi, CheckoutItem, CheckoutOptions } from './use-billing'

/** What a checkout link sends beside the item: everything `CheckoutOptions` takes but the opt-out, which the link's own box sets. */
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
  /** The checkout's options: metadata, discounts, the currency, where the buyer lands, and whether to open in this tab. */
  checkout?: MaybeRefOrGetter<BillingCheckoutLinkOptions | undefined>
  /** Override the injected `api.backend`. */
  api?: BillingApi
  /** Called when the session could not be created. */
  onError?: (error: BackendError) => void
}

export interface UseBillingCheckoutLinkReturn {
  /** Whether the person may buy for the active workspace: a member who manages no billing gets no link. */
  canManage: ComputedRef<boolean>
  /** Whether a paid checkout joins the topics with `softOptIn` (`email.topics`): the link then shows the notice and its opt-out box. */
  softOptIn: ComputedRef<boolean>
  /** The opt-out box's value, sent with the checkout while `softOptIn` is on. */
  emailOptOut: Ref<boolean>
  /** The consent box (`<PricingDigitalConsent>`), unticked at first: while it shows, nothing is sold until it is ticked. */
  digitalConsent: Ref<boolean>
  /** Whether that box shows: `appConfig.backend.billing.digitalConsent` is on for a link that sells a pack, or `planConsent` for a plan's, and the checkout's options say nothing of the consent themselves. */
  showsDigitalConsent: ComputedRef<boolean>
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
 * one item of the catalog when the person asks, and open it. The session is created
 * on the click, never ahead, so a link on every page costs nothing.
 *
 * @example
 * ```ts
 * import { useBillingCheckoutLink } from '#backend/headless'
 *
 * const { open, isPending } = useBillingCheckoutLink({ plan: 'pro', interval: 'year' })
 * ```
 */
export function useBillingCheckoutLink(item: MaybeRefOrGetter<CheckoutItem>, options: UseBillingCheckoutLinkOptions = {}): UseBillingCheckoutLinkReturn {
  const billing = useBackendNamespace<BillingApi>('billing', 'useBillingCheckoutLink', options.api)
  const checkout = createCheckout(billing)
  const { canManage, softOptIn, isLoading, isReady } = useBillingAccess(billing.getBilling)
  const emailOptOut = ref(false)
  const consent = useDigitalConsent(() => canManage.value && toValue(options.checkout)?.digitalConsent === undefined, () => (toValue(item).pack === undefined ? 'plan' : 'pack'))
  // Async, so an unticked box is a failure of the session like any other.
  const session = useSessionOpener(async () => checkout(toValue(item), {
    ...toValue(options.checkout),
    ...consent.option(),
    ...(softOptIn.value ? { emailOptOut: emailOptOut.value } : {}),
  }), options.onError)
  return { canManage, softOptIn, emailOptOut, digitalConsent: consent.agreed, showsDigitalConsent: consent.shows, isLoading, isReady, ...session }
}

export interface UseBillingPortalLinkOptions {
  /** Where the provider's portal sends the person back, on the site's own origin. Defaults to the current page. */
  returnUrl?: MaybeRefOrGetter<string | undefined>
  /** Open in the same tab (the default); `false` opens a new tab, which a browser may block. */
  redirect?: MaybeRefOrGetter<boolean | undefined>
  /** Override the injected `api.backend`. */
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
 * import { useBillingPortalLink } from '#backend/headless'
 *
 * const { open, canManage } = useBillingPortalLink()
 * ```
 */
export function useBillingPortalLink(options: UseBillingPortalLinkOptions = {}): UseBillingPortalLinkReturn {
  const billing = useBackendNamespace<BillingApi>('billing', 'useBillingPortalLink', options.api)
  const runPortal = billing.createPortal ? useAction(billing.createPortal) : null
  const { canManage, isLoading, isReady } = useBillingAccess(billing.getBilling)
  const session = useSessionOpener(async () => {
    if (!runPortal) notConfigured('portal')
    const here = typeof window === 'undefined' ? undefined : window.location.href
    const wanted = toValue(options.returnUrl)
    const returnUrl = wanted && typeof window !== 'undefined' ? new URL(wanted, window.location.href).href : here
    const { url } = await runPortal({ returnUrl })
    openUrl(url, { redirect: toValue(options.redirect) !== false })
  }, options.onError)
  return { canManage, isLoading, isReady, ...session }
}
