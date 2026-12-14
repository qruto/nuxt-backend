import { queryGeneric } from 'convex/server'
import { createCheckout } from './checkout.js'
import { BILLING_METERS, BILLING_TO, createBillingContext } from './context.js'
import { createCredits } from './credits.js'
import { createCustomers } from './customers.js'
import { createCatalogDiscounts } from './discounts.js'
import { createEntitlements } from './entitlements.js'
import { createBillingErasure } from './erasure.js'
import { createFeatures } from './features.js'
import { createFreePlan } from './free-plan.js'
import { createBillingFunctions } from './functions.js'
import { createGifts } from './gifts.js'
import { createHistory } from './history.js'
import { createLedgerEvents } from './ledger-events.js'
import { createLifecycle } from './lifecycle.js'
import { createPricing } from './pricing.js'
import { createPurchaseRules } from './purchase.js'
import { createReferralOrders } from './referral-orders.js'
import { createResync } from './resync.js'
import { createRevenue } from './revenue.js'
import { createQuotas } from './quotas.js'
import { BILLING_REWARDS, createRewards } from './rewards.js'
import { createSubscriptions } from './subscriptions.js'
import type { BillingComponents, SetupBillingConfig } from './types/setup.js'
import type { Billing } from './types/surface.js'
import { createWelcomeCredits } from './welcome.js'

// The public types live in billing/types/, one file per concern, and are
// re-exported in declaration order. TypeDoc lists a page's symbols by
// declaring file, then position, so those files are named to sort in the
// order the API reference has always listed them in.
export type { BillingRateLimiter, ProrationBehavior, ClientProrationBehavior, CancellationReason, ProviderDiscount, ProviderSubscription, RefundReason } from './types/base.js'
export type {
  SubscriptionTarget,
  UpdateSubscriptionOptions,
  CancelSubscriptionOptions,
  PauseSubscriptionOptions,
  CurrentSubscriptions,
  OrdersOptions,
  BillingOrder,
  BillingPage,
  UsageHistoryOptions,
  UsageEvent,
  RefundOrderOptions,
  RefundRecord,
  DiscountListOptions,
  BillingDiscounts,
  ApplyDiscountOptions,
  CheckoutPrefill,
  CampaignAttribution,
  CheckoutTrial,
  CheckoutOptions,
  ServerCheckoutOptions,
  FeatureCheckOptions,
} from './types/options.js'
export type {
  BenefitKind,
  EntitlementBenefit,
  EntitlementMeter,
  CustomerEntitlements,
  CreditMeterConfig,
  BillingCatalogIds,
  CatalogPassIds,
  BillingCatalogDiscount,
  SpendCreditsEvent,
  SpendReservation,
  RefundCreditsEvent,
  GiftRecord,
  GiftTask,
  PricedCredits,
  PricedTrial,
  PricedPlanPrice,
  PricedPlan,
  PricedPlanGift,
  PricedGiftLength,
  PricedPack,
  PricedOffer,
  PricedPromotion,
  Pricing,
  QuotaUsage,
} from './types/records.js'
export type { SaveOfferTerms, BillingComponents, BillingEmail, BillingEntity, BillingAccessRule, BillingEntityCtx, BillingEventHook, BillingEvent, EntityProfile, SetupBillingConfig } from './types/setup.js'
export type { AccountBillingErasure, AccountBillingErasureInput, AccountBillingExport, AccountBillingRecord, Billing } from './types/surface.js'
export type { BillingAudit } from './activity.js'
export type { BillingLifecycle, CancelFlowState, CancelOutcome, BillingConsole, SaveOffer, SaveOfferRule, WithdrawalPeriod } from './types/lifecycle.js'
export type { MeterUsage, RevenueCancellations, RevenueInterval, RevenueMetric, RevenueOptions, RevenuePeriod, RevenueReport, RevenueValues } from './types/revenue.js'

// Catalog-as-code authoring surface (billing.catalog.ts / `billing sync`).
export { type BillingCatalog, type CatalogCreditGrant, type CatalogCurrencyPrices, type CatalogDiscount, type CatalogDiscountDuration, type CatalogDiscountProducts, type CatalogDiscountTerms, type CatalogFeature, type CatalogInterval, type CatalogMeter, type CatalogPack, type CatalogPackPrices, type CatalogPlan, type CatalogPlanCreditGrant, type CatalogPlanGift, type CatalogPlanPrices, type CatalogQuota, defineCatalog, type MeterUnit } from './catalog.js'
export { ALL_BILLING_EVENTS } from './events.js'

// The merchants of record billing sells through, and the digital-content
// consent a checkout records.
export {
  BILLING_CAPABILITIES,
  billingProviderName,
  consentFromMetadata,
  consentMetadata,
  DIGITAL_CONTENT_CONSENT_TEXT,
  DIGITAL_CONTENT_CONSENT_VERSION,
  ProviderHttpError,
  ProviderUnsupportedError,
  recordDigitalContentConsent,
} from './providers/index.js'
export type {
  BillingCapabilities,
  BillingProviderName,
  DigitalContentConsent,
  ProviderEnvironment,
} from './providers/index.js'
// The records the billing pipeline keeps on every provider, as the `billing:event` hook hears them.
export type { Order, OrderReason, PendingChange, Refund, Subscription, SubscriptionStatus } from './providers/records.js'
export type { BillingLaunch, BillingLaunchReason } from './launch.js'

// The referral program, set up in its own backend file beside billing.
export { setupReferrals } from './referrals/index.js'
export type { ClaimRefusal, DueReferral, ReferralCodeView, ReferralComponents, ReferralRefs, ReferralConsole, ReferralConsoleRow, ReferralConsoleRows, ReferralEntry, ReferralPreview, ReferralProgram, Referrals, ReferralsApi, ReferralsView, ReferredOffer, ReferrerOffer, SetupReferralsOptions, StoredTerms } from './referrals/index.js'
export type { ReferralCaps, ReferralRewards, ReferralState, ReferralTerms, ReferredReward, ReferrerReward } from './referrals/rules.js'

/**
 * Configure billing for subscriptions, discounts, prepaid credits, and gift
 * purchases — linked to your auth users and cached reactively inside the
 * `backend` component (so consumers add nothing to their own schema).
 *
 * Subscription / feature / credit reads return `null`/empty until the provider
 * has synced, so a mid-configuration deployment degrades gracefully; checkout /
 * portal / credit / discount operations need the required
 * `BILLING_ACCESS_TOKEN` env var.
 *
 * Billing follows the tenant: with the default `billTo: 'workspace'` the
 * active workspace owns the subscription and credits (every member shares
 * them); with `billTo: 'user'` each user is their own customer. Either way
 * the entity resolves from identity claims — zero wiring — unless
 * `resolveEntity` says otherwise.
 *
 * @example
 * ```ts
 * import { setupBilling } from 'nuxt-backend/billing'
 * import { components } from './_generated/api'
 * import { email } from './email'
 *
 * const billing = setupBilling(components, { email })
 *
 * export const {
 *   generateCheckoutLink, generateCustomerPortalUrl, getConfiguredProducts, getPricing, giftCheckout,
 *   getCurrentSubscription, getFeatures, getCredits, syncEntitlements,
 *   startFreePlan, resyncEntitlements, getReceivedGifts, claimGift,
 * } = billing.api
 * ```
 */
export function setupBilling(
  components: BillingComponents,
  config: SetupBillingConfig,
): Billing {
  // The type makes `email` required, but an import cycle hands it over as
  // `undefined` all the same: when `email.ts` is still evaluating as this
  // module reads it, its export is not set yet. Left unchecked, that
  // surfaces only when a paid gift tries to send.
  if (typeof (config.email as Partial<SetupBillingConfig['email']> | undefined)?.sendTemplate !== 'function') {
    throw new TypeError(
      '[nuxt-backend] setupBilling: `email` is not a setupEmail instance. Pass the app\'s, from email.ts: '
      + '`setupBilling(components, { email })`. If you already do, it was still undefined when billing.ts loaded — '
      + 'an import cycle runs through email.ts (say email.ts imports functions.ts, which imports billing.ts). Break the cycle so email.ts finishes loading first.',
    )
  }
  const context = createBillingContext(components, config)
  const { adapter, resolveEntity, requireEntity } = context
  const rules = createPurchaseRules(context)
  const catalogDiscounts = createCatalogDiscounts(context)
  const customers = createCustomers(context, rules)
  const freePlan = createFreePlan(context, customers)
  const entitlements = createEntitlements(context)
  const { getCustomerState, forgetEntity } = entitlements
  const credits = createCredits(context, entitlements)
  const { reserveCredits, settleSpend, releaseSpend, spendCredits, refundCredits } = credits
  const subscriptions = createSubscriptions(context, rules, freePlan, catalogDiscounts)
  const { discounts, applyDiscount, updateSubscription, cancelSubscription, uncancelSubscription, cancelPendingChange, pauseSubscription, resumeSubscription } = subscriptions
  const history = createHistory(context)
  const { getOrders, getInvoiceUrl, getUsageHistory, refundOrder } = history
  const revenue = createRevenue(context)
  const pricing = createPricing(context, catalogDiscounts)
  const { getPricing } = pricing
  const quotas = createQuotas(context, pricing)
  const { getQuota, requireQuota, releaseQuota, forgetQuotas, plansAllowing } = quotas
  const gifts = createGifts(context, customers, rules, freePlan)
  const lifecycle = createLifecycle(context, subscriptions, catalogDiscounts, gifts.passes, freePlan)
  const rewards = createRewards(context, customers, rules, catalogDiscounts, gifts.passes)
  const welcome = createWelcomeCredits(context, credits, entitlements, freePlan)
  freePlan.hooks.queueWelcome = welcome.queue
  freePlan.hooks.reverseTrial = gifts.passes.startReverseTrial
  freePlan.hooks.welcome = welcome.run
  const { giftCheckout, claimGift, getReceivedGifts, getSentGifts, resendGift, changeGiftRecipient, rescheduleGift, cancelGift, runGiftSweep } = gifts
  const referralOrders = createReferralOrders(context, rewards)
  // The pipeline's route, its outbox runner, and the credit cycle the provider does not run.
  const ledgerEvents = createLedgerEvents(context, adapter, { entitlements, customers, freePlan, gifts, lifecycle, referralOrders, hook: config.hooks?.['billing:event'] })
  const { generateCheckoutLink, checkout } = createCheckout(context, rules, customers, freePlan, catalogDiscounts, lifecycle, ledgerEvents.askCheckout)
  const functions = createBillingFunctions(context, entitlements, subscriptions, history, customers, quotas, freePlan, lifecycle, revenue, ledgerEvents.finishCheckout)
  freePlan.hooks.localStart = ledgerEvents.cycle
  // A resync reads the subscriptions back from the provider before the plan.
  const { resyncEntitlements } = createResync(context, entitlements, ledgerEvents.rebuildSubscriptions)
  // The catalog's products by key, as the ids in force name them.
  const getConfiguredProducts = queryGeneric({
    args: {},
    handler: async () => Object.fromEntries(Object.entries(adapter.ids.products ?? {}).map(([key, id]) => [key, adapter.products.find(row => row.id === id)])),
  }) as unknown as Billing['api']['getConfiguredProducts']
  const { hasFeature, requireFeature, activePlans } = createFeatures(context, pricing)
  // The counts first: they are found by the grants the cache still holds.
  const forgetBillingEntity: Billing['forgetEntity'] = async (ctx, userId) => {
    await forgetQuotas(ctx, userId)
    await forgetEntity(ctx, userId)
  }
  const { forgetAccount, exportAccount } = createBillingErasure(context, forgetBillingEntity)

  const billing: Billing = {
    api: {
      getConfiguredProducts,
      getPricing,
      listAllSubscriptions: functions.listAllSubscriptions,
      generateCheckoutLink,
      generateCustomerPortalUrl: functions.generateCustomerPortalUrl,
      giftCheckout,
      getCurrentSubscription: functions.getCurrentSubscription,
      getFeatures: functions.getFeatures,
      getCredits: functions.getCredits,
      getBillingAccess: functions.getBillingAccess,
      syncEntitlements: functions.syncEntitlements,
      startFreePlan: functions.startFreePlan,
      resyncEntitlements,
      getReceivedGifts,
      claimGift,
      getSentGifts,
      resendGift,
      changeGiftRecipient,
      rescheduleGift,
      cancelGift,
      runGiftSweep,
      runBillingEffects: ledgerEvents.runBillingEffects,
      getBillingConsole: functions.getBillingConsole,
      updateSubscription: functions.updateSubscriptionFn,
      cancelSubscription: functions.cancelSubscriptionFn,
      getCancelFlow: functions.getCancelFlow,
      acceptSaveOffer: functions.acceptSaveOfferFn,
      getWithdrawal: functions.getWithdrawal,
      withdraw: functions.withdrawFn,
      uncancelSubscription: functions.uncancelSubscriptionFn,
      cancelPendingChange: functions.cancelPendingChangeFn,
      pauseSubscription: functions.pauseSubscriptionFn,
      resumeSubscription: functions.resumeSubscriptionFn,
      getOrders: functions.getOrdersFn,
      getInvoiceUrl: functions.getInvoiceUrlFn,
      getUsageHistory: functions.getUsageHistoryFn,
      refundOrder: functions.refundOrderFn,
      getRevenue: functions.getRevenueFn,
    },
    webhookHandler: ledgerEvents.webhookHandler,
    getCustomerState,
    checkout,
    portal: customers.portal,
    spendCredits,
    refundCredits,
    reserveCredits,
    settleSpend,
    releaseSpend,
    resolveEntity,
    requireEntity,
    launch: context.launch,
    startFreePlan: freePlan.queue,
    entityCreated: freePlan.entityCreated,
    deletionRefusal: freePlan.deletionRefusal,
    recordEvent: context.recordEvent,
    hasFeature,
    requireFeature,
    activePlans,
    getQuota,
    requireQuota,
    releaseQuota,
    plansAllowing,
    forgetEntity: forgetBillingEntity,
    forgetAccount,
    exportAccount,
    discounts,
    applyDiscount,
    updateSubscription,
    cancelSubscription,
    uncancelSubscription,
    cancelPendingChange,
    pauseSubscription,
    resumeSubscription,
    getOrders,
    getInvoiceUrl,
    getUsageHistory,
    refundOrder,
  }
  BILLING_METERS.set(billing, context.resolveMeter)
  BILLING_TO.set(billing, context.billTo)
  BILLING_REWARDS.set(billing, rewards)
  return billing
}
