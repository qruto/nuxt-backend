import { createCheckoutFunctions } from './checkout.js'
import { BILLING_METERS, BILLING_SETTLE, BILLING_SOLD, BILLING_TO, createBillingContext } from './context.js'
import { createCredits } from './credits.js'
import { createCustomers } from './customers.js'
import { createCatalogDiscounts } from './discounts.js'
import { createEntitlements } from './entitlements.js'
import { createBillingErasure } from './erasure.js'
import { createFeatures } from './features.js'
import { createFreePlan } from './free-plan.js'
import { createBillingFunctions } from './functions.js'
import { createGifts } from './gifts.js'
import { createHandOver } from './hand-over.js'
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
import type { BillingDomain } from './types/surface.js'
import { createWelcomeCredits } from './welcome.js'

/**
 * The `billing` key of `defineBackend`: subscriptions, discounts, prepaid credits, and gift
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
 * // backend/backend.ts
 * export const backend = defineBackend({ billing: { catalog, products } })
 * ```
 */
export function setupBilling(
  components: BillingComponents,
  config: SetupBillingConfig,
): BillingDomain {
  // The type makes `email` required, but an import cycle hands it over as
  // `undefined` all the same. Left unchecked, that surfaces only when a paid
  // gift tries to send.
  if (typeof (config.email as Partial<SetupBillingConfig['email']> | undefined)?.sendTemplate !== 'function') {
    throw new TypeError(
      '[nuxt-backend] Billing sends its email through the backend\'s own email, and was given none. Build billing with `defineBackend({ billing })` in backend/backend.ts, which passes it.',
    )
  }
  const context = createBillingContext(components, config)
  const { adapter, resolveEntity, requireEntity } = context
  const rules = createPurchaseRules(context)
  const catalogDiscounts = createCatalogDiscounts(context)
  const customers = createCustomers(context, rules)
  const freePlan = createFreePlan(context, customers)
  const { ownerChanged, handOver } = createHandOver(context, customers, freePlan)
  const entitlements = createEntitlements(context)
  const { getCustomerState, forgetEntity } = entitlements
  const credits = createCredits(context, entitlements)
  const { reserveCredits, settleSpend, releaseSpend, spendCredits, refundCredits } = credits
  const subscriptions = createSubscriptions(context, freePlan, catalogDiscounts)
  const { discounts, applyDiscount, changePlan, cancelSubscription, uncancelSubscription, cancelPendingChange, pauseSubscription, resumeSubscription } = subscriptions
  const history = createHistory(context)
  const { getOrders, getInvoiceUrl, getUsageHistory, refundOrder, refund, settleAsk, mayArrive } = history
  const revenue = createRevenue(context)
  const pricing = createPricing(context, catalogDiscounts)
  const { getPricing } = pricing
  const quotas = createQuotas(context, pricing)
  const { getQuota, requireQuota, releaseQuota, plansAllowing } = quotas
  const gifts = createGifts(context, customers, rules, freePlan)
  const lifecycle = createLifecycle(context, subscriptions, catalogDiscounts, gifts.passes, freePlan, { refund, settleAsk, mayArrive })
  const rewards = createRewards(context, customers, rules, catalogDiscounts, gifts.passes)
  const welcome = createWelcomeCredits(context, credits, freePlan)
  freePlan.hooks.queueWelcome = welcome.queue
  freePlan.hooks.reverseTrial = gifts.passes.startReverseTrial
  freePlan.hooks.welcome = welcome.run
  const { createGiftCheckout, claimGift, listGifts, resendGift, changeGiftRecipient, rescheduleGift, cancelGift, runGiftSweep } = gifts
  const referralOrders = createReferralOrders(context, rewards)
  // The pipeline's route, its outbox runner, and the credit cycle the provider does not run.
  const ledgerEvents = createLedgerEvents(context, adapter, { entitlements, customers, freePlan, gifts, lifecycle, referralOrders, refund, hook: config.hooks?.['billing:event'] })
  const { createCheckout, checkout } = createCheckoutFunctions(context, rules, customers, freePlan, catalogDiscounts, lifecycle, ledgerEvents.askCheckout)
  const functions = createBillingFunctions(context, entitlements, subscriptions, history, customers, quotas, freePlan, lifecycle, revenue, ledgerEvents.finishCheckout, handOver)
  freePlan.hooks.localStart = ledgerEvents.cycle
  subscriptions.hooks.readAgain = ledgerEvents.readSubscription
  // A resync reads the subscriptions back from the provider before the plan.
  const { resyncEntitlements } = createResync(context, entitlements, ledgerEvents.rebuildSubscriptions)
  const { hasFeature, requireFeature, activePlans } = createFeatures(context, pricing)
  const { forgetAccount, exportAccount } = createBillingErasure(context, forgetEntity)

  const billing: BillingDomain = {
    api: {
      getBilling: functions.getBilling,
      getPricing,
      createCheckout,
      createPortal: functions.createPortal,
      createGiftCheckout,
      getFeatures: functions.getFeatures,
      getCredits: functions.getCredits,
      syncEntitlements: functions.syncEntitlements,
      startFreePlan: functions.startFreePlan,
      handOverCustomer: functions.handOverCustomer,
      resyncEntitlements,
      listGifts,
      claimGift,
      resendGift,
      changeGiftRecipient,
      rescheduleGift,
      cancelGift,
      runGiftSweep,
      runBillingEffects: ledgerEvents.runBillingEffects,
      getAdminBilling: functions.getAdminBilling,
      changePlan: functions.changePlan,
      cancelSubscription: functions.cancelSubscriptionFn,
      getCancelFlow: functions.getCancelFlow,
      acceptSaveOffer: functions.acceptSaveOfferFn,
      getWithdrawal: functions.getWithdrawal,
      withdraw: functions.withdrawFn,
      requestCancellation: functions.requestCancellation,
      uncancelSubscription: functions.uncancelSubscriptionFn,
      cancelPlanChange: functions.cancelPlanChange,
      pauseSubscription: functions.pauseSubscriptionFn,
      resumeSubscription: functions.resumeSubscriptionFn,
      listOrders: functions.listOrders,
      getInvoiceUrl: functions.getInvoiceUrlFn,
      listUsageEvents: functions.listUsageEvents,
      refundOrder: functions.refundOrderFn,
      getAdminRevenue: functions.getAdminRevenue,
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
    ownerChanged,
    deletionRefusal: freePlan.deletionRefusal,
    recordEvent: context.recordEvent,
    hasFeature,
    requireFeature,
    activePlans,
    getQuota,
    requireQuota,
    releaseQuota,
    plansAllowing,
    forgetEntity,
    forgetAccount,
    exportAccount,
    discounts,
    applyDiscount,
    changePlan,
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
  BILLING_SETTLE.set(billing, credits.closeSpend)
  BILLING_TO.set(billing, context.billTo)
  BILLING_SOLD.set(billing, context.sold)
  BILLING_REWARDS.set(billing, rewards)
  return billing
}
