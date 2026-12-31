/**
 * Reference › Backend › Errors: one entry per code of the error catalog
 * (BACKEND_ERRORS in src/convex/core/errors.ts), each at its own anchor, which
 * `/e/<code>` lands on. The data fields and the status come from the
 * catalog, the label from the `errors` label group; how to handle a code is
 * written here, and a code added to the catalog needs its line.
 */
import { BACKEND_ERRORS } from '../../src/convex/core/errors.ts'
import { LABELS } from '../../src/convex/labels/index.ts'
import { blocks, code, table } from './markdown.mjs'

/** What to do about each code, in one line. */
const HANDLING = {
  unauthenticated: 'Show the message. If nobody is signed in, send the person to sign in, then retry.',
  forbidden: 'Show the message. `reason` says what would change the answer.',
  reauthentication_required: 'Ask the person to sign in again, then retry: `useReauthentication().withReauthentication(action)` does both.',
  no_workspace: 'Offer the workspace switcher, or create one.',
  rate_limited: 'Wait `retryAfter`, then retry. `limit` names the spent limit.',
  insufficient_credits: 'Offer a credit pack or a plan with more credits.',
  feature_required: 'Offer the plans in `plans`: `<UpgradePrompt :plans>` links to the first on the pricing page.',
  quota_exceeded: 'Say how many are used and what the limit is. Offer the plans in `plans`, or ask the person to remove one first.',
  invalid_input: 'Mark `field` and show the message.',
  not_ready: 'Don\'t offer a retry, because something has to happen first. `reason` says what (below).',
  unavailable: 'Retry later for `provider_refused`. For `refund_refused`, retry only once its cause is settled (its row below says what). Every other reason needs a fix on the deployment, and `reason` tells an operator what.',
}

/** What else a code's entry says, under its table. */
const NOTES = {
  unauthenticated: 'Better Auth answers some of its own refusals with 401 too. `getBackendError` reads those as this code. Better Auth\'s own message stays on the error a composable keeps as `cause`. A wrong password on a sign-in form is one: the person is already on the sign-in page and needs only a message.',
  reauthentication_required: 'A sensitive action was refused because the session\'s sign-in is too old. The package\'s own actions take a sign-in from the last ten minutes. These ask for a recent one:\n\n- an auth route of the [sensitive-action table](/docs/build/auth/access/step-up#which-actions-ask)\n- an admin write\n- a function of yours with `recentSignIn` or `requireRecentSignIn`\n\nSigning in again opens a new session. An agent\'s token and an administrator\'s visit never pass, and are refused as `forbidden` instead.',
  feature_required: 'Thrown when the billing entity\'s plan does not grant the feature, by `billing.requireFeature` and the `withFeature` tier of `backend.functions`. Both read the entitlement cache. `feature` is the catalog key that was asked for. `plans` lists the catalog keys of the plans on sale that include it, in pricing order, and is empty when none does.\n\nA caller who may not read the entity\'s billing at all is refused for that first. See [Feature gating](/docs/build/billing/subscriptions/feature-gating#the-refusal).',
  quota_exceeded: 'Experimental. Thrown when `amount` more of the `quota` do not fit what the billing entity\'s plan allows. `billing.requireQuota` throws it, and so do `storage.store` and `storage.claim` for the `quota` of `defineBackend({ storage })`. Nothing is counted for a refused call.\n\n- `quota` is the catalog key, or `files` or `bytes` for a storage quota set as a number.\n- `limit` is the most any grant allows, and `0` when none names the quota.\n- `used` is how many are counted.\n- `plans` lists the catalog keys of the plans on sale that allow `used + amount`, in pricing order. It is empty when none does.\n\nSee [Limit resources per plan](/docs/build/billing/subscriptions/feature-gating#when-a-quota-is-full).',
  insufficient_credits: 'With both amounts, the label reads "Not enough credits: {balance} left, {need} needed. Top up to continue." (`errors.insufficient_credits_amounts`).',
  invalid_input: 'A checkout, a gift checkout, a plan change and the portal refuse with this code what only the server may choose. See [What the server decides](/docs/build/billing/subscriptions/checkout#what-the-server-decides). They refuse:\n\n- a `plan` or a `pack` outside the catalog\n- an `interval` the plan has no price at\n- from server code, a product outside the catalog (`productIds`, `productId`), or a credit pack for a plan change\n- an `origin`, `successUrl` or `returnUrl` off the site\n- reserved `metadata` keys\n- a client\'s `trialInterval`, `trialIntervalCount` or `discountId`\n- a `trial` from server code that is not 1 to 30 days, given in days or weeks\n- a `discountCode` the provider does not accept\n\nA `discount` is refused with `field: \'discount\'`, and `billing.applyDiscount` refuses the same way. The reasons are:\n\n- It names no catalog promotion with a code, which are the ones a client may name.\n- It applies to none of the checkout\'s products.\n- It can no longer be redeemed.\n- The checkout names two discounts.\n\nThree helpers refuse a bad argument with it too. `billing.requireFeature` refuses an empty feature (`field: \'feature\'`). `billing.requireQuota` and `releaseQuota` refuse an empty quota (`field: \'quota\'`), or an `amount` that is not a whole number above zero (`field: \'amount\'`).',
}

/** The unit a field is counted in, where its name does not say. */
const UNITS = { retryAfter: 'ms' }

/** A code's data fields as the table shows them: `field?` when optional, with its unit. */
export function fieldsOf(errorCode) {
  return Object.entries(BACKEND_ERRORS[errorCode].data.fields)
    .map(([name, validator]) => `${code(`${name}${validator.isOptional === 'optional' ? '?' : ''}`)}${UNITS[name] ? ` (${UNITS[name]})` : ''}`)
    .join(', ')
}

/** One entry per code: its data, label, status and handling, then its notes. */
export function errorCodes() {
  return blocks(Object.entries(BACKEND_ERRORS).map(([errorCode, entry]) => {
    const handling = HANDLING[errorCode]
    if (!handling) throw new Error(`error code ${errorCode} has no line in HANDLING (scripts/docs-lookups/errors.mjs)`)
    return blocks(
      `### \`${errorCode}\``,
      table(['Data', 'Label', 'Status', 'Handling'], [[fieldsOf(errorCode), LABELS.errors[errorCode], String(entry.status), handling]]),
      NOTES[errorCode],
    )
  }))
}

/** The codes in one table, for the cheat sheet. */
export function errorSummary() {
  return table(['Code', 'Status', 'Label'], Object.entries(BACKEND_ERRORS).map(([errorCode, entry]) => [
    `[${code(errorCode)}](/docs/reference/backend/errors#${errorCode})`,
    String(entry.status),
    LABELS.errors[errorCode],
  ]))
}
