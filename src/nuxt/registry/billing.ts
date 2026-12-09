import type { Composable } from './shared'

// Billing: plans, credits and growth offers. The index (index.ts) registers
// what this file lists, in the order the module has always registered it.

/** Plans, credits, orders, gifts, withdrawal and referrals: everything the billing pages read. */
export const commerce: readonly Composable[] = [
  { name: 'useBilling', from: './runtime/vue/composables/use-billing' },
  { name: 'useFeatures', from: './runtime/vue/composables/use-features' },
  { name: 'useCredits', from: './runtime/vue/composables/use-credits' },
  { name: 'usePricing', from: './runtime/vue/composables/use-pricing' },
  { name: 'usePlanChange', from: './runtime/vue/composables/use-plan-change' },
  { name: 'useBillingSection', from: './runtime/vue/composables/use-billing-section' },
  { name: 'useCampaign', from: './runtime/vue/composables/use-campaign' },
  { name: 'useOrders', from: './runtime/vue/composables/use-orders' },
  { name: 'useUsage', from: './runtime/vue/composables/use-usage' },
  { name: 'useGifts', from: './runtime/vue/composables/use-gifts' },
  { name: 'useGiftList', from: './runtime/vue/composables/use-gift-list' },
  { name: 'useGiftForm', from: './runtime/vue/composables/use-gift-form' },
  { name: 'useWithdrawal', from: './runtime/vue/composables/use-withdrawal' },
  { name: 'useReferrals', from: './runtime/vue/composables/use-referrals' },
  { name: 'useReferralInvite', from: './runtime/vue/composables/use-referral-invite' },
  { name: 'useReferralAdmin', from: './runtime/vue/composables/use-referral-admin' },
]

/** An amount as the billing pages show it. */
export const format: readonly Composable[] = [
  { name: 'formatBillingAmount', from: './runtime/vue/composables/billing-format' },
]
