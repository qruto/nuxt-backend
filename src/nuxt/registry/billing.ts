import type { Composable } from './shared'

// Billing: plans, credits and growth offers. The index (index.ts) registers
// what this file lists, in the order the module has always registered it.

/** Plans, credits, orders, gifts, withdrawal and referrals: everything the billing pages read. */
export const commerce: readonly Composable[] = [
  { name: 'useBilling', from: './runtime/billing/composables/use-billing' },
  { name: 'useFeatures', from: './runtime/billing/composables/use-features' },
  { name: 'useCredits', from: './runtime/billing/composables/use-credits' },
  { name: 'usePricing', from: './runtime/billing/composables/use-pricing' },
  { name: 'usePricingTable', from: './runtime/billing/composables/use-pricing-table' },
  { name: 'useWorkspaceBilling', from: './runtime/billing/components/workspace-billing' },
  { name: 'useCampaign', from: './runtime/billing/composables/use-campaign' },
  { name: 'useOrders', from: './runtime/billing/composables/use-orders' },
  { name: 'useUsage', from: './runtime/billing/composables/use-usage' },
  { name: 'useGifts', from: './runtime/billing/composables/use-gifts' },
  { name: 'useGiftList', from: './runtime/billing/composables/use-gift-list' },
  { name: 'useGiftForm', from: './runtime/billing/composables/use-gift-form' },
  { name: 'useWithdrawal', from: './runtime/billing/composables/use-withdrawal' },
  { name: 'useReferrals', from: './runtime/billing/composables/use-referrals' },
  { name: 'useReferralInvite', from: './runtime/billing/composables/use-referral-invite' },
  { name: 'useAdminReferrals', from: './runtime/billing/composables/use-admin-referrals' },
  { name: 'useBillingCheckoutLink', from: './runtime/billing/composables/use-billing-links' },
  { name: 'useBillingPortalLink', from: './runtime/billing/composables/use-billing-links' },
  { name: 'useUpgradePrompt', from: './runtime/billing/composables/use-upgrade-prompt' },
  { name: 'useCancelFlow', from: './runtime/billing/components/cancel-flow' },
  { name: 'useWithdrawalButton', from: './runtime/billing/components/withdrawal-button' },
]

/** An amount as the billing pages show it. */
export const format: readonly Composable[] = [
  { name: 'formatMoney', from: './runtime/core/utils/format' },
]
