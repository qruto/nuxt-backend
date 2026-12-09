import type { Policy } from './types'

/** What the scaffold's `notifications.ts` exports (index.ts, `POLICIES`). */
export const notificationsPolicies: Record<string, Policy> = {
  // notifications.ts: the account's inbox, its own and in person: an
  // administrator acting as the account reads and marks nothing of it.
  'notifications:listNotifications': { access: 'authed', impersonation: 'refused' },
  'notifications:getUnreadCount': { access: 'authed', impersonation: 'refused' },
  'notifications:markNotificationsRead': { access: 'authed', impersonation: 'refused' },
  // The channels, kind by kind, and the devices web push reaches: the
  // account's own, in person. The public key is the app's, nothing of a person.
  'notifications:getNotificationChannels': { access: 'authed', impersonation: 'refused' },
  'notifications:setNotificationChannel': { access: 'authed', impersonation: 'refused' },
  'notifications:subscribePush': { access: 'authed', impersonation: 'refused' },
  'notifications:unsubscribePush': { access: 'authed', impersonation: 'refused' },
  'notifications:getPushConfig': {
    access: 'public',
    byDesign: 'The web push public key: every browser that subscribes receives it, so it is public by design, and it says nothing about a person.',
  },
}
