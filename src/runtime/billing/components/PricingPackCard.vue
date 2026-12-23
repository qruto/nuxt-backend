<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../core/a11y'
import type { PricingPackCardProps } from '../../parts'
import { useMeterUnit } from '../utils/meter-unit'
import { injectPricingTableContext } from './pricing-table'
import PricingPromotion from './PricingPromotion.vue'

/** One credit pack of `<PricingTable>`: its credits, price and price per credit, its promotion, and the button that buys it. */
defineOptions({ name: 'PricingPackCard' })
const props = defineProps<PricingPackCardProps>()
const view = injectPricingTableContext('PricingPackCard')
const { t } = view.labels
const nameId = computed(() => view.nameId('pack', props.pack.key))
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
</script>

<template>
  <article
    data-pricing="pack"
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
    <PricingPromotion
      v-if="promotion"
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
    <!-- Unavailable without a session; busy while its checkout opens. -->
    <button
      v-if="view.manages()"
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
