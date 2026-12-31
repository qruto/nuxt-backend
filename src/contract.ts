/**
 * The deployed-function contract between the packaged composables and the
 * scaffolded `backend/` files, keyed by function module (file basename).
 *
 * Composables and the packaged components (`<BillingCheckoutLink>` and
 * `<BillingPortalLink>` among them) bind to these namespaces by name
 * (`useBackendNamespace`), so a renamed file or a trimmed export degrades
 * reads to silent undefineds.
 * `nuxt-backend doctor` verifies every name here against the deployment's
 * function specs, and a unit test pins the map to the scaffold templates so
 * contract and scaffold can never drift apart.
 *
 * The public form of this contract is STABILITY.md's scaffold promise; the
 * map itself is doctor plumbing, not an import surface.
 *
 * @internal
 */
export const REQUIRED_FUNCTION_EXPORTS = {
  auth: ['getAuthUser', 'authConfig', 'updateProfile', 'listSessions', 'revokeSession', 'listSignInAlerts', 'getWorkspaces', 'getInviteLink', 'createInviteLink', 'revokeInviteLink', 'previewInviteLink', 'joinWorkspace', 'transferWorkspace', 'listWorkspaceRoles', 'createWorkspaceRole', 'updateWorkspaceRole', 'deleteWorkspaceRole'],
  billing: [
    'getBilling',
    'getPricing',
    'createCheckout',
    'createPortal',
    'createGiftCheckout',
    'getFeatures',
    'getCredits',
    'syncEntitlements',
    'startFreePlan',
    'handOverCustomer',
    'listGifts',
    'claimGift',
    'resendGift',
    'changeGiftRecipient',
    'rescheduleGift',
    'cancelGift',
    'runGiftSweep',
    'runBillingEffects',
    'changePlan',
    'cancelSubscription',
    'getCancelFlow',
    'acceptSaveOffer',
    'getWithdrawal',
    'withdraw',
    'uncancelSubscription',
    'cancelPlanChange',
    'pauseSubscription',
    'resumeSubscription',
    'listOrders',
    'getInvoiceUrl',
    'listUsageEvents',
    'refundOrder',
  ],
  email: ['getEmailStatus', 'previewEmails', 'sendEmailPreview', 'sendSequenceEmail', 'sweepSequence', 'getEmailPreferences', 'setEmailTopic', 'unsubscribeAllTopics', 'getEmailLink', 'unsubscribeByLink', 'confirmEmailTopic', 'recordTimeZone', 'syncEmail', 'listAnnouncements', 'dismissAnnouncement', 'getAdminAnnouncements', 'publishAnnouncement', 'endAnnouncement', 'previewAnnouncement', 'sendAnnouncement', 'cancelAnnouncement', 'listAdminSuppressions', 'liftSuppression'],
  audit: ['listActivity', 'listWorkspaceActivity', 'listAdminActivity', 'getActivation', 'dismissActivation', 'runHooks', 'resumeAfterRestore'],
  notifications: ['listNotifications', 'getUnreadCount', 'markNotificationsRead', 'getNotificationChannels', 'setNotificationChannel', 'getPushConfig', 'subscribePush', 'unsubscribePush', 'runDelivery'],
  account: ['exportAccountData', 'getAccountExport', 'runErasure', 'getConsents', 'getConsentTerms', 'grantConsent', 'withdrawConsent', 'chooseStorage', 'getAccountDeletion', 'cancelAccountDeletion', 'getOnboarding', 'completeOnboarding'],

  admin: ['listAdminUsers', 'getAdminUser', 'listAdminWorkspaces', 'getAdminWorkspace'],
  flags: ['getFlags', 'listAdminFlags', 'setFlag'],
  limits: ['getRateLimit'],
  webhooks: ['listAdminWebhooks', 'replayWebhook'],
} as const satisfies Record<string, readonly string[]>

/**
 * The contract paths a deployment lacks, given its function identifiers
 * (`module:name`): the lock's public functions, as `backend:<name>`.
 *
 * @internal
 */
export function missingContractFunctions(identifiers: ReadonlySet<string>, contract: readonly string[]): string[] {
  return contract.filter(path => !identifiers.has(path))
}
