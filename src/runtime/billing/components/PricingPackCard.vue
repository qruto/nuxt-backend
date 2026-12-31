<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../core/a11y'
import type { PricingPackCardProps } from '../../parts'
import { useMeterUnit } from '../utils/meter-unit'
import { isLifetimePack } from '../utils/lifetime-pack'
import { injectPricingTableContext } from './pricing-table'
import PricingPromotion from './PricingPromotion.vue'

/**
 * One pack of `<PricingTable>`: its price, its promotion and the button that
 * buys it. A credit pack says its credits and what one costs. One that sells a
 * feature or a plan for good says that it is paid once and what it gives, and
 * once it is owned, that it is, in place of its button.
 */
defineOptions({ name: 'PricingPackCard' })
const props = defineProps<PricingPackCardProps>()
const view = injectPricingTableContext('PricingPackCard')
const { t } = view.labels
const nameId = computed(() => view.nameId('pack', props.pack.key))
const lifetime = computed(() => isLifetimePack(props.pack.offer))
const busy = computed(() => props.pricing.pending.value === props.pack.key)
const promotion = computed(() => view.packPromotion(props.pack))
const unit = useMeterUnit()
const meterUnit = computed(() => props.pack.offer.credits?.unit)
/** What it adds, unless the pack's name already says so. */
const credits = computed(() => {
  const count = props.pack.credits
  const text = count === undefined ? undefined : t('packCredits', { count, unit: unit.word(meterUnit.value, count) })
  return text === props.pack.name ? undefined : text
})
/** The features it gives, but one that the pack is named after. */
const features = computed(() => props.pack.features.filter(feature => feature !== props.pack.name))
</script>

<template>
  <article
    data-pricing="pack"
    :data-lifetime="lifetime || undefined"
    :data-owned="pack.isOwned || undefined"
    :data-requested="pack.isRequested || undefined"
    :data-best-value="pack.isBestValue || undefined"
    :aria-labelledby="nameId"
  >
    <div
      :id="nameId"
      data-pricing="pack-name"
    >
      {{ pack.name }}<span
        v-if="pack.isBestValue"
        data-pricing="best-value"
      >{{ t('bestValue') }}</span>
    </div>
    <div data-pricing="pack-price">
      {{ pack.price }}
    </div>
    <p
      v-if="lifetime"
      data-pricing="pack-once"
    >
      {{ t('oneTime') }}
    </p>
    <PricingPromotion
      v-if="promotion && !pack.isOwned"
      hook="pack-promotion"
      :text="promotion"
    />
    <p
      v-if="credits"
      data-pricing="pack-credits"
    >
      {{ credits }}
    </p>
    <p
      v-if="pack.perCredit !== undefined"
      data-pricing="pack-per-credit"
    >
      {{ t('perCredit', { price: pack.perCredit, unit: unit.word(meterUnit, 1) }) }}<span
        v-if="pack.lessPerCredit !== undefined"
        data-pricing="pack-saving"
      >{{ t('lessPerCredit', { percent: pack.lessPerCredit, unit: unit.word(meterUnit, 1) }) }}</span>
    </p>
    <p
      v-if="pack.blurb"
      data-pricing="pack-blurb"
    >
      {{ pack.blurb }}
    </p>
    <!-- What its buyer owns for good: the plan it holds, then each feature. -->
    <ul
      v-if="pack.planName || features.length > 0"
      data-pricing="pack-features"
    >
      <li
        v-if="pack.planName"
        data-pricing="pack-feature"
        data-feature="plan"
      >
        {{ t('includesPlan', { plan: pack.planName }) }}
      </li>
      <li
        v-for="feature in features"
        :key="feature"
        data-pricing="pack-feature"
      >
        {{ feature }}
      </li>
    </ul>
    <p
      v-if="pack.isOwned"
      data-pricing="pack-owned"
    >
      {{ t('owned') }}
    </p>
    <template v-else-if="lifetime && view.manages()">
      <p
        v-if="pack.endsSubscription"
        data-pricing="pack-ends-subscription"
      >
        {{ t('endsSubscription') }}
      </p>
      <a
        v-if="!view.context.value.isAuthenticated"
        data-pricing="pack-action"
        data-intent="sign-in"
        :href="view.packSignIn(pack)"
        :aria-describedby="nameId"
      >{{ t('signInToBuy') }}</a>
      <button
        v-else
        data-pricing="pack-action"
        type="button"
        :aria-describedby="nameId"
        v-bind="busyAttributes(busy)"
        @click="view.context.value.buyPack(pack.key)"
      >
        {{ busy ? t('checkingOut') : t('buy') }}
      </button>
    </template>
    <!-- Unavailable without a session; busy while its checkout opens. -->
    <button
      v-else-if="view.manages()"
      data-pricing="pack-action"
      type="button"
      :disabled="!view.context.value.isAuthenticated"
      :aria-describedby="nameId"
      v-bind="busyAttributes(busy)"
      @click="view.context.value.buyPack(pack.key)"
    >
      {{ busy ? t('checkingOut') : t('topUp') }}
    </button>
  </article>
</template>

<style src="./PricingPackCard.css"></style>
