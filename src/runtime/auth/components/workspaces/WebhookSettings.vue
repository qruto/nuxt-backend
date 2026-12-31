<script setup lang="ts">
import { computed, ref } from 'vue'
import ConfirmDialog from '../../../core/components/ConfirmDialog.vue'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import type { BackendError } from '../../../core/utils/backend-error'
import { VNodes } from '../../../core/utils/vnodes'
import { useWebhookSettings } from '../../composables/use-webhook-settings'
import { useSettingsFocus } from '../../utils/settings-focus'
import type { WebhookSettingsSlots } from './webhook-settings'

/**
 * The active workspace's webhooks, for whoever manages them: which other
 * systems hear what happens in the app, how each one stands, what was sent
 * to it, and the forms that add one, change it and give it a new secret. A
 * new secret shows once, until the person closes it (`WebhookSecret`). It
 * renders nothing for a member who may not manage the webhooks, so a page
 * can mount it for everyone. To write your own markup, use
 * `useWebhookSettings` with a `<ReauthenticateDialog>` beside it.
 *
 * It's built from the parts `WebhookRow`, `WebhookForm`, `WebhookSecret`,
 * `WebhookDeliveries` and `WebhookDelivery`. Style it by its `data-webhooks`
 * attributes, and what was sent by `data-webhook-log`, or replace a region
 * through its slot, which receives `settings`. Removing a webhook asks first,
 * through the `confirm` prop or, without one, the component's own
 * confirmation dialog. Adding, changing and giving a new secret take a
 * recent sign-in.
 *
 * @example
 * ```vue
 * <WebhookSettings />
 * ```
 */
defineOptions({ name: 'WebhookSettings' })

const props = withDefaults(defineProps<{
  /** Confirm removing a webhook; return `false` to abort. Default: the component's own confirmation dialog. */
  confirm?: (message: string) => boolean | Promise<boolean>
  /** Copy for this component, over `appConfig.backend.labels.webhooks` and the translations. */
  labels?: LabelOverrides<BackendLabels['webhooks']>
}>(), { confirm: undefined, labels: undefined })
const emit = defineEmits({
  /** A webhook was added: its id, never its secret. */
  added: (_id: string) => true,
  /** A webhook was changed, turned off or turned on. */
  updated: (_id: string) => true,
  /** A webhook has a new secret. */
  replaced: (_id: string) => true,
  removed: (_id: string) => true,
  error: (_error: BackendError) => true,
})
const slots = defineSlots<WebhookSettingsSlots>()

const settings = useWebhookSettings({
  // A getter, so the prop the app passes later is the one asked.
  get confirm() {
    return props.confirm
  },
  labels: () => props.labels,
  onAdded: id => emit('added', id),
  onUpdated: id => emit('updated', id),
  onReplaced: id => emit('replaced', id),
  onRemoved: id => emit('removed', id),
  onError: error => emit('error', error),
})
const { webhooks, form, issued, message } = settings
const { t, errorMessage } = settings.labels
const root = ref<HTMLElement | null>(null)

// A list that failed to load says why, never "no webhooks".
const failed = computed(() => (webhooks.webhooks.value === undefined ? webhooks.error.value : null))
const isShown = computed(() => webhooks.canManage.value || failed.value !== null)

useSettingsFocus({
  family: 'webhooks',
  root,
  form: () => form.value && `${form.value.kind}:${form.value.entry?.id ?? ''}`,
  secret: () => issued.value !== null,
  message: () => message.value,
})
</script>

<template>
  <section
    v-if="isShown"
    ref="root"
    data-backend
    data-webhooks="root"
    tabindex="-1"
    :aria-labelledby="settings.partId('title')"
    :aria-busy="settings.isPending.value || settings.isLoading.value ? 'true' : undefined"
  >
    <ReauthenticateDialog />
    <ConfirmDialog
      :confirmation="settings.confirmation"
      :accept-label="t('confirmAccept')"
      :cancel-label="t('confirmCancel')"
    />
    <slot
      name="header"
      :settings="settings"
    >
      <h2
        :id="settings.partId('title')"
        data-webhooks="title"
      >
        {{ t('title') }}
      </h2>
      <p data-webhooks="hint">
        {{ t('hint') }}
      </p>
    </slot>
    <p
      v-if="failed"
      data-webhooks="error"
      role="alert"
    >
      {{ errorMessage(failed) }}
    </p>
    <template v-else>
      <p
        v-if="settings.isFull.value"
        data-webhooks="full"
      >
        {{ t('full', { max: webhooks.max.value ?? 0 }) }}
      </p>
      <button
        v-else
        data-webhooks="create"
        data-opens="create:"
        type="button"
        :aria-expanded="form?.kind === 'create'"
        @click="settings.startCreate()"
      >
        {{ t('create') }}
      </button>
      <WebhookForm
        v-if="form?.kind === 'create'"
        :settings="settings"
      />
      <WebhookSecret
        v-if="issued"
        :settings="settings"
      />
      <!-- A failure interrupts (`alert` is implicitly assertive); good news waits its turn as a polite status. Focus rests here when the button pressed went with the action. -->
      <p
        v-if="message"
        data-webhooks="message"
        tabindex="-1"
        :data-tone="message.ok ? 'ok' : 'error'"
        :role="message.ok ? 'status' : 'alert'"
        :aria-live="message.ok ? 'polite' : undefined"
      >
        {{ message.text }}
      </p>
      <p
        v-if="webhooks.webhooks.value?.length === 0"
        data-webhooks="empty"
        role="status"
      >
        {{ t('empty') }}
      </p>
      <ul
        v-else
        data-webhooks="list"
      >
        <template
          v-for="entry in webhooks.webhooks.value"
          :key="entry.id"
        >
          <VNodes
            v-if="slots.webhook"
            :nodes="slots.webhook({ settings, entry }) as never"
          />
          <WebhookRow
            v-else
            :settings="settings"
            :entry="entry"
          />
        </template>
      </ul>
    </template>
  </section>
</template>

<style src="./WebhookSettings.css"></style>
