/**
 * Sign-in, sessions, the account, workspaces and administration: the names of `nuxt-backend/auth`. The domain is wired by `defineBackend({ auth, account, admin })` (`nuxt-backend/server`).
 *
 * @module
 */
export type { AccountDeletion, AccountErasureTarget, AccountExport, AccountExportStatus, Consents, ConsentTerms, Consent, Onboarding, CookieChoice } from '../auth/account/index.js'
export type { AdminUser, AdminUserDetail, AdminUserPage, AdminWorkspace, AdminWorkspaceDetail, AdminWorkspacePage, WebhookDelivery, WebhookReplay } from '../auth/admin/index.js'
export type { BackendWorkspaces, InviteLink, InviteLinkOptions, InviteLinkPreview, JoinedWorkspace, ReceivedInvitation, Session, SignInAlert, WorkspaceCreateInput, WorkspaceInfo, WorkspaceInvitation, WorkspaceInviteInput, WorkspaceMember, WorkspaceOptions, WorkspaceRole, WorkspaceRoles, WorkspacesView } from '../auth/index.js'
export { SENSITIVE_ACTIONS } from '../core/functions.js'
export type { SensitiveAction } from '../core/functions.js'
export type { RolePermission } from '../core/roles.js'
export type { AccountOptions, AdminOptions, AuthOptions } from '../core/options.js'
export type { AgentsOptions } from '../agents/index.js'
