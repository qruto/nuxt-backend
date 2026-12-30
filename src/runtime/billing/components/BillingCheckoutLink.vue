<script setup lang="ts">
import { computed } from 'vue'
import type { BillingApi, Campaign } from '../composables/use-billing'
import type { CatalogInterval } from '../../../convex/billing/catalog.js'
import { useBillingCheckoutLink } from '../composables/use-billing-links'
import type { BackendError } from '../../core/utils/backend-error'
import type { BillingLinkSlots } from './billing-links'

/**
 * A link that opens a checkout for a plan or a credit pack, for the caller's
 * billing entity. The click creates the session through the app's
 * `createCheckout`, so rendering the link opens no checkout, and a refusal
 * is emitted as `error` (a `BackendError`). It renders nothing for a caller
 * who manages no billing (`useBilling().canManage`). While the app takes the
 * EU soft opt-in (`useBilling().softOptIn`), a notice and a "Don't email me"
 * box follow the link, and the checkout says whether the box was ticked. To
 * write your own markup, use `useBillingCheckoutLink`.
 *
 * The server checks every input on the click: a key the catalog does not
 * name is refused, and so is a signed-out visitor. The soft opt-in's box is
 * the part `PricingEmailOptOut`, and the consent box before the link is
 * `PricingDigitalConsent`.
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
  /** Whether the buyer ticked a consent box of your own: the one labelled `DIGITAL_CONSENT.text` for a credit pack, or `PLAN_CONSENT.text` for a plan. Pass `'content'` for a pack's box labelled `DIGITAL_CONTENT_CONSENT.text`. `false` is refused. Left out, the link shows its own box while `appConfig.backend.billing.digitalConsent` (packs) or `planConsent` (plans) asks for one. */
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
  /** Where the buyer returns afterwards, on the site's own origin. Defaults to the current page. */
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
