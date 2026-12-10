import type { Policy } from './types'

/** What the scaffold's `billing.ts` exports (index.ts, `POLICIES`). */
export const billingPolicies: Record<string, Policy> = {
  // billing.ts: the workspace's billing. Reading it is for members; buying,
  // changing the plan and the provider's records are for whoever manages it;
  // the portal and the plan's lifecycle are a person's own.
  'backend:generateCheckoutLink': { access: 'manage', impersonation: 'refused', inputs: ['catalog', 'redirect', 'metadata', 'trial', 'discount'] },
  'backend:generateCustomerPortalUrl': { access: 'manage', impersonation: 'refused', inputs: ['redirect'] },
  'backend:getConfiguredProducts': { access: 'public', byDesign: 'The price list a pricing page shows signed-out visitors.' },
  'backend:getPricing': { access: 'public', byDesign: 'The plans and packs on sale, rendered on the server for signed-out visitors and crawlers alike: the same for everyone.' },
  'backend:listAllSubscriptions': { access: 'member' },
  // The purchaser pays at the provider's checkout, for someone else.
  'backend:giftCheckout': { access: 'authed', impersonation: 'refused', inputs: ['catalog', 'redirect', 'metadata'] },
  'backend:getCurrentSubscription': { access: 'member' },
  'backend:getFeatures': { access: 'member' },
  'backend:getCredits': { access: 'member' },
  'backend:getBillingAccess': { access: 'member' },
  'backend:getWithdrawal': { access: 'manage', impersonation: 'refused' },
  'backend:getCancelFlow': { access: 'manage', impersonation: 'refused' },
  'backend:syncEntitlements': { access: 'member' },
  'backend:getReceivedGifts': { access: 'authed' },
  'backend:claimGift': { access: 'authed', owned: true, impersonation: 'refused' },
  // The purchaser's side of a gift they sent: the sent list, and changes to a gift that is theirs. A cancel moves money.
  'backend:getSentGifts': { access: 'authed' },
  'backend:resendGift': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:changeGiftRecipient': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:rescheduleGift': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:cancelGift': { access: 'authed', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:getBillingConsole': { access: 'admin' },
  'backend:updateSubscription': { access: 'manage', owned: true, impersonation: 'refused', inputs: ['catalog'] },
  'backend:cancelSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:acceptSaveOffer': { access: 'manage', owned: 'provider', impersonation: 'refused' },
  'backend:withdraw': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:uncancelSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:cancelPendingChange': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:pauseSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:resumeSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:getOrders': { access: 'manage' },
  'backend:getInvoiceUrl': { access: 'manage', owned: 'provider' },
  'backend:getUsageHistory': { access: 'member' },
  'backend:refundOrder': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:getRevenue': { access: 'admin', impersonation: 'refused' },
}
