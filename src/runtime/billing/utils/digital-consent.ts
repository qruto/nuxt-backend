import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { backendError } from '../../../convex/core/errors.js'

/** The digital-content box of one place that sells credit packs. */
export interface DigitalConsentBox {
  /** Whether the buyer ticked it. It starts unticked. */
  agreed: Ref<boolean>
  /** Whether it shows (`appConfig.backend.billing.digitalConsent`). */
  shows: ComputedRef<boolean>
  /** What the pack's checkout says of it; throws the refusal the server gives an unticked box, before a checkout opens. */
  option: () => { digitalConsent?: true }
}

/**
 * The unticked box a credit pack's purchase asks first (Directive
 * 2011/83/EU, Art. 16(m)): the credits are there at once, so the buyer says
 * they want that and that they lose the right to withdraw. `sells` says
 * whether the caller could buy a pack here at all.
 *
 * @internal
 */
export function useDigitalConsent(sells: () => boolean): DigitalConsentBox {
  const config = useBackendConfig()
  const agreed = ref(false)
  const shows = computed(() => config.billing.digitalConsent && sells())
  return {
    agreed,
    shows,
    option: () => {
      if (!shows.value) return {}
      if (!agreed.value) throw backendError('invalid_input', { field: 'digitalConsent' }, '[nuxt-backend] Tick the digital-content box (`<PricingDigitalConsent>`) before you buy the pack.')
      return { digitalConsent: true }
    },
  }
}
