<script setup lang="ts">
import { useNotificationInbox } from '../composables/use-notification-inbox'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import type { NotificationInboxSlots } from './notification-inbox'

/**
 * What the app told a person: a button with the unread count, and the list
 * it opens. The newest come first, opening a notification marks it read, and
 * the person can mark every one read or load older ones. Every event the
 * backend records about the person reaches it live, in the active language,
 * with no setup per kind. It renders nothing for a signed-out visitor, or
 * while an administrator acts as the account. To write your own markup, use
 * `useNotificationInbox` with its bindings.
 *
 * @example
 * ```vue
 * <header>
 *   <NotificationInbox />
 * </header>
 * ```
 */
defineOptions({ name: 'NotificationInbox' })

const props = defineProps<{
  /** Notifications per page, at most 50. Default 20. */
  limit?: number
  /** Copy for this inbox, over app config and the translations. */
  labels?: LabelGroupOverrides<'notifications'>
}>()

defineEmits({})
defineSlots<NotificationInboxSlots>()

const inbox = useNotificationInbox({ labels: () => props.labels, limit: () => props.limit })
const { notifications, state, bind } = inbox
const { t, errorMessage } = inbox.labels
</script>

<template>
  <div
    v-if="state !== 'refused'"
    data-backend
    v-bind="bind.root"
  >
    <NotificationInboxBell :inbox="inbox" />
    <div v-bind="bind.panel">
      <div data-notifications="header">
        <h2 v-bind="bind.heading">
          {{ t('listName') }}
        </h2>
        <button v-bind="bind.markAll">
          {{ state === 'pending' ? t('markingRead') : t('markAllRead') }}
        </button>
      </div>
      <p
        v-if="state === 'loading'"
        v-bind="bind.loading"
      >
        {{ t('loadingInbox') }}
      </p>
      <p
        v-if="notifications.error.value"
        v-bind="bind.error"
      >
        {{ errorMessage(notifications.error.value) }}
      </p>
      <ul
        v-if="notifications.items.value.length > 0"
        v-bind="bind.list"
      >
        <template
          v-for="notification in notifications.items.value"
          :key="notification.id"
        >
          <slot
            name="notification"
            :notification="notification"
            :mark-read="() => notifications.markRead([notification.id])"
          >
            <NotificationInboxItem
              :inbox="inbox"
              :notification="notification"
            />
          </slot>
        </template>
      </ul>
      <slot
        v-else-if="state === 'empty'"
        name="empty"
      >
        <p v-bind="bind.empty">
          {{ t('emptyInbox') }}
        </p>
      </slot>
      <button
        v-if="notifications.hasMore.value"
        v-bind="bind.more"
      >
        {{ t('loadMore') }}
      </button>
    </div>
  </div>
</template>

<style src="./NotificationInbox.css"></style>
