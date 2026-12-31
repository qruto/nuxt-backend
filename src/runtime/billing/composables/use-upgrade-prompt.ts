import type { BackendError } from '../../core/utils/backend-error'
import { type ComputedRef, type MaybeRefOrGetter, onMounted, ref, type Ref, toValue, watch } from 'vue'
import { useAuth } from '../../auth/composables/use-auth'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useUpgradeOffer } from '../utils/upgrade-offer'
import { coolingDown, coolDown } from '../components/upgrade-prompt'
import type { Pack, Plan } from './use-pricing'

export interface UseUpgradePromptOptions {
  /** The feature to unlock, by its catalog key: the prompt offers the plans on sale that include it, and the packs that sell it for good. */
  feature?: MaybeRefOrGetter<string | undefined>
  /** The plans to offer instead, by catalog key, such as a `feature_required` refusal's `data.plans`. */
  plans?: MaybeRefOrGetter<readonly string[] | undefined>
  /** The packs to offer instead, by catalog key, such as the same refusal's `data.packs`. */
  packs?: MaybeRefOrGetter<readonly string[] | undefined>
  /** How long the prompt stays hidden after `dismiss`, in milliseconds, per feature (or plans) for the signed-in person. Without one, a dismissal lasts while the prompt is on the page. */
  cooldown?: MaybeRefOrGetter<number | undefined>
  /** Copy, over `appConfig.backend.labels.upgrade` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['upgrade']> | undefined>
  /** Called once the person dismissed the prompt. */
  onDismissed?: () => void
}

export interface UseUpgradePromptReturn {
  /** The plans on sale that include the feature (or the ones named), in pricing order: empty while the pricing loads, and when none does. */
  plans: ComputedRef<Plan[]>
  /** The plan the action opens: the first of `plans`. */
  plan: ComputedRef<Plan | undefined>
  /** The packs on sale that sell the feature for good (or the ones named), in catalog order. */
  packs: ComputedRef<Pack[]>
  /** The pack the action opens when no plan includes the feature: the first of `packs`. */
  pack: ComputedRef<Pack | undefined>
  /** Where the action goes: the pricing page, on that plan (`?plan=<key>`) or else that pack (`?pack=<key>`); `''` without a pricing page. */
  href: ComputedRef<string>
  /** Whether the person may buy a plan; a member who manages no billing is asked to ask one who does. */
  canManage: ComputedRef<boolean>
  /** `true` while the pricing loads. */
  isLoading: ComputedRef<boolean>
  /** `true` once the pricing has been read. */
  isReady: ComputedRef<boolean>
  /** Why the pricing could not be read, or `null`. The prompt offers no plan then, and its action still opens the pricing page. */
  error: ComputedRef<BackendError | null>
  /** Whether the prompt is hidden: dismissed within its cool-down, and, with one, until it is read in the browser. */
  isHidden: Readonly<Ref<boolean>>
  /** "Not now": hide the prompt for `cooldown`. */
  dismiss: () => void
  /** The prompt's words. */
  labels: UseLabelsReturn<'upgrade'>
}

/**
 * `<UpgradePrompt>` without its markup: the plans that unlock a feature, the
 * packs that sell it for good, the link to the first, whether the person may buy it, and "Not now" with
 * a cool-down.
 *
 * @example
 * ```ts
 * import { useUpgradePrompt } from '#backend/headless'
 *
 * const { plan, href, canManage } = useUpgradePrompt({ feature: 'illustrations' })
 * ```
 */
export function useUpgradePrompt(options: UseUpgradePromptOptions = {}): UseUpgradePromptReturn {
  // The plans and packs on sale that give the feature (or the ones named), in
  // the pricing's own order. A pricing that could not be read offers none: the
  // action still opens the pricing page.
  const named = () => {
    const [plans, packs] = [toValue(options.plans), toValue(options.packs)]
    return plans || packs ? { plans: plans ?? [], packs: packs ?? [] } : undefined
  }
  const gives = ({ featureKeys }: Pick<Plan | Pack, 'featureKeys'>) => {
    const feature = toValue(options.feature)
    // A backend older than the app answers no keys: it offers nothing then, never fails.
    return feature !== undefined && feature !== '' && (featureKeys as string[] | undefined)?.includes(feature) === true
  }
  const offer = useUpgradeOffer(
    plan => named()?.plans.includes(plan.key) ?? gives(plan),
    'UpgradePrompt',
    pack => named()?.packs.includes(pack.key) ?? gives(pack),
  )
  const labels = useLabels('upgrade', () => toValue(options.labels))
  const auth = useAuth()
  /** What the cool-down is kept under: the person, and the feature or the plans and packs offered. */
  const offered = () => toValue(options.feature) ?? Object.values(named() ?? {}).flat().join(',')
  const coolKey = () => `${auth.user.value?.id ?? 'visitor'}:${offered()}`
  /** Whether it is known who reads: a page's first moments have the session still loading. */
  const known = () => !auth.isLoading.value && (!auth.isAuthenticated.value || auth.user.value != null)
  // Read in the browser only: with a cool-down the prompt waits for it, so it never flashes before hiding.
  const hidden = ref(toValue(options.cooldown) !== undefined)
  onMounted(() => watch([offered, () => toValue(options.cooldown), coolKey, known], ([what, cooldown], [before]) => {
    if (cooldown !== undefined) hidden.value = !known() || coolingDown(coolKey(), cooldown)
    // With no cool-down, a dismissal holds for what it was made on, while the prompt is on the page.
    else if (what !== before) hidden.value = false
  }, { immediate: true }))
  function dismiss(): void {
    coolDown(coolKey(), auth.user.value?.id ?? null)
    hidden.value = true
    options.onDismissed?.()
  }
  return { plans: offer.plans, plan: offer.plan, packs: offer.packs, pack: offer.pack, href: offer.href, canManage: offer.canManage, isLoading: offer.isLoading, isReady: offer.isReady, error: offer.error, isHidden: hidden, dismiss, labels }
}
