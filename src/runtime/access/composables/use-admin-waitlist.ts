import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import { adminCalls, useAdminRead } from '../../core/utils/admin-read'
import type { BackendError } from '../../core/utils/backend-error'
import { useBackendNamespace } from '../../core/utils/namespace'
import type { WaitlistApiRefs, WaitlistCaps, AdminWaitlist } from './use-waitlist'
import type { WaitlistStatus } from '../../../convex/access/waitlist/rules'

export type { WaitlistCaps, AdminWaitlist, WaitlistEntry } from './use-waitlist'
export type { WaitlistStatus } from '../../../convex/access/waitlist/rules'

/** What the Waitlist tab narrows its list by; an empty field narrows nothing. */
export interface WaitlistFilter {
  /** The status listed; `waiting` by default. */
  status?: WaitlistStatus
  domain?: string
  source?: string
  /** The question and the choice an answer must be: both or neither. */
  question?: string
  answer?: string
}

export interface UseAdminWaitlistOptions {
  /** Override the injected `api.backend`. */
  api?: WaitlistApiRefs
  /** What to narrow the list by, live. */
  filter?: MaybeRefOrGetter<WaitlistFilter>
}

export interface UseAdminWaitlistReturn {
  /** The Waitlist tab's data, live. `null` for a caller who is no administrator, `undefined` while it is read. */
  console: ComputedRef<AdminWaitlist | null | undefined>
  /** `true` while it is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a change is saved. */
  isPending: ComputedRef<boolean>
  /** `forbidden` for a caller who is no administrator, else why the last change failed, else why the read failed, else `null`. */
  error: ComputedRef<BackendError | null>
  /** Admit entries by id, or the next `next` in line; each gets one "You're in" email. Takes a recent sign-in. Rejects on failure. */
  admit: (input: { ids: string[] } | { next: number }) => Promise<number>
  /** Decline entries; `abuse` removes them as abuse and takes back what they gave friends. Takes a recent sign-in. Rejects on failure. */
  decline: (ids: string[], options?: { abuse?: boolean }) => Promise<number>
  /** Keep a note on an entry. Takes a recent sign-in. Rejects on failure. */
  note: (id: string, note: string) => Promise<void>
  /** The room a wave has: the sign-in codes left this hour and the email plan's quota today. `null` when the app's backend does not export `getAdminWaitlistCaps`. Rejects on failure, `forbidden` for a caller who is no administrator. */
  caps: () => Promise<WaitlistCaps | null>
  /** Plan the next wave (`size` from the front of the line, opening at `opensAt`), or clear it with `null`. Takes a recent sign-in. Rejects on failure. */
  plan: (wave: { size: number, opensAt?: number | null } | null) => Promise<void>
}

/**
 * The admin console's Waitlist tab, as data: the waiting people (the oldest
 * first, narrowed by a filter) with a count per status, and the changes an
 * administrator makes, through `backend/backend.ts`. Every change is an
 * administrator's in person and takes a recent sign-in
 * (`useReauthentication().withReauthentication` asks for one). A caller
 * who is no administrator reads `null` and `forbidden` in `error`.
 */
export function useAdminWaitlist(options: UseAdminWaitlistOptions = {}): UseAdminWaitlistReturn {
  const api = useBackendNamespace<WaitlistApiRefs>('waitlist', 'useAdminWaitlist', options.api)
  const filter = computed(() => Object.fromEntries(Object.entries(toValue(options.filter) ?? {}).filter(([, value]) => typeof value === 'string' && value.trim())) as WaitlistFilter)
  const { data, state, run } = useAdminRead(api.getAdminWaitlist, () => filter.value)
  const call = adminCalls(run, 'useAdminWaitlist()')
  const admit = call(api.admitWaitlist, 'admitWaitlist')
  const decline = call(api.declineWaitlist, 'declineWaitlist')
  const note = call(api.noteWaitlist, 'noteWaitlist')
  const planWave = call(api.planWaitlistWave, 'planWaitlistWave')
  const readCaps = api.getAdminWaitlistCaps ? useAction(api.getAdminWaitlistCaps) : null

  return {
    console: data,
    ...state,
    admit: async input => (await admit(input)).admitted,
    decline: async (ids, { abuse } = {}) => (await decline({ ids, ...(abuse ? { abuse } : {}) })).declined,
    note: async (id, text) => {
      await note({ id, note: text })
    },
    caps: () => run(async () => (readCaps ? await readCaps({}) : null), { silent: true }),
    plan: async (wave) => {
      await planWave(wave ? { size: wave.size, ...(wave.opensAt != null ? { opensAt: wave.opensAt } : {}) } : { size: null })
    },
  }
}
