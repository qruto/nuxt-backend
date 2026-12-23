import { paginationResultValidator } from 'convex/server'
import { v } from 'convex/values'
import { vPartyKind } from '../../components/backend/parties.js'
import { vEventData } from './rules.js'

// What the inbox's functions answer, shared by the component that reads the
// rows and the functions that hand them to the app.

/** A channel a notification goes out on. */
export const vNotificationChannel = v.union(v.literal('app'), v.literal('email'), v.literal('push'))

/** Someone a notification names: `you`, another account by its name, an administrator unnamed, the app, or an erased account. */
export const vNotificationParty = v.object({ kind: vPartyKind, name: v.union(v.string(), v.null()) })

/** One notification as the component reads it: the entry, before the billing entity is told from its workspace. */
export const vStoredNotification = v.object({
  id: v.string(),
  type: v.string(),
  at: v.number(),
  readAt: v.union(v.number(), v.null()),
  channels: v.array(v.string()),
  actor: vNotificationParty,
  workspace: v.union(v.object({ id: v.string(), name: v.union(v.string(), v.null()) }), v.null()),
  targetId: v.union(v.string(), v.null()),
  link: v.union(v.string(), v.null()),
  data: vEventData,
})

/** One notification as the inbox reads it, with whose plan, credits or gift a billing kind is about. */
export const vNotificationEntry = v.object({
  ...vStoredNotification.fields,
  entity: v.union(v.literal('account'), v.literal('workspace'), v.null()),
})

/** A page of the caller's notifications, newest first. */
export const vNotificationsPage = paginationResultValidator(vNotificationEntry)

/** The unread count: exact up to 99, then `more`. */
export const vUnreadCount = v.object({ count: v.number(), more: v.boolean() })

/** What marking read answers: how many changed, and whether more unread ones remain. */
export const vMarkedRead = v.object({ marked: v.number(), done: v.boolean() })

/** One kind on the profile: each channel it allows, on or off for the person. */
export const vNotificationKindChoice = v.object({
  type: v.string(),
  channels: v.array(v.object({ channel: vNotificationChannel, enabled: v.boolean() })),
})

/** The public key a device subscribes to web push with; `null` while push is off. */
export const vPushConfig = v.object({ publicKey: v.union(v.string(), v.null()) })
