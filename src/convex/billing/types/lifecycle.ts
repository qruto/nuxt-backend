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
   * the `withdrawalReceipt` email. A plan ends at once with its credits,
   * those that roll over too, and its refund is yours to send: `notify`
   * names the addresses, one or several, emailed about each with what was
   * paid and used. A credit pack's unused credits leave the balance, and
   * their share of the price is refunded by itself. For where the provider
   * does not offer it.
   */
  withdrawal?: boolean | { notify?: string | readonly string[] }
}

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
 * `subscriptionId`; a credit pack an `orderId`, its credits and what is
 * owed for the ones not used.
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
  /** The credits it came with, and how many of them are left. */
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
    /** Of a credit pack. */
    orderId: string | null
    userId: string
    /** The name of the plan or the pack. */
    plan: string
    at: number
    /**
     * Of a pack: what is owed (`null` where it is yours to say), and whether
     * it was refunded since. Of a plan: what its unused credits come to
     * (`null` for one without credits) if the buyer ticked the consent box
     * (`PLAN_CONSENT`), else everything they paid, and whether you refunded
     * any of it since; how much goes back is yours to say. `null` for a plan
     * with no payment on record.
     */
    refund: { due: number | null, currency: string, sent: boolean } | null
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
