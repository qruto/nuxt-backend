// The packaged functions the package itself calls by name: a queue that runs
// its next page, a sweep the component's cron wakes, an erasure. A function
// is deployed under the module that exports it, so the name depends on the
// app's layout: one module per domain in the scaffolded one
// (`billing:startFreePlan`), the one namespace of `defineBackend` in the
// other (`backend:startFreePlan`).
//
// The names are live bindings: `defineBackend` switches them before it builds
// a domain, and every reader is inside a factory or a handler, which runs
// after. They become plain constants again once the scaffolded layout is
// gone and the first form with it.

/* eslint-disable import/no-mutable-exports -- the names follow the app's layout until one layout is left */

/**
 * The billing function that starts the catalog's free plan for one billing
 * entity: the queue runs it by this name.
 */
export let START_FREE_PLAN_FUNCTION = 'billing:startFreePlan'
/**
 * The entitlement resync: `nuxt-backend billing resync` runs it, and it
 * queues itself for each billing entity and each next page.
 */
export let RESYNC_ENTITLEMENTS_FUNCTION = 'billing:resyncEntitlements'
/**
 * The gift sweep: the component's cron wakes it, and a gift dated for later
 * is scheduled on it.
 */
export let RUN_GIFT_SWEEP_FUNCTION = 'billing:runGiftSweep'
/** The referral sweep: the component's cron wakes it when a hold has ended. */
export let RUN_REFERRAL_SWEEP_FUNCTION = 'referrals:runReferralSweep'
/**
 * The account function that runs the providers' and the app's own part of
 * an erasure: an erasure starts it by this name.
 */
export let ERASE_ACCOUNT_FUNCTION = 'account:eraseAccountData'
/** The access function "Email them" schedules. */
export let ACCESS_INVITATION_FUNCTION = 'access:emailInvitations'
/** The function the component schedules a notification's email and push through. */
export let NOTIFICATION_DELIVERY_FUNCTION = 'notifications:deliverNotification'

/* eslint-enable import/no-mutable-exports */

/** A function's name in the one namespace: `billing:startFreePlan` is `backend:startFreePlan`. */
function underBackend(name: string): string {
  return `backend:${name.slice(name.indexOf(':') + 1)}`
}

/**
 * Name every function above under `backend`. `defineBackend` calls it first:
 * the functions of an app it wires are all exports of `backend/backend.ts`.
 * Calling it again changes nothing.
 */
export function nameFunctionsUnderBackend(): void {
  START_FREE_PLAN_FUNCTION = underBackend(START_FREE_PLAN_FUNCTION)
  RESYNC_ENTITLEMENTS_FUNCTION = underBackend(RESYNC_ENTITLEMENTS_FUNCTION)
  RUN_GIFT_SWEEP_FUNCTION = underBackend(RUN_GIFT_SWEEP_FUNCTION)
  RUN_REFERRAL_SWEEP_FUNCTION = underBackend(RUN_REFERRAL_SWEEP_FUNCTION)
  ERASE_ACCOUNT_FUNCTION = underBackend(ERASE_ACCOUNT_FUNCTION)
  ACCESS_INVITATION_FUNCTION = underBackend(ACCESS_INVITATION_FUNCTION)
  NOTIFICATION_DELIVERY_FUNCTION = underBackend(NOTIFICATION_DELIVERY_FUNCTION)
}
