import type { CancellationReason } from './base.js'

/**
 * The one offer the cancel flow makes for a cancellation reason: a pause of
 * 1 to 3 months at the period's end, a switch to a cheaper plan of the
 * catalog at the period's end (its key), or a discount of the catalog
 * without a `code` (its key), put on the subscription by the server.
 */
export type SaveOfferRule
  = | { pause: { months: 1 | 2 | 3 } }
    | { downgrade: string }
    | { discount: string }

/**
 * `defineBackend({ billing: { lifecycle } })`: what the package does around a
 * subscription's life beyond the provider's own.
 */
export interface BillingLifecycle {
  /**
   * Save offers by cancellation reason: cancelling stays one step, and a
   * reason with an entry gets one optional step first, its offer. None in
   * the withdrawal period, on a past-due plan or a trial, and one per
   * billing entity in 12 months.
   */
  saveOffers?: Partial<Record<CancellationReason, SaveOfferRule>>
  /** Record `billing.checkout_abandoned` once per checkout that expired unpaid, which the `checkoutAbandoned` lifecycle email starts from. */
  abandonedCheckout?: boolean
  /**
   * Email the billing managers a yearly reminder of a renewing
   * subscription's terms, as California's automatic renewal law asks, on
   * cycles the provider's own reminder does not cover (under six months).
   */
  renewalReminders?: boolean
  /**
   * The EU withdrawal button (Art. 11a of the Consumer Rights Directive):
   * `getWithdrawal` and `withdraw`, which `<WithdrawalButton>` calls, and
   * the `withdrawalReceipt` email. The purchase ends at once, its unused
   * credits leave the balance, and the refund goes out by itself: the share
   * the buyer did not use if they ticked the consent box, else everything
   * they paid, as for a feature or a plan bought for good. `notify` names
   * the addresses, one or several, emailed about a refund that is left to
   * you, with the reason and the day it is due.
   * For where the provider does not offer the button.
   */
  withdrawal?: boolean | { notify?: string | readonly string[] }
  /**
   * The cancellation button of German consumer law (§ 312k BGB): the public
   * `cancel` page (`/cancel`), where a person cancels without signing in,
   * by the address on their account. The one paid plan behind that address
   * ends with its period, and the `cancellationReceipt` email confirms what
   * they sent, when it came and when the plan ends. What can't be done by
   * itself (an address with no plan, or with several; an end later than the
   * period's; a cause that may end it sooner) is raised as an alert and
   * emailed to the addresses `notify` names, one or several. Link the page
   * from every page, as "Verträge hier kündigen".
   */
  cancelPage?: boolean | { notify?: string | readonly string[] }
}

/** What a person declares on the cancel page: `requestCancellation`'s arguments. */
export type CancellationRequest = {
  /** `ordinary`, or `cause` for one with a reason that ends the contract sooner. */
  kind: 'ordinary' | 'cause'
  /** The cause, in their words: required with `cause`. */
  reason?: string
  name: string
  /** The address on their account: the plan is found by it, and the confirmation goes to it. */
  email: string
  /** Which contract, in their words. */
  contract: string
  /** When it should end, as a date (`2027-01-31`). Left out: as soon as possible. */
  endsOn?: string
  /** The language of the page, for a confirmation to someone whose own is unknown. */
  locale?: string
  /** The bot check's token (`useHumanCheck().token('cancellation', email)`). */
  human?: string | null
}

/**
 * Why a cancellation from the cancel page is yours to handle. `no_plan`: no
 * running paid plan under its address. `several_plans`: more than one.
 * `later_end`: it asks for an end past the paid period. `cause`: the plan
 * ends with its period, and the cause given may end it sooner. `refused`:
 * the provider did not take it.
 */
export type CancellationLeft = 'no_plan' | 'several_plans' | 'later_end' | 'cause' | 'refused'

/**
 * The save offer `cancel` answered with, its real terms included: what the
 * cancel flow shows before "Cancel my plan".
 */
export type SaveOffer
  = | {
    /** The offer's id: `acceptOffer` names it, and the server finds what it made by it. */
    id: string
    reason: CancellationReason
    kind: 'pause'
    /** How long the plan pauses. */
    months: number
    /** When it resumes by itself, epoch ms: the period's end plus `months`. */
    resumesAt: number
    /** The current plan's catalog key, `null` for a product the catalog does not name. */
    plan: string | null
  }
  | {
    id: string
    reason: CancellationReason
    kind: 'downgrade'
    /** The cheaper plan's catalog key. */
    plan: string
    /** When the switch applies, epoch ms: the current period's end. */
    appliesAt: number | null
  }
  | {
    id: string
    reason: CancellationReason
    kind: 'discount'
    /** The catalog discount's key. */
    discount: string
    /** Its name, as the checkout shows it. */
    name: string
    percentOff?: number
    /** A fixed amount off per currency, in the currency's smallest unit. */
    amountOff?: Record<string, number>
    duration: 'once' | 'forever' | 'repeating'
    /** The months a `repeating` discount lasts. */
    months?: number
  }

/** What `cancelSubscription` answers: the save offer for the reason, or the cancellation and when the plan ends (epoch ms). */
export type CancelOutcome = { offer: SaveOffer } | { canceled: true, endsAt: number | null }

/**
 * What `getCancelFlow` reads before the cancel flow asks its question: the
 * reasons whose save offer could stand for the subscription now, and
 * `offers`, whether any could. None inside the withdrawal period, on a
 * past-due plan or a trial, after an offer in the last 12 months, or with
 * none configured: "Continue" would then cancel at once, so the flow says
 * "Cancel my plan" and asks to confirm instead.
 */
export interface CancelFlow {
  offers: boolean
  reasons: CancellationReason[]
}

/**
 * A purchase and its withdrawal period, as `getWithdrawal` reads it: what
 * `<WithdrawalButton>` shows until `endsAt`. A plan has a
 * `subscriptionId`; a pack an `orderId`, its credits and what is
 * owed for the ones not used, or the whole price for what it sold for good.
 */
export type Withdrawal = {
  /** When it was bought, epoch ms: when a pack's order was paid; of a plan, its checkout's confirmed renewal consent, else the subscription's start. */
  startedAt: number
  /**
   * When the withdrawal period ends, epoch ms: the period is open until then.
   * The end of its last day (the 14th after the purchase, Monday where that
   * is a weekend) in the time zone where it ends last, UTC-12, so format it
   * there: `{ timeZone: 'Etc/GMT+12' }`, with `endsAt - 1`.
   */
  endsAt: number
  /** The plan's or the pack's name, one no longer sold included. `null` for a product nothing names. */
  name: string | null
} & ({
  kind: 'plan'
  subscriptionId: string
  /** The plan's catalog key, `null` for a product the catalog does not name. */
  plan: string | null
} | {
  kind: 'pack'
  orderId: string
  /** The pack's catalog key, `null` for a product the catalog does not name. */
  pack: string | null
  /** The pack sold a feature or a plan for good, which ends with the withdrawal. */
  lifetime?: true
  /** The credits it came with, and how many of them are left: none for a pack that sold no credits. */
  credits: { total: number, unused: number }
  /**
   * What goes back for the credits left, in the currency's smallest unit,
   * tax included. `null` where an administrator has to say: the buyer
   * used some of them, and its checkout recorded no `digitalConsent`.
   */
  refund: number | null
  currency: string
})

/**
 * The billing lifecycle's records as the admin console's Billing tab
 * reads them (`getAdminBilling`), newest first, the latest 50 of each.
 * Each names the billing entity: a workspace's id, or an account's with
 * `billTo: 'user'`.
 */
export interface AdminBilling {
  /** The save offers the cancel flow made: for which reason, what, and whether it was taken. */
  saveOffers: Array<{
    id: string
    entityId: string
    subscriptionId: string
    /** The cancellation reason the person gave. */
    reason: string
    kind: 'pause' | 'downgrade' | 'discount'
    /** The months of a pause. */
    months: number | null
    /** The plan a downgrade moves to, by its catalog key. */
    plan: string | null
    /** The catalog discount a win-back applies, by its key. */
    discount: string | null
    madeAt: number
    /** When the person took it; `null` when they cancelled past it or left. */
    acceptedAt: number | null
  }>
  /** The EU withdrawals: who withdrew from which purchase, and when. */
  withdrawals: Array<{
    entityId: string
    /** Of a plan. */
    subscriptionId: string | null
    /** Of a pack. */
    orderId: string | null
    userId: string
    /** The name of the plan or the pack. */
    plan: string
    at: number
    /**
     * Where its refund stands. `open`: yours to send within 14 days,
     * `amount` what is still missing (`null` where it is yours to say).
     * `pending`: asked of the provider, not confirmed yet. `sent`: it went
     * out. `none`: nothing is due. `null` for a plan with no payment on
     * record: check with the provider.
     */
    refund: { amount: number | null, currency: string, status: 'open' | 'pending' | 'sent' | 'none' } | null
  }>
  /** The cancellations sent through the cancel page: what the person wrote, when it came, and what became of it. */
  cancellations: Array<{
    id: string
    kind: 'ordinary' | 'cause'
    reason: string | null
    name: string
    email: string
    contract: string
    /** The end they asked for (`2027-01-31`); `null` for as soon as possible. */
    endsOn: string | null
    receivedAt: number
    /** The billing entity, the subscription and the plan it was matched to; `null` where none was. */
    entityId: string | null
    subscriptionId: string | null
    plan: string | null
    /** The plan is set to end with its period, and when that is, where the provider says. */
    scheduled: boolean
    endsAt: number | null
    /** What is left to you; `null` for nothing. */
    left: CancellationLeft | null
  }>
  /** The confirmed renewal consent proofs: what the checkout showed (the plan, the price and its interval, the terms version), who agreed and when. */
  consents: Array<{
    entityId: string
    subscriptionId: string | null
    userId: string | null
    plan: string
    /** In the currency's smallest unit. */
    amount: number
    currency: string
    interval: string
    intervalCount: number
    termsVersion: string | null
    /** The version of the `PLAN_CONSENT` box the buyer ticked, for the plan to start at once; `null` where none showed. */
    startConsent: string | null
    consentedAt: number
  }>
}
