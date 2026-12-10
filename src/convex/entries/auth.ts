/**
 * Sign-in, sessions, the account, workspaces and administration: the names of `nuxt-backend/auth`. The domain is wired by `defineBackend({ auth, account, admin })` (`nuxt-backend/server`).
 *
 * @module
 */
export { ACCOUNT_DATA_SOURCES } from '../auth/account/index.js'
export type { AccountConsentCtx, AccountDataRecord, AccountDataSource, AccountDataSourceKey, AccountDeletion, AccountErasureTarget, AccountExport, AccountExportPart, AccountExportStatus, AccountReadCtx, AccountWriteCtx, ConsentDeclaration, ConsentDeclarations, ConsentsView, ConsentTerms, ConsentView, ErasureAction, ErasureKey, OnboardingState, StorageChoice, StoragePurpose } from '../auth/account/index.js'
export { IMPERSONATION_SESSION_SECONDS } from '../auth/admin/index.js'
export type { AdminInvitation, AdminMembership, AdminSession, AdminUser, AdminUserDetail, AdminUserPage, AdminWorkspace, AdminWorkspaceDetail, AdminWorkspaceMember, AdminWorkspacePage, WebhookDeliveryRow, WebhookOutcome, WebhookReplay, WebhookService } from '../auth/admin/index.js'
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
export { storesLastSignInCookie } from '../auth/index.js'
export type { AdminPluginOptions, AuthCreatedUser, AuthDeletedUser, AuthMutationCtx, AuthRateLimitName, BackendPaths, CanSignIn, CanSignInInput, CanSignInPurpose, CanSignInVerdict, DeviceSession, OnUserCreated, OnUserDeleted, SignInAlert, WorkspaceCreatedEvent, WorkspaceHook, WorkspaceHookWorkspace, WorkspaceInviteInput, WorkspaceMemberEvent, WorkspaceOptions } from '../auth/index.js'
export { RECENT_SIGN_IN_SECONDS, SENSITIVE_ACTIONS } from '../core/functions.js'
export type { SensitiveAction, SensitiveLimit } from '../core/functions.js'
export type { AccountOptions, AdminOptions, AuthOptions } from '../core/options.js'
