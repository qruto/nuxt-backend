<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import type { PricingInterval } from '../composables/use-pricing'
import { usePricingTable, type PricingSuccessUrls } from '../composables/use-pricing-table'
import { busyAttributes } from '../../core/a11y'
import { returnFocus } from '../../core/utils/focus-return'
import { useFormerPlanNote } from '../utils/former-plan'
import { useMeterUnit } from '../utils/meter-unit'
import type { CreditPack, PricingContact, PricingPlan } from '../../config'
import FormerPlanNote from './FormerPlanNote.vue'
import { providePricingTableContext, type PlanAction, type PricingSlotContext, type PricingTableSlots, type ResolvedPlan } from './pricing-table'
import type { BackendError } from '../../core/utils/backend-error'

/**
 * A complete pricing table with plans, packs and checkout, rendered on the
 * server. It shows plan cards, a monthly and yearly switch with what a year
 * saves, the packs that sell a feature or a plan for good, credit packs
 * compared credit for credit, a contact card and a customer-portal link. A
 * person can subscribe, switch plan or cancel from it. Which plans show, and
 * the highlight, come from `appConfig.backend.billing` or the `plans` and
 * `packs` props. So do their blurbs and features, in place of the
 * descriptions, limits and features of the catalog. Names, prices, trials and
 * credits always come live from billing (`usePricing`, which reads
 * `backend:getPricing`), so the page matches what checkout charges.
 *
 * It's built from the parts `PricingPeriodSwitch`, `PricingCurrencySelect`,
 * `PricingPlanCard`, `PricingPackCard` and `PricingCancelConfirm`, and a
 * component of yours with the same name replaces one. Every element has a
 * `data-pricing` attribute, and each region has its slot. To write your own
 * markup, use `usePricingTable`.
 *
 * A subscriber's switch to another plan or billing period asks first, in one
 * step, whatever the provider's default. The step says the price it moves
 * to, when the switch happens and how the period's difference is settled
 * (`useBilling().changeOf`). A yearly price left for a monthly one, or a
 * dearer price for a cheaper one, waits for the paid period's end. The price
 * is in the subscription's own currency, which the provider keeps on a
 * switch, and a plan with no price in it is offered no switch. The holder of
 * a gifted plan is asked too: their switch is a checkout of the new plan,
 * which ends the gift in its place.
 *
 * The address picks what shows: `?interval=year` the yearly prices,
 * `?plan=<key>` or `?pack=<key>` the card it marks and scrolls into view. A promotion says
 * its real terms and end date on each price it applies to. It runs by the
 * server's clock while the page hydrates, so its window reads the same in
 * the HTML and the browser. From the moment the page is on screen or is
 * entered again, it runs by the browser's.
 *
 * A signed-out visitor gets a sign-in link instead of checkout actions. The
 * link returns to this very address (a campaign link's discount and UTM
 * included) with the plan and interval they picked. A checkout sends the
 * address's campaign (`useCampaign`). A workspace member who manages none of
 * its billing sees the plans and packs without their buttons, with one note
 * (`data-pricing="managed"`).
 */
defineOptions({ name: 'PricingTable' })

const props = withDefaults(defineProps<{
  /** The plan cards, in order, with their copy. Default: `appConfig.backend.billing.plans`, else every plan on sale. */
  plans?: PricingPlan[]
  /** The packs, in order, of credits and of what is owned for good. Default: `appConfig.backend.billing.packs`, else every pack on sale. */
  packs?: CreditPack[]
  /** A contact card after the plans; `null` hides the configured one. Default: `appConfig.backend.billing.contact`. */
  contact?: PricingContact | null
  /** The interval the plans show (`v-model:interval`). Default: the address's `?interval=` when a plan sells at it, else monthly, when a plan is priced by the month. */
  interval?: PricingInterval
  /** A heading above the table; none by default. The shipped page passes the `pricing.title` label. */
  title?: string
  /**
   * The element the title renders as. Use `'h1'` where the table is the
   * whole page, as the shipped `/pricing` page does. Keep `'h2'`, the
   * default, under a heading of the page's own.
   */
  heading?: 'h1' | 'h2'
  showPacks?: boolean
  showPortal?: boolean
  /** Same-tab redirect checkout (billing returns here). Default `true`. */
  redirect?: boolean
  /**
   * A public promotion of the catalog to offer, by its key (`'launch'`).
   * Each price it applies to shows its terms ("20% off for 3 months, then
   * $10/mo") and its real end date, and its checkout applies it. It shows
   * from its start to its end, and never to a paying subscriber, whose plan
   * change takes no discount. Default: the campaign link's code
   * (`?discount=`), when it is a promotion's.
   */
  discount?: string
  /**
   * Where a checkout returns once paid, per kind: `{ plan: '/welcome', pack:
   * '/credits' }`, or a function of the plan or pack bought. A path is on the site.
   * Default: back to this page.
   */
  successUrl?: PricingSuccessUrls
  /** Copy for this table, over `appConfig.backend.labels.pricing` and the translations. */
  labels?: LabelOverrides<BackendLabels['pricing']>
}>(), {
  plans: undefined,
  packs: undefined,
  contact: undefined,
  interval: undefined,
  title: undefined,
  heading: 'h2',
  showPacks: true,
  showPortal: true,
  redirect: true,
  discount: undefined,
  successUrl: undefined,
  labels: undefined,
})

const emit = defineEmits({
  'update:interval': (_interval: PricingInterval) => true,
  'checkout-opened': (_url: string) => true,
  'plan-changed': (_plan: string) => true,
  'canceled': () => true,
  'uncanceled': () => true,
  'topped-up': (_key: string) => true,
  'error': (_error: BackendError) => true,
})
const slots = defineSlots<PricingTableSlots>()

const root = ref<HTMLElement | null>(null)
const uid = useId()
/** Focus moves to a plan's action once the step it took went with it, else the current plan's. */
const focusPlanAction = (key?: string) => void nextTick(() => returnFocus(
  (key ? root.value?.querySelector<HTMLElement>(`[aria-labelledby="${uid}-plan-${key}"] [data-pricing="plan-action"]`) : null)
  ?? root.value?.querySelector<HTMLElement>('[data-pricing="plan"][data-current] [data-pricing="plan-action"]'),
))

const table = usePricingTable({
  plans: () => props.plans,
  packs: () => props.packs,
  contact: () => props.contact,
  interval: () => props.interval,
  discount: () => props.discount,
  successUrl: () => props.successUrl,
  redirect: () => props.redirect,
  labels: () => props.labels,
  id: uid,
  onIntervalChanged: next => emit('update:interval', next),
  onCheckoutOpened: url => emit('checkout-opened', url),
  onPlanChanged: (plan) => {
    emit('plan-changed', plan)
    // The step went with the switch: focus moves to the card's action, else the current plan's.
    focusPlanAction(plan)
  },
  onCanceled: () => {
    emit('canceled')
    // The button pressed went with the step: focus moves to the current plan's button.
    focusPlanAction()
  },
  onUncanceled: () => emit('uncanceled'),
  onToppedUp: pack => emit('topped-up', pack),
  onError: error => emit('error', error),
})
const { pricing, billing, credits, setInterval, pending, manages, digitalConsent, showsDigitalConsent, planConsent, showsPlanConsent, emailOptOut, showsEmailOptOut, onSale, switchesInterval, switchesCurrency, statusText } = table
const { t } = table.labels
const unit = useMeterUnit()
const resolvedPlans = table.plans
const resolvedPacks = table.packs
const lifetimePacks = table.lifetime
const contactCard = table.contact
const shownError = table.errorText

const context = computed<PricingSlotContext>(() => ({
  billing,
  credits,
  pricing: table,
  plans: resolvedPlans.value,
  packs: resolvedPacks.value,
  lifetime: lifetimePacks.value,
  currentPlan: table.currentPlan.value,
  contact: contactCard.value,
  interval: table.interval.value,
  intervals: table.intervals.value,
  setInterval,
  currency: table.currency.value,
  currencies: table.currencies.value,
  promotion: table.promotion.value,
  setCurrency: table.setCurrency,
  pending: pending.value,
  error: shownError.value,
  isAuthenticated: table.isAuthenticated.value,
  loginPath: table.loginPath.value,
  subscribe: table.subscribe,
  switchTo: table.switchTo,
  cancelPlan: table.cancelPlan,
  uncancelPlan: table.uncancelPlan,
  buyPack: table.buyPack,
  openPortal: table.openPortal,
}))

/** What a plan card's action area shows: the app's slot, else the table's. */
const planAction = (plan: ResolvedPlan): PlanAction => (slots['plan-action'] ? { kind: 'slot' } : table.planAction(plan))
const openPortal = table.openPortal

providePricingTableContext({
  labels: table.labels,
  context,
  slots,
  uid,
  nameId: (kind, key) => `${uid}-${kind}-${key}`,
  planAction,
  packSignIn: table.packSignIn,
  trialText: table.trialText,
  planPromotion: table.planPromotion,
  packPromotion: table.packPromotion,
  promotionEnds: table.promotionEnds,
  manages,
  confirm: table.confirm,
  change: table.change,
  offersTrial: table.offersTrial,
})

// The card a link asked for (`?plan=<key>`, `?pack=<key>`) comes into view, gently unless motion is reduced.
onMounted(() => {
  if (![...resolvedPlans.value, ...lifetimePacks.value, ...resolvedPacks.value].some(card => card.isRequested)) return
  void nextTick(() => {
    const card = root.value?.querySelector<HTMLElement>('[data-pricing][data-requested]')
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    card?.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
  })
})

// Someone the provider before this one still bills can buy a second plan here: the table says so first.
const { note: formerNote, contact: formerContact } = useFormerPlanNote(billing, plan => resolvedPlans.value.find(card => card.key === plan)?.name, () => t('formerPlan'))
const formerText = computed(() => (onSale.value && !billing.isSubscribed.value && formerNote.value?.endsAt === null ? t('formerBilled', formerNote.value.words) : null))
// What is sold for good, then the packs of credits. The consent box stands once, above the first list it is about.
const packLists = computed(() => {
  if (!onSale.value || !props.showPacks) return []
  const lists = [{ name: 'lifetime' as const, packs: lifetimePacks.value }, { name: 'packs' as const, packs: resolvedPacks.value }].filter(list => list.packs.length > 0)
  const asking = showsDigitalConsent.value ? lists.find(list => list.packs.some(pack => !pack.isOwned && table.asksConsent(pack))) : undefined
  return lists.map(list => ({ ...list, asks: list === asking }))
})
const showsPortal = computed(() => props.showPortal && billing.isSubscribed.value && !billing.subscription.value?.owned && manages())
// Who buys here, for a member who can't: the plan, and the credits where some are sold.
const managedText = computed(() => resolvedPacks.value.length > 0 ? t('managed', { unit: unit.word(credits.unit.value ?? resolvedPacks.value[0]!.offer.credits?.unit) }) : t('managedPlan'))
const portalText = computed(() => t(pending.value === 'portal' ? 'openingPortal' : 'portal'))
const busy = table.isLoading
</script>

<template>
  <div
    ref="root"
    data-backend
    data-pricing="table"
    :aria-busy="busy ? 'true' : undefined"
    :data-loading="pricing.isLoading.value ? '' : undefined"
  >
    <slot
      name="header"
      v-bind="context"
    >
      <component
        :is="heading"
        v-if="title"
        data-pricing="header"
      >
        {{ title }}
      </component>
    </slot>
    <p
      v-if="billing.isFinishingCheckout.value"
      data-pricing="finishing"
    >
      {{ t('finishingPurchase') }}
    </p>
    <p
      v-if="billing.hasFailedCheckout.value"
      data-pricing="payment-failed"
    >
      {{ t('paymentFailed') }}
    </p>
    <FormerPlanNote
      area="pricing"
      :text="formerText"
      :contact="formerContact"
      :contact-text="t('formerContact')"
    />
    <template v-if="switchesInterval">
      <slot
        name="interval"
        v-bind="context"
      >
        <PricingPeriodSwitch :pricing="table" />
      </slot>
    </template>
    <template v-if="switchesCurrency">
      <slot
        name="currency"
        v-bind="context"
      >
        <PricingCurrencySelect :pricing="table" />
      </slot>
    </template>
    <!-- The loading and empty notes are polite statuses; a failed read has no plans to show, and the alert below says why. -->
    <slot
      v-if="pricing.isLoading.value"
      name="loading"
      v-bind="context"
    >
      <p
        data-pricing="loading"
        role="status"
        aria-live="polite"
      >
        {{ t('loading') }}
      </p>
    </slot>
    <!-- Billing not launched on this deployment: nothing is on sale yet, and the table says so. -->
    <slot
      v-else-if="!onSale"
      name="soon"
      v-bind="context"
    >
      <p
        data-pricing="soon"
        role="status"
        aria-live="polite"
      >
        {{ t('soon') }}
      </p>
    </slot>
    <template v-else-if="pricing.plans.value !== undefined">
      <PricingDigitalConsent
        v-if="showsPlanConsent"
        v-model="planConsent"
        plan
      />
      <slot
        v-if="resolvedPlans.length === 0 && !contactCard"
        name="empty"
        v-bind="context"
      >
        <p
          data-pricing="empty"
          role="status"
          aria-live="polite"
        >
          {{ t('empty') }}
        </p>
      </slot>
      <div
        v-else
        data-pricing="plans"
      >
        <template
          v-for="plan in resolvedPlans"
          :key="plan.key"
        >
          <slot
            name="plan"
            v-bind="{ ...context, plan }"
          >
            <PricingPlanCard
              :pricing="table"
              :plan="plan"
            />
          </slot>
        </template>
        <template v-if="contactCard">
          <slot
            name="contact"
            v-bind="{ ...context, contact: contactCard }"
          >
            <!-- The card for what is sold in person: a link, never a checkout. -->
            <article
              data-pricing="contact"
              :aria-labelledby="`${uid}-contact-card`"
            >
              <div
                :id="`${uid}-contact-card`"
                data-pricing="plan-name"
              >
                {{ contactCard.name }}
              </div>
              <p
                v-if="contactCard.blurb"
                data-pricing="plan-blurb"
              >
                {{ contactCard.blurb }}
              </p>
              <ul data-pricing="plan-features">
                <li
                  v-for="feature in contactCard.features ?? []"
                  :key="feature"
                  data-pricing="plan-feature"
                >
                  {{ feature }}
                </li>
              </ul>
              <a
                data-pricing="contact-action"
                :href="contactCard.href"
                :aria-describedby="`${uid}-contact-card`"
              >{{ contactCard.label ?? t('contact') }}</a>
            </article>
          </slot>
        </template>
      </div>
    </template>
    <p
      v-if="!manages()"
      data-pricing="managed"
      role="note"
    >
      {{ managedText }}
    </p>
    <template
      v-for="list in packLists"
      :key="list.name"
    >
      <PricingDigitalConsent
        v-if="list.asks"
        v-model="digitalConsent"
      />
      <slot
        :name="list.name"
        v-bind="context"
      >
        <div :data-pricing="list.name">
          <template
            v-for="pack in list.packs"
            :key="pack.key"
          >
            <slot
              name="pack"
              v-bind="{ ...context, pack }"
            >
              <PricingPackCard
                :pricing="table"
                :pack="pack"
              />
            </slot>
          </template>
        </div>
      </slot>
    </template>
    <PricingEmailOptOut
      v-if="showsEmailOptOut"
      v-model="emailOptOut"
    />
    <template v-if="showsPortal">
      <slot
        name="portal"
        v-bind="context"
      >
        <button
          data-pricing="portal"
          type="button"
          v-bind="busyAttributes(pending === 'portal')"
          @click="openPortal"
        >
          {{ portalText }}
        </button>
      </slot>
    </template>
    <slot
      v-if="shownError"
      name="error"
      v-bind="context"
    >
      <p
        data-pricing="error"
        role="alert"
      >
        {{ shownError }}
      </p>
    </slot>
    <slot
      name="footer"
      v-bind="context"
    />
    <!-- One status, always there, so what an action waits for is announced as it starts (the busy button keeps focus and says it too). -->
    <p
      data-pricing="status"
      role="status"
      aria-live="polite"
    >
      {{ statusText }}
    </p>
  </div>
</template>

<style src="./PricingTable.css"></style>
