/**
 * Sign-in, sessions, the account, workspaces and administration: the names of `nuxt-backend/auth`. The domain is wired by `defineBackend({ auth, account, admin })` (`nuxt-backend/server`).
 *
 * @module
 */
export { ACCOUNT_DATA_SOURCES } from '../auth/account/index.js'
export type { AccountDataSource, AccountDeletion, AccountErasureTarget, AccountExport, AccountExportStatus, Consents, ConsentTerms, Consent, Onboarding, CookieChoice } from '../auth/account/index.js'
export { IMPERSONATION_SESSION_SECONDS } from '../auth/admin/index.js'
export type { AdminUser, AdminUserDetail, AdminUserPage, AdminWorkspace, AdminWorkspaceDetail, AdminWorkspacePage, WebhookDelivery, WebhookReplay } from '../auth/admin/index.js'
/**
 * The auth layer's request error, re-exported so an app needs no direct
 * dependency on the auth library. Throw it from a hook the `auth` key passes
 * through (`authOptions.databaseHooks`, `authOptions.hooks`) to
 * refuse with a status and a message the client shows, not a bare 500:
 * `throw new APIError('BAD_REQUEST', { message: 'Invite a company address.' })`.
 * Add a catalog `code` and its fields to the body
 * (`{ code: 'invalid_input', field: 'email', message }`) and the client
 * reads it with `getBackendError` like the package's own refusals.
 */
export { APIError } from 'better-auth/api'
export type { AuthCreatedUser, AuthDeletedUser, Session, SignInAlert, WorkspaceCreatedEvent, WorkspaceHook, WorkspaceHookWorkspace, WorkspaceMemberEvent, WorkspaceOptions } from '../auth/index.js'
export { RECENT_SIGN_IN_TTL, SENSITIVE_ACTIONS } from '../core/functions.js'
export type { SensitiveAction } from '../core/functions.js'
export type { AccountOptions, AdminOptions, AuthOptions } from '../core/options.js'
