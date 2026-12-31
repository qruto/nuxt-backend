<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { WebhookFormProps } from '../../../parts'
import type { WebhookField } from '../../composables/use-webhook-settings'

/**
 * The open form of `<WebhookSettings>`: where a webhook leads, what listens
 * there and what it hears, or a new secret for one, with how long the old
 * secret works on.
 */
defineOptions({ name: 'WebhookForm' })
const props = defineProps<WebhookFormProps>()
const { settings } = props
const { t, errorMessage } = settings.labels
const { draft, partId } = settings

const WORDS = {
  create: { title: 'createTitle', send: 'add', sending: 'adding' },
  edit: { title: 'editTitle', send: 'save', sending: 'saving' },
  replace: { title: 'replaceTitle', send: 'replaceSubmit', sending: 'replacing' },
} as const
const form = computed(() => settings.form.value)
const words = computed(() => WORDS[form.value?.kind ?? 'create'])
const isSending = computed(() => settings.pendingAction.value === 'submit')
const problem = computed(() => (form.value && settings.error.value ? errorMessage(settings.error.value) : null))

/** What a field carries: the hint that describes it, and the refusal when it names this field. */
function described(field: WebhookField, hint?: string): { 'aria-invalid'?: 'true', 'aria-describedby'?: string } {
  const invalid = settings.invalidField.value === field
  const ids = [hint && partId(hint), invalid && partId('problem')].filter(Boolean).join(' ')
  return { 'aria-invalid': invalid ? 'true' : undefined, 'aria-describedby': ids || undefined }
}
</script>

<template>
  <form
    data-webhooks="form"
    :data-form="form?.kind"
    :aria-labelledby="partId('form-title')"
    novalidate
    @submit.prevent="settings.submit()"
    @keydown.esc="settings.cancel()"
  >
    <h3
      :id="partId('form-title')"
      data-webhooks="form-title"
    >
      {{ t(words.title, { name: form?.entry ? settings.nameOf(form.entry) : '' }) }}
    </h3>
    <template v-if="form?.kind === 'replace'">
      <p data-webhooks="form-hint">
        {{ t('replaceHint') }}
      </p>
      <fieldset data-webhooks="overlap">
        <legend data-webhooks="legend">
          {{ t('oldSecret') }}
        </legend>
        <label
          v-for="choice in settings.overlapChoices.value"
          :key="choice.value"
          data-webhooks="option"
        >
          <input
            v-model="draft.overlap"
            data-webhooks="input-overlap"
            type="radio"
            :name="partId('overlap')"
            :value="choice.value"
          >
          {{ choice.label }}
        </label>
      </fieldset>
    </template>
    <template v-else>
      <label data-webhooks="field">
        {{ t('url') }}
        <input
          v-model="draft.url"
          data-webhooks="input-url"
          type="url"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://"
          maxlength="2048"
          required
          v-bind="described('url', 'url-hint')"
        >
      </label>
      <p
        :id="partId('url-hint')"
        data-webhooks="form-hint"
      >
        {{ t('urlHint') }}
      </p>
      <label data-webhooks="field">
        {{ t('description') }}
        <input
          v-model="draft.description"
          data-webhooks="input-description"
          type="text"
          autocomplete="off"
          maxlength="200"
          :aria-describedby="partId('description-hint')"
        >
      </label>
      <p
        :id="partId('description-hint')"
        data-webhooks="form-hint"
      >
        {{ t('descriptionHint') }}
      </p>
      <fieldset
        data-webhooks="events"
        v-bind="described('events')"
      >
        <legend data-webhooks="legend">
          {{ t('events') }}
        </legend>
        <label
          v-for="every in [true, false]"
          :key="String(every)"
          data-webhooks="option"
        >
          <input
            v-model="draft.everyEvent"
            data-webhooks="input-every"
            type="radio"
            :name="partId('every')"
            :value="every"
          >
          {{ t(every ? 'everyEvent' : 'someEvents') }}
        </label>
        <div
          v-if="!draft.everyEvent"
          data-webhooks="event-list"
        >
          <label
            v-for="event in settings.eventChoices.value"
            :key="event.type"
            data-webhooks="option"
          >
            <input
              v-model="draft.events"
              data-webhooks="input-event"
              type="checkbox"
              :value="event.type"
            >
            {{ event.label }}
          </label>
        </div>
      </fieldset>
    </template>
    <p
      v-if="problem"
      :id="partId('problem')"
      data-webhooks="form-error"
      role="alert"
    >
      {{ problem }}
    </p>
    <div data-webhooks="form-actions">
      <button
        data-webhooks="submit"
        type="submit"
        v-bind="busyAttributes(isSending)"
      >
        {{ t(isSending ? words.sending : words.send) }}
      </button>
      <button
        data-webhooks="cancel"
        type="button"
        @click="settings.cancel()"
      >
        {{ t('cancel') }}
      </button>
    </div>
  </form>
</template>

<style src="./WebhookForm.css"></style>
