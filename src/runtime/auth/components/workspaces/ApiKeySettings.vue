<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import ConfirmDialog from '../../../core/components/ConfirmDialog.vue'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import type { BackendError } from '../../../core/utils/backend-error'
import { focusDropped, returnFocus } from '../../../core/utils/focus-return'
import { VNodes } from '../../../core/utils/vnodes'
import { useApiKeySettings } from '../../composables/use-api-key-settings'
import type { ApiKeySettingsSlots } from './api-key-settings'

/**
 * The active workspace's API keys, for whoever manages them: what each key
 * may do, when it was last used and when it ends, and the forms that make a
 * key, change it, give it a new secret and turn it off. Nobody gives a key
 * more than their own role holds. A new secret shows once, until the person
 * closes it (`ApiKeySecret`). It renders nothing for
 * a member who may not manage the keys, so a page can mount it for everyone.
 * To write your own markup, use `useApiKeySettings` with a
 * `<ReauthenticateDialog>` beside it.
 *
 * It's built from the parts `ApiKeyRow`, `ApiKeyForm` and `ApiKeySecret`.
 * Style it by its `data-api-keys` attributes, or replace a region through
 * its slot, which receives `settings`. Turning a key off asks first, through
 * the `confirm` prop or, without one, the component's own confirmation
 * dialog. Every other change takes a recent sign-in.
 *
 * @example
 * ```vue
 * <ApiKeySettings @created="celebrate" />
 * ```
 */
defineOptions({ name: 'ApiKeySettings' })

const props = withDefaults(defineProps<{
  /** Confirm turning a key off; return `false` to abort. Default: the component's own confirmation dialog. */
  confirm?: (message: string) => boolean | Promise<boolean>
  /** Copy for this component, over `appConfig.backend.labels.apiKeys` and the translations. */
  labels?: LabelOverrides<BackendLabels['apiKeys']>
}>(), { confirm: undefined, labels: undefined })
const emit = defineEmits({
  /** A key was made: its id, never its secret. */
  created: (_id: string) => true,
  updated: (_id: string) => true,
  /** A key has a new secret. */
  replaced: (_id: string) => true,
  revoked: (_id: string) => true,
  error: (_error: BackendError) => true,
})
const slots = defineSlots<ApiKeySettingsSlots>()

const settings = useApiKeySettings({
  // A getter, so the prop the app passes later is the one asked.
  get confirm() {
    return props.confirm
  },
  labels: () => props.labels,
  onCreated: id => emit('created', id),
  onUpdated: id => emit('updated', id),
  onReplaced: id => emit('replaced', id),
  onRevoked: id => emit('revoked', id),
  onError: error => emit('error', error),
})
const { apiKeys, form, issued, message } = settings
const { t, errorMessage } = settings.labels
const root = ref<HTMLElement | null>(null)

// A list that failed to load says why, never "no keys".
const failed = computed(() => (apiKeys.keys.value === undefined ? apiKeys.error.value : null))
const isShown = computed(() => apiKeys.canManage.value || failed.value !== null)

// Focus follows what the person asked for: into the form as it opens and
// onto the secret as it shows, then back to the button that opened the form.
// When that went too, onto the outcome or the section, never the page.
let opener: string | null = null
watch([() => form.value && `${form.value.kind}:${form.value.key?.id ?? ''}`, issued], async ([open, secret]) => {
  await nextTick()
  const find = (hook: string) => root.value?.querySelector<HTMLElement>(hook)
  if (open) {
    opener = open
    find('[data-api-keys="form"] :is(input, select)')?.focus()
  }
  else if (secret) find('[data-api-keys="secret-value"]')?.focus()
  else if (focusDropped()) returnFocus(find(`[data-opens="${opener}"]`) ?? find('[data-api-keys="message"]') ?? root.value)
})
// Turning a key off takes its row's buttons away with it.
watch(message, async () => {
  await nextTick()
  if (message.value && focusDropped()) returnFocus(root.value?.querySelector<HTMLElement>('[data-api-keys="message"]'))
})
</script>

<template>
  <section
    v-if="isShown"
    ref="root"
    data-backend
    data-api-keys="root"
    tabindex="-1"
    :aria-labelledby="settings.partId('title')"
    :aria-busy="settings.isPending.value || settings.isLoading.value ? 'true' : undefined"
  >
    <slot
      name="header"
      :settings="settings"
    >
      <h2
        :id="settings.partId('title')"
        data-api-keys="title"
      >
        {{ t('title') }}
      </h2>
      <p data-api-keys="hint">
        {{ t('hint') }}
      </p>
    </slot>
    <p
      v-if="failed"
      data-api-keys="error"
      role="alert"
    >
      {{ errorMessage(failed) }}
    </p>
    <template v-else>
      <p
        v-if="settings.isFull.value"
        data-api-keys="full"
      >
        {{ t('full', { max: apiKeys.max.value ?? 0 }) }}
      </p>
      <button
        v-else
        data-api-keys="create"
        data-opens="create:"
        type="button"
        :aria-expanded="form?.kind === 'create'"
        @click="settings.startCreate()"
      >
        {{ t('create') }}
      </button>
      <ApiKeyForm
        v-if="form?.kind === 'create'"
        :settings="settings"
      />
      <ApiKeySecret
        v-if="issued"
        :settings="settings"
      />
      <!-- A failure interrupts (`alert` is implicitly assertive); good news waits its turn as a polite status. Focus rests here when the button pressed went with the action. -->
      <p
        v-if="message"
        data-api-keys="message"
        tabindex="-1"
        :data-tone="message.ok ? 'ok' : 'error'"
        :role="message.ok ? 'status' : 'alert'"
        :aria-live="message.ok ? 'polite' : undefined"
      >
        {{ message.text }}
      </p>
      <p
        v-if="apiKeys.keys.value?.length === 0"
        data-api-keys="empty"
        role="status"
      >
        {{ t('empty') }}
      </p>
      <ul
        v-else
        data-api-keys="list"
      >
        <template
          v-for="entry in apiKeys.keys.value"
          :key="entry.id"
        >
          <VNodes
            v-if="slots.key"
            :nodes="slots.key({ settings, entry }) as never"
          />
          <ApiKeyRow
            v-else
            :settings="settings"
            :entry="entry"
          />
        </template>
      </ul>
    </template>
    <ReauthenticateDialog />
    <ConfirmDialog
      :confirmation="settings.confirmation"
      :accept-label="t('confirmAccept')"
      :cancel-label="t('confirmCancel')"
    />
  </section>
</template>

<style src="./ApiKeySettings.css"></style>
