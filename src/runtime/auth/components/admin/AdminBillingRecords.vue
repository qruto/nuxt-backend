<script setup lang="ts">
import { useId } from 'vue'
import type { LABELS } from '../../../../convex/labels'
import { useLabels } from '../../../core/composables/use-labels'

/**
 * One kind of record on the console's Billing tab: its heading, what it
 * lists, the note of an empty one, and the table around the rows the tab
 * gives it. Internal, like the tab.
 *
 * @internal
 */
defineOptions({ name: 'AdminBillingRecords' })
defineProps<{
  /** The kind: its words are `admin.billing.<kind>Title`, `…Hint` and `…Empty`, and the table's hook `billing-<kind>`. */
  kind: 'offers' | 'withdrawals' | 'cancellations' | 'consents'
  columns: ReadonlyArray<keyof typeof LABELS.admin.billing.columns>
  isEmpty: boolean
}>()
defineSlots<{
  /** The table's rows, a `<tr>` each. */
  default: () => unknown
}>()
const { t } = useLabels('admin')
const id = useId()
</script>

<template>
  <section :aria-labelledby="id">
    <h3 :id="id">
      {{ t(`billing.${kind}Title`) }}
    </h3>
    <p data-admin="billing-hint">
      {{ t(`billing.${kind}Hint`) }}
    </p>
    <p
      v-if="isEmpty"
      data-admin="billing-empty"
      role="status"
    >
      {{ t(`billing.${kind}Empty`) }}
    </p>
    <table
      v-else
      :data-admin="`billing-${kind}`"
    >
      <thead>
        <tr>
          <th
            v-for="column in columns"
            :key="column"
            scope="col"
          >
            {{ t(`billing.columns.${column}`) }}
          </th>
        </tr>
      </thead>
      <tbody>
        <slot />
      </tbody>
    </table>
  </section>
</template>

<style src="./admin.css"></style>
