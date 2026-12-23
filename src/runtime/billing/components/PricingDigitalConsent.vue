<script setup lang="ts">
import { useLabels } from '../../core/composables/use-labels'

/**
 * The unticked box a credit pack's purchase asks first: the buyer wants the
 * credits at once and knows that ends their EU right to withdraw. The order
 * keeps the proof. Shown above the packs of `<PricingTable>` and
 * `<WorkspaceSettings>`, in the low-credits notice and beside a
 * `<BillingCheckoutLink>` that sells a pack, unless
 * `appConfig.backend.billing.digitalConsent` is `false`. Its words are the
 * `pricing` label `digitalConsent`.
 */
defineOptions({ name: 'PricingDigitalConsent' })
const agreed = defineModel<boolean>({ required: true })
const { t } = useLabels('pricing')
</script>

<template>
  <label
    data-pricing="digital-consent"
    :data-state="agreed ? 'agreed' : 'unticked'"
  >
    <input
      v-model="agreed"
      data-pricing="digital-consent-box"
      type="checkbox"
    >
    <span data-pricing="digital-consent-text">{{ t('digitalConsent') }}</span>
  </label>
</template>

<style src="./PricingDigitalConsent.css"></style>
