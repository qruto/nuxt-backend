import type { Policy } from './types'

/** What the scaffold's `billing.ts` exports (index.ts, `POLICIES`). */
export const billingPolicies: Record<string, Policy> = {
  // billing.ts: the workspace's billing. Reading it is for members; buying,
  // changing the plan and the provider's records are for whoever manages it;
  // the portal and the plan's lifecycle are a person's own.
  'billing:generateCheckoutLink': { access: 'manage', impersonation: 'refused', inputs: ['catalog', 'redirect', 'metadata', 'trial', 'discount'] },
  'billing:generateCustomerPortalUrl': { access: 'manage', impersonation: 'refused', inputs: ['redirect'] },
  'billing:getConfiguredProducts': { access: 'public', byDesign: 'The price list a pricing page shows signed-out visitors.' },
  'billing:getPricing': { access: 'public', byDesign: 'The plans and packs on sale, rendered on the server for signed-out visitors and crawlers alike: the same for everyone.' },
  'billing:listAllSubscriptions': { access: 'member' },
  // The purchaser pays at the provider's checkout, for someone else.
  'billing:giftCheckout': { access: 'authed', impersonation: 'refused', inputs: ['catalog', 'redirect', 'metadata'] },
  'billing:getCurrentSubscription': { access: 'member' },
  'billing:getFeatures': { access: 'member' },
  'billing:getCredits': { access: 'member' },
  'billing:getBillingAccess': { access: 'member' },
  'billing:getWithdrawal': { access: 'manage', impersonation: 'refused' },
  'billing:getCancelFlow': { access: 'manage', impersonation: 'refused' },
  'billing:syncEntitlements': { access: 'member' },
  'billing:getReceivedGifts': { access: 'authed' },
  'billing:claimGift': { access: 'authed', owned: true, impersonation: 'refused' },
  // The purchaser's side of a gift they sent: the sent list, and changes to a gift that is theirs. A cancel moves money.
  'billing:getSentGifts': { access: 'authed' },
  'billing:resendGift': { access: 'authed', owned: true, impersonation: 'refused' },
  'billing:changeGiftRecipient': { access: 'authed', owned: true, impersonation: 'refused' },
  'billing:rescheduleGift': { access: 'authed', owned: true, impersonation: 'refused' },
  'billing:cancelGift': { access: 'authed', owned: true, impersonation: 'refused', recentSignIn: true },
  'billing:getBillingConsole': { access: 'admin' },
  'billing:updateSubscription': { access: 'manage', owned: true, impersonation: 'refused', inputs: ['catalog'] },
  'billing:cancelSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'billing:acceptSaveOffer': { access: 'manage', owned: 'provider', impersonation: 'refused' },
  'billing:withdraw': { access: 'manage', owned: true, impersonation: 'refused' },
  'billing:uncancelSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'billing:cancelPendingChange': { access: 'manage', owned: true, impersonation: 'refused' },
  'billing:pauseSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'billing:resumeSubscription': { access: 'manage', owned: true, impersonation: 'refused' },
  'billing:getOrders': { access: 'manage' },
  'billing:getInvoiceUrl': { access: 'manage', owned: 'provider' },
  'billing:getUsageHistory': { access: 'member' },
  'billing:refundOrder': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'billing:getRevenue': { access: 'admin', impersonation: 'refused' },
}
