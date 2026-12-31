import { shallowRef } from 'vue'
import type { LocationQuery } from 'vue-router'
import { until } from '@vueuse/core'
import { useAction } from 'nuxt-convex-module/client'
import { CHECKOUT_RETURN_PARAM } from '../../../convex/core/constants.js'
import type { BillingApi } from '../composables/use-billing'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useAuthState } from '../../core/utils/session-gate'

// The return from checkout. The server appends `checkout_return` with the
// provider's placeholder to the success URL of every plan and pack checkout,
// of a gift's purchase and of its claim, so a customer who paid comes back
// with the checkout's id on the address. The client's checkout-return plugin
// hands it here: the parameter comes off the address at once, with what
// the provider adds beside it (Polar's customer-session token, Dodo's ids,
// status and the customer's email), and the entitlements
// are refreshed from the provider once, with the checkout's id, so the new
// plan reads back before its webhooks land, and a gift bought there is
// settled where none land.

/**
 * `true` while the page refreshes the entitlements after a return from
 * checkout, behind `useBilling().isFinishingCheckout`. Written only in the
 * browser, by the checkout-return plugin, so the server render never shares
 * it between requests.
 */
export const finishingCheckout = shallowRef(false)

/**
 * `true` once a return from checkout said its payment failed, until the
 * next checkout starts or returns, behind `useBilling().hasFailedCheckout`.
 * Read off the address, so no proof of anything: it only picks a sentence.
 * Written only in the browser, as {@link finishingCheckout} is.
 */
export const failedCheckout = shallowRef(false)

/**
 * The token the billing provider appends to a checkout's success URL: a key
 * to that customer's billing portal. Nothing in the package reads it, and a
 * key has no place in an address that is bookmarked, shared and logged.
 */
const CUSTOMER_SESSION_PARAM = 'customer_session_token'

/**
 * What Dodo appends to a success URL, after the package's parameter: the
 * payment's or subscription's id, its status, a license key and the
 * customer's email. Only a `failed` status is read ({@link paymentFailed};
 * the webhook settles the order), and an email or a key has no place in an
 * address either.
 */
const APPENDED_PARAMS: ReadonlySet<string> = new Set(['payment_id', 'subscription_id', 'status', 'license_key', 'email'])

/** The parameters after the package's, which the provider appended: none on a return Creem signed, whose own stay for an app that verifies it. */
function appendedTo(query: LocationQuery): string[] {
  const keys = Object.keys(query)
  const marker = keys.indexOf(CHECKOUT_RETURN_PARAM)
  return marker === -1 || keys.indexOf('signature') > marker ? [] : keys.slice(marker + 1)
}

/**
 * Whether the provider says the payment failed. Dodo alone sends a buyer
 * whose card was declined back, with `status=failed` (seen in its sandbox,
 * 2026-12-16): Polar, Stripe and Creem keep them at the checkout, and send
 * back only who paid. An app's own `status` comes before the package's
 * parameter, and says nothing here.
 */
export const paymentFailed = (query: LocationQuery): boolean => query.status === 'failed' && appendedTo(query).includes('status')

/**
 * `query` without what a return from checkout adds to it: `checkout_return`,
 * the provider's `customer_session_token`, and what Dodo appends after the
 * package's parameter (an app's own parameters come before it, and stay:
 * the server puts its parameter last). A return Creem signed, a
 * `signature` after the package's parameter, keeps what it appended, for
 * an app that verifies it; an app's own `signature` before it changes
 * nothing. `null` when it has neither parameter, so there is nothing to
 * take off.
 */
export function withoutCheckoutReturn(query: LocationQuery): LocationQuery | null {
  if (!(CHECKOUT_RETURN_PARAM in query) && !(CUSTOMER_SESSION_PARAM in query)) return null
  const taken = new Set([CHECKOUT_RETURN_PARAM, CUSTOMER_SESSION_PARAM, ...appendedTo(query).filter(key => APPENDED_PARAMS.has(key))])
  return Object.fromEntries(Object.entries(query).filter(([key]) => !taken.has(key)))
}

/** The checkouts this page already finished: a second return with one id refreshes nothing. */
const finished = new Set<string>()

/** How long the refresh waits for the session to settle before it gives up. */
const AUTH_WAIT_MS = 10_000

/** What finishing a return needs from the page. */
export interface CheckoutReturn {
  /** The address's query. */
  query: LocationQuery
  /**
   * Take the parameter and the provider's token off the address. `query`
   * is the arrival's without them (`withoutCheckoutReturn`): a page whose
   * address may have changed since strips its current one instead.
   */
  strip: (query: LocationQuery) => unknown
  /** Refresh the entitlements from the provider once, for the checkout this id names. A failure is left to the webhooks. */
  sync: (checkoutId: string) => Promise<unknown>
}

/**
 * Finish a return from checkout: take `checkout_return` off the address, with
 * what the provider appended beside it (`withoutCheckoutReturn`), then,
 * once per checkout, refresh the entitlements while
 * {@link finishingCheckout} is `true`. A payment that failed leaves nothing
 * to finish: {@link failedCheckout} is `true` in its place, and the records
 * are refreshed all the same, as the address proves nothing. Answers whether a refresh ran and
 * went through. A refresh that fails changes nothing the customer sees: the
 * provider's webhooks bring the new plan all the same.
 */
export async function finishCheckoutReturn({ query, strip, sync }: CheckoutReturn): Promise<boolean> {
  const value = query[CHECKOUT_RETURN_PARAM]
  if (value === undefined) return false
  await strip(withoutCheckoutReturn(query) ?? query)
  failedCheckout.value = paymentFailed(query)
  const id = (Array.isArray(value) ? value[0] : value) ?? ''
  if (!id || finished.has(id)) return false
  finished.add(id)
  finishingCheckout.value = !failedCheckout.value
  try {
    await sync(id)
    return true
  }
  catch {
    return false
  }
  finally {
    finishingCheckout.value = false
  }
}

/**
 * The refresh a return makes, bound to the app's backend client: it waits
 * for the session to settle (a return is a fresh page load, and the token
 * comes a moment later), then calls `backend:syncEntitlements` for a
 * signed-in person, with the checkout's id: a gift bought in that checkout
 * is settled first. Nothing for a signed-out visitor, nor in an app
 * without billing. Call it inside the app's injection context.
 */
export function entitlementSync(): (checkoutId?: string) => Promise<void> {
  const auth = useAuthState()
  const billing = useBackendNamespace<BillingApi>('billing', 'useBilling')
  const run = billing.syncEntitlements ? useAction(billing.syncEntitlements) : null
  return async (checkoutId) => {
    if (!run) return
    if (auth) {
      await until(() => auth.isLoading.value).toBe(false, { timeout: AUTH_WAIT_MS, throwOnTimeout: true })
      if (!auth.isAuthenticated.value) return
    }
    await run(checkoutId ? { checkoutId } : {})
  }
}
