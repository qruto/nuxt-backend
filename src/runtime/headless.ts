// `#backend/headless`: the logic of each packaged component, for an app that
// draws its own. `usePricingTable` is all of `<PricingTable>` but its markup.
//
// What an app calls whatever it renders is auto-imported (`useBilling`,
// `usePricing`): one component's own composable is imported from here, so the
// two never stand side by side under names that read alike. A component whose
// logic is a domain composable already (`<WaitlistForm>` runs `useWaitlist`)
// has none here; src/ui/registry.ts names it.

// Sign-in and the account.
export { useAuthForm } from './auth/composables/use-auth-form'
export type { UseAuthFormOptions, UseAuthFormReturn } from './auth/composables/use-auth-form'
export { useReauthenticateDialog } from './auth/composables/use-reauthenticate-dialog'
export type { UseReauthenticateDialogOptions, UseReauthenticateDialogReturn } from './auth/composables/use-reauthenticate-dialog'
export { useConsentPrompt } from './auth/composables/use-consent-prompt'
export type { UseConsentPromptOptions, UseConsentPromptReturn } from './auth/composables/use-consent-prompt'
export { useOnboardingFlow } from './auth/composables/use-onboarding-flow'
export type { UseOnboardingFlowOptions, UseOnboardingFlowReturn } from './auth/composables/use-onboarding-flow'
export { useHowDidYouHear } from './events/composables/use-how-did-you-hear'
export type { HowDidYouHearApi, UseHowDidYouHearOptions, UseHowDidYouHearReturn } from './events/composables/use-how-did-you-hear'
export { useProfileSettings } from './auth/composables/use-profile-settings'
export type { UseProfileSettingsOptions, UseProfileSettingsReturn } from './auth/composables/use-profile-settings'
export { useSecuritySettings } from './auth/composables/use-security-settings'
export type { UseSecuritySettingsOptions, UseSecuritySettingsReturn } from './auth/composables/use-security-settings'
export { useAccountData } from './auth/composables/use-account-data'
export type { AccountDataSection, UseAccountDataOptions, UseAccountDataReturn } from './auth/composables/use-account-data'
export { useConnectApp } from './auth/composables/use-connect-app'
export type { ConnectAppApi, ConnectAppState, UseConnectAppOptions, UseConnectAppReturn } from './auth/composables/use-connect-app'

// Workspaces and the admin panel.
export { useWorkspaceSettings } from './auth/composables/use-workspace-settings'
export type { UseWorkspaceSettingsOptions, UseWorkspaceSettingsReturn } from './auth/composables/use-workspace-settings'
export { useApiKeySettings } from './auth/composables/use-api-key-settings'
export type { ApiKeyDraft, ApiKeyField, ApiKeyForm, IssuedApiKey, UseApiKeySettingsOptions, UseApiKeySettingsReturn } from './auth/composables/use-api-key-settings'
export { useWebhookSettings } from './auth/composables/use-webhook-settings'
export type { UseWebhookSettingsOptions, UseWebhookSettingsReturn, WebhookDraft, WebhookField, WebhookForm, WebhookState } from './auth/composables/use-webhook-settings'
export { useAcceptInvitation } from './auth/composables/use-accept-invitation'
export type { InvitationState, UseAcceptInvitationOptions, UseAcceptInvitationReturn } from './auth/composables/use-accept-invitation'
export { useJoinWorkspace } from './auth/composables/use-join-workspace'
export type { JoinWorkspaceState, UseJoinWorkspaceOptions, UseJoinWorkspaceReturn } from './auth/composables/use-join-workspace'
export { useAdminUsers, useAdminWorkspaces } from './auth/composables/use-admin-lists'
export type { BanLength, UseAdminUsersOptions, UseAdminUsersReturn, UseAdminWorkspacesOptions, UseAdminWorkspacesReturn } from './auth/composables/use-admin-lists'

// Billing.
export { usePricingTable } from './billing/composables/use-pricing-table'
export type { PricingBindings, PricingSuccessUrl, PricingSuccessUrls, UsePricingTableOptions, UsePricingTableReturn } from './billing/composables/use-pricing-table'
export { useWorkspaceBilling } from './billing/components/workspace-billing'
export type { BillingSection, BillingSectionContext, CancelPlanOptions, PlanChangeTarget, PlanState, PlanSwitch, PlanSwitchOption, UseWorkspaceBillingOptions, UseWorkspaceBillingReturn, WorkspaceBillingAction, WorkspaceBillingState } from './billing/components/workspace-billing'
export { useBillingCheckoutLink, useBillingPortalLink } from './billing/composables/use-billing-links'
export type { BillingCheckoutLinkOptions, UseBillingCheckoutLinkOptions, UseBillingCheckoutLinkReturn, UseBillingPortalLinkOptions, UseBillingPortalLinkReturn } from './billing/composables/use-billing-links'
export { useUpgradePrompt } from './billing/composables/use-upgrade-prompt'
export type { UseUpgradePromptOptions, UseUpgradePromptReturn } from './billing/composables/use-upgrade-prompt'
export { useCancelFlow } from './billing/components/cancel-flow'
export type { CancelFlowAction, CancelFlowSlots, CancelFlowStep, UseCancelFlowOptions, UseCancelFlowReturn } from './billing/components/cancel-flow'
export { useWithdrawalButton } from './billing/components/withdrawal-button'
export type { UseWithdrawalButtonOptions, UseWithdrawalButtonReturn } from './billing/components/withdrawal-button'
export { useGiftForm } from './billing/composables/use-gift-form'
export type { GiftChoice, GiftField, GiftKind, UseGiftFormOptions, UseGiftFormReturn } from './billing/composables/use-gift-form'
export { useGiftList } from './billing/composables/use-gift-list'
export type { GiftListState, ReceivedGiftView, SentGiftView, UseGiftListOptions, UseGiftListReturn } from './billing/composables/use-gift-list'

// Messages, files and generated content.
export { useNotificationInbox } from './email/composables/use-notification-inbox'
export type { NotificationInboxState, UseNotificationInboxOptions, UseNotificationInboxReturn } from './email/composables/use-notification-inbox'
export { useContactForm } from './email/composables/use-contact-form'
export type { ContactApiRefs, ContactField, ContactFormState, UseContactFormOptions, UseContactFormReturn } from './email/composables/use-contact-form'
export { useUploadField } from './data/composables/use-upload-field'
export type { UploadClaim, UploadFieldState, UseUploadFieldOptions, UseUploadFieldReturn } from './data/composables/use-upload-field'
export { useAiLabel } from './ai/composables/use-ai-label'
export type { JobProvenance, UseAiLabelOptions, UseAiLabelReturn } from './ai/composables/use-ai-label'

// The app's frame and the legal pages.
export { useAppShell } from './shell/composables/use-app-shell'
export type { AccountLink, PopoverDisclosure, ShellMessage, SwitcherWorkspace, UseAppShellOptions, UseAppShellReturn, UseWorkspaceSwitcherReturn } from './shell/composables/use-app-shell'
export { useGate } from './shell/composables/use-gate'
export type { GateContent, GateState, UseGateOptions, UseGateReturn } from './shell/composables/use-gate'
export { useBackendNotices } from './shell/composables/use-backend-notices'
export type { BackendNotice, UseBackendNoticesReturn } from './shell/composables/use-backend-notices'
export { useAccessDenied } from './shell/composables/use-access-denied'
export type { AccessDeniedReason, UseAccessDeniedOptions, UseAccessDeniedReturn } from './shell/composables/use-access-denied'
export { useConnectionStatus } from './data/composables/use-connection-status'
export type { ConnectionStatusState, UseConnectionStatusOptions, UseConnectionStatusReturn } from './data/composables/use-connection-status'
export { useLegalProcessors, useLegalStorage, useLegalDetail, useLegalVersion, useLegalContactPoints, useLegalModeration } from './shell/composables/use-legal'
export type { LegalContactPoint, LegalDetailField, LegalModerationTool, LegalProcessor, LegalStoredItem, UseLegalContactPointsOptions, UseLegalContactPointsReturn, UseLegalDetailReturn, UseLegalModerationReturn, UseLegalOptions, UseLegalProcessorsReturn, UseLegalReadState, UseLegalStorageReturn, UseLegalVersionReturn } from './shell/composables/use-legal'
