<script setup lang="ts">
/**
 * The admin console's Billing tab: the billing lifecycle's records an
 * administrator answers for, newest first. The save offers the cancel flow
 * made, with the reason given and whether the person took it; the EU
 * withdrawals, each with what is left to refund; the cancellations from the
 * cancel page, each with what is left to do; and the renewal consent
 * proofs, what each renewing checkout showed and who agreed. A billing
 * entity's id narrows all four to that entity. Read-only. The
 * console shows it once `defineBackend` has its `billing` key.
 *
 * Internal: the console's tab, built on `useBillingTab`.
 *
 * @internal
 */
import AdminBillingRecords from './AdminBillingRecords.vue'
import AdminTabStatus from './AdminTabStatus.vue'
import { useBillingTab } from './admin-billing-tab'

const tab = useBillingTab()
const { t, data, entity, id } = tab
</script>

<template>
  <section
    data-admin="billing"
    :aria-busy="tab.isLoading.value || undefined"
  >
    <p
      v-if="tab.error.value?.code === 'forbidden'"
      data-admin="refused"
      role="status"
    >
      {{ t('billing.refused') }}
    </p>
    <template v-else>
      <p data-admin="billing-filter">
        <label :for="`${id}-entity`">{{ t('billing.entity') }}</label>
        <input
          :id="`${id}-entity`"
          v-model="entity"
          type="search"
          autocomplete="off"
          spellcheck="false"
          :aria-describedby="`${id}-entity-hint`"
        >
        <span
          :id="`${id}-entity-hint`"
          data-admin="billing-hint"
        >{{ t('billing.entityHint') }}</span>
      </p>
      <template v-if="data">
        <AdminBillingRecords
          kind="offers"
          :columns="['madeAt', 'entity', 'reason', 'offer', 'outcome']"
          :is-empty="!data.saveOffers.length"
        >
          <tr
            v-for="row in data.saveOffers"
            :key="row.id"
            :data-state="row.acceptedAt === null ? 'declined' : 'accepted'"
          >
            <th scope="row">
              {{ tab.date(row.madeAt) }}
            </th>
            <td data-admin="billing-id">
              {{ row.entityId }}
            </td>
            <td>{{ tab.reasonText(row.reason) }}</td>
            <td>{{ tab.offerText(row) }}</td>
            <td
              data-admin="billing-outcome"
              :data-state="row.acceptedAt === null ? 'declined' : 'accepted'"
            >
              {{ row.acceptedAt === null ? t('billing.declined') : t('billing.accepted', { date: tab.date(row.acceptedAt) }) }}
            </td>
          </tr>
        </AdminBillingRecords>

        <AdminBillingRecords
          kind="withdrawals"
          :columns="['at', 'entity', 'plan', 'account', 'refund']"
          :is-empty="!data.withdrawals.length"
        >
          <tr
            v-for="row in data.withdrawals"
            :key="row.orderId ?? row.subscriptionId ?? row.at"
          >
            <th scope="row">
              {{ tab.date(row.at) }}
            </th>
            <td data-admin="billing-id">
              {{ row.entityId }}
            </td>
            <td>{{ row.plan }}</td>
            <td data-admin="billing-id">
              <a :href="`?tab=users&user=${encodeURIComponent(row.userId)}`">{{ row.userId }}</a>
            </td>
            <td
              data-admin="billing-refund"
              :data-state="tab.refundState(row)"
            >
              {{ tab.refundText(row) }}
            </td>
          </tr>
        </AdminBillingRecords>

        <AdminBillingRecords
          kind="cancellations"
          :columns="['at', 'person', 'contract', 'asked', 'plan', 'left']"
          :is-empty="!data.cancellations.length"
        >
          <tr
            v-for="row in data.cancellations"
            :key="row.id"
          >
            <th scope="row">
              {{ tab.date(row.receivedAt) }}
            </th>
            <td>
              {{ row.name }}
              <span data-admin="billing-id">{{ row.email }}</span>
            </td>
            <td>
              {{ row.contract }}
              <p v-if="row.reason !== null">
                {{ t('billing.cancellations.cause', { reason: row.reason }) }}
              </p>
            </td>
            <td>{{ tab.askedText(row) }}</td>
            <td>
              {{ tab.matchedText(row) }}
              <span
                v-if="row.subscriptionId !== null"
                data-admin="billing-id"
              >{{ row.subscriptionId }}</span>
            </td>
            <td
              data-admin="billing-left"
              :data-state="tab.leftOf(row)"
            >
              {{ t(`billing.left.${tab.leftOf(row)}`) }}
            </td>
          </tr>
        </AdminBillingRecords>

        <AdminBillingRecords
          kind="consents"
          :columns="['consentedAt', 'entity', 'plan', 'price', 'terms', 'startConsent', 'account']"
          :is-empty="!data.consents.length"
        >
          <tr
            v-for="(row, index) in data.consents"
            :key="`${row.subscriptionId ?? row.entityId}:${row.consentedAt}:${index}`"
          >
            <th scope="row">
              {{ tab.date(row.consentedAt) }}
            </th>
            <td data-admin="billing-id">
              {{ row.entityId }}
            </td>
            <td>{{ row.plan }}</td>
            <td>{{ tab.priceText(row) }}</td>
            <td>{{ row.termsVersion ?? t('billing.noTerms') }}</td>
            <td>{{ row.startConsent ?? t('billing.noTerms') }}</td>
            <td data-admin="billing-id">
              <a
                v-if="row.userId"
                :href="`?tab=users&user=${encodeURIComponent(row.userId)}`"
              >{{ row.userId }}</a>
            </td>
          </tr>
        </AdminBillingRecords>
      </template>
      <AdminTabStatus
        v-else-if="tab.error.value || tab.isLoading.value"
        :error="tab.error.value"
      />
    </template>
  </section>
</template>

<style src="./admin.css"></style>

<style src="./AdminBilling.css"></style>
