import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, ref, type Ref } from 'vue'
import type { AdminCosts, PersonCost } from '../../../convex/ai/config'
import type { BackendError } from '../../core/utils/backend-error'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useWindowedRead, windowStart } from '../../core/utils/windowed-read'

export type { AdminCosts, PersonCost } from '../../../convex/ai/config'

/** The windows the Costs tab offers, in days; the first is the default. */
export const COST_WINDOWS = [30, 7, 90] as const

/** One of {@link COST_WINDOWS}. */
export type CostWindow = typeof COST_WINDOWS[number]

/** The function the Costs tab reads. */
export interface AiCostsApiRefs {
  getAdminCosts?: FunctionReference<'query', 'public', { since: number }, AdminCosts>
}

export interface UseAiCostsOptions {
  /** Override the injected `api.backend`. */
  api?: AiCostsApiRefs
  /** The window to open on, in days. Default 30. */
  days?: CostWindow
}

export interface UseAiCostsReturn {
  /** The window in days: set it to read another. */
  days: Ref<CostWindow>
  /** What AI cost over the window, as of the last read. `null` for a caller who is no administrator, `undefined` until it is read. */
  costs: ComputedRef<AdminCosts | null | undefined>
  /** `true` while a read is on its way. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** Why the last read failed (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Read the window again. */
  refresh: () => Promise<void>
}

/**
 * The admin console's Costs tab, as data: what each person's AI calls cost
 * over the last 7, 30 or 90 days, through `backend/backend.ts`'s `getAdminCosts`,
 * which only answers administrators. A read, not a subscription: it runs
 * when the tab opens, when the window changes and on `refresh()`, since
 * every AI call that ends would rerun a live one.
 *
 * @internal
 */
export function useAiCosts(options: UseAiCostsOptions = {}): UseAiCostsReturn {
  const api = useBackendNamespace<AiCostsApiRefs>('ai', 'useAiCosts', options.api)
  const days = ref<CostWindow>(options.days ?? COST_WINDOWS[0])
  const query = api.getAdminCosts
  const { data, signedOut, ...read } = useWindowedRead(query && (convex => convex.query(query, { since: windowStart(days.value) })), [days])

  return {
    days,
    // A caller who is no administrator is refused in words: `forbidden` in `error`.
    costs: computed(() => (signedOut.value || read.error.value?.code === 'forbidden' ? null : data.value)),
    ...read,
  }
}

/** Who a row names, for the table: the account's name, else its address, else what the row holds. */
export function personName(person: Pick<PersonCost, 'who' | 'name' | 'email'>): string {
  return person.name || person.email || person.who
}
