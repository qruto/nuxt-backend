<script setup lang="ts">
import { computed } from 'vue'
import { displayName } from '../../core/utils/format'
import type { PricingCurrencySelectProps } from '../../parts'
import { injectPricingTableContext } from './pricing-table'

/**
 * `<PricingTable>`'s currency switch: a select of every currency the
 * catalog prices in, each named in the reader's language. A checkout then
 * pays in the one chosen.
 */
defineOptions({ name: 'PricingCurrencySelect' })
const props = defineProps<PricingCurrencySelectProps>()
const view = injectPricingTableContext('PricingCurrencySelect')
const { t, locale } = view.labels

/** A currency's name in the reader's language, with its code (`Euro (EUR)`); the code alone where `Intl` has no name for it. */
const names = computed(() => {
  const tag = locale.value
  return (code: string) => {
    const upper = code.toUpperCase()
    const name = displayName(upper, 'currency', tag)
    return name !== upper ? `${name} (${upper})` : upper
  }
})
const choose = (event: Event) => props.pricing.setCurrency((event.target as HTMLSelectElement).value)
</script>

<template>
  <label data-pricing="currency">
    <span data-pricing="currency-legend">{{ t('currency') }}</span>
    <select
      data-pricing="currency-select"
      :value="pricing.currency.value"
      @change="choose"
    >
      <option
        v-for="code in pricing.currencies.value"
        :key="code"
        data-pricing="currency-option"
        :value="code"
        :selected="code === pricing.currency.value"
      >
        {{ names(code) }}
      </option>
    </select>
  </label>
</template>

<style src="./PricingCurrencySelect.css"></style>
