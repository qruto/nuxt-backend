import { DIGITAL_CONSENT, DIGITAL_CONTENT_CONSENT, PLAN_CONSENT } from '../../billing/consent.js'
import type { LabelTree } from '../format.js'

/** `<PricingTable>` and the pricing page. */
const PRICING_LABELS = {
  // The pricing page's heading and document title.
  title: 'Pricing',
  // The EU soft opt-in under a checkout (a topic with `softOptIn`): the notice, and the box that objects.
  emailNotice: 'We\'ll email you about new features.',
  emailOptOut: 'Don\'t email me',
  // The unticked box a credit pack's purchase asks first (EU right to withdraw): the order keeps the version of this wording.
  digitalConsent: DIGITAL_CONSENT.text,
  // The same box for a pack that is digital content (`billing.digitalConsent: 'content'`).
  digitalContentConsent: DIGITAL_CONTENT_CONSENT.text,
  // The box a plan's purchase asks first, with `billing.planConsent` on.
  planConsent: PLAN_CONSENT.text,
  // The pricing page's meta description, for search results and link previews.
  description: 'Plans and prices.',
  // After each price, by the interval it is billed at.
  period: {
    month: '/mo',
    year: '/yr',
  },
  // The monthly / yearly switch, and what a yearly price saves.
  interval: 'Billing period',
  intervals: {
    month: 'Monthly',
    year: 'Yearly',
  },
  save: 'Save {percent}%',
  // The currency switch, when the catalog prices more than one.
  currency: 'Currency',
  // While the plans load.
  loading: 'Loading plans…',
  empty: 'No plans are configured yet.',
  // While billing is not launched on the deployment (usePricing().launched is false): in place of the plans.
  soon: 'Plans open soon.',
  // What a plan grants every cycle, by its interval. `{unit}` is the meter's unit, as the `credits` group says.
  credits: {
    month: '{count} {unit} / month',
    year: '{count} {unit} / year',
  },
  // The free plan's welcome credits (credits: { once: true }), granted once. `{unit}` as in `credits`.
  welcome: '{count} {unit} to start',
  // How many of a thing a plan allows, by the catalog's quotas. {quota} is the quota's `description`, with a capital.
  limit: '{quota}: {limit}',
  unlimited: '{quota}: unlimited',
  // A retired plan, shown only to the people still on it.
  retired: 'No longer offered',
  // A credit pack: what it holds, and what one of its units costs, compared.
  packCredits: '{count} {unit}',
  perCredit: '{price} per {unit}',
  lessPerCredit: '{percent}% less per {unit}',
  bestValue: 'Best value',
  // A pack that sells a feature or a plan for good, bought once: said under its price, then the plan it holds, then its button.
  oneTime: 'One-time payment',
  includesPlan: 'Everything in {plan}, with nothing to renew',
  // To a subscriber of the plan it holds: what happens to the subscription.
  endsSubscription: 'Your subscription ends with the period you paid for.',
  buy: 'Buy',
  signInToBuy: 'Sign in to buy',
  // In place of the button of a plan or a pack the workspace owns for good.
  owned: 'Yours for good',
  // A promotion on a price (`<PricingTable discount>`): its real terms, then
  // the regular price, and its real end as a date. {off} is a percentage or
  // an amount; {price} the regular price with its period.
  promotion: {
    once: '{off} off the first payment, then {price}',
    months: '{off} off for {count} month, then {price} | {off} off for {count} months, then {price}',
    forever: '{off} off for as long as the subscription lasts',
    pack: '{off} off: {price} at checkout',
    ends: 'Offer ends {date}',
  },
  // The contact card's button, when appConfig.backend.billing.contact names none.
  contact: 'Contact us',
  subscribe: 'Subscribe',
  switch: 'Switch to {plan}',
  upgrade: 'Upgrade to {plan}',
  downgrade: 'Downgrade to {plan}',
  // A subscriber's own plan, billed at the other interval.
  switchInterval: {
    month: 'Switch to monthly billing',
    year: 'Switch to yearly billing',
  },
  // In place of the switch, on another plan's card and in Settings, while the subscriber's trial runs at a provider that changes no plan in one (Creem).
  afterTrial: 'You can change plans once your trial ends.',
  // The price a plan change scheduled for the period's end moves the subscription to, and when.
  scheduled: 'Starts on {date}',
  cancel: 'Cancel plan',
  uncancel: 'Keep plan',
  // The free trial the live product offers, by its interval.
  trial: {
    day: '{count}-day free trial',
    week: '{count}-week free trial',
    month: '{count}-month free trial',
    year: '{count}-year free trial',
  },
  current: 'Current',
  signIn: 'Sign in to subscribe',
  // The free plan's card: a visitor's way in, and what a subscriber reads on it.
  signInFree: 'Sign up for free',
  returnsToFree: 'Yours again when your plan ends',
  topUp: 'Top up',
  portal: 'Manage subscription',
  // What a busy button says while its action runs, also announced.
  checkingOut: 'Opening checkout…',
  changing: 'Changing the plan…',
  canceling: 'Canceling…',
  uncanceling: 'Keeping the plan…',
  openingPortal: 'Opening the portal…',
  // What a workspace member who manages none of its billing reads in place of the plan and pack buttons.
  managed: 'Your workspace\'s owner and admins manage its plan and buy its {unit}.',
  // The same where no credits are sold.
  managedPlan: 'Your workspace\'s owner and admins manage its plan.',
  // Back from checkout, while the new plan is read.
  finishingPurchase: 'Finishing your purchase…',
  // Back from a checkout whose payment the provider says failed.
  paymentFailed: 'Your payment didn\'t go through. You weren\'t charged, and you can try again.',
  // A plan the app's earlier payment provider still bills, which a plan bought here does not end. {plan} is its name, or `formerPlan` where the app no longer knows it.
  formerPlan: 'Your earlier plan',
  formerBilled: '{plan} is still paid through {provider}, our previous payment provider, and buying a plan here doesn\'t end it. To cancel it, use the link in the receipts {provider} emailed you.',
  formerContact: 'Can\'t find it? Contact us',
  // Cancelling takes one step: what ends when, and the one button that cancels.
  confirmTitle: 'Cancel the plan',
  confirmEnds: 'The plan ends on {date}. Everything it includes stays until then.',
  confirmEndsPeriod: 'The plan ends with the current period. Everything it includes stays until then.',
  confirmCancel: 'Confirm cancellation',
  // A subscriber's switch takes one step too: the price it moves to, when the
  // switch happens, and the one button that switches. {price} is the price with its period.
  changeTitle: 'Switch to {plan}?',
  // What a switch of the billing period names, on the plan's own card.
  billedAt: {
    month: '{plan}, billed monthly',
    year: '{plan}, billed yearly',
  },
  changeNow: '{price} from now on. The switch happens at once, and the difference for this period is settled now.',
  changeLater: '{price} from {date}. The period you paid for runs out first: the switch happens when it ends.',
  changeLaterPeriod: '{price} once the period you paid for runs out: the switch happens when it ends.',
  // During a trial: the trial carries over to the new plan, or the switch ends it with a first payment, or a switch that waits happens when it ends.
  changeTrial: '{price} from now on. The switch happens at once and your trial carries over: nothing is charged until it ends.',
  changeTrialEnds: '{price} from now on. The switch happens at once and ends your trial, so the first payment is charged now.',
  changeTrialLater: '{price} once your trial ends: the switch happens then.',
  // A gifted plan's holder switches by checking the new plan out, which ends the gift in its place.
  changeGifted: '{price} from checkout on. Your gifted plan stops once you check out, and the time left on it doesn\'t carry over.',
  confirmChange: 'Confirm switch',
  // The same button where the switch charges at once: it names the payment.
  payChange: 'Switch and pay now',
  switchingPlan: 'Switching the plan…',
  keepCurrent: 'Not now',
} satisfies LabelTree

export default PRICING_LABELS
