import { computed, type ComputedRef } from 'vue'
import type { BackendError } from '../../core/utils/backend-error'
import type { BillingApi } from '../composables/use-billing'
import { usePagePath } from '../../core/composables/use-page-path'
import { usePricing, type Pack, type Plan } from '../composables/use-pricing'
import { useCanManage } from './billing-access'
import { formatList } from '../../core/utils/format'
import { useBackendNamespace } from '../../core/utils/namespace'

/** What a prompt to upgrade offers, and where its one action goes. */
export interface UpgradeOffer {
  /** The plans on sale it offers, in pricing order: none while the pricing loads, or could not be read. */
  plans: ComputedRef<Plan[]>
  /** The plan the action opens: the first of {@link UpgradeOffer.plans}. */
  plan: ComputedRef<Plan | undefined>
  /** The packs on sale it offers, which sell what the plans include for good. */
  packs: ComputedRef<Pack[]>
  /** The pack the action opens with no plan to offer: the first of {@link UpgradeOffer.packs}. */
  pack: ComputedRef<Pack | undefined>
  /** The pricing page, on that plan (`?plan=<key>`) or else that pack (`?pack=<key>`) when there is one. */
  href: ComputedRef<string>
  /** Whether the person may buy a plan, as the server decides it. */
  canManage: ComputedRef<boolean>
  /** `true` while the pricing loads. */
  isLoading: ComputedRef<boolean>
  /** `true` once the pricing has been read. */
  isReady: ComputedRef<boolean>
  /** Why the pricing could not be read, or `null`: the action still opens the pricing page. */
  error: ComputedRef<BackendError | null>
}

/**
 * The plans on sale that `offers` accepts, and the packs `sells` does, in
 * the pricing's own order, the pricing-page link to the first, and whether
 * the person may buy it: what
 * `<UpgradePrompt>` and `<Gate quota>` show someone a gate turned away.
 * The pricing is read in the browser, so no page waits on the server for a
 * prompt that shows only after a refusal.
 */
export function useUpgradeOffer(offers: (plan: Plan) => boolean, component: string, sells: (pack: Pack) => boolean = () => false): UpgradeOffer {
  const pricing = usePricing({ server: false })
  const canManage = useCanManage(useBackendNamespace<BillingApi>('billing', component).getBilling)
  const pricingPath = usePagePath('pricing')
  const plans = computed(() => (pricing.plans.value ?? []).filter(plan => !plan.retired && offers(plan)))
  const plan = computed(() => plans.value[0])
  const packs = computed(() => (pricing.packs.value ?? []).filter(sells))
  const pack = computed(() => packs.value[0])
  // No pricing page (`pages.pricing: false`): no link, `''`.
  const href = computed(() => {
    if (!pricingPath.value) return ''
    const [kind, first] = plan.value ? ['plan', plan.value] : ['pack', pack.value]
    return first ? `${pricingPath.value}?${kind}=${encodeURIComponent(first.key)}` : pricingPath.value
  })
  return { plans, plan, packs, pack, href, canManage, isLoading: pricing.isLoading, isReady: pricing.isReady, error: pricing.error }
}

/** "Pro or Ultra": the names of plans, or of packs, joined in the locale's words (English without `@nuxtjs/i18n`). */
export function offerNames(offers: Array<Pick<Plan | Pack, 'name'>>, locale: string | undefined): string {
  return formatList(offers.map(offer => offer.name), 'disjunction', locale)
}
