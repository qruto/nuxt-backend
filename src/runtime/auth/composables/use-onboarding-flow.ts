import { computed, type ComputedRef, type MaybeRefOrGetter, ref, toValue } from 'vue'
import { until } from '@vueuse/core'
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
 * import { useOnboardingFlow } from '#backend/headless'
 *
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
  // Until the catalog is read, the plan step may still come: the step before it is not the last yet, and leaving it waits to know.
  const isUndecided = computed(() => pricing !== null && pricing.plans.value === undefined && !pricing.error.value
    && toValue(options.keepPlan) !== true && (toValue(options.steps) ?? ONBOARDING_STEPS).includes('plan'))
  const { isLast, isPending, next } = onboarding
  const waiting = ref(false)
  async function forward(): Promise<boolean> {
    if (waiting.value) return false
    if (isLast.value && isUndecided.value) {
      waiting.value = true
      await until(isUndecided).toBe(false).finally(() => {
        waiting.value = false
      })
    }
    return next()
  }
  return Object.assign(onboarding, {
    isLast: computed(() => isLast.value && !isUndecided.value),
    isPending: computed(() => waiting.value || isPending.value),
    next: forward,
    skip: forward,
    errorText: computed(() => (onboarding.error.value ? onboarding.labels.errorMessage(onboarding.error.value) : null)),
  })
}
