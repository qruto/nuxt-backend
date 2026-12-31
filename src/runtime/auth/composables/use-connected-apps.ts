import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { ConnectedApp, ConnectedApps } from '../../../convex/agents/index'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export type { ConnectedApp } from '../../../convex/agents/index'

/** The functions behind the connected apps, which `backend/backend.ts` deploys once `defineBackend` has an `agents` key. */
export interface ConnectedAppsApi {
  listConnectedApps?: FunctionReference<'query', 'public', Record<string, never>, ConnectedApps | null>
  disconnectApp?: FunctionReference<'mutation', 'public', { connectionId: string }, null>
}

export interface UseConnectedAppsOptions {
  /** Override the injected `api.backend`. */
  api?: ConnectedAppsApi
}

export interface UseConnectedAppsReturn {
  /** The AI assistants the person connected, live, the newest first: `[]` when signed out, `undefined` until the first read lands and after a failed one. */
  apps: ComputedRef<ConnectedApp[] | undefined>
  /** The address a person gives their assistant to connect it (`https://app.example.com/mcp`), or `null` until it is read. */
  address: ComputedRef<string | null>
  /** `true` while the session is still being read and until the first read lands (always `false` when signed out). */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while `disconnect` runs. */
  isPending: ComputedRef<boolean>
  /** Why the last `disconnect` failed, else why the list could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** End an assistant's access by its connection's `id`. Its next call is refused, and the list updates on its own. Rejects with the failure, which `error` also holds. */
  disconnect: (id: string) => Promise<void>
}

/**
 * The AI assistants the signed-in person connected to the app (Claude,
 * ChatGPT, Cursor and other clients of the Model Context Protocol): list
 * them, end one's access, and read the address that connects one more. Each
 * works as the person, in the one workspace they picked, with the
 * permissions they left on.
 *
 * Needs the `agents` key of `defineBackend`. Without it the list stays empty.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { apps, address, disconnect, isPending } = useConnectedApps()
 * </script>
 * <template>
 *   <p>Connect your assistant to {{ address }}</p>
 *   <ul>
 *     <li v-for="connection in apps" :key="connection.id">
 *       {{ connection.app.name }} in {{ connection.workspace.name }}
 *       <button :aria-disabled="isPending || undefined" @click="isPending || disconnect(connection.id)">Disconnect</button>
 *     </li>
 *   </ul>
 * </template>
 * ```
 */
export function useConnectedApps(options: UseConnectedAppsOptions = {}): UseConnectedAppsReturn {
  const api = useBackendNamespace<ConnectedAppsApi>('agents', 'useConnectedApps', options.api)
  const { signedOut, authLoading } = useSessionGate()
  const read = useLiveQuery(api.listConnectedApps, () => (signedOut.value ? 'skip' : {}))
  const runDisconnect = api.disconnectApp ? useMutation(api.disconnectApp) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions

  const apps = computed<ConnectedApp[] | undefined>(() => {
    if (authLoading.value) return undefined
    if (signedOut.value || !api.listConnectedApps || read.data.value === null) return []
    // A query can't read the clock, so the server returns connections that ran out too.
    const now = Date.now()
    return read.data.value?.apps.filter(connection => connection.expiresAt > now)
  })
  const { isLoading, isReady, error } = combineState({ reads: [read], session: { isLoading: authLoading }, actions })

  return {
    apps,
    address: computed(() => read.data.value?.address ?? null),
    isLoading,
    isReady,
    isPending,
    error,
    disconnect: id => run(async () => {
      if (!runDisconnect) throw missingFunction('disconnectApp', 'useConnectedApps()', 'agents')
      await runDisconnect({ connectionId: id })
    }),
  }
}
