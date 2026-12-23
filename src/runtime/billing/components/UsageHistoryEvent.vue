<script setup lang="ts">
import { formatDate } from '../../core/utils/format'
import { useLabels } from '../../core/composables/use-labels'
import type { UsageHistoryEventProps } from '../../parts'
import { useMeterUnit } from '../utils/meter-unit'
import { injectUsageHistoryContext } from './usage-history'

/** One metered event of `<UsageHistory>`: its time, its name, and the units the meter priced it at. */
defineOptions({ name: 'UsageHistoryEvent' })
defineProps<UsageHistoryEventProps>()
const { t, locale } = injectUsageHistoryContext() ?? useLabels('usage')
const unit = useMeterUnit()
</script>

<template>
  <article data-usage="event">
    <span data-usage="event-time">{{ formatDate(event.timestamp, { dateStyle: 'medium', timeStyle: 'short' }, locale) }}</span>
    <span data-usage="event-name">{{ event.name }}</span>
    <!-- Units are resolved server-side from the meter's value property; an event the meter does not price shows no amount. -->
    <span
      v-if="typeof event.units === 'number'"
      data-usage="event-units"
    >{{ t('units', { count: event.units, unit: unit.word(event.unit, event.units) }) }}</span>
  </article>
</template>

<style src="./UsageHistoryEvent.css"></style>
