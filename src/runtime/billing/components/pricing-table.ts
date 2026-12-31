import { inject, provide, type ComputedRef, type InjectionKey } from 'vue'
import type { UseBillingReturn } from '../composables/use-billing'
import type { UseCreditsReturn } from '../composables/use-credits'
import type { UseLabelsReturn } from '../../core/composables/use-labels'
import type { PricedCredits, PricedOffer, Pack, Plan, Price, PricedPromotion, PricedTrial, PricingInterval } from '../composables/use-pricing'
import type { UsePricingTableReturn } from '../composables/use-pricing-table'
import type { CancelConfirm } from '../utils/cancel-confirm'
import type { PlanChangeConfirm, PlanChangeTarget } from '../utils/plan-change-confirm'
import type { CreditPack, PricingContact, PricingPlan } from '../../config'

/** A free trial the live product offers, as the provider configured it. */
export type PlanTrial = PricedTrial

/** A plan card: the app's copy for it joined with its live pricing, at the interval shown. */
export interface ResolvedPlan extends PricingPlan {
  /** The plan as `getPricing` reads it, every interval included. */
  offer: Plan
  /** Its name at the provider. */
  name: string
  /** The interval the card shows: the one chosen, or the plan's own when it has no price at that one. */
  interval: PricingInterval
  /** The price at {@link ResolvedPlan.interval}. */
  priceAt: Price
  /** That price, formatted in the reader's locale. */
  price: string
  /** What the plan grants every cycle at that interval, from its live credit benefit. */
  credits?: PricedCredits
  /** How many percent the yearly price saves against twelve monthly ones; on a yearly card only. */
  savings?: number
  /** The product's free trial, when it has one (live, not catalog copy). */
  trial?: PlanTrial
  /** The plan is the one held: the subscription's, at any interval, or the free plan without one. */
  isCurrent: boolean
  /** The subscription is this very price: this plan, at this interval. */
  isCurrentPrice: boolean
  /** When a plan change scheduled for the period's end moves the subscription to this price; absent without one. */
  scheduledFor?: Date
  /** Retired: sold to nobody new, shown only to its subscribers. */
  isRetired: boolean
  /** The free plan: every workspace is on it until it buys a plan, and back on it when that ends. Never checked out. */
  isFree: boolean
  /** The workspace has all it gives for good, bought with one payment: nobody pays for it again. */
  isOwned: boolean
  /** The plan the address names (`/pricing?plan=<key>`), as `<UpgradePrompt>` links to it. */
  isRequested: boolean
  /** The running promotion's offer on this price: what a payment costs with it. */
  promotion?: PricedOffer
  /** Costs more per month than the current subscription (only meaningful when subscribed). */
  isUpgrade: boolean
  /** Costs less per month than the current subscription (only meaningful when subscribed). */
  isDowngrade: boolean
}

/** A pack card, of credits or of what its buyer owns for good: the app's copy for it joined with its live pricing. */
export interface ResolvedPack extends CreditPack {
  /** The pack as `getPricing` reads it. */
  offer: Pack
  name: string
  /** Its price, formatted. */
  price: string
  /** The credits it grants, once. */
  credits?: number
  /** The name of the plan its buyer holds for good, for a pack that sells one. */
  planName?: string
  /** The features its buyer owns for good, by the names people read: those of the plan it sells among them. */
  features: string[]
  /** The workspace has all it gives for good: nobody pays for it again. */
  isOwned: boolean
  /** Buying it ends the running subscription with the period paid for: it sells that plan for good, or a better one. */
  endsSubscription: boolean
  /** The pack the address names (`/pricing?pack=<key>`), as `<UpgradePrompt>` links to it. */
  isRequested: boolean
  /** One credit's price, formatted, when the pack is compared. */
  perCredit?: string
  /** How many percent less per credit than the costliest pack on its meter. */
  lessPerCredit?: number
  /** The one pack whose credits cost least. */
  isBestValue: boolean
  /** The running promotion's offer on this pack. */
  promotion?: PricedOffer
}

export interface PricingSlotContext {
  billing: UseBillingReturn
  credits: UseCreditsReturn
  /** The table's state: the live pricing the cards are built from, the interval shown and the action running. */
  pricing: UsePricingTableReturn
  plans: ResolvedPlan[]
  /** The packs of credits, bought as often as they are needed. */
  packs: ResolvedPack[]
  /** The packs that sell a feature or a plan for good, bought once. */
  lifetime: ResolvedPack[]
  currentPlan: ResolvedPlan | null
  /** The contact card's content, or `null` for none. */
  contact: PricingContact | null
  /** The interval the plans show. */
  interval: PricingInterval
  /** The intervals a plan is priced at: two make the monthly / yearly switch. */
  intervals: PricingInterval[]
  /** Show the plans at another interval (`v-model:interval` follows). */
  setInterval: (interval: PricingInterval) => void
  /** The currency the prices are in, and the one a checkout pays in. */
  currency: string | undefined
  /** Every currency the catalog prices in: two or more make the currency switch. */
  currencies: string[]
  /** The promotion running now (`discount`, or a campaign link's code), with its real end; `undefined` without one. */
  promotion: PricedPromotion | undefined
  /** Show the prices, and check out, in another currency. */
  setCurrency: (currency: string) => void
  /** Key of the plan/pack whose action is in flight, `null` when idle. */
  pending: string | null
  error: string | null
  isAuthenticated: boolean
  /** The sign-in page, returning here — query and all, so a campaign link survives. */
  loginPath: string
  subscribe: (key: string) => Promise<void>
  /** Switch a subscriber to the plan's price at once. The card's own button asks first, in one step (`useBilling().changeOf` says what it will do). */
  switchTo: (key: string) => Promise<void>
  /** Cancel the plan at the period's end at once. The card's own button asks first, in one step. */
  cancelPlan: (key: string) => Promise<void>
  /** Undo a pending cancellation and stay on the plan. */
  uncancelPlan: (key: string) => Promise<void>
  buyPack: (key: string) => Promise<void>
  openPortal: () => Promise<void>
}

/**
 * `<PricingTable>`'s slots, one per region. Each receives
 * {@link PricingSlotContext}; a card's slots also get the plan or pack it
 * renders.
 */
export interface PricingTableSlots {
  /** Above the plans: replaces the heading. */
  'header': (context: PricingSlotContext) => unknown
  /** The monthly / yearly switch. */
  'interval': (context: PricingSlotContext) => unknown
  /** The currency switch. */
  'currency': (context: PricingSlotContext) => unknown
  /** While the plans load. */
  'loading': (context: PricingSlotContext) => unknown
  /** When no plan is on sale. */
  'empty': (context: PricingSlotContext) => unknown
  /**
   * While billing is not launched on this deployment (`usePricing().launched`
   * is `false`): in place of the plans and packs. The `pricing.soon` label
   * by default, "Plans open soon".
   */
  'soon': (context: PricingSlotContext) => unknown
  /** A whole plan card. */
  'plan': (context: PricingSlotContext & { plan: ResolvedPlan }) => unknown
  /** A plan card's button. */
  'plan-action': (context: PricingSlotContext & { plan: ResolvedPlan }) => unknown
  /** The contact card after the plans. */
  'contact': (context: PricingSlotContext & { contact: PricingContact }) => unknown
  /** Every pack that sells a feature or a plan for good. */
  'lifetime': (context: PricingSlotContext) => unknown
  /** Every credit pack. */
  'packs': (context: PricingSlotContext) => unknown
  /** A pack card, of either kind. */
  'pack': (context: PricingSlotContext & { pack: ResolvedPack }) => unknown
  /** The button that opens the billing portal. */
  'portal': (context: PricingSlotContext) => unknown
  /** Why the last action failed, or why the plans could not be read. */
  'error': (context: PricingSlotContext) => unknown
  /** Below everything. */
  'footer': (context: PricingSlotContext) => unknown
}

/** What a plan card's action area shows, as the table decides it. */
export type PlanAction
  = | { kind: 'slot' }
    | { kind: 'sign-in', href: string, text: string }
    | { kind: 'none' }
    | { kind: 'note', hook: 'plan-returns' | 'plan-scheduled' | 'plan-owned' | 'plan-held', text: string }
    | { kind: 'cancel' }
    | { kind: 'change', intent: string, idle: string, busy: string, target: PlanChangeTarget }
    | { kind: 'button', intent: string, idle: string, busy: string, run: () => unknown, trial?: boolean, unavailable?: boolean }

/** What `<PricingTable>` hands its packaged parts beside their props. */
export interface PricingTableContext {
  labels: UseLabelsReturn<'pricing'>
  context: ComputedRef<PricingSlotContext>
  /** The table's slots a packaged part renders through when the app fills them. */
  slots: Pick<Partial<PricingTableSlots>, 'plan-action'>
  /** A unique prefix for ids. */
  uid: string
  /** The id of a card's name, which names the card and describes its button. */
  nameId: (kind: 'plan' | 'pack' | 'contact', key: string) => string
  /** What a plan card's action area shows. */
  planAction: (plan: ResolvedPlan) => PlanAction
  /** The sign-in page, coming back with this pack marked. */
  packSignIn: (pack: ResolvedPack) => string
  /** `'7-day free trial'`: the length from the live product, the words from the labels. */
  trialText: (trial: PlanTrial) => string
  /** A plan price's promotion, in words: its terms and the regular price after it. */
  planPromotion: (plan: ResolvedPlan) => string | null
  /** A pack's promotion, in words. */
  packPromotion: (pack: ResolvedPack) => string | null
  /** The promotion's end, as a date; `null` without one. */
  promotionEnds: () => string | null
  /** Whether the caller may use billing actions: a visitor, or a member who manages billing. */
  manages: () => boolean
  /** The current plan's one-step cancellation. */
  confirm: CancelConfirm
  /** A subscriber's one-step switch to another price: what changes, when, then the button that switches. */
  change: PlanChangeConfirm
  /** Whether a plan card offers its trial: only to someone who could still start one. */
  offersTrial: (plan: ResolvedPlan) => boolean
}

const PRICING_TABLE_CONTEXT: InjectionKey<PricingTableContext> = Symbol('nuxt-backend:pricing')

/** @internal */
export function providePricingTableContext(view: PricingTableContext): void {
  provide(PRICING_TABLE_CONTEXT, view)
}

/**
 * The labels of the `<PricingTable>` a part stands in, its `labels` prop
 * included; `null` for a part that stands elsewhere.
 *
 * @internal
 */
export const injectPricingTableLabels = (): PricingTableContext['labels'] | null => inject(PRICING_TABLE_CONTEXT, null)?.labels ?? null

/** @internal */
export function injectPricingTableContext(part: string): PricingTableContext {
  const view = inject(PRICING_TABLE_CONTEXT, null)
  if (!view) throw new Error(`[nuxt-backend] <${part}> renders inside <PricingTable>. To build pricing of your own, use usePricingTable() and its bindings.`)
  return view
}
