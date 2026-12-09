import type { Composable } from './shared'

// Notifications: the in-app inbox, push and announcements. The index
// (index.ts) registers what this file lists, in the order the module has
// always registered it.

/** The in-app inbox. */
export const inbox: readonly Composable[] = [
  { name: 'useNotifications', from: './runtime/vue/composables/use-notifications' },
  { name: 'useNotificationInbox', from: './runtime/vue/composables/use-notification-inbox' },
]

/** Push on a device, the install prompt, and announcements. */
export const devices: readonly Composable[] = [
  { name: 'usePushSubscription', from: './runtime/vue/composables/use-push-subscription' },
  { name: 'useInstallPrompt', from: './runtime/vue/composables/use-install-prompt' },
  { name: 'useAnnouncements', from: './runtime/vue/composables/use-announcements' },
  { name: 'useAnnouncementsAdmin', from: './runtime/vue/composables/use-announcements' },
]
