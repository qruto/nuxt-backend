import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { backendError } from '../../../convex/core/errors.js'

/** The consent box of one place that sells credit packs, or plans. */
export interface DigitalConsentBox {
  /** Whether the buyer ticked it. It starts unticked. */
  agreed: Ref<boolean>
  /** Whether it shows (`appConfig.backend.billing.digitalConsent`, a plan's `planConsent`). */
  shows: ComputedRef<boolean>
  /** What the checkout says of it; throws the refusal the server gives an unticked box, before a checkout opens. */
  option: () => { digitalConsent?: true | 'content' }
}

/**
 * The unticked box a purchase asks first (Directive 2011/83/EU, Art. 7(3)
 * and 8(8)): the credits are there, or the plan starts, at once, so the
 * buyer says they want that, and what it means for their right to withdraw.
 * `sells` says whether the caller could buy one here at all, and `kind`
 * which of the two it is.
 *
 * @internal
 */
export function useDigitalConsent(sells: () => boolean, kind: MaybeRefOrGetter<'pack' | 'plan'> = 'pack'): DigitalConsentBox {
  const config = useBackendConfig()
  const agreed = ref(false)
  const asks = computed(() => (toValue(kind) === 'plan' ? config.billing.planConsent && 'plan' : config.billing.digitalConsent))
  // Other words, another consent: a tick given to the old ones doesn't count.
  watch(asks, () => {
    agreed.value = false
  }, { flush: 'sync' })
  const shows = computed(() => !!asks.value && sells())
  return {
    agreed,
    shows,
    option: () => {
      if (!shows.value) return {}
      if (!agreed.value) throw backendError('invalid_input', { field: 'digitalConsent' }, '[nuxt-backend] Tick the consent box (`<PricingDigitalConsent>`) before you buy.')
      return { digitalConsent: asks.value === 'content' ? 'content' : true }
    },
  }
}
