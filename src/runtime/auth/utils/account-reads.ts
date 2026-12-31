import { shallowReactive, watch } from 'vue'
import type { AuthSession } from './auth-session'

type AuthClient = AuthSession['client']

/** Whose answers one client's reads hold. */
interface Holder {
  /** The account they were read for: its id, `null` signed out, `undefined` until the first session is known. */
  account: string | null | undefined
  /** Whether they ran for an account yet: they start with the first one that signs in (auth-read.ts). */
  started: boolean
  /** Whether they were read for another account before. */
  changed: boolean
  /** `true` while they are read again for this one. */
  isReading: boolean
}

/** What a component sees of the reads. */
export interface AccountReads {
  /** `true` while the reads run again for the account that just signed in. */
  isReading: () => boolean
  /** A read's data where it is the signed-in account's, else `null`. */
  own: <T>(read: { data: T | null, error?: unknown }) => T | null
}

const holders = new WeakMap<AuthClient, Holder>()

/**
 * Keep a client's shared reads to the account that is signed in. Better
 * Auth reads each once and again after its own routes, none of which is a
 * sign-in: without this, a page that stays mounted through one keeps the
 * last person's answer. `refetch` runs once per change
 * of account, however many components read.
 *
 * Must be called during component setup.
 */
export function useAccountReads(auth: Pick<AuthSession, 'client' | 'user' | 'isLoading' | 'isAuthenticated'>, refetch: () => Promise<unknown>): AccountReads {
  if (import.meta.server) return { isReading: () => false, own: read => read.data }
  const holder = holders.get(auth.client) ?? shallowReactive<Holder>({ account: undefined, started: false, changed: false, isReading: false })
  holders.set(auth.client, holder)
  /** The account signed in, `undefined` while that is not known. */
  const account = () => {
    if (auth.isLoading.value) return undefined
    return auth.isAuthenticated.value ? auth.user.value?.id : null
  }
  watch(account, async (now) => {
    if (now === undefined || now === holder.account) return
    holder.account = now
    // The first account's reads are its own; signed out, there is nothing to read.
    holder.isReading = holder.started && now !== null
    holder.started ||= now !== null
    if (!holder.isReading) return
    holder.changed = true
    await refetch()
    if (holder.account === now) holder.isReading = false
  }, { immediate: true, flush: 'sync' })
  return {
    isReading: () => holder.isReading,
    // A read that failed keeps the data it had: after a change of account, the last person's.
    own: read => (account() === null || holder.isReading || (holder.changed && read.error) ? null : read.data),
  }
}
