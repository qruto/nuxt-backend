<script setup lang="ts">
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import { useWithdrawalButton } from './withdrawal-button'
import type { BackendError } from '../../core/utils/backend-error'

/**
 * The EU withdrawal button (Consumer Rights Directive Art. 11a,
 * from 2026-06-19): "Withdraw from contract here", for a purchase inside its
 * withdrawal period, a plan or a credit pack, then a confirm step, "Confirm
 * withdrawal", where a person with several of them chooses one. The server
 * emails a receipt with the date and time. It ends a plan at once, and the
 * refund is an administrator's; it takes a pack's unused credits back and
 * refunds them itself, and what it can't refund waits in the admin console's
 * Billing tab. Nothing renders outside the period, for a member who
 * manages no billing, or while `billing.lifecycle.withdrawal`
 * is off. Its words are the `withdrawal` labels.
 * The logic is `useWithdrawalButton`, so markup of your own can do the same.
 *
 * @example
 * ```vue
 * <WithdrawalButton />
 * ```
 */
defineOptions({ name: 'WithdrawalButton' })
const props = withDefaults(defineProps<{
  /** Copy for this button, over `appConfig.backend.labels.withdrawal` and the translations. */
  labels?: LabelOverrides<BackendLabels['withdrawal']>
}>(), { labels: undefined })
const emit = defineEmits({
  /** The withdrawal was received, at this time (epoch ms). */
  withdrawn: (_at: number) => true,
  /** It failed: the words the button shows. */
  error: (_error: BackendError) => true,
})
defineSlots<Record<string, never>>()

const withdrawal = useWithdrawalButton({
  labels: () => props.labels,
  onWithdrawn: at => emit('withdrawn', at),
  onError: failure => emit('error', failure),
})
const { t } = withdrawal.labels
</script>

<template>
  <div
    v-if="withdrawal.period.value || withdrawal.withdrawnAt.value !== null || withdrawal.errorText.value"
    data-backend
    data-withdrawal="root"
    :data-state="withdrawal.confirming.value ? 'confirming' : withdrawal.withdrawnAt.value !== null ? 'done' : 'idle'"
  >
    <p
      v-if="withdrawal.withdrawnAt.value !== null"
      data-withdrawal="done"
      role="status"
    >
      {{ t('done', { at: withdrawal.text.value.at }) }}
    </p>
    <!-- Beside the receipt too: another purchase may still be withdrawn from. -->
    <template v-if="withdrawal.period.value">
      <p data-withdrawal="period">
        {{ withdrawal.choices.value.length > 1 ? t('periods', { count: withdrawal.choices.value.length }) : t('period', { plan: withdrawal.text.value.plan, date: withdrawal.text.value.until }) }}
      </p>
      <button
        v-if="!withdrawal.confirming.value"
        data-withdrawal="button"
        type="button"
        :aria-expanded="false"
        :aria-controls="withdrawal.id('confirm')"
        @click="withdrawal.open()"
      >
        {{ t('button') }}
      </button>
      <div
        v-else
        :id="withdrawal.id('confirm')"
        data-withdrawal="confirm"
        role="group"
        :aria-labelledby="withdrawal.id('title')"
        @keydown.esc.stop="withdrawal.back()"
      >
        <fieldset
          v-if="withdrawal.choices.value.length > 1"
          data-withdrawal="choices"
        >
          <legend data-withdrawal="choices-legend">
            {{ t('choose') }}
          </legend>
          <label
            v-for="choice in withdrawal.choices.value"
            :key="choice.id"
            data-withdrawal="choice"
          >
            <input
              v-model="withdrawal.chosen.value"
              data-withdrawal="choice-input"
              type="radio"
              :name="withdrawal.id('choice')"
              :value="choice.id"
              :disabled="withdrawal.isPending.value"
            >
            <span data-withdrawal="choice-text">{{ choice.text }}</span>
          </label>
        </fieldset>
        <p
          :id="withdrawal.id('title')"
          data-withdrawal="confirm-title"
        >
          {{ t('confirmTitle', { plan: withdrawal.text.value.plan }) }}
        </p>
        <p data-withdrawal="confirm-text">
          {{ withdrawal.text.value.confirm }}
        </p>
        <div data-withdrawal="actions">
          <button
            data-withdrawal="confirm-button"
            type="button"
            v-bind="withdrawal.busy()"
            @click="withdrawal.confirm()"
          >
            {{ withdrawal.isPending.value ? t('confirming') : t('confirm') }}
          </button>
          <button
            data-withdrawal="back"
            type="button"
            @click="withdrawal.back()"
          >
            {{ t('back') }}
          </button>
        </div>
      </div>
    </template>
    <p
      v-if="withdrawal.errorText.value"
      data-withdrawal="error"
      role="alert"
    >
      {{ withdrawal.errorText.value }}
    </p>
  </div>
</template>

<style src="./WithdrawalButton.css"></style>
