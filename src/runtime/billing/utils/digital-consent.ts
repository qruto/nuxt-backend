import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { backendError } from '../../../convex/core/errors.js'
import { isLifetimePack, type SoldPack } from './lifetime-pack'

/**
 * Whether a pack is sold behind the box, as the server takes it: the
 * credits' wording is about credits alone, digital content's about anything
 * but a plan, which is a service. A pack sold without one leaves its buyer
 * the whole price back for 14 days.
 */
const asksOf = (asks: boolean | 'content', pack: SoldPack): boolean => (asks === 'content' ? pack.plan === undefined : asks && !isLifetimePack(pack))

/** The consent box of one place that sells packs, or plans. */
export interface DigitalConsentBox {
  /** Whether the buyer ticked it. It starts unticked. */
  agreed: Ref<boolean>
  /** Whether it shows (`appConfig.backend.billing.digitalConsent`, a plan's `planConsent`). */
  shows: ComputedRef<boolean>
  /** What the checkout says of it, of this pack; throws the refusal the server gives an unticked box, before a checkout opens. */
  option: (pack?: SoldPack) => { digitalConsent?: true | 'content' }
  /** Whether a pack is sold behind the box. */
  asks: (pack: SoldPack) => boolean
}

/**
 * The unticked box a purchase asks first (Directive 2011/83/EU, Art. 7(3)
 * and 8(8)): the credits are there, or the plan starts, at once, so the
 * buyer says they want that, and what it means for their right to withdraw.
 * `sells` says whether the caller could buy one here at all, or which packs
 * they could, and `kind` which of the two it is.
 *
 * @internal
 */
export function useDigitalConsent(sells: () => boolean | SoldPack[], kind: MaybeRefOrGetter<'pack' | 'plan'> = 'pack'): DigitalConsentBox {
  const config = useBackendConfig()
  const agreed = ref(false)
  const isPlan = () => toValue(kind) === 'plan'
  const asks = computed(() => (isPlan() ? config.billing.planConsent && 'plan' : config.billing.digitalConsent))
  const asksFor = (pack: SoldPack) => asksOf(config.billing.digitalConsent, pack)
  // Other words, another consent: a tick given to the old ones doesn't count.
  watch(asks, () => {
    agreed.value = false
  }, { flush: 'sync' })
  const shows = computed(() => {
    const sold = !!asks.value && sells()
    return typeof sold === 'boolean' ? sold : sold.some(asksFor)
  })
  return {
    agreed,
    shows,
    asks: asksFor,
    option: (pack) => {
      if (!shows.value || (pack && !asksFor(pack))) return {}
      if (!agreed.value) throw backendError('invalid_input', { field: 'digitalConsent' }, '[nuxt-backend] Tick the consent box (`<PricingDigitalConsent>`) before you buy.')
      return { digitalConsent: asks.value === 'content' ? 'content' : true }
    },
  }
}
