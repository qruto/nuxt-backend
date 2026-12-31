/**
 * Sign-in, sessions, the account, workspaces and administration: the names of `nuxt-backend/auth`. The domain is wired by `defineBackend({ auth, account, admin })` (`nuxt-backend/server`).
 *
 * @module
 */
export { ACCOUNT_DATA_SOURCES } from '../auth/account/index.js'
export type { AccountDataSource, AccountDeletion, AccountErasureTarget, AccountExport, AccountExportStatus, Consents, ConsentTerms, Consent, Onboarding, CookieChoice } from '../auth/account/index.js'
export { IMPERSONATION_TTL } from '../auth/admin/index.js'
export type { AdminUser, AdminUserDetail, AdminUserPage, AdminWorkspace, AdminWorkspaceDetail, AdminWorkspacePage, WebhookDelivery, WebhookReplay } from '../auth/admin/index.js'
export type { BackendWorkspaces, InviteLink, InviteLinkOptions, InviteLinkPreview, Session, SignInAlert, WorkspaceCreateInput, WorkspaceInfo, WorkspaceInviteInput, WorkspaceOptions, WorkspacePerson } from '../auth/index.js'
export { RECENT_SIGN_IN_TTL, SENSITIVE_ACTIONS } from '../core/functions.js'
export type { SensitiveAction } from '../core/functions.js'
export type { AccountOptions, AdminOptions, AuthOptions } from '../core/options.js'
