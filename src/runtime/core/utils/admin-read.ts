import type { DefaultFunctionArgs, FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { computed, type ComputedRef } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import { useActions, type Actions } from './actions'
import { diagnostics } from './diagnostics'
import { useLiveQuery } from './live-query'
import { missingFunction } from './missing-function'
import { useSessionGate } from './session-gate'
import { combineState, type CombinedState } from './state'

/** What an administrator's composable is made of: its page's read, the state fields it returns, and how it runs a change. */
export interface AdminRead<T> {
  /** The page: `undefined` while it loads, `null` for a caller who is signed out or no administrator. */
  data: ComputedRef<T | null | undefined>
  /** `isLoading`, `isReady`, `isPending` and `error`, a refusal of the page before any failure of a change. */
  state: CombinedState
  run: Actions['run']
}

/**
 * The read behind a tab of the admin console, live while someone is signed
 * in. `query` is `undefined` for a function the app's backend does not
 * export: the page then never loads, and is ready with nothing.
 */
export function useAdminRead<Query extends FunctionReference<'query'>>(query: Query | undefined, args: () => FunctionArgs<Query>): AdminRead<FunctionReturnType<Query>> {
  const { signedOut, authLoading } = useSessionGate()
  const read = useLiveQuery(query, () => (signedOut.value ? 'skip' as const : args()))
  const actions = useActions({ signedOut: () => signedOut.value })
  return {
    data: computed(() => {
      if (authLoading.value) return undefined
      if (signedOut.value || read.error.value?.code === 'forbidden') return null
      return read.data.value
    }),
    state: combineState({ reads: [read], session: { isLoading: authLoading }, actions, refusalFirst: true }),
    run: actions.run,
  }
}

/**
 * The mutations of an administrator's composable: `call(api.x, 'x')` in
 * setup, once each. One the app's backend does not export warns in
 * development, and rejects when it is called.
 */
export function adminCalls(run: Actions['run'], caller: string) {
  return <A extends DefaultFunctionArgs, R>(ref: FunctionReference<'mutation', 'public', A, R> | undefined, name: string) => {
    if (!ref && diagnostics.enabled) console.warn(missingFunction(name, caller).message)
    const mutate = ref ? useMutation(ref) : null
    return (args: A) => run(async () => {
      if (!mutate) throw missingFunction(name, caller)
      return await mutate(args as never) as R
    })
  }
}
