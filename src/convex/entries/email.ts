/**
 * Email and notifications: the names of `nuxt-backend/email`. The domain is wired by `defineBackend({ email, notifications })` (`nuxt-backend/server`).
 *
 * @module
 */
export type { EmailSequenceStep } from '../data/workflows.js'
export { describeOrigin, formatPrice, html, linkBlocks, trustedHtml } from '../email/index.js'
export type { AdminAnnouncements, AppLabels, EmailBlock, EmailBroadcast, EmailContact, EmailLink, EmailMessage, EmailPreview, EmailRenderContext, EmailSegment, EmailStatus, EmailData, EmailTemplateName, EmailTemplates, EmailTheme, EmailTopic, EmailTopicPreference, EmailEvent, InboundMessage, AdminInbox, Announcement, RequestOrigin, SandboxMessage, SendEmailOptions, Suppression, SuppressionPage, Translate, TrustedHtml } from '../email/index.js'
export type { NotificationChannel, NotificationEmail, NotificationEmailContext, NotificationEmailMessage, NotificationEntry, NotificationKind, NotificationKindChoice, NotificationPage, NotificationType, PushConfig, UnreadCount } from '../email/notifications/index.js'
export type { EmailOptions, NotificationsOptions } from '../core/options.js'
