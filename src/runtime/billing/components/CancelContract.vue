<script setup lang="ts">
/**
 * The `cancel` page's form, for anyone, signed in or not: what Germany's
 * cancellation button leads to (§ 312k(2) BGB). It asks for the kind of
 * cancellation, who cancels, the address on their account, which contract
 * and when it ends, and nothing else. Once sent, it says when the
 * cancellation came and what it said, with a copy to keep.
 *
 * Internal: the page's body, built on `useCancelContract`.
 *
 * @internal
 */
import { ref } from 'vue'
import { useOutcomeFocus } from '../../core/utils/focus-return'
import { useCancelContract } from './cancel-contract'

const cancel = useCancelContract()
const { t, id, form, receipt, isSending, errorText } = cancel
// Sending takes the form away: focus moves to the sentence that says it arrived.
const root = ref<HTMLElement | null>(null)
const note = ref<HTMLElement | null>(null)
const { remember } = useOutcomeFocus(root, note, () => receipt.value !== null)
const submit = () => {
  remember()
  return cancel.submit()
}
const invalid = (field: string) => (cancel.invalidField.value === field ? true : undefined)
</script>

<template>
  <div
    v-if="receipt"
    data-cancel="receipt"
  >
    <p
      ref="note"
      tabindex="-1"
      data-cancel="sent"
      role="status"
    >
      {{ t('sent', { at: receipt.at }) }}
    </p>
    <dl data-cancel="content">
      <div
        v-for="row in receipt.rows"
        :key="row.key"
      >
        <dt data-cancel="term">
          {{ row.label }}
        </dt>
        <dd data-cancel="answer">
          {{ row.value }}
        </dd>
      </div>
    </dl>
    <button
      type="button"
      data-cancel="save"
      @click="cancel.save"
    >
      {{ t('save') }}
    </button>
  </div>
  <form
    v-else
    ref="root"
    data-cancel="form"
    :aria-busy="isSending || undefined"
    @submit.prevent="submit"
  >
    <fieldset data-cancel="choices">
      <legend>{{ t('kind') }}</legend>
      <label
        v-for="kind in ['ordinary', 'cause'] as const"
        :key="kind"
        data-cancel="choice"
      >
        <input
          v-model="form.kind"
          type="radio"
          name="kind"
          :value="kind"
        >
        {{ t(`kinds.${kind}`) }}
      </label>
    </fieldset>
    <template v-if="form.kind === 'cause'">
      <label :for="`${id}-reason`">{{ t('reason') }}</label>
      <textarea
        :id="`${id}-reason`"
        v-model="form.reason"
        data-cancel="input-reason"
        name="reason"
        rows="4"
        maxlength="1000"
        required
        :aria-invalid="invalid('reason')"
      />
    </template>
    <label :for="`${id}-name`">{{ t('name') }}</label>
    <input
      :id="`${id}-name`"
      v-model="form.name"
      data-cancel="input-name"
      name="name"
      autocomplete="name"
      maxlength="200"
      required
      :aria-invalid="invalid('name')"
    >
    <label :for="`${id}-email`">{{ t('email') }}</label>
    <input
      :id="`${id}-email`"
      v-model="form.email"
      data-cancel="input-email"
      type="email"
      name="email"
      autocomplete="email"
      maxlength="320"
      required
      :aria-invalid="invalid('email')"
      :aria-describedby="`${id}-email-hint`"
    >
    <p
      :id="`${id}-email-hint`"
      data-cancel="hint"
    >
      {{ t('emailHint') }}
    </p>
    <label :for="`${id}-contract`">{{ t('contract') }}</label>
    <input
      :id="`${id}-contract`"
      v-model="form.contract"
      data-cancel="input-contract"
      name="contract"
      maxlength="200"
      required
      :aria-invalid="invalid('contract')"
      :aria-describedby="`${id}-contract-hint`"
    >
    <p
      :id="`${id}-contract-hint`"
      data-cancel="hint"
    >
      {{ t('contractHint') }}
    </p>
    <fieldset data-cancel="choices">
      <legend>{{ t('end') }}</legend>
      <label
        v-for="when in ['earliest', 'date'] as const"
        :key="when"
        data-cancel="choice"
      >
        <input
          v-model="form.when"
          type="radio"
          name="when"
          :value="when"
        >
        {{ t(when === 'earliest' ? 'earliest' : 'onDate') }}
      </label>
    </fieldset>
    <template v-if="form.when === 'date'">
      <label :for="`${id}-endsOn`">{{ t('date') }}</label>
      <input
        :id="`${id}-endsOn`"
        v-model="form.endsOn"
        data-cancel="input-date"
        type="date"
        name="endsOn"
        required
        :aria-invalid="invalid('endsOn')"
      >
    </template>
    <p
      v-if="errorText"
      data-cancel="error"
      role="alert"
    >
      {{ errorText }}
    </p>
    <button
      type="submit"
      data-cancel="send"
      :aria-disabled="isSending || undefined"
    >
      {{ t(isSending ? 'sending' : 'send') }}
    </button>
  </form>
</template>

<style src="./CancelContract.css"></style>
