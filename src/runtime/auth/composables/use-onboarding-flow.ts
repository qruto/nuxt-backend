import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { usePricing } from '../../billing/composables/use-pricing'
import { useApiNamespace } from '../../core/utils/namespace'
import { ONBOARDING_STEPS, useOnboarding, type UseOnboardingReturn } from './use-onboarding'

export interface UseOnboardingFlowOptions {
  /** The steps in order: built-in ones by name and your own by name. Default: `profile`, `workspace`, `teammates` and `plan`. */
  steps?: MaybeRefOrGetter<readonly string[] | undefined>
  /** Keep the `plan` step even when the catalog sells no plan: the app renders a plan step of its own. */
  keepPlan?: MaybeRefOrGetter<boolean | undefined>
  /** Copy, over `appConfig.backend.labels.onboarding` and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'onboarding'> | undefined>
  /** Called once the first run is stamped as finished: completed or skipped. */
  onDone?: () => void
}

export interface UseOnboardingFlowReturn extends UseOnboardingReturn {
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
}

/**
 * `<OnboardingFlow>` without its markup: `useOnboarding` with the package's
 * steps, where the `plan` step stays only while the catalog sells a plan.
 *
 * @example
 * ```ts
 * const { step, next, skip } = useOnboardingFlow({ onDone: () => navigateTo('/') })
 * ```
 */
export function useOnboardingFlow(options: UseOnboardingFlowOptions = {}): UseOnboardingFlowReturn {
  // The plan step needs a catalog that sells a plan; with none it leaves the list.
  const priced = Boolean(useApiNamespace<{ getPricing?: unknown }>('billing')?.getPricing)
  const pricing = priced ? usePricing({ server: false }) : null
  const planOnSale = computed(() => pricing?.plans.value?.some(plan => !plan.retired && !plan.free) === true)
  const steps = computed(() => (toValue(options.steps) ?? ONBOARDING_STEPS).filter(step => step !== 'plan' || toValue(options.keepPlan) === true || planOnSale.value))
  const onboarding = useOnboarding({ steps, labels: () => toValue(options.labels), onDone: () => options.onDone?.() })
  return Object.assign(onboarding, {
    errorText: computed(() => (onboarding.error.value ? onboarding.labels.errorMessage(onboarding.error.value) : null)),
  })
}
