// The packaged UI, as the module registers it, the stylesheet loads it and
// `nuxt-backend eject` copies it: one row per `.vue` file under
// src/runtime/<domain>/components/, each by the name an app sees it under.
//
// - A `component` is public: registered under its name, with a row in the
//   component contract (test/nuxt/component-contract.ts).
// - A `part` is one region of a component, registered under its own name
//   too, so an app component of the same name replaces it everywhere: the
//   parent renders it by name, and Nuxt resolves the name to the app's.
// - An `internal` file is a piece of a component or page, never registered.
//
// A file with rules of its own has its stylesheet beside it (`<Name>.css`,
// its rules inside `@layer nuxt-backend`), which it loads with
// `<style src>`, so the rules travel in its chunk. A capability the app
// does not use has its stylesheets emptied (src/nuxt/styles.ts).

/** The folder a file sits in, under src/runtime/. */
export type UiFolder
  = 'access/components'
    | 'ai/components'
    | 'auth/components'
    | 'auth/components/account'
    | 'auth/components/admin'
    | 'auth/components/workspaces'
    | 'billing/components'
    | 'core/components'
    | 'data/components'
    | 'email/components'
    | 'events/components'
    | 'shell/components'

/** What keeps a file's stylesheet: `auth` is every app's, `billing` an app with a billing catalog, `notifications` an app with an inbox (`backend/backend.ts`). */
export type UiCapability = 'auth' | 'billing' | 'notifications'

/** One packaged `.vue` file. */
export interface UiEntry {
  /** The name an app sees it under, and the file's name. */
  name: string
  folder: UiFolder
  kind: 'component' | 'part' | 'internal'
  capability: UiCapability
  /** A part's component. */
  parent?: string
  /** Registered lazily: its code is fetched when one first renders (src/nuxt/registry/ui.ts, `lazily`). */
  lazy?: true
  /** Registered globally, so Markdown in a Content page renders it by name (`::legal-processors`). */
  global?: true
  /**
   * The auto-imported composable a component's logic already is
   * (`<WaitlistForm>` runs `useWaitlist`). Every other component's own is
   * `use<ComponentName>`, from `#backend/headless`.
   */
  headless?: string
}

// A component and a part are written as one object, its `name` first: the
// shape the docs and the surface tests read every registered name in.
const component = (entry: Omit<UiEntry, 'kind'>): UiEntry => ({ ...entry, kind: 'component' })
const part = (entry: Omit<UiEntry, 'kind'>): UiEntry => ({ ...entry, kind: 'part' })
const internal = (name: string, folder: UiFolder, capability: UiCapability): UiEntry => ({ name, folder, kind: 'internal', capability })

/** Every packaged `.vue` file, components before their parts. */
export const UI_ENTRIES: readonly UiEntry[] = [
  component({ name: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormHeader', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormChoose', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormPasskey', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormEmail', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormCode', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormRecover', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormWaitlisted', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormInviteCode', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormAge', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormTwoFactor', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormUndeliverable', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormPasskeyOffer', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormAgreement', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'AuthFormError', parent: 'AuthForm', folder: 'auth/components', capability: 'auth' }),
  component({ name: 'WaitlistForm', folder: 'access/components', capability: 'auth', headless: 'useWaitlist' }),
  part({ name: 'WaitlistJoin', parent: 'WaitlistForm', folder: 'access/components', capability: 'auth' }),
  part({ name: 'WaitlistCode', parent: 'WaitlistForm', folder: 'access/components', capability: 'auth' }),
  part({ name: 'WaitlistPlace', parent: 'WaitlistForm', folder: 'access/components', capability: 'auth' }),
  part({ name: 'WaitlistShare', parent: 'WaitlistForm', folder: 'access/components', capability: 'auth' }),
  component({ name: 'ReauthenticateDialog', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'ReauthenticatePasskey', parent: 'ReauthenticateDialog', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'ReauthenticateCode', parent: 'ReauthenticateDialog', folder: 'auth/components', capability: 'auth' }),
  part({ name: 'ReauthenticateTwoFactor', parent: 'ReauthenticateDialog', folder: 'auth/components', capability: 'auth' }),

  component({ name: 'ProfileSettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'ProfileIdentity', parent: 'ProfileSettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'ProfileNameSection', parent: 'ProfileSettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'ProfileEmailSection', parent: 'ProfileSettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'ProfileLanguageSection', parent: 'ProfileSettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'ProfilePreferencesSection', parent: 'ProfileSettings', folder: 'auth/components/account', capability: 'auth' }),
  component({ name: 'SecuritySettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'SecurityPasskeys', parent: 'SecuritySettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'SecurityTwoFactor', parent: 'SecuritySettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'SecuritySessions', parent: 'SecuritySettings', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'SecurityAlerts', parent: 'SecuritySettings', folder: 'auth/components/account', capability: 'auth' }),
  component({ name: 'ConsentPrompt', folder: 'auth/components/account', capability: 'auth' }),
  component({ name: 'OnboardingFlow', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'OnboardingProfile', parent: 'OnboardingFlow', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'OnboardingWorkspace', parent: 'OnboardingFlow', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'OnboardingTeammates', parent: 'OnboardingFlow', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'OnboardingPlan', parent: 'OnboardingFlow', folder: 'auth/components/account', capability: 'auth' }),
  component({ name: 'ActivationChecklist', folder: 'events/components', capability: 'auth', headless: 'useActivation' }),
  component({ name: 'HowDidYouHear', folder: 'events/components', capability: 'auth' }),
  component({ name: 'ConnectApp', folder: 'auth/components/account', capability: 'auth' }),
  component({ name: 'ConnectedApps', folder: 'auth/components/account', capability: 'auth', headless: 'useConnectedApps' }),
  component({ name: 'AccountData', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'AccountExport', parent: 'AccountData', folder: 'auth/components/account', capability: 'auth' }),
  part({ name: 'AccountDeletion', parent: 'AccountData', folder: 'auth/components/account', capability: 'auth' }),

  component({ name: 'WorkspaceSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WorkspaceList', parent: 'WorkspaceSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WorkspaceMembers', parent: 'WorkspaceSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WorkspaceInviteLink', parent: 'WorkspaceSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WorkspaceRoles', parent: 'WorkspaceSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WorkspaceBilling', parent: 'WorkspaceSettings', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'WorkspaceCredits', parent: 'WorkspaceSettings', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'AcceptInvitation', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'AcceptInvitationActions', parent: 'AcceptInvitation', folder: 'auth/components/workspaces', capability: 'auth' }),
  component({ name: 'JoinWorkspace', folder: 'auth/components/workspaces', capability: 'auth' }),
  component({ name: 'ApiKeySettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'ApiKeyRow', parent: 'ApiKeySettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'ApiKeyForm', parent: 'ApiKeySettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'ApiKeySecret', parent: 'ApiKeySettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  component({ name: 'WebhookSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WebhookRow', parent: 'WebhookSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WebhookForm', parent: 'WebhookSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WebhookSecret', parent: 'WebhookSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WebhookDeliveries', parent: 'WebhookSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  part({ name: 'WebhookDelivery', parent: 'WebhookSettings', folder: 'auth/components/workspaces', capability: 'auth' }),
  component({ name: 'AuditLog', folder: 'events/components', capability: 'auth', headless: 'useAuditLog' }),
  part({ name: 'AuditLogEvent', parent: 'AuditLog', folder: 'events/components', capability: 'auth' }),

  component({ name: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingPeriodSwitch', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingCurrencySelect', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingPlanCard', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingPackCard', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingCancelConfirm', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingChangeConfirm', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingDigitalConsent', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'PricingEmailOptOut', parent: 'PricingTable', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'BillingCheckoutLink', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'BillingPortalLink', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'BillingHistory', folder: 'billing/components', capability: 'billing', headless: 'useOrders' }),
  part({ name: 'BillingHistoryOrder', parent: 'BillingHistory', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'UsageHistory', folder: 'billing/components', capability: 'billing', headless: 'useUsage' }),
  part({ name: 'UsageHistoryEvent', parent: 'UsageHistory', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'UpgradePrompt', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'CancelFlow', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'CancelFlowQuestion', parent: 'CancelFlow', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'CancelFlowOffer', parent: 'CancelFlow', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'CancelFlowConfirm', parent: 'CancelFlow', folder: 'billing/components', capability: 'billing' }),
  part({ name: 'CancelFlowEnd', parent: 'CancelFlow', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'WithdrawalButton', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'GiftForm', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'GiftList', folder: 'billing/components', capability: 'billing' }),
  component({ name: 'ReferralCard', folder: 'billing/components', capability: 'billing', headless: 'useReferrals' }),

  component({ name: 'AdminUsers', folder: 'auth/components/admin', capability: 'auth', lazy: true }),
  part({ name: 'AdminUsersTable', parent: 'AdminUsers', folder: 'auth/components/admin', capability: 'auth' }),
  part({ name: 'AdminUserDrawer', parent: 'AdminUsers', folder: 'auth/components/admin', capability: 'auth' }),
  component({ name: 'AdminWorkspaces', folder: 'auth/components/admin', capability: 'auth', lazy: true }),
  part({ name: 'AdminWorkspacesTable', parent: 'AdminWorkspaces', folder: 'auth/components/admin', capability: 'auth' }),
  part({ name: 'AdminWorkspaceDrawer', parent: 'AdminWorkspaces', folder: 'auth/components/admin', capability: 'auth' }),
  internal('AdminConsole', 'auth/components/admin', 'auth'),
  internal('AdminFlags', 'auth/components/admin', 'auth'),
  internal('AdminAccess', 'auth/components/admin', 'auth'),
  internal('AdminWaitlist', 'auth/components/admin', 'auth'),
  internal('AdminAnnouncements', 'auth/components/admin', 'auth'),
  internal('AdminCosts', 'auth/components/admin', 'auth'),
  internal('AdminAnalytics', 'auth/components/admin', 'auth'),
  internal('AdminInbox', 'auth/components/admin', 'auth'),
  internal('AdminReports', 'auth/components/admin', 'auth'),
  internal('AdminReferrals', 'auth/components/admin', 'auth'),
  internal('AdminBilling', 'auth/components/admin', 'auth'),
  internal('AdminQueue', 'auth/components/admin', 'auth'),
  internal('AdminWebhooks', 'auth/components/admin', 'auth'),
  internal('AdminSuppressions', 'auth/components/admin', 'auth'),
  internal('AdminSystem', 'auth/components/admin', 'auth'),
  internal('AdminModeration', 'auth/components/admin', 'auth'),

  component({ name: 'Gate', folder: 'shell/components', capability: 'auth' }),
  component({ name: 'BackendNotices', folder: 'shell/components', capability: 'auth' }),
  component({ name: 'AccessDenied', folder: 'shell/components', capability: 'auth' }),
  component({ name: 'ConnectionStatus', folder: 'data/components', capability: 'auth' }),
  component({ name: 'UploadField', folder: 'data/components', capability: 'auth' }),
  component({ name: 'NotificationInbox', folder: 'email/components', capability: 'notifications' }),
  part({ name: 'NotificationInboxBell', parent: 'NotificationInbox', folder: 'email/components', capability: 'notifications' }),
  part({ name: 'NotificationInboxItem', parent: 'NotificationInbox', folder: 'email/components', capability: 'notifications' }),
  component({ name: 'ContactForm', folder: 'email/components', capability: 'auth' }),
  component({ name: 'AppShell', folder: 'shell/components', capability: 'auth' }),
  part({ name: 'AccountMenu', parent: 'AppShell', folder: 'shell/components', capability: 'auth' }),
  part({ name: 'WorkspaceSwitcher', parent: 'AppShell', folder: 'shell/components', capability: 'auth' }),
  component({ name: 'AiLabel', folder: 'ai/components', capability: 'auth' }),
  // The legal pages' public parts, for a Content page of the app's: the tables read src/convex/auth/account/legal.ts, styled by LegalDocument.css.
  component({ name: 'LegalProcessors', folder: 'shell/components', capability: 'auth', global: true }),
  component({ name: 'LegalStorage', folder: 'shell/components', capability: 'auth', global: true }),
  component({ name: 'LegalDetail', folder: 'shell/components', capability: 'auth', global: true }),
  component({ name: 'LegalVersion', folder: 'shell/components', capability: 'auth', global: true }),
  component({ name: 'LegalContactPoints', folder: 'shell/components', capability: 'auth', global: true }),
  component({ name: 'LegalModeration', folder: 'shell/components', capability: 'auth', global: true }),
  internal('ErrorPage', 'shell/components', 'auth'),
  internal('AccessDeniedPage', 'shell/components', 'auth'),
  internal('UnavailablePage', 'shell/components', 'auth'),
  internal('PageFrame', 'shell/components', 'auth'),
]

/** The registered names: every component and part. */
export const REGISTERED_UI: readonly UiEntry[] = UI_ENTRIES.filter(entry => entry.kind !== 'internal')

/** The parts, in the order their components list them. */
export const UI_PARTS: readonly UiEntry[] = UI_ENTRIES.filter(entry => entry.kind === 'part')

/** A file's path under src/runtime/, without its extension: `billing/components/PricingPlanCard`. */
export function uiPath(entry: Pick<UiEntry, 'folder' | 'name'>): string {
  return `${entry.folder}/${entry.name}`
}

/** One entry by name, or `undefined`. */
export function uiEntry(name: string): UiEntry | undefined {
  return UI_ENTRIES.find(entry => entry.name === name)
}

/** The internals other files render, never registered: their stylesheets travel with their component's. */
export const UI_INTERNALS: readonly UiEntry[] = [
  internal('NoticeImpersonation', 'shell/components', 'auth'),
  internal('NoticeMaintenance', 'shell/components', 'auth'),
  internal('NoticeLowCredits', 'shell/components', 'billing'),
  internal('NoticeGift', 'shell/components', 'billing'),
  internal('NoticeAnnouncement', 'shell/components', 'auth'),
  internal('NoticePastDue', 'shell/components', 'billing'),
  internal('GiftReceived', 'billing/components', 'billing'),
  internal('GiftSent', 'billing/components', 'billing'),
  internal('GateQuota', 'shell/components', 'billing'),
  internal('ListPager', 'core/components', 'auth'),
  internal('ConfirmDialog', 'core/components', 'auth'),
  internal('FrameConnectionStatus', 'shell/components', 'auth'),
  internal('CancelConfirmGroup', 'billing/components', 'billing'),
  internal('FormerPlanNote', 'billing/components', 'billing'),
  internal('PlanChangeConfirmGroup', 'billing/components', 'billing'),
  internal('WorkspaceBillingSwitch', 'billing/components', 'billing'),
  internal('WorkspaceBillingPause', 'billing/components', 'billing'),
  internal('PricingPromotion', 'billing/components', 'billing'),
  internal('PagedList', 'core/components', 'auth'),
  internal('ListTail', 'core/components', 'auth'),
  internal('IssuedSecret', 'auth/components/workspaces', 'auth'),
  internal('FrameMain', 'shell/components', 'auth'),
  internal('AdminBillingRecords', 'auth/components/admin', 'auth'),
  internal('AdminListFrame', 'auth/components/admin', 'auth'),
  internal('AdminDrawerFrame', 'auth/components/admin', 'auth'),
  internal('AdminTabStatus', 'auth/components/admin', 'auth'),
  internal('AdminTabDialogs', 'auth/components/admin', 'auth'),
  internal('NoticeDeletion', 'shell/components', 'auth'),
  internal('WaitlistStatus', 'access/components', 'auth'),
  internal('InviteRedeem', 'access/components', 'auth'),
  internal('ReportNotice', 'ai/components', 'auth'),
  internal('ReportAppeal', 'ai/components', 'auth'),
  internal('LegalDocument', 'shell/components', 'auth'),
  internal('LegalDataMap', 'shell/components', 'auth'),
  internal('LegalCompany', 'shell/components', 'auth'),
  internal('ReferralLanding', 'billing/components', 'billing'),
  internal('CancelContract', 'billing/components', 'billing'),
  internal('ConsentPromptDialog', 'auth/components/account', 'auth'),
  internal('ConsentPromptItem', 'auth/components/account', 'auth'),
  internal('ConsentPromptAge', 'auth/components/account', 'auth'),
  internal('ConsentPromptStorage', 'auth/components/account', 'auth'),
  internal('OnboardingStepActions', 'auth/components/account', 'auth'),
  internal('KeepAccount', 'auth/components/account', 'auth'),
  internal('EmailUnsubscribe', 'email/components', 'auth'),
  internal('AdminAccessAdmissions', 'auth/components/admin', 'auth'),
  internal('AdminAccessAdmit', 'auth/components/admin', 'auth'),
  internal('AdminAccessCreate', 'auth/components/admin', 'auth'),
  internal('AdminAccessInvites', 'auth/components/admin', 'auth'),
  internal('AdminAccessMemberTickets', 'auth/components/admin', 'auth'),
  internal('AdminAccessPhase', 'auth/components/admin', 'auth'),
  internal('AdminAccessRevoke', 'auth/components/admin', 'auth'),
  internal('AdminAccessTable', 'auth/components/admin', 'auth'),
  internal('AdminWaitlistActions', 'auth/components/admin', 'auth'),
  internal('AdminWaitlistFilter', 'auth/components/admin', 'auth'),
  internal('AdminWaitlistSummary', 'auth/components/admin', 'auth'),
  internal('AdminWaitlistTable', 'auth/components/admin', 'auth'),
  internal('AdminAnnouncementsCompose', 'auth/components/admin', 'auth'),
  internal('AdminAnnouncementsItem', 'auth/components/admin', 'auth'),
  internal('AdminInboxMessage', 'auth/components/admin', 'auth'),
  internal('AdminReportsSubject', 'auth/components/admin', 'auth'),
  internal('AdminReportsNotice', 'auth/components/admin', 'auth'),
  internal('AdminReportsDecision', 'auth/components/admin', 'auth'),
  internal('AdminReportsAppeal', 'auth/components/admin', 'auth'),
  internal('AdminQueueControls', 'auth/components/admin', 'auth'),
  internal('AdminQueueJob', 'auth/components/admin', 'auth'),
  internal('AdminQueueJobs', 'auth/components/admin', 'auth'),
  internal('AdminQueueModels', 'auth/components/admin', 'auth'),
  internal('AdminQueueTier', 'auth/components/admin', 'auth'),
  internal('AdminQueueTiers', 'auth/components/admin', 'auth'),
  internal('AdminRevenue', 'auth/components/admin', 'billing'),
  internal('AdminChart', 'auth/components/admin', 'auth'),
  internal('AdminGrowth', 'auth/components/admin', 'auth'),
]

/**
 * The stylesheets every page loads, under src/runtime/, in load order: the
 * tokens first (they declare the layer order), then the rules every
 * component shares. Every other stylesheet travels with its component; the
 * admin family's (`auth/components/admin/admin.css`) with each admin file
 * that renders a `data-admin` hook.
 */
export const UI_SHARED_STYLES: ReadonlyArray<{ file: string }> = [
  { file: 'core/components/tokens.css' },
  { file: 'core/components/shared.css' },
]
