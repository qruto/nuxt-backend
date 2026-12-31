// `#backend/parts`: the props each part of the packaged UI receives. An app
// component named like a part (`app/components/PricingPlanCard.vue`)
// replaces it everywhere and receives the same props: the parent's headless
// composable and the item it renders. Parts emit nothing; they call the
// composable's actions.

import type { UseAccountReturn } from './auth/composables/use-account'
import type { UseTwoFactorReturn } from './auth/composables/use-two-factor'
import type { UseAppShellReturn } from './shell/composables/use-app-shell'
import type { UseAdminDirectoryReturn } from './auth/composables/use-admin-directory'
import type { AuditEntry } from './events/composables/use-audit-log'
import type { UseBillingReturn, Order, UsageEvent } from './billing/composables/use-billing'
import type { UseCreditsReturn } from './billing/composables/use-credits'
import type { UseCancelFlowReturn } from './billing/components/cancel-flow'
import type { SignInAlertsState } from './auth/components/account/security-alerts'
import type { UseEmailChangeReturn } from './auth/composables/use-email-change'
import type { UseEmailPreferencesReturn } from './email/composables/use-email-preferences'
import type { NotificationItem } from './email/composables/use-notifications'
import type { UseNotificationInboxReturn } from './email/composables/use-notification-inbox'
import type { UseLoginFlowReturn } from './auth/composables/use-login-flow'
import type { UseOnboardingReturn } from './auth/composables/use-onboarding'
import type { UsePasskeysReturn } from './auth/composables/use-passkeys'
import type { UsePricingTableReturn } from './billing/composables/use-pricing-table'
import type { UseReauthenticationReturn } from './auth/composables/use-reauthentication'
import type { UseSessionsReturn } from './auth/composables/use-sessions'
import type { UseWaitlistReturn } from './access/composables/use-waitlist'
import type { UseWorkspaceReturn } from './auth/composables/use-workspace'
import type { UsePermissionsReturn } from './auth/composables/use-permissions'
import type { UseWorkspaceInviteLinkReturn } from './auth/composables/use-workspace-invite-link'
import type { ApiKey } from './auth/composables/use-api-keys'
import type { UseApiKeySettingsReturn } from './auth/composables/use-api-key-settings'
import type { OutgoingDelivery, UseWebhookDeliveriesReturn } from './auth/composables/use-webhook-deliveries'
import type { UseWebhookSettingsReturn } from './auth/composables/use-webhook-settings'
import type { WebhookEndpoint } from './auth/composables/use-webhooks'
import type { UseWorkspaceRolesReturn } from './auth/composables/use-workspace-roles'
import type { ResolvedPack, ResolvedPlan } from './billing/components/pricing-table'
import type { AdminUserRow, AdminWorkspaceRow } from './auth/components/admin/admin'
import type { AcceptInvitationActionsContext } from './auth/components/workspaces/accept-invitation'

export type { ResolvedPack, ResolvedPlan } from './billing/components/pricing-table'

/** The parts of `<CancelFlow>`: `CancelFlowQuestion`, `CancelFlowOffer`, `CancelFlowConfirm` and `CancelFlowEnd`. */
export interface CancelFlowPartProps {
  /** The cancel flow `<CancelFlow>` runs: `useCancelFlow()`. */
  flow: UseCancelFlowReturn
}
export type CancelFlowQuestionProps = CancelFlowPartProps
export type CancelFlowOfferProps = CancelFlowPartProps
export type CancelFlowConfirmProps = CancelFlowPartProps
export type CancelFlowEndProps = CancelFlowPartProps

/** The sign-in parts of `<AuthForm>`: `AuthFormHeader`, `AuthFormChoose`, `AuthFormPasskey`, `AuthFormEmail`, `AuthFormCode`, `AuthFormRecover`, `AuthFormWaitlisted`, `AuthFormInviteCode`, `AuthFormAge`, `AuthFormTwoFactor`, `AuthFormUndeliverable`, `AuthFormPasskeyOffer`, `AuthFormAgreement`, `AuthFormError`. */
export interface AuthFormPartProps {
  /** The login flow `<AuthForm>` runs: `useLoginFlow()`, with its `bind`. */
  flow: UseLoginFlowReturn
}
export type AuthFormHeaderProps = AuthFormPartProps
export type AuthFormChooseProps = AuthFormPartProps
export type AuthFormPasskeyProps = AuthFormPartProps
export type AuthFormEmailProps = AuthFormPartProps
export type AuthFormCodeProps = AuthFormPartProps
export type AuthFormRecoverProps = AuthFormPartProps
export type AuthFormWaitlistedProps = AuthFormPartProps
export type AuthFormInviteCodeProps = AuthFormPartProps
export type AuthFormAgeProps = AuthFormPartProps
export type AuthFormTwoFactorProps = AuthFormPartProps
export type AuthFormUndeliverableProps = AuthFormPartProps
export type AuthFormPasskeyOfferProps = AuthFormPartProps
export type AuthFormAgreementProps = AuthFormPartProps
export type AuthFormErrorProps = AuthFormPartProps

/** The parts of `<WaitlistForm>`: `WaitlistJoin`, `WaitlistCode`, `WaitlistPlace` and `WaitlistShare`, which `WaitlistPlace` renders. The `/waitlist` page renders `WaitlistPlace` too. */
export interface WaitlistPartProps {
  /** The steps the form runs: `useWaitlist()`. Its `join` and `verify` are the form's, which also emit its events. */
  waitlist: UseWaitlistReturn
}
export type WaitlistJoinProps = WaitlistPartProps
export type WaitlistCodeProps = WaitlistPartProps
export type WaitlistPlaceProps = WaitlistPartProps
export type WaitlistShareProps = WaitlistPartProps

/** The parts of `<AppShell>`: `AccountMenu` and `WorkspaceSwitcher`. */
export interface AppShellPartProps {
  /** The shell the header reads: `useAppShell()`. `WorkspaceSwitcher` renders only while its `switcher` is set. */
  shell: UseAppShellReturn
}
export type AccountMenuProps = AppShellPartProps
export type WorkspaceSwitcherProps = AppShellPartProps

/** The steps of `<OnboardingFlow>`: `OnboardingProfile`, `OnboardingWorkspace`, `OnboardingTeammates` and `OnboardingPlan`. */
export interface OnboardingStepProps {
  /** The first run the flow runs: `useOnboarding()`. A step saves what it asks for, then calls its `next()` or `skip()`. */
  onboarding: UseOnboardingReturn
}
export type OnboardingProfileProps = OnboardingStepProps
export type OnboardingWorkspaceProps = OnboardingStepProps
export type OnboardingTeammatesProps = OnboardingStepProps
export type OnboardingPlanProps = OnboardingStepProps

/** The parts of `<ReauthenticateDialog>`: `ReauthenticatePasskey`, `ReauthenticateCode`, `ReauthenticateTwoFactor`. */
export interface ReauthenticatePartProps {
  /** The re-authentication the dialog runs: `useReauthentication()`. */
  flow: UseReauthenticationReturn
}
export type ReauthenticatePasskeyProps = ReauthenticatePartProps
export type ReauthenticateCodeProps = ReauthenticatePartProps
export type ReauthenticateTwoFactorProps = ReauthenticatePartProps

/** The pricing parts that render the whole table's state. */
export interface PricingPartProps {
  /** The pricing the table runs: `usePricingTable()`, with its `bind`. */
  pricing: UsePricingTableReturn
}
export type PricingPeriodSwitchProps = PricingPartProps
export type PricingCurrencySelectProps = PricingPartProps
export type PricingCancelConfirmProps = PricingPartProps
/** `PricingChangeConfirm`: a subscriber's switch to one plan's price, confirmed in one step. */
export interface PricingChangeConfirmProps extends PricingPartProps {
  /** The plan whose card asks: the group shows under it while it is open for its price. */
  plan: ResolvedPlan
}
/** `PricingPlanCard`: one plan. */
export interface PricingPlanCardProps extends PricingPartProps {
  /** The plan: its live pricing at the interval shown, joined with the app's copy. */
  plan: ResolvedPlan
}
/** `PricingPackCard`: one pack, of credits or of what it sells for good. */
export interface PricingPackCardProps extends PricingPartProps {
  /** The pack: its live pricing, joined with the app's copy. */
  pack: ResolvedPack
}
/** `PricingDigitalConsent`: the consent box of a purchase. */
export interface PricingDigitalConsentProps {
  /** Of a plan rather than a pack. */
  plan?: boolean
}

/** The profile parts that read the account: `ProfileIdentity`, `ProfileNameSection`, `ProfileLanguageSection`. */
export interface ProfilePartProps {
  /** `useAccount()`. */
  account: UseAccountReturn
}
export type ProfileIdentityProps = ProfilePartProps
export type ProfileNameSectionProps = ProfilePartProps
export type ProfileLanguageSectionProps = ProfilePartProps
/** `ProfileEmailSection`. */
export interface ProfileEmailSectionProps {
  /** `useEmailChange()`. */
  emailChange: UseEmailChangeReturn
}
/** `ProfilePreferencesSection`. */
export interface ProfilePreferencesSectionProps {
  /** `useEmailPreferences()`. */
  preferences: UseEmailPreferencesReturn
}
/** `SecurityPasskeys`. */
export interface SecurityPasskeysProps {
  /** `usePasskeys()`. */
  passkeys: UsePasskeysReturn
}
/** `SecurityTwoFactor`. */
export interface SecurityTwoFactorProps {
  /** `useTwoFactor()`. */
  twoFactor: UseTwoFactorReturn
}
/** `SecurityAlerts`. */
export interface SecurityAlertsProps {
  /** The account's latest sign-ins from a new device, live (`listSignInAlerts`). */
  alerts: SignInAlertsState
}
/** `SecuritySessions`. */
export interface SecuritySessionsProps {
  /** `useSessions()`. */
  sessions: UseSessionsReturn
}
/** `AccountExport` and `AccountDeletion`. */
export interface AccountPartProps {
  /** `useAccount()`. */
  account: UseAccountReturn
}
export type AccountExportProps = AccountPartProps
export type AccountDeletionProps = AccountPartProps

/** `WorkspaceList`. */
export interface WorkspaceListProps {
  /** `useWorkspace()`. */
  workspace: UseWorkspaceReturn
}
/** `WorkspaceMembers`. */
export interface WorkspaceMembersProps {
  /** `useWorkspace()`. */
  workspace: UseWorkspaceReturn
}
/** `WorkspaceInviteLink`. */
export interface WorkspaceInviteLinkProps {
  /** `useWorkspaceInviteLink()`. */
  inviteLink: UseWorkspaceInviteLinkReturn
}
/** `WorkspaceRoles`. */
export interface WorkspaceRolesProps {
  /** `useWorkspaceRoles()`. */
  roles: UseWorkspaceRolesReturn
  /** `usePermissions()`: nobody gives a role more than their own holds. */
  permissions: UsePermissionsReturn
}
/** `WorkspaceBilling`. */
export interface WorkspaceBillingProps {
  /** `useBilling()`. */
  billing: UseBillingReturn
}
/** `WorkspaceCredits`. */
export interface WorkspaceCreditsProps {
  /** `useCredits()`. */
  credits: UseCreditsReturn
}
/** The parts of `<ApiKeySettings>`: `ApiKeyRow`, `ApiKeyForm` and `ApiKeySecret`. */
export interface ApiKeySettingsPartProps {
  /** The keys, the open form and the actions: `useApiKeySettings()`. */
  settings: UseApiKeySettingsReturn
}
export type ApiKeyFormProps = ApiKeySettingsPartProps
export type ApiKeySecretProps = ApiKeySettingsPartProps
/** `ApiKeyRow`. */
export interface ApiKeyRowProps extends ApiKeySettingsPartProps {
  /** The key the row shows. */
  entry: ApiKey
}
/** The parts of `<WebhookSettings>`: `WebhookRow`, `WebhookForm`, `WebhookSecret`, `WebhookDeliveries` and `WebhookDelivery`. */
export interface WebhookSettingsPartProps {
  /** The webhooks, the open form and the actions: `useWebhookSettings()`. */
  settings: UseWebhookSettingsReturn
}
export type WebhookFormProps = WebhookSettingsPartProps
export type WebhookSecretProps = WebhookSettingsPartProps
/** `WebhookRow` and `WebhookDeliveries`. */
export interface WebhookRowProps extends WebhookSettingsPartProps {
  /** The webhook the part shows. */
  entry: WebhookEndpoint
}
export type WebhookDeliveriesProps = WebhookRowProps
/** `WebhookDelivery`, which emits `resend` to send the delivery again. */
export interface WebhookDeliveryProps extends WebhookRowProps {
  /** The delivery the part shows. */
  delivery: OutgoingDelivery
  /** What was sent to the webhook: `useWebhookDeliveries()`. */
  log: UseWebhookDeliveriesReturn
  /** Whether the delivery is being sent again. */
  sending: boolean
}
/** `AcceptInvitationActions`. */
export interface AcceptInvitationActionsProps {
  /** The invitation the page answers, and the actions that answer it. */
  invitation: AcceptInvitationActionsContext
}

/** `BillingHistoryOrder`. */
export interface BillingHistoryOrderProps {
  /** One past charge. */
  order: Order
}
/** `UsageHistoryEvent`. */
export interface UsageHistoryEventProps {
  /** One usage event. */
  event: UsageEvent
}
/** `AuditLogEvent`. */
export interface AuditLogEventProps {
  /** One entry of the activity trail. */
  event: AuditEntry
}

/** `AdminUsersTable` and `AdminWorkspacesTable`. */
export interface AdminTablePartProps {
  /** `useAdminDirectory()`. */
  admin: UseAdminDirectoryReturn
}
export type AdminUsersTableProps = AdminTablePartProps
export type AdminWorkspacesTableProps = AdminTablePartProps
/** `AdminUserDrawer`. */
export interface AdminUserDrawerProps extends AdminTablePartProps {
  /** The account the drawer shows. */
  user: AdminUserRow
}
/** `AdminWorkspaceDrawer`. */
export interface AdminWorkspaceDrawerProps extends AdminTablePartProps {
  /** The workspace the drawer shows. */
  workspace: AdminWorkspaceRow
}

/** The parts of `<NotificationInbox>`: `NotificationInboxBell`, the button, and `NotificationInboxItem`, one row. */
export interface NotificationInboxPartProps {
  /** The inbox `<NotificationInbox>` runs: `useNotificationInbox()`, with its `bind`. */
  inbox: UseNotificationInboxReturn
}
export type NotificationInboxBellProps = NotificationInboxPartProps
/** `NotificationInboxItem`. */
export interface NotificationInboxItemProps extends NotificationInboxPartProps {
  /** One notification, worded for the person reading it. */
  notification: NotificationItem
}
