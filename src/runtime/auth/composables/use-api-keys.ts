import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef } from 'vue'
import { useAction, useMutation } from 'nuxt-convex-module/client'
import type { Permission } from '../../../convex/core/permissions'
import type { ApiKey, ApiKeyList, ApiKeyOverlap, NewApiKey } from '../../../convex/keys/index'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export type { ApiKey, ApiKeyOverlap, NewApiKey } from '../../../convex/keys/index'
export type { Permission } from '../../../convex/core/permissions'

/** What a new key is made of. */
export interface NewApiKeyInput {
  /** What will use it, up to 60 characters. */
  name: string
  /** What it may do: names of the app's `permissions`, at least one. */
  permissions: string[]
  /** How many days it works. Left out, it never ends, where the app's `apiKeys.maxDays` allows that. */
  days?: number
  /** The most credits it may spend in a calendar month (UTC). Left out, no cap. */
  monthlyCredits?: number
}

/** What a key's replacement is made of. */
export interface ApiKeyReplacement {
  id: string
  /** How long the old secret works on: `none` stops it at once, for one that leaked. */
  overlap: ApiKeyOverlap
  /** How many days the key works from now, as for a new one. */
  days?: number
}

/** What changes about a key: only the fields given. */
export interface ApiKeyChange {
  id: string
  name?: string
  permissions?: string[]
  /** The most credits it may spend in a calendar month; `null` takes the cap off. */
  monthlyCredits?: number | null
}

/** The functions `backend/backend.ts` deploys. */
export interface UseApiKeysApi {
  listApiKeys?: FunctionReference<'query', 'public', Record<string, never>, ApiKeyList | null>
  listPermissions?: FunctionReference<'query', 'public', Record<string, never>, Permission[] | null>
  createApiKey?: FunctionReference<'action', 'public', { name: string, permissions: string[], days?: number, monthlyCredits?: number }, NewApiKey>
  replaceApiKey?: FunctionReference<'action', 'public', { id: string, overlap: ApiKeyOverlap, days?: number }, NewApiKey>
  updateApiKey?: FunctionReference<'mutation', 'public', { id: string, name?: string, permissions?: string[], monthlyCredits?: number | null }, null>
  revokeApiKey?: FunctionReference<'mutation', 'public', { id: string }, null>
}

export interface UseApiKeysOptions {
  /** Override the injected `api.backend`. */
  api?: UseApiKeysApi
}

export interface UseApiKeysReturn {
  /**
   * The active workspace's keys, live: the working ones, and for 90 days
   * the ones that ended. `[]` when signed out and for a member who may not
   * manage them (`canManage`); `undefined` while they are still being read.
   */
  keys: ComputedRef<ApiKey[] | undefined>
  /** What a key may be allowed to do: the app's `permissions`, in its order. `undefined` while they are still being read. */
  permissions: ComputedRef<Permission[] | undefined>
  /** Those of them this person may give a key: what their own role in the workspace holds. Empty until the keys were read. */
  assignable: ComputedRef<string[]>
  /** Whether this person manages the workspace's keys: their role holds `api-keys:manage`, as an owner's and an admin's do. `false` until the keys were read. */
  canManage: ComputedRef<boolean>
  /** How many keys may work at a time. `undefined` until the keys were read, and for whoever may not manage them. */
  max: ComputedRef<number | undefined>
  /** The most days a key may work, `null` where one may work without an end. `undefined` as `max` is. */
  maxDays: ComputedRef<number | null | undefined>
  /** Whether calls can cost credits, so that a monthly cap means something. */
  usesCredits: ComputedRef<boolean>
  /** `true` while the session, the keys or the permissions are still being read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the keys and the permissions were read without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the keys could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** Make a key. Resolves with its secret, which is never shown again. Asks for a recent sign-in. */
  create: (key: NewApiKeyInput) => Promise<NewApiKey>
  /** Give a key a new secret and a new end. Resolves with the secret, which is never shown again. Asks for a recent sign-in. */
  replace: (replacement: ApiKeyReplacement) => Promise<NewApiKey>
  /** Change a key's name, permissions or monthly cap. Asks for a recent sign-in. */
  update: (change: ApiKeyChange) => Promise<void>
  /** Turn a key off, for good and at once. */
  revoke: (id: string) => Promise<void>
}

/**
 * The API keys of the active workspace, for whoever manages them there
 * (`api-keys:manage`): the live list, and making, changing, replacing and
 * turning off a key. A key belongs to the workspace, so it works on when its
 * maker leaves. Nobody gives a key more than their own role holds
 * (`assignable`). Needs the `apiKeys` key of `defineBackend`.
 *
 * `create` and `replace` resolve with the secret once: the backend keeps
 * only its hash. Show it, and keep it nowhere. They and `update` need a
 * recent sign-in, so run them through `withReauthentication`, as
 * `<ApiKeySettings>` does.
 *
 * The list never throws: a failed read shows in `error`. The actions reject
 * on failure and mirror it into `error`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { keys, create, revoke } = useApiKeys()
 * const { withReauthentication } = useReauthentication()
 * const secret = ref('')
 *
 * async function make() {
 *   const made = await withReauthentication(() => create({ name: 'Website', permissions: ['strips:read'], days: 90 }))
 *   secret.value = made.secret
 * }
 * </script>
 * ```
 */
export function useApiKeys(options: UseApiKeysOptions = {}): UseApiKeysReturn {
  const api = useBackendNamespace<UseApiKeysApi>('apiKeys', 'useApiKeys', options.api)
  const { signedOut, authLoading } = useSessionGate()
  const args = () => (signedOut.value ? 'skip' as const : {})
  const list = useLiveQuery(api.listApiKeys, args)
  const allowed = useLiveQuery(api.listPermissions, args)
  const actions = useActions({ signedOut: () => signedOut.value })
  const state = combineState({ reads: [list, allowed], session: { isLoading: authLoading }, actions })

  const createKey = api.createApiKey && useAction(api.createApiKey)
  const replaceKey = api.replaceApiKey && useAction(api.replaceApiKey)
  const updateKey = api.updateApiKey && useMutation(api.updateApiKey)
  const revokeKey = api.revokeApiKey && useMutation(api.revokeApiKey)
  /** The function an action calls, or the refusal that says what the app lacks. */
  function deployed<T>(call: T | undefined, name: string): T {
    if (!call) throw missingFunction(name, 'useApiKeys()', 'apiKeys')
    return call
  }

  /** What a read holds for this person: nothing (`empty`) signed out, without the function, and where the server answered `null`. */
  const held = <T, E>(read: { data: ComputedRef<T | null | undefined> }, exists: boolean, empty: E): T | E | undefined => {
    if (authLoading.value) return undefined
    return signedOut.value || !exists ? empty : read.data.value === null ? empty : read.data.value
  }
  const page = computed(() => held(list, Boolean(api.listApiKeys), null))

  return {
    keys: computed(() => (page.value === null ? [] : page.value?.keys)),
    permissions: computed(() => held(allowed, Boolean(api.listPermissions), [])),
    assignable: computed(() => page.value?.assignable ?? []),
    canManage: computed(() => Boolean(page.value)),
    max: computed(() => page.value?.max),
    maxDays: computed(() => page.value?.maxDays),
    usesCredits: computed(() => page.value?.credits === true),
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending: state.isPending,
    error: state.error,
    create: key => actions.run(async () => await deployed(createKey, 'createApiKey')(key)),
    replace: replacement => actions.run(async () => await deployed(replaceKey, 'replaceApiKey')(replacement)),
    update: change => actions.run(async () => {
      await deployed(updateKey, 'updateApiKey')(change)
    }),
    revoke: id => actions.run(async () => {
      await deployed(revokeKey, 'revokeApiKey')({ id })
    }),
  }
}
