import { computed, type ComputedRef } from 'vue'
import type { BillingProviderName } from '../../../convex/billing/providers/types.js'
import type { FormerPlan } from '../../../convex/billing/types/records.js'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { contactHref } from '../../core/utils/contact-href'

/** Each provider as its receipts sign it. */
const PROVIDER_NAMES: Readonly<Record<BillingProviderName, string>> = { polar: 'Polar', stripe: 'Stripe', dodo: 'Dodo Payments', creem: 'Creem' }

export interface FormerPlanNote {
  /** What the note's words name: the plan, or "your earlier plan" where its name is not known, and who bills it. */
  words: { plan: string, provider: string }
  endsAt: number | null
}

/**
 * The note about a plan that a former provider still bills, for whoever
 * manages the billing: the backend holds no key to that provider, so it
 * links to no portal, only to the app's own contact
 * (`legal.contactPoints.users`, else `legal.contact`), when that is a link.
 */
export function useFormerPlanNote(
  { former, canManage }: { former: ComputedRef<FormerPlan | null>, canManage: ComputedRef<boolean> },
  nameOf: (plan: string) => string | undefined,
  unnamed: () => string,
): { note: ComputedRef<FormerPlanNote | null>, contact: ComputedRef<string | null> } {
  const config = useBackendConfig()
  return {
    note: computed(() => {
      const held = former.value
      if (!held || !canManage.value) return null
      return { words: { plan: (held.plan === null ? undefined : nameOf(held.plan)) ?? unnamed(), provider: PROVIDER_NAMES[held.provider] }, endsAt: held.endsAt }
    }),
    contact: computed(() => contactHref((config.legal?.contactPoints?.users?.trim() || config.legal?.contact?.trim()) ?? '')),
  }
}
