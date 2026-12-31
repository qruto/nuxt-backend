<script setup lang="ts">
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { useLegalStorage } from '../composables/use-legal'

/**
 * A table of every cookie and storage key your app writes. It lists the
 * package's, for the capabilities the app uses, then your own
 * (`appConfig.backend.legal.storage`). Each row says the name, where it
 * lives, what it's for, how long it lasts, and whether it waits for the
 * person's permission. The privacy page shows it, and a Content page of
 * yours can too, because it's registered globally for Markdown. To write
 * your own markup, use `useLegalStorage`.
 *
 * @example
 * ```md
 * ## The list
 *
 * ::legal-storage
 * ::
 * ```
 */
defineOptions({ name: 'LegalStorage' })

const props = defineProps<{
  /** Copy for this table, over `appConfig.backend.labels.legal` and the translations. */
  labels?: LabelGroupOverrides<'legal'>
}>()

const legal = useLegalStorage({ labels: () => props.labels })
const { t } = legal.labels
</script>

<template>
  <div
    data-backend
    data-legal="table-scroll"
  >
    <table data-legal="storage">
      <thead data-legal="head">
        <tr data-legal="columns">
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('storageName') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('storageKind') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('storageWhy') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('storageLasts') }}
          </th>
          <th
            scope="col"
            data-legal="column"
          >
            {{ t('storageConsent') }}
          </th>
        </tr>
      </thead>
      <tbody data-legal="rows">
        <tr
          v-for="item in legal.storage.value"
          :key="item.key"
          data-legal="stored"
          :data-storage="item.key"
          :data-consent="item.consent"
        >
          <th
            scope="row"
            data-legal="name"
          >
            <code>{{ item.name }}</code>
          </th>
          <td data-legal="kind">
            {{ t(`kinds.${item.kind}`) }}
          </td>
          <td data-legal="why">
            {{ item.why }}
          </td>
          <td data-legal="lasts">
            {{ item.lasts }}
          </td>
          <td data-legal="consent">
            {{ t(`consents.${item.consent}`) }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
