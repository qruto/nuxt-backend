<script setup lang="ts">
import type { PricingChangeConfirmProps } from '../../parts'
import PlanChangeConfirmGroup from './PlanChangeConfirmGroup.vue'
import { injectPricingTableContext } from './pricing-table'

/**
 * A subscriber's switch to one plan's price, confirmed in one step: the
 * price it moves to, when the switch happens and how the period's
 * difference is settled, then the button that switches. Shown under the
 * card whose button opened it.
 */
defineOptions({ name: 'PricingChangeConfirm' })
const props = defineProps<PricingChangeConfirmProps>()
const view = injectPricingTableContext('PricingChangeConfirm')
</script>

<template>
  <PlanChangeConfirmGroup
    v-if="view.change.target.value?.plan === props.plan.key"
    :confirm="view.change"
  />
</template>
