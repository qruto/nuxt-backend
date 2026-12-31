<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { ApiKeyFormProps } from '../../../parts'
import type { ApiKeyField } from '../../composables/use-api-key-settings'

/**
 * The open form of `<ApiKeySettings>`: a new key's name, permissions, end
 * and monthly cap, the same fields without the end for a key that is there,
 * or a new secret for one, with how long the old secret works on.
 */
defineOptions({ name: 'ApiKeyForm' })
const props = defineProps<ApiKeyFormProps>()
const { settings } = props
const { t, errorMessage } = settings.labels
const { draft, partId } = settings

const kind = computed(() => settings.form.value?.kind)
const isSending = computed(() => settings.pendingAction.value === 'submit')
const title = computed(() => {
  const name = settings.form.value?.key?.name ?? ''
  return kind.value === 'replace' ? t('replaceTitle', { name }) : kind.value === 'edit' ? t('editTitle', { name }) : t('createTitle')
})
const send = computed(() => {
  if (kind.value === 'replace') return t(isSending.value ? 'replacing' : 'replaceSubmit')
  if (kind.value === 'edit') return t(isSending.value ? 'saving' : 'save')
  return t(isSending.value ? 'making' : 'make')
})
const problem = computed(() => (settings.form.value && settings.error.value ? errorMessage(settings.error.value) : null))

/** What a field carries: the hint that describes it, and the refusal when it names this field. */
function described(field: ApiKeyField, hint?: string): { 'aria-invalid'?: 'true', 'aria-describedby'?: string } {
  const invalid = settings.invalidField.value === field
  const ids = [hint && partId(hint), invalid && partId('problem')].filter(Boolean).join(' ')
  return { 'aria-invalid': invalid ? 'true' : undefined, 'aria-describedby': ids || undefined }
}
</script>

<template>
  <form
    data-api-keys="form"
    :data-form="kind"
    :aria-labelledby="partId('form-title')"
    novalidate
    @submit.prevent="settings.submit()"
    @keydown.esc="settings.cancel()"
  >
    <h3
      :id="partId('form-title')"
      data-api-keys="form-title"
    >
      {{ title }}
    </h3>
    <p
      v-if="kind === 'replace'"
      data-api-keys="form-hint"
    >
      {{ t('replaceHint') }}
    </p>
    <template v-else>
      <label data-api-keys="field">
        {{ t('name') }}
        <input
          v-model="draft.name"
          data-api-keys="input-name"
          type="text"
          autocomplete="off"
          maxlength="60"
          required
          v-bind="described('name', 'name-hint')"
        >
      </label>
      <p
        :id="partId('name-hint')"
        data-api-keys="form-hint"
      >
        {{ t('nameHint') }}
      </p>
      <fieldset
        data-api-keys="permissions"
        v-bind="described('permissions')"
      >
        <legend data-api-keys="legend">
          {{ t('permissions') }}
        </legend>
        <label
          v-for="permission in settings.permissionChoices.value"
          :key="permission.name"
          data-api-keys="option"
          :data-beyond="permission.beyond ? '' : undefined"
        >
          <input
            v-model="draft.permissions"
            data-api-keys="input-permission"
            type="checkbox"
            :value="permission.name"
            :disabled="permission.beyond"
          >
          <span>{{ permission.label }}</span>
          <span
            v-if="permission.beyond"
            data-api-keys="option-hint"
          >{{ t('beyond') }}</span>
        </label>
      </fieldset>
    </template>
    <fieldset
      v-if="kind === 'replace' && settings.overlapChoices.value.length > 1"
      data-api-keys="overlap"
    >
      <legend data-api-keys="legend">
        {{ t('oldSecret') }}
      </legend>
      <label
        v-for="choice in settings.overlapChoices.value"
        :key="choice.value"
        data-api-keys="option"
      >
        <input
          v-model="draft.overlap"
          data-api-keys="input-overlap"
          type="radio"
          :name="partId('overlap')"
          :value="choice.value"
        >
        {{ choice.label }}
      </label>
    </fieldset>
    <label
      v-if="kind !== 'edit'"
      data-api-keys="field"
    >
      {{ t('ends') }}
      <select
        v-model="draft.days"
        data-api-keys="input-end"
        v-bind="described('days')"
      >
        <option
          v-for="end in settings.endChoices.value"
          :key="String(end.days)"
          :value="end.days"
        >
          {{ end.label }}
        </option>
      </select>
    </label>
    <template v-if="kind !== 'replace' && settings.apiKeys.usesCredits.value">
      <label data-api-keys="field">
        {{ t('cap', { unit: settings.unit.value }) }}
        <input
          v-model.number="draft.monthlyCredits"
          data-api-keys="input-cap"
          type="number"
          min="0"
          step="any"
          inputmode="decimal"
          v-bind="described('monthlyCredits', 'cap-hint')"
        >
      </label>
      <p
        :id="partId('cap-hint')"
        data-api-keys="form-hint"
      >
        {{ t('capHint') }}
      </p>
    </template>
    <p
      v-if="problem"
      :id="partId('problem')"
      data-api-keys="form-error"
      role="alert"
    >
      {{ problem }}
    </p>
    <div data-api-keys="form-actions">
      <button
        data-api-keys="submit"
        type="submit"
        v-bind="busyAttributes(isSending)"
      >
        {{ send }}
      </button>
      <button
        data-api-keys="cancel"
        type="button"
        @click="settings.cancel()"
      >
        {{ t('cancel') }}
      </button>
    </div>
  </form>
</template>

<style src="./ApiKeyForm.css"></style>
