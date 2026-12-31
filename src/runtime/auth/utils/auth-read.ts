import { effectScope, shallowRef, watch } from 'vue'
import type { AuthSession } from './auth-session'

type AuthClient = AuthSession['client']

/** A Better Auth read the client offers as a hook: `useListOrganizations`, `useActiveMember`, … */
type ReadHook = { [Name in keyof AuthClient]: Name extends `use${string}` ? Name : never }[keyof AuthClient]

/** A read that asks nothing: on its way still, or settled with nothing. */
const unread = (isPending: boolean) => ({ data: null, error: null, isPending, isRefetching: false, refetch: async () => {} })

/**
 * One of the auth client's reads of an account, as a component reads it. It
 * runs once somebody is signed in, and answers nothing until then: the
 * server would refuse each, a visitor would pay for it on every page (each
 * is a function call), and the first one loads the whole auth client, which
 * the base module leaves out of a page nobody is signed in on.
 *
 * On the server Better Auth's stores never fetch, so each reads pending for
 * the whole render, and each is one store for every request: subscribing to
 * it in a scope no server render disposes kept a listener on it for good,
 * per call. A server render reads the same pending state from a ref of its own.
 *
 * Must be called during component setup.
 */
export function useAuthRead<Name extends ReadHook>(auth: Pick<AuthSession, 'client' | 'isLoading' | 'isAuthenticated'>, name: Name): ReturnType<AuthClient[Name]> {
  const read = shallowRef<unknown>(unread(true))
  if (import.meta.server) return read as never
  const scope = effectScope()
  let isRunning = false
  watch(() => (auth.isLoading.value ? undefined : auth.isAuthenticated.value), (signedIn) => {
    if (signedIn === undefined || isRunning) return
    isRunning = signedIn
    if (!signedIn) {
      read.value = unread(false)
      return
    }
    scope.run(() => watch((auth.client[name] as () => ReturnType<AuthClient[Name]>)(), (state) => {
      read.value = state
    }, { immediate: true, flush: 'sync' }))
  }, { immediate: true, flush: 'sync' })
  return read as never
}
