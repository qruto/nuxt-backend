<script setup lang="ts">
import type { LabelGroupOverrides } from '../../../core/composables/use-labels'
import { useConsentPrompt } from '../../composables/use-consent-prompt'
import ConsentPromptDialog from './ConsentPromptDialog.vue'
import ConsentPromptStorage from './ConsentPromptStorage.vue'
import type { ConsentPromptSlots } from './consent-prompt'
import type { BackendError } from '../../../core/utils/backend-error'

/**
 * Asks for the consents a person has not given at their current version,
 * and nothing else: the required kinds `defineBackend({ account: { consents } })`
 * declares after a version rises (the page waits behind a dialog until they
 * are accepted), the age of an account that never answered the minimum age,
 * and, while the app uses optional storage, one question per browser with
 * **Allow** and **Decline** of equal weight. Nothing is ticked for the person.
 * It renders nothing when there is nothing to ask, on the server, and while
 * an administrator visits the account. Every ready-made page renders it; in
 * a layout of your own, render it once.
 *
 * Semantic markup with `data-consent` attributes for styling.
 * The logic is `useConsentPrompt`, so markup of your own can do the same.
 *
 * @example
 * ```vue
 * <ConsentPrompt />
 * ```
 */
defineOptions({ name: 'ConsentPrompt' })

const props = withDefaults(defineProps<{
  /** The consent kinds to ask for, by key. Default: every required kind not accepted at its latest version. */
  kinds?: string[]
  /** Copy for this prompt, over `appConfig.backend.labels.consent` and the translations. */
  labels?: LabelGroupOverrides<'consent'>
}>(), { kinds: undefined, labels: undefined })

const emit = defineEmits({
  /** A kind was accepted. */
  granted: (_kind: string) => true,
  /** An answer could not be saved; the reason is also on screen. */
  error: (_error: BackendError) => true,
})

defineSlots<ConsentPromptSlots>()

const prompt = useConsentPrompt({ kinds: () => props.kinds, labels: () => props.labels, onGranted: kind => emit('granted', kind) })
const { asks, needsAge, ticked, age, purposes } = prompt
const blocking = prompt.isBlocking
const showConsents = prompt.isShown
const showStorage = prompt.isStorageShown
const ready = prompt.canSubmit
const saving = prompt.isPending
const shownError = prompt.errorText
const ageInvalid = prompt.isAgeInvalid

/** Answer for the person: the failure is on screen, and handed to the app. */
const settle = (answer: Promise<boolean>) => answer.catch(() => {
  if (prompt.error.value) emit('error', prompt.error.value)
})
const submit = () => settle(prompt.submit())
const choose = (allow: boolean) => settle(prompt.choose(allow))
</script>

<template>
  <ConsentPromptDialog
    v-if="showConsents"
    v-model:age="age"
    :asks="asks"
    :ticked="ticked"
    :needs-age="needsAge"
    :blocking="blocking"
    :ready="ready"
    :saving="saving"
    :error="shownError"
    :age-invalid="ageInvalid"
    :labels="labels"
    @tick="(kind, value) => (ticked[kind] = value)"
    @submit="submit"
    @later="prompt.dismiss()"
  >
    <template
      v-if="$slots.consent"
      #consent="slot"
    >
      <slot
        name="consent"
        v-bind="slot"
      />
    </template>
    <template
      v-if="$slots.footer"
      #footer
    >
      <slot name="footer" />
    </template>
  </ConsentPromptDialog>
  <ConsentPromptStorage
    v-else-if="showStorage"
    :purposes="purposes"
    :saving="saving"
    :error="shownError"
    :labels="labels"
    @choose="choose"
  />
</template>

<style src="./ConsentPrompt.css"></style>
