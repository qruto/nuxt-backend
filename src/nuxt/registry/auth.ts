import { join } from 'node:path'
import { addImports, addRouteMiddleware, addServerImports, addTypeTemplate, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { logger } from '../logger'
import { protectGuardedPages } from '../pages'
import { type Composable, resolveBaseServerRuntime, slashed } from './shared'

// Auth: sign-in, the account and its security, launch access, and the page
// guard. The index (index.ts) registers what this file lists, in the order
// the module has always registered it.

/**
 * `useAuth`, this package's session service over the base module's: first of
 * every composable, and only in Better Auth mode, since it reads Better
 * Auth's session.
 */
export function registerSession(resolver: Resolver): void {
  addImports({
    name: 'useAuth',
    from: resolver.resolve('./runtime/auth/composables/use-auth'),
  })
}

/** The Nitro `backendAuth`, in Better Auth mode only, like `useAuth`. */
export function registerBackendAuth(resolver: Resolver): void {
  // Nitro-side neutral name for the base module's `convexBetterAuthNuxt(event)`
  // service: the same service, its calls reported to the monitoring layer
  // when they fail (tagged with the function they ran). Registered only
  // when the base runtime it wraps is on disk.
  const serverRuntime = resolveBaseServerRuntime()
  if (serverRuntime) {
    addServerImports([
      { name: 'backendAuth', from: resolver.resolve('./runtime/server/monitoring/backend-calls') },
    ])
  }
  else {
    logger.warn(
      '`backendAuth` auto-import unavailable — could not locate the nuxt-convex-module server runtime '
      + '(neither its `./better-auth/server` export nor a stub-linked src/). Reinstall nuxt-convex-module, '
      + 'or import `convexBetterAuthNuxt` from `nuxt-convex-module/better-auth/server` directly.',
    )
  }
}

/** Signing in, the address behind the account, and the workspace it acts in. */
export const signIn: readonly Composable[] = [
  { name: 'useLoginFlow', from: './runtime/auth/composables/use-login-flow' },
  { name: 'useEmailChange', from: './runtime/auth/composables/use-email-change' },
  { name: 'useWorkspace', from: './runtime/auth/composables/use-workspace' },
]

/** Passkeys and the second factor. */
export const factors: readonly Composable[] = [
  { name: 'usePasskeys', from: './runtime/auth/composables/use-passkeys' },
  { name: 'useTwoFactor', from: './runtime/auth/composables/use-two-factor' },
]

/** The account's sessions, alerts, re-authentication, trail, data and consents, and the admin console. */
export const account: readonly Composable[] = [
  { name: 'useSessions', from: './runtime/auth/composables/use-sessions' },
  { name: 'useSignInAlerts', from: './runtime/auth/composables/use-sign-in-alerts' },
  { name: 'useReauthentication', from: './runtime/auth/composables/use-reauthentication' },
  { name: 'useAuditLog', from: './runtime/events/composables/use-audit-log' },
  { name: 'useAccount', from: './runtime/auth/composables/use-account' },
  { name: 'useConsents', from: './runtime/auth/composables/use-consents' },
  { name: 'useAdminDirectory', from: './runtime/auth/composables/use-admin-directory' },
]

/** Launch phases, invitations and the waitlist. */
export const access: readonly Composable[] = [
  { name: 'useAccessPhase', from: './runtime/access/composables/use-access' },
  { name: 'useInvite', from: './runtime/access/composables/use-access' },
  { name: 'useMemberTicket', from: './runtime/access/composables/use-access' },
  { name: 'useAdminAccess', from: './runtime/access/composables/use-access' },
  { name: 'useWaitlist', from: './runtime/access/composables/use-waitlist' },
  { name: 'useAdminWaitlist', from: './runtime/access/composables/use-admin-waitlist' },
]

/** The sign-in, account, workspace and admin components without their markup. */
export const views: readonly Composable[] = [
  { name: 'useAuthForm', from: './runtime/auth/composables/use-auth-form' },
  { name: 'useReauthenticateDialog', from: './runtime/auth/composables/use-reauthenticate-dialog' },
  { name: 'useConsentPrompt', from: './runtime/auth/composables/use-consent-prompt' },
  { name: 'useOnboardingFlow', from: './runtime/auth/composables/use-onboarding-flow' },
  { name: 'useAccountData', from: './runtime/auth/composables/use-account-data' },
  { name: 'useAcceptInvitation', from: './runtime/auth/composables/use-accept-invitation' },
  { name: 'useProfileSettings', from: './runtime/auth/composables/use-profile-settings' },
  { name: 'useSecuritySettings', from: './runtime/auth/composables/use-security-settings' },
  { name: 'useWorkspaceSettings', from: './runtime/auth/composables/use-workspace-settings' },
  { name: 'useAdminUsers', from: './runtime/auth/composables/use-admin-lists' },
  { name: 'useAdminWorkspaces', from: './runtime/auth/composables/use-admin-lists' },
]

/** Where sign-in returns to. */
export const returnPath: readonly Composable[] = [
  { name: 'useReturnPath', from: './runtime/auth/composables/use-return-path' },
]

/**
 * The page guard, `definePageMeta({ auth })`, the one way a page says who
 * may open it (`true`, or `{ role, workspace, feature, hidden }`):
 * a global route middleware, so a page's rules guard it with no middleware
 * named, and the `auth` key typed on every app's `PageMeta`. A page without
 * rules costs the guard one look at its meta. A guarded page's path is kept
 * out of caches (protectGuardedPages), and an app with no error page of its
 * own gets one that shows the 403 with `<AccessDenied>`.
 */
export function registerPageAccess(resolver: Resolver, nuxt: Nuxt): void {
  addRouteMiddleware({ name: 'backend-access', path: resolver.resolve('./runtime/middleware/page-access'), global: true })
  // The `PageMeta` augmentation lives beside the rules' type; a type of its
  // own here brings that file into the app's type program.
  addTypeTemplate({
    filename: 'types/nuxt-backend-page-access.d.ts',
    getContents: () => `export type { PageAccessRules } from ${JSON.stringify(slashed(resolver.resolve('./runtime/auth/utils/page-access')))}\n`,
  }, { nuxt: true })
  protectGuardedPages(nuxt)
  // Nuxt's own error page, the one it falls back to when neither the app nor
  // a layer has an `error.vue`: the module's renders the same for anything
  // but a 403. An `error.vue` the app adds later replaces it again.
  const nuxtErrorPage = slashed(join(nuxt.options.appDir, 'components/nuxt-error-page.vue'))
  nuxt.hook('app:resolve', (app) => {
    if (app.errorComponent && slashed(app.errorComponent) === nuxtErrorPage) app.errorComponent = resolver.resolve('./runtime/shell/components/ErrorPage.vue')
  })
}
