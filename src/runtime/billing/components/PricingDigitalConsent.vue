<script setup lang="ts">
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { useLabels } from '../../core/composables/use-labels'

/**
 * The unticked box a credit pack's purchase asks first: the buyer wants the
 * credits at once, and knows that they can withdraw within 14 days for the
 * ones they don't use (EU). The order keeps the proof. Shown above the packs of `<PricingTable>` and
 * `<WorkspaceSettings>`, in the low-credits notice and beside a
 * `<BillingCheckoutLink>` that sells a pack, unless
 * `appConfig.backend.billing.digitalConsent` is `false`. Its words are the
 * `pricing` label `digitalConsent`, or `digitalContentConsent` with
 * `'content'`, for digital content that ends the right.
 */
defineOptions({ name: 'PricingDigitalConsent' })
const agreed = defineModel<boolean>({ required: true })
const { t } = useLabels('pricing')
const config = useBackendConfig()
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
    <span data-pricing="digital-consent-text">{{ t(config.billing.digitalConsent === 'content' ? 'digitalContentConsent' : 'digitalConsent') }}</span>
  </label>
</template>

<style src="./PricingDigitalConsent.css"></style>
