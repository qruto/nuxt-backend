// The options of each domain, as `defineBackend` takes them under the
// domain's key: the domain's own options without the dependencies the
// package hands over itself. Each import path names its domain's.

import type { SetupAccessOptions } from '../access/index.js'
import type { SetupWaitlistOptions } from '../access/waitlist/index.js'
import type { SetupAiConfig } from '../ai/config.js'
import type { SetupAccountOptions } from '../auth/account/index.js'
import type { SetupAdminOptions } from '../auth/admin/index.js'
import type { AdminPluginOptions, SetupAuthOptions } from '../auth/types.js'
import type { SetupReferralsOptions } from '../billing/referrals/index.js'
import type { SetupBillingConfig } from '../billing/types/setup.js'
import type { SetupStorageOptions } from '../data/storage.js'
import type { SetupEmailOptions } from '../email/index.js'
import type { SetupNotificationsOptions } from '../email/notifications/index.js'
import type { SetupAuditOptions } from '../events/index.js'
import type { RegisteredDataModel } from './register.js'

/** Sign-in, the `auth` key of `defineBackend`: methods, gates, workspaces. */
export interface AuthOptions extends Omit<SetupAuthOptions<RegisteredDataModel>, 'paths' | 'email' | 'rateLimiter' | 'audit' | 'account' | 'access' | 'onUserCreated' | 'onWorkspaceCreated' | 'onWorkspaceDeleted' | 'onMemberAdded' | 'onMemberRemoved' | 'ownerChanged' | 'roles' | 'admin'> {
  /** Better Auth's admin plugin: ban, impersonation, access control. Its administrators are the `admin` key's `adminRoles` and `adminUserIds`. */
  admin?: Omit<NonNullable<AdminPluginOptions>, 'adminRoles' | 'adminUserIds'>
}

/** Account data, the `account` key of `defineBackend`: export, erasure, consents. */
export type AccountOptions = Omit<SetupAccountOptions, 'audit' | 'billing' | 'email' | 'paths' | 'rateLimiter' | 'leaveRooms' | 'onUserDeleted'>

/** The admin console, the `admin` key of `defineBackend`. With `reports`, the content duties: the report functions exist once it is set. */
export type AdminOptions = Omit<SetupAdminOptions<RegisteredDataModel>, 'audit' | 'email' | 'paths' | 'rateLimiter'>

/**
 * Email, the `email` key of `defineBackend`: templates, topics, the theme.
 * Its administrators, like every domain's, are the `admin` key's `adminRoles` and `adminUserIds`.
 */
export type EmailOptions = Omit<SetupEmailOptions, 'paths' | 'brand' | 'labels' | 'audit' | 'onEvent' | 'rateLimiter' | 'adminRoles' | 'adminUserIds'>

/** Notifications, the `notifications` key of `defineBackend`: which events notify, and on which channels. */
export type NotificationsOptions = Omit<SetupNotificationsOptions, 'email' | 'paths' | 'rateLimiter'>

/** The event trail, the `events` key of `defineBackend`. */
export type EventsOptions = Omit<SetupAuditOptions, 'notifications' | 'onEvent' | 'rateLimiter' | 'adminRoles' | 'adminUserIds'>

/** Files, the `storage` key of `defineBackend`: accepted types, sizes, quotas. */
export type StorageOptions = Omit<SetupStorageOptions, 'billing' | 'rateLimiter'>

/** Plans, credits and checkout, the `billing` key of `defineBackend`: the catalog, who pays, gifts, the lifecycle. */
export type BillingOptions = Omit<SetupBillingConfig, 'email' | 'audit' | 'paths' | 'hooks' | 'rateLimiter' | 'adminRoles' | 'adminUserIds'>

/** The referral program, the `referrals` key of `defineBackend`. Needs `billing` beside it. */
export type ReferralsOptions = Omit<SetupReferralsOptions, 'billing'>

/** AI, the `ai` key of `defineBackend`. Needs `billing` beside it. */
export type AiOptions = Omit<SetupAiConfig, 'audit' | 'billing' | 'hooks' | 'rateLimiter' | 'adminRoles' | 'adminUserIds'>

/** Launch phases, invites and the waitlist, the `access` key of `defineBackend`. */
export interface AccessOptions extends Omit<SetupAccessOptions, 'audit' | 'email' | 'paths' | 'rateLimiter' | 'referrals' | 'waitlist' | 'workspaceLinks' | 'adminRoles' | 'adminUserIds'> {
  /** The waitlist of the `early-access` phase: the rule its line runs on, and the questions asked beside the address. */
  waitlist?: NonNullable<SetupAccessOptions['waitlist']> & Pick<SetupWaitlistOptions, 'questions'>
}
