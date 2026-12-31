<script setup lang="ts">
import { useId } from 'vue'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { useLegalProcessors } from '../composables/use-legal'

/**
 * A table of the processors that handle your app's personal data. Each row
 * says who, what they handle, where, and the agreement. It lists the
 * processors behind the capabilities the app uses, each where
 * `appConfig.backend.legal.locations` says, then your own
 * (`appConfig.backend.legal.processors`). The privacy and subprocessors
 * pages show it, and a Content page of yours can too, because it's
 * registered globally for Markdown. To write your own markup, use
 * `useLegalProcessors`.
 *
 * The package's processors are declared in src/convex/auth/account/legal.ts.
 *
 * @example
 * ```md
 * ## Who helps us
 *
 * ::legal-processors
 * ::
 * ```
 */
defineOptions({ name: 'LegalProcessors' })

const props = defineProps<{
  /** Copy for this table, over `appConfig.backend.labels.legal` and the translations. */
  labels?: LabelGroupOverrides<'legal'>
}>()

const legal = useLegalProcessors({ labels: () => props.labels })
const { t } = legal.labels
// Each agreement link is described by its row's processor, so a list of links reads apart.
const id = useId()
</script>

<template>
  <div
    data-backend
    data-legal="table-scroll"
  >
    <table data-legal="processors">
      <thead data-legal="head">
        <tr data-legal="columns">
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('subprocessors.name') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('subprocessors.processes') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('subprocessors.location') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('subprocessors.agreement') }}
          </th>
        </tr>
      </thead>
      <tbody data-legal="rows">
        <tr
          v-for="(processor, index) in legal.processors.value"
          :key="processor.key"
          data-legal="processor"
          :data-processor="processor.key"
        >
          <th
            :id="`${id}-${index}`"
            scope="row"
            data-legal="name"
          >
            {{ processor.name }}
          </th>
          <td data-legal="processes">
            {{ processor.processes }}
          </td>
          <td data-legal="location">
            {{ processor.location }}
          </td>
          <td data-legal="agreement">
            <a
              v-if="processor.agreement"
              data-legal="agreement-link"
              :href="processor.agreement"
              :aria-describedby="`${id}-${index}`"
              rel="noopener"
              target="_blank"
            >{{ t('subprocessors.agreementLink') }}</a>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
