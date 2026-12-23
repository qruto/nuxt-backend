import type { Policy } from './types'

/** What the scaffold's `notifications.ts` exports (index.ts, `POLICIES`). */
export const notificationsPolicies: Record<string, Policy> = {
  // notifications.ts: the account's inbox, its own and in person: an
  // administrator acting as the account reads and marks nothing of it.
  'backend:listNotifications': { access: 'authed', impersonation: 'refused' },
  'backend:getUnreadCount': { access: 'authed', impersonation: 'refused' },
  'backend:markNotificationsRead': { access: 'authed', impersonation: 'refused' },
  // The channels, kind by kind, and the devices web push reaches: the
  // account's own, in person. The public key is the app's, nothing of a person.
  'backend:getNotificationChannels': { access: 'authed', impersonation: 'refused' },
  'backend:setNotificationChannel': { access: 'authed', impersonation: 'refused' },
  'backend:subscribePush': { access: 'authed', impersonation: 'refused' },
  'backend:unsubscribePush': { access: 'authed', impersonation: 'refused' },
  'backend:getPushConfig': {
    access: 'public',
    byDesign: 'The web push public key: every browser that subscribes receives it, so it is public by design, and it says nothing about a person.',
  },
}
