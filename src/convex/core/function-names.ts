// The packaged functions the package itself calls by name: a queue that runs
// its next page, a sweep the component's cron wakes, an erasure. An app
// deploys them all from `backend/backend.ts`, as `backend:<name>`.
//
// The names are live bindings, first under the module a domain's test fixture
// exports them from (`billing:startFreePlan`): `defineBackend` switches them
// before it builds a domain, and every reader is a factory or a handler, which
// runs after. The component tests that build one domain by itself are the
// only code that reads the first form.

/* eslint-disable import/no-mutable-exports -- `defineBackend` switches the names the single-domain tests read */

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
/**
 * The billing outbox's runner: the pipeline's mutation schedules it by its
 * handle when a delivery owed the app something, and it schedules itself
 * while effects are due.
 */
export let RUN_BILLING_EFFECTS_FUNCTION = 'billing:runBillingEffects'
/** The provider customer's part of a workspace's change of owner: the transfer queues it. */
export let HAND_OVER_CUSTOMER_FUNCTION = 'billing:handOverCustomer'
/** The referral sweep: the component's cron wakes it when a hold has ended. */
export let RUN_REFERRAL_SWEEP_FUNCTION = 'referrals:runReferralSweep'
/**
 * The account function that runs the providers' and the app's own part of
 * an erasure: an erasure starts it by this name.
 */
export let ERASE_ACCOUNT_FUNCTION = 'account:runErasure'
/** The email function a sequence's workflow sends its emails through. */
export let SEND_SEQUENCE_EMAIL_FUNCTION = 'email:sendSequenceEmail'
/** The email function that removes a sequence's finished runs: a sequence's send schedules it, and it schedules itself while someone is in the sequence. */
export let SWEEP_SEQUENCE_FUNCTION = 'email:sweepSequence'
/** The access function "Email them" schedules. */
export let ACCESS_INVITATION_FUNCTION = 'access:emailInvitations'
/** The function a decision over many reports schedules, to close the next batch of them. */
export let CLOSE_REPORTS_FUNCTION = 'admin:closeReports'
/** The function the component schedules a notification's email and push through. */
export let NOTIFICATION_DELIVERY_FUNCTION = 'notifications:runDelivery'

/** The function the audit trail schedules the app's `'event:recorded'` hook through. */
export let RUN_HOOKS_FUNCTION = 'events:runHooks'

/** The function the public report form files its notice through, in the app's own mutation. */
export let RECEIVE_NOTICE_FUNCTION = 'admin:receiveNotice'

/** The function `createApiKey` and `replaceApiKey` keep a new secret's hash through. */
export let STORE_API_KEY_FUNCTION = 'apiKeys:storeApiKey'
/** The function the API's route finds a request's key through. */
export let ADMIT_API_KEY_FUNCTION = 'apiKeys:admitApiKey'
/** The function a key's end is reminded of through, scheduled when the key gets it. */
export let REMIND_API_KEY_FUNCTION = 'apiKeys:remindOfApiKey'

/** The function a workspace hears through that an address of its webhooks went off: the component calls it by its handle. */
export let RECORD_WEBHOOK_OFF_FUNCTION = 'outgoing:recordWebhookOff'

/* eslint-enable import/no-mutable-exports */

/** Where the app exports a function the package calls by name, for a message about one that is missing: the star of `backend/backend.ts`. */
export function whereExported(name: string): string {
  return `backend/backend.ts must keep \`export * from 'nuxt-backend/api'\`, which exports ${name.slice(name.indexOf(':') + 1)} (\`${underBackend(name)}\`)`
}

/** A function's name as an app deploys it: `billing:startFreePlan` is `backend:startFreePlan`. */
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
  RUN_BILLING_EFFECTS_FUNCTION = underBackend(RUN_BILLING_EFFECTS_FUNCTION)
  HAND_OVER_CUSTOMER_FUNCTION = underBackend(HAND_OVER_CUSTOMER_FUNCTION)
  RUN_REFERRAL_SWEEP_FUNCTION = underBackend(RUN_REFERRAL_SWEEP_FUNCTION)
  ERASE_ACCOUNT_FUNCTION = underBackend(ERASE_ACCOUNT_FUNCTION)
  SEND_SEQUENCE_EMAIL_FUNCTION = underBackend(SEND_SEQUENCE_EMAIL_FUNCTION)
  SWEEP_SEQUENCE_FUNCTION = underBackend(SWEEP_SEQUENCE_FUNCTION)
  ACCESS_INVITATION_FUNCTION = underBackend(ACCESS_INVITATION_FUNCTION)
  CLOSE_REPORTS_FUNCTION = underBackend(CLOSE_REPORTS_FUNCTION)
  NOTIFICATION_DELIVERY_FUNCTION = underBackend(NOTIFICATION_DELIVERY_FUNCTION)
  RUN_HOOKS_FUNCTION = underBackend(RUN_HOOKS_FUNCTION)
  RECEIVE_NOTICE_FUNCTION = underBackend(RECEIVE_NOTICE_FUNCTION)
  STORE_API_KEY_FUNCTION = underBackend(STORE_API_KEY_FUNCTION)
  ADMIT_API_KEY_FUNCTION = underBackend(ADMIT_API_KEY_FUNCTION)
  REMIND_API_KEY_FUNCTION = underBackend(REMIND_API_KEY_FUNCTION)
  RECORD_WEBHOOK_OFF_FUNCTION = underBackend(RECORD_WEBHOOK_OFF_FUNCTION)
}
