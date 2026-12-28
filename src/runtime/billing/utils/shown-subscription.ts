import type { SubscriptionTargetOptions, UseBillingReturn } from '../composables/use-billing'

/** The subscription the page shows, as an action names it: an account that holds several is asked which one is meant. */
export const shownSubscription = (billing: Pick<UseBillingReturn, 'subscription'>): SubscriptionTargetOptions => ({ subscriptionId: billing.subscription.value?.id })
