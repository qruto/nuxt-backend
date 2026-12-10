<script setup lang="ts">
import { computed } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import { type CancelFlowSlots, useCancelFlow } from './cancel-flow'
import type { BackendError } from '../../core/utils/backend-error'

/**
 * Cancelling takes one step; a save offer is one optional step.
 * The flow asks one optional question, the main reason with a comment, and
 * shows at most the one offer the server answers for it (a pause, a cheaper
 * plan or a discount, by its real terms), then the end: the date the plan
 * ends and a "Keep my plan" button until then. "Cancel my plan" is on every
 * screen and finishes at once, a button of the same size and style as the
 * offer's. Which offer, and whether one may be made at all (none in the
 * withdrawal period, on a past-due plan or a trial, one per customer in 12
 * months), is the server's: `setupBilling({ lifecycle: { saveOffers } })`.
 * When none can stand for the reason, the question's button is "Cancel my
 * plan" itself, and a confirmation comes before the plan ends.
 * The logic is `useCancelFlow`, so markup of your own can do the same.
 *
 * Its steps are the parts `CancelFlowQuestion`, `CancelFlowOffer`,
 * `CancelFlowConfirm` and `CancelFlowEnd`, each given `useCancelFlow()`;
 * slots of the same names replace them here. Its words are the
 * `cancelFlow` labels.
 *
 * @example
 * ```vue
 * <CancelFlow v-if="open" @closed="open = false" @canceled="navigateTo('/settings')" />
 * ```
 */
defineOptions({ name: 'CancelFlow' })
const props = withDefaults(defineProps<{
  /** Which subscription, with `multipleSubscriptions`. */
  subscriptionId?: string
  /** Copy for this flow, over `appConfig.backend.labels.cancelFlow` and the translations. */
  labels?: LabelOverrides<BackendLabels['cancelFlow']>
}>(), { subscriptionId: undefined, labels: undefined })
const emit = defineEmits({
  /** The person closed the flow without cancelling, or after it ended. */
  closed: () => true,
  /** The plan is canceled: it ends at `endsAt` (epoch ms), `null` when the server did not say. */
  canceled: (_endsAt: number | null) => true,
  /** The plan stays: the offer was accepted, or the cancellation undone. */
  kept: () => true,
  /** A step failed: its `BackendError`, also on screen. */
  error: (_error: BackendError) => true,
})
defineSlots<CancelFlowSlots>()

const flow = useCancelFlow({
  labels: () => props.labels,
  subscriptionId: () => props.subscriptionId,
  onCanceled: endsAt => emit('canceled', endsAt),
  onKept: () => emit('kept'),
  onError: failure => emit('error', failure),
})
const { t } = flow.labels
const step = computed(() => flow.step.value)

function keydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || flow.isPending.value) return
  event.stopPropagation()
  emit('closed')
}
</script>

<template>
  <section
    data-backend
    data-cancel-flow="root"
    :data-step="step"
    :aria-labelledby="flow.id('title')"
    :aria-busy="flow.isPending.value ? 'true' : undefined"
    @keydown="keydown"
  >
    <h3
      :id="flow.id('title')"
      data-cancel-flow="title"
    >
      {{ step === 'offer' ? t('offerTitle') : t('title') }}
    </h3>
    <slot
      v-if="step === 'question'"
      name="question"
      v-bind="flow"
    >
      <CancelFlowQuestion :flow="flow" />
    </slot>
    <slot
      v-else-if="step === 'offer'"
      name="offer"
      v-bind="flow"
    >
      <CancelFlowOffer :flow="flow" />
    </slot>
    <slot
      v-else-if="step === 'confirm'"
      name="confirm"
      v-bind="flow"
    >
      <CancelFlowConfirm :flow="flow" />
    </slot>
    <slot
      v-else
      name="end"
      v-bind="flow"
    >
      <CancelFlowEnd :flow="flow" />
    </slot>
    <!-- "Cancel my plan" before the end, finishing at once, unless the question's own button is it (or the confirmation's); "Close" after it. -->
    <button
      v-if="(step === 'question' && flow.offers.value) || step === 'offer'"
      data-cancel-flow="cancel"
      type="button"
      v-bind="flow.busy('cancel')"
      @click="flow.cancelNow()"
    >
      {{ flow.action.value === 'cancel' ? t('canceling') : t('cancel') }}
    </button>
    <button
      v-else-if="step === 'ended' || step === 'kept'"
      data-cancel-flow="close"
      type="button"
      @click="emit('closed')"
    >
      {{ t('close') }}
    </button>
    <p
      v-if="flow.errorText.value"
      data-cancel-flow="error"
      role="alert"
    >
      {{ flow.errorText.value }}
    </p>
  </section>
</template>

<style src="./CancelFlow.css"></style>
