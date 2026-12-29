<script setup lang="ts">
import { computed } from 'vue'
import type { BillingApi, Campaign } from '../composables/use-billing'
import type { CatalogInterval } from '../../../convex/billing/catalog.js'
import { useBillingCheckoutLink } from '../composables/use-billing-links'
import type { BackendError } from '../../core/utils/backend-error'
import type { BillingLinkSlots } from './billing-links'

/**
 * A link that opens a checkout for the caller's billing entity. The session
 * is created on click, through the app's `createCheckout`, so the
 * server checks every input then — never on render, where each page view
 * would open a checkout nobody uses. It returns to the current page unless
 * `success-url` says otherwise, and opens in the same tab unless `redirect`
 * is `false`. A refusal (a key the catalog does not name, a signed-out visitor) is
 * emitted as `error`, the `BackendError`. It renders nothing for
 * a caller the server says manages none of the billing (`useBilling().canManage`).
 * While a topic of the app's takes the EU soft opt-in
 * (`useBilling().softOptIn`), the soft opt-in's notice and its "Don't
 * email me" box (`PricingEmailOptOut`) follow the link, and its checkout
 * says whether the box was ticked. A link that sells a pack has the
 * consent box before it (`PricingDigitalConsent`), unless
 * `appConfig.backend.billing.digitalConsent` is `false` or `digital-consent`
 * carries the answer of a box of your own.
 * The logic is `useBillingCheckoutLink`, so markup of your own can do the same.
 *
 * @example
 * ```vue
 * <BillingCheckoutLink plan="pro" interval="year" @error="error = $event">
 *   Upgrade
 * </BillingCheckoutLink>
 * ```
 */
defineOptions({ name: 'BillingCheckoutLink', inheritAttrs: false })

const props = withDefaults(defineProps<{
  /** The plan to sell, by its catalog key (`'pro'`). Give it or `pack`. */
  plan?: string
  /** The plan's interval; its monthly price, or its only one, when left out. */
  interval?: CatalogInterval
  /** The credit pack to sell instead, by its catalog key (`'credits500'`). */
  pack?: string
  /** Whether the buyer ticked the box labelled `DIGITAL_CONSENT.text` for a credit pack or `PLAN_CONSENT.text` for a plan, or `'content'` for a pack's labelled `DIGITAL_CONTENT_CONSENT.text`. `false` is refused. */
  digitalConsent?: boolean | 'content'
  /** Your own metadata keys; the server refuses the ones the package reads back. */
  metadata?: Record<string, string>
  locale?: string
  /** A campaign's discount code, checked by the provider. */
  discountCode?: string
  /** A public promotion of the catalog, by its key. */
  discount?: string
  /** Campaign attribution, stored as `utm_*` metadata. */
  utm?: Campaign
  /** Where the buyer lands afterwards, on the site's own origin. Defaults to the current page. */
  successUrl?: string
  /**
   * Open in the same tab (the default). `false` opens a new tab, which a
   * browser may block: the tab opens only once the session exists.
   */
  redirect?: boolean
  /** Override the injected `api.backend`. */
  api?: BillingApi
}>(), { plan: undefined, interval: undefined, pack: undefined, digitalConsent: undefined, metadata: undefined, locale: undefined, discountCode: undefined, discount: undefined, utm: undefined, successUrl: undefined, redirect: true, api: undefined })

const emit = defineEmits({ error: (_error: BackendError) => true })
defineSlots<BillingLinkSlots>()

const session = useBillingCheckoutLink(() => (props.pack === undefined ? { plan: props.plan ?? '', interval: props.interval } : { pack: props.pack }), {
  checkout: () => ({
    digitalConsent: props.digitalConsent,
    metadata: props.metadata,
    locale: props.locale,
    discountCode: props.discountCode,
    discount: props.discount,
    utm: props.utm,
    successUrl: props.successUrl,
    redirect: props.redirect,
  }),
  api: props.api,
  onError: error => emit('error', error),
})
const { canManage, softOptIn, emailOptOut, digitalConsent: agreed, showsDigitalConsent } = session
// The failure goes out as `error`: the click itself does not reject.
const onClick = (event: MouseEvent): Promise<void> => session.open(event).catch(() => {})
const pending = session.isPending
// With a box beside it, the link and its boxes render in one group (`data-billing="checkout-group"`); the link alone otherwise.
/** The link's own attributes: its hook, and its state while the session is created. */
const link = computed(() => ({
  'href': '#',
  'data-billing': 'checkout-link',
  'aria-busy': pending.value || undefined,
  'aria-disabled': pending.value || undefined,
  'data-pending': pending.value || undefined,
  'data-state': pending.value ? 'pending' : 'idle',
}))
</script>

<template>
  <span
    v-if="canManage && (softOptIn || showsDigitalConsent)"
    data-backend
    data-billing="checkout-group"
  >
    <PricingDigitalConsent
      v-if="showsDigitalConsent"
      v-model="agreed"
      :plan="pack === undefined"
    />
    <a
      v-bind="{ ...$attrs, ...link }"
      @click="onClick"
    ><slot :pending="pending" /></a>
    <PricingEmailOptOut
      v-if="softOptIn"
      v-model="emailOptOut"
    />
  </span>
  <a
    v-else-if="canManage"
    data-backend
    v-bind="{ ...$attrs, ...link }"
    @click="onClick"
  ><slot :pending="pending" /></a>
</template>
