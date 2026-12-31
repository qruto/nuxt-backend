import type { Policy } from './types'

/** What the scaffold's `billing.ts` exports (index.ts, `POLICIES`). */
export const billingPolicies: Record<string, Policy> = {
  // billing.ts: the workspace's billing. Reading it is for members; buying,
  // changing the plan and the provider's records are for whoever manages it;
  // the portal and the plan's lifecycle are a person's own.
  'backend:createCheckout': { access: 'manage', impersonation: 'refused', inputs: ['catalog', 'redirect', 'metadata', 'trial', 'discount', 'consent'] },
  'backend:createPortal': { access: 'manage', impersonation: 'refused', inputs: ['redirect'] },
  'backend:getPricing': { access: 'public', byDesign: 'The plans and packs on sale, rendered on the server for signed-out visitors and crawlers alike: the same for everyone.' },
  // The purchaser pays at the provider's checkout, for someone else.
  'backend:createGiftCheckout': { access: 'authed', impersonation: 'refused', inputs: ['catalog', 'redirect', 'metadata'] },
  'backend:getBilling': { access: 'member' },
  'backend:getFeatures': { access: 'member' },
  'backend:getCredits': { access: 'member' },
  'backend:getWithdrawal': { access: 'manage', impersonation: 'refused' },
  'backend:getCancelFlow': { access: 'manage', impersonation: 'refused' },
  'backend:syncEntitlements': { access: 'member' },
  // The gifts addressed to the caller, and the ones they sent.
  'backend:listGifts': { access: 'authed' },
  'backend:claimGift': { access: 'authed', owned: true, impersonation: 'refused' },
  // The purchaser's side of a gift they sent: changes to a gift that is theirs. A cancel moves money.
  'backend:resendGift': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:changeGiftRecipient': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:rescheduleGift': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:cancelGift': { access: 'authed', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:getAdminBilling': { access: 'admin', impersonation: 'refused' },
  'backend:changePlan': { access: 'manage', owned: true, impersonation: 'refused', inputs: ['catalog'] },
  'backend:cancelSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:acceptSaveOffer': { access: 'manage', owned: 'provider', impersonation: 'refused' },
  'backend:withdraw': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:requestCancellation': {
    access: 'public',
    byDesign: 'The cancel page (§ 312k BGB) must work without a sign-in. It passes the bot check and the per-mailbox and deployment-wide limits, answers the same whether the address has an account or not, and ends a plan only with its period; the confirmation goes to that address, and says how to undo it.',
  },
  'backend:uncancelSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:cancelPlanChange': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:pauseSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:resumeSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:listOrders': { access: 'manage' },
  'backend:getInvoiceUrl': { access: 'manage', owned: true },
  'backend:listUsageEvents': { access: 'member' },
  'backend:refundOrder': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:getAdminRevenue': { access: 'admin', impersonation: 'refused' },
}
