import { computed, onMounted, ref, type ComputedRef, type Ref } from 'vue'
import { navigateTo, useRoute, useRouter } from '#imports'
import { MESSAGE_LENGTH } from '../../../convex/billing/gift-rules.js'
import type { PricedGiftLength, Pack, Plan } from '../../../convex/billing/types/records.js'
import { useAuthSession } from '../../auth/utils/auth-session'
import { useActiveLocale } from '../../core/utils/active-locale'
import { failureOf, type BackendError } from '../../core/utils/backend-error'
import { giftDeliveryTime, useGiftDays } from '../utils/gift-days'
import { failedCheckout, paymentFailed } from '../utils/checkout-return'
import { onSite } from '../utils/pricing-bindings'
import { formatMoney } from '../../core/utils/format'
import { usePagePath } from '../../core/composables/use-page-path'
import { useGifts } from './use-gifts'
import { usePricing } from './use-pricing'

/** What a gift holds: a pack, or a plan for a number of months (a pass). */
export type GiftKind = 'pack' | 'pass'

/** The fields a refusal of a gift can name, as the form marks them. */
export type GiftField = 'recipientEmail' | 'message' | 'deliverAt'

/** The longest note a gift carries: the server's own limit. */
export const GIFT_MESSAGE_MAX = MESSAGE_LENGTH

/** Options for {@link useGiftForm}. */
export interface UseGiftFormOptions {
  /**
   * Where the purchaser returns once paid: a path on the site or a full URL
   * on its origin. Default: the page the form is on, with `?sent=1`, which
   * the form reads back as {@link UseGiftFormReturn.sent}.
   */
  successUrl?: string
  /** Open the checkout in the same tab (default `true`); `false` opens a new one. */
  redirect?: boolean
}

/** The gift as chosen: what it is and what it costs. */
export interface GiftChoice {
  kind: GiftKind
  /** The pack's catalog key, or the plan's for a pass. */
  key: string
  /** The pack's or the plan's name, as the catalog has it. */
  name: string
  /** For a pass, how many months it holds the plan. */
  months?: number
  /** What it costs, in the currency's smallest unit. */
  amount: number
  /** Lower-case ISO 4217 code. */
  currency: string
  /** That price, formatted in the app's active locale (English without `@nuxtjs/i18n`), alike on the server and in the browser. */
  price: string
}

/** What {@link useGiftForm} returns. */
export interface UseGiftFormReturn {
  /** What the gift holds; starts as a pass when the address names a plan (`?plan=`), else a pack. */
  kind: Ref<GiftKind>
  /** The kinds on sale: `pack` with a pack to give, `pass` with a giftable plan. None where the provider sells no gifts (Creem). */
  kinds: ComputedRef<GiftKind[]>
  /** The packs on sale, in catalog order: credits, and what a pack sells for good. */
  packs: ComputedRef<Pack[]>
  /** The plans a pass can be bought for: paid, on sale, with gift lengths (`gift: { months }` in the catalog). */
  plans: ComputedRef<Plan[]>
  /** The pack chosen, by key: the address's `?pack=`, else the first on sale. */
  pack: Ref<string>
  /** The plan chosen for a pass, by key: the address's `?plan=`, else the first giftable. */
  plan: Ref<string>
  /** The pass's length in months: the address's `?months=`, else the plan's first length. */
  months: Ref<number>
  /** The lengths the chosen plan is gifted for, each at its live price: `Plan.gift.lengths`. */
  lengths: ComputedRef<PricedGiftLength[]>
  /** Who receives it. */
  recipientEmail: Ref<string>
  /** A plain-text note of at most {@link GIFT_MESSAGE_MAX} characters, no links, shown to them in the app. */
  message: Ref<string>
  /** The day the notice goes out, `YYYY-MM-DD` in the purchaser's own calendar, at 09:00 their time; `''` sends it once paid. */
  deliverOn: Ref<string>
  /**
   * The first day the delivery date takes, `YYYY-MM-DD`: a date input's
   * `min`. Today in the purchaser's own calendar once the page is on
   * screen, so it is never a day already over for them; while the page
   * hydrates, today in UTC by the server's clock, as the server rendered it.
   */
  firstDay: ComputedRef<string>
  /** The last day it takes, a year after the first: a date input's `max`. */
  lastDay: ComputedRef<string>
  /** The gift as chosen, with its price; `null` until something on sale is chosen. */
  choice: ComputedRef<GiftChoice | null>
  /** `true` once the session says someone is signed in: a visitor signs in before paying. */
  isSignedIn: ComputedRef<boolean>
  /** `true` until the pricing has loaded. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while the checkout opens. */
  isPending: ComputedRef<boolean>
  /** Why the last send failed, else `null`. */
  error: ComputedRef<BackendError | null>
  /** The field that refusal names, to mark it invalid, else `null`. */
  invalidField: ComputedRef<GiftField | null>
  /** `true` after the purchaser came back paid (`?sent=1`, taken off the address), until the next send. */
  sent: Ref<boolean>
  /** `true` after the purchaser came back with a payment that failed (Dodo sends a declined card back), until the next send: nothing was bought. */
  failed: Ref<boolean>
  /**
   * Send the gift: a visitor goes to the sign-in page and back to this form
   * with the choice kept (`?pack=`, or `?plan=` and `?months=`); a signed-in
   * person goes to the checkout of `useGifts().send`, paying in the
   * pricing's currency. Resolves `true` once the checkout opened, `false`
   * when there was nothing to send or it went to sign in first. Never
   * rejects: a refusal lands in `error`.
   */
  send: () => Promise<boolean>
}

/**
 * `<GiftForm>` without its markup: what to give, who receives it and when,
 * and the checkout that pays for it. The gift is a pack, or a plan
 * pass for one of the lengths the plan is gifted for, at its live price. The
 * form takes the recipient, a note and a delivery day. Sending signs a
 * visitor in and brings them back, then opens the purchaser's checkout
 * through `useGifts().send`.
 *
 * The purchaser comes back with `?sent=1`, read as `sent`, or as `failed`
 * when the provider says the payment did not go through. The packaged
 * `/gifts` page shows the form.
 *
 * @experimental
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { useGiftForm } from '#backend/headless'
 *
 * const gift = useGiftForm()
 * </script>
 * <template>
 *   <p v-if="gift.sent.value">Paid. It goes out on the day you picked.</p>
 *   <form @submit.prevent="gift.send()">
 *     <select v-model="gift.pack.value">
 *       <option v-for="pack in gift.packs.value" :key="pack.key" :value="pack.key">{{ pack.name }}</option>
 *     </select>
 *     <input v-model="gift.recipientEmail.value" type="email" required>
 *     <button :aria-disabled="gift.isPending.value || undefined">
 *       Send {{ gift.choice.value?.price }}
 *     </button>
 *   </form>
 * </template>
 * ```
 */
export function useGiftForm(options: UseGiftFormOptions = {}): UseGiftFormReturn {
  const route = useRoute()
  const router = useRouter()
  const gifts = useGifts()
  const pricing = usePricing()
  const auth = useAuthSession()
  const login = usePagePath('login')
  const locale = useActiveLocale()
  const query = (name: string) => (typeof route.query[name] === 'string' ? route.query[name] as string : undefined)

  // Nothing to give where the provider sells no gifts: the checkout would only be refused.
  const offered = <Item>(items: Item[] | undefined): Item[] => (pricing.capabilities.value?.gifts === false ? [] : items ?? [])
  const packs = computed(() => offered(pricing.packs.value))
  const plans = computed(() => offered(pricing.plans.value).filter(plan => !plan.free && !plan.retired && (plan.gift?.lengths.length ?? 0) > 0))
  const kinds = computed<GiftKind[]>(() => [...(packs.value.length > 0 ? ['pack' as const] : []), ...(plans.value.length > 0 ? ['pass' as const] : [])])

  // What the person (or the address) picked; what the form holds is that
  // when it is on sale, else the first that is. Derived, never written by a
  // watcher: a server render that read the pricing after setup and the
  // browser's hydration then hold the same choice.
  const asked = Number(query('months'))
  const picked = {
    kind: ref<GiftKind>(query('plan') ? 'pass' : 'pack'),
    pack: ref(query('pack') ?? ''),
    plan: ref(query('plan') ?? ''),
    months: ref(Number.isInteger(asked) && asked > 0 ? asked : 0),
  }
  const kind = computed<GiftKind>({
    get: () => (kinds.value.length === 0 || kinds.value.includes(picked.kind.value) ? picked.kind.value : kinds.value[0]!),
    set: (value) => { picked.kind.value = value },
  })
  const pack = computed({
    get: () => (packs.value.some(entry => entry.key === picked.pack.value) ? picked.pack.value : packs.value[0]?.key ?? ''),
    set: (value) => { picked.pack.value = value },
  })
  const plan = computed({
    get: () => (plans.value.some(entry => entry.key === picked.plan.value) ? picked.plan.value : plans.value[0]?.key ?? ''),
    set: (value) => { picked.plan.value = value },
  })
  const recipientEmail = ref('')
  const message = ref('')
  const deliverOn = ref('')
  const sent = ref(false)
  const failed = ref(false)
  const failure = ref<BackendError | null>(null)
  const pending = ref(false)

  const chosenPlan = computed(() => plans.value.find(entry => entry.key === plan.value))
  const lengths = computed(() => chosenPlan.value?.gift?.lengths ?? [])
  const months = computed({
    get: () => (lengths.value.some(length => length.months === picked.months.value) ? picked.months.value : lengths.value[0]?.months ?? 0),
    set: (value) => { picked.months.value = value },
  })

  const choice = computed<GiftChoice | null>(() => {
    if (kind.value === 'pack') {
      const chosen = packs.value.find(entry => entry.key === pack.value)
      return chosen ? { kind: 'pack', key: chosen.key, name: chosen.name, amount: chosen.amount, currency: chosen.currency, price: formatMoney(chosen.amount, chosen.currency, locale()) } : null
    }
    const length = lengths.value.find(entry => entry.months === months.value)
    return chosenPlan.value && length
      ? { kind: 'pass', key: chosenPlan.value.key, name: chosenPlan.value.name, months: length.months, amount: length.amount, currency: length.currency, price: formatMoney(length.amount, length.currency, locale()) }
      : null
  })

  // Today in the purchaser's own calendar once the page is on screen, and a year from it.
  const { firstDay, lastDay } = useGiftDays()

  // Back from the checkout: say once whether it was paid, and take the flag
  // off the address. The checkout-return plugin may have read the provider's
  // status and taken it off already.
  onMounted(() => {
    if (route.query.sent === undefined) return
    failed.value = failedCheckout.value || paymentFailed(route.query)
    sent.value = !failed.value
    const { sent: _sent, ...rest } = route.query
    void router.replace({ path: route.path, query: rest, hash: route.hash })
  })

  /** This page again, with the choice in its address: where a visitor comes back after signing in. */
  const back = () => {
    const kept = { ...route.query }
    delete kept.pack
    delete kept.plan
    delete kept.months
    delete kept.sent
    const chosen = choice.value
    const extra = chosen?.kind === 'pass' ? { plan: chosen.key, months: String(chosen.months) } : chosen ? { pack: chosen.key } : {}
    return router.resolve({ path: route.path, query: { ...kept, ...extra } }).fullPath
  }

  /** Where the checkout returns: the option's, else this page with `?sent=1`. */
  const successUrl = () => {
    if (options.successUrl) return onSite(options.successUrl)
    if (typeof window === 'undefined') return undefined
    return onSite(router.resolve({ path: route.path, query: { ...route.query, sent: '1' } }).fullPath)
  }

  const send = async (): Promise<boolean> => {
    const chosen = choice.value
    if (!chosen || pending.value) return false
    if (!auth.isAuthenticated.value) {
      if (login.value) await navigateTo(`${login.value}?redirect=${encodeURIComponent(back())}`)
      return false
    }
    pending.value = true
    failure.value = null
    sent.value = false
    failed.value = false
    try {
      const note = message.value.trim()
      const returnTo = successUrl()
      await gifts.send(chosen.key, {
        recipientEmail: recipientEmail.value.trim(),
        ...(note ? { message: note } : {}),
        // The morning of the day picked, in the purchaser's time zone: a morning already past sends it at once.
        ...(deliverOn.value ? { deliverAt: giftDeliveryTime(deliverOn.value) } : {}),
        ...(chosen.kind === 'pass' ? { months: chosen.months } : {}),
        ...(pricing.currency.value ? { currency: pricing.currency.value } : {}),
        ...(returnTo ? { successUrl: returnTo } : {}),
        redirect: options.redirect !== false,
      })
      return true
    }
    catch (error) {
      failure.value = gifts.error.value ?? failureOf(error)
      return false
    }
    finally {
      pending.value = false
    }
  }

  return {
    kind,
    kinds,
    packs,
    plans,
    pack,
    plan,
    months,
    lengths,
    recipientEmail,
    message,
    deliverOn,
    firstDay,
    lastDay,
    choice,
    isSignedIn: computed(() => auth.isAuthenticated.value),
    isLoading: pricing.isLoading,
    isReady: pricing.isReady,
    isPending: computed(() => pending.value),
    error: computed(() => failure.value),
    invalidField: computed(() => {
      const field = (failure.value?.data as { field?: unknown } | undefined)?.field
      return field === 'recipientEmail' || field === 'message' || field === 'deliverAt' ? field : null
    }),
    sent,
    failed,
    send,
  }
}
