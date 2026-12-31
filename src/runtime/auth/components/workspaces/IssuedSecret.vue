<script setup lang="ts">
import type { ComputedRef } from 'vue'
import type { IssuedSecret } from '../../utils/secret-settings'

/**
 * A new secret of a settings section, with a button that copies it: on the
 * page until the person closes it, and never shown again. `ApiKeySecret`
 * and `WebhookSecret` are it, each with its own words.
 *
 * @internal
 */
defineOptions({ name: 'IssuedSecret' })
const props = defineProps<{
  /** The section's `data-*` family. */
  family: string
  settings: {
    issued: ComputedRef<IssuedSecret | null>
    copy: () => Promise<boolean>
    copyState: ComputedRef<'idle' | 'copied' | 'failed'>
    dismiss: () => void
    partId: (part: string) => string
  }
  /** The section's words for it: `title` with the entry's name filled in. */
  words: { title: string, hint: string, secret: string, copy: string, copied: string, copyFailed: string, done: string }
}>()
const { partId, copyState } = props.settings
const hook = (value: string) => ({ [`data-${props.family}`]: value })
const selectAll = (event: FocusEvent) => (event.target as HTMLInputElement).select()
</script>

<template>
  <div
    v-if="settings.issued.value"
    v-bind="hook('secret')"
    role="group"
    :aria-labelledby="partId('secret-title')"
  >
    <h3
      :id="partId('secret-title')"
      v-bind="hook('secret-title')"
    >
      {{ words.title }}
    </h3>
    <p
      :id="partId('secret-hint')"
      v-bind="hook('secret-hint')"
    >
      {{ words.hint }}
    </p>
    <input
      v-bind="hook('secret-value')"
      type="text"
      readonly
      autocomplete="off"
      spellcheck="false"
      :aria-label="words.secret"
      :aria-describedby="partId('secret-hint')"
      :value="settings.issued.value.secret"
      @focus="selectAll"
    >
    <button
      v-bind="hook('copy')"
      type="button"
      @click="settings.copy()"
    >
      {{ copyState === 'copied' ? words.copied : words.copy }}
    </button>
    <button
      v-bind="hook('dismiss')"
      type="button"
      @click="settings.dismiss()"
    >
      {{ words.done }}
    </button>
    <p
      v-bind="hook('copy-status')"
      role="status"
      aria-live="polite"
    >
      {{ copyState === 'failed' ? words.copyFailed : '' }}
    </p>
  </div>
</template>
