import type { DefaultFunctionArgs, FunctionReference } from 'convex/server'
import { computed, type ComputedRef, inject, type MaybeRefOrGetter, toValue } from 'vue'
import { ConvexAuthStateKey, useAction, useMutation } from 'nuxt-convex-module/client'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { diagnostics } from '../../core/utils/diagnostics'
import { useAdminQuery } from '../../core/utils/admin-query'
import { combineState } from '../../core/utils/state'
import { useBackendNamespace } from '../../core/utils/namespace'
import type { WaitlistApiRefs, WaitlistCaps, WaitlistConsole } from './use-waitlist'
import type { WaitlistStatus } from '../../../convex/access/waitlist/rules'

export type { WaitlistCaps, WaitlistConsole, WaitlistEntryRow } from './use-waitlist'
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
  /** Override the injected `api.waitlist` namespace. */
  api?: WaitlistApiRefs
  /** What to narrow the list by, live. */
  filter?: MaybeRefOrGetter<WaitlistFilter>
}

export interface UseAdminWaitlistReturn {
  /** The Waitlist tab's data, live. `null` for a caller who is no administrator, `undefined` while it is read. */
  console: ComputedRef<WaitlistConsole | null | undefined>
  /** `true` while it is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a change is saved. */
  isPending: ComputedRef<boolean>
  /** Why the last change failed, else why the read failed (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Admit entries by id, or the next `next` in line; each gets one "You're in" email. Takes a recent sign-in. Rejects on failure. */
  admit: (input: { ids: string[] } | { next: number }) => Promise<number>
  /** Decline entries; `abuse` removes them as abuse and takes back what they gave friends. Takes a recent sign-in. Rejects on failure. */
  decline: (ids: string[], options?: { abuse?: boolean }) => Promise<number>
  /** Keep a note on an entry. Takes a recent sign-in. Rejects on failure. */
  note: (id: string, note: string) => Promise<void>
  /** The room a wave has: the sign-in codes left this hour and the email plan's quota today. `null` for no administrator. Rejects on failure. */
  caps: () => Promise<WaitlistCaps | null>
  /** Plan the next wave (`size` from the front of the line, opening at `opensAt`), or clear it with `null`. Takes a recent sign-in. Rejects on failure. */
  plan: (wave: { size: number, opensAt?: number | null } | null) => Promise<void>
}

/**
 * The admin console's Waitlist tab, as data: the waiting people (the oldest
 * first, narrowed by a filter) with a count per status, and the changes an
 * administrator makes, through `backend/waitlist.ts`. Every change is an
 * administrator's in person and takes a recent sign-in
 * (`useReauthentication().withReauthentication` asks for one). A caller
 * who is no administrator reads `null` and `forbidden` in `error`.
 */
export function useAdminWaitlist(options: UseAdminWaitlistOptions = {}): UseAdminWaitlistReturn {
  const api = useBackendNamespace<WaitlistApiRefs>('waitlist', 'useAdminWaitlist', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const authLoading = computed(() => auth != null && auth.isLoading.value)
  const filter = computed(() => Object.fromEntries(Object.entries(toValue(options.filter) ?? {}).filter(([, value]) => typeof value === 'string' && value.trim())) as WaitlistFilter)
  const read = useAdminQuery(api.getWaitlistConsole, () => (signedOut.value ? 'skip' : filter.value))
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const call = <A extends DefaultFunctionArgs, R>(ref: FunctionReference<'mutation', 'public', A, R> | undefined, name: string) => {
    if (!ref && diagnostics.enabled) console.warn(`[nuxt-backend] useAdminWaitlist(): the backend exports no \`${name}\`: re-export it from backend/waitlist.ts with the rest of \`waitlist.api\`.`)
    const mutate = ref ? useMutation(ref) : null
    return (args: A) => run(async () => {
      if (!mutate) throw new Error(`[nuxt-backend] The Waitlist tab needs \`${name}\` re-exported from setupWaitlist() in backend/waitlist.ts, or pass \`{ api }\` to useAdminWaitlist().`)
      return await mutate(args as never) as R
    })
  }
  const admit = call(api.admitWaitlist, 'admitWaitlist')
  const decline = call(api.declineWaitlist, 'declineWaitlist')
  const note = call(api.noteWaitlist, 'noteWaitlist')
  const planWave = call(api.planWaitlistWave, 'planWaitlistWave')
  const readCaps = api.getWaitlistCaps ? useAction(api.getWaitlistCaps) : null

  const state = combineState({ reads: [read], session: { isLoading: authLoading }, actions: actions, refusalFirst: true })
  return {
    console: computed(() => {
      if (authLoading.value) return undefined
      if (signedOut.value || read.error.value?.code === 'forbidden') return null
      return read.data.value
    }),
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending,
    error: state.error,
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
