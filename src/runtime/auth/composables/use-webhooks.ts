import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { NewWebhookSecret, WebhookEndpointList, WebhookSecretOverlap } from '../../../convex/webhooks/functions'
import type { WebhookEndpoint, WebhookEvent } from '../../../convex/webhooks/index'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { deployed } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'

export type { NewWebhookSecret, WebhookSecretOverlap } from '../../../convex/webhooks/functions'
export type { WebhookEndpoint, WebhookEvent } from '../../../convex/webhooks/index'

/** What a new webhook is made of. */
export interface NewWebhookInput {
  /** Where the other system listens: public, and `https`. */
  url: string
  /** The events it hears, by name. Left out, every one, and those the app adds later. */
  events?: string[]
  /** What listens there, up to 200 characters. */
  description?: string
}

/** What changes about a webhook: only the fields given. */
export interface WebhookChange {
  id: string
  url?: string
  /** The events it hears; `[]` for every one. */
  events?: string[]
  /** `null` clears it. */
  description?: string | null
}

/** The functions `backend/backend.ts` deploys. */
export interface UseWebhooksApi {
  listWebhookEndpoints?: FunctionReference<'query', 'public', Record<string, never>, WebhookEndpointList | null>
  addWebhookEndpoint?: FunctionReference<'mutation', 'public', { url: string, events?: string[], description?: string }, NewWebhookSecret>
  updateWebhookEndpoint?: FunctionReference<'mutation', 'public', { id: string, url?: string, events?: string[], description?: string | null }, null>
  replaceWebhookSecret?: FunctionReference<'mutation', 'public', { id: string, overlap: WebhookSecretOverlap }, NewWebhookSecret>
  setWebhookPaused?: FunctionReference<'mutation', 'public', { id: string, paused: boolean }, null>
  removeWebhookEndpoint?: FunctionReference<'mutation', 'public', { id: string }, null>
  testWebhookEndpoint?: FunctionReference<'mutation', 'public', { id: string }, { deliveryId: string }>
}

export interface UseWebhooksOptions {
  /** Override the injected `api.backend`. */
  api?: UseWebhooksApi
}

export interface UseWebhooksReturn {
  /**
   * The active workspace's webhooks, live, oldest first. `[]` when signed
   * out and for a member who may not manage them (`canManage`); `undefined`
   * while they are still being read.
   */
  webhooks: ComputedRef<WebhookEndpoint[] | undefined>
  /** What a webhook can hear: the app's `webhooks.events`, in its order. Empty until the webhooks were read. */
  events: ComputedRef<WebhookEvent[]>
  /** Whether this person manages the workspace's webhooks: their role holds `webhooks:manage`, as an owner's and an admin's do. `false` until the webhooks were read. */
  canManage: ComputedRef<boolean>
  /** How many webhooks the workspace may have. `undefined` until they were read, and for whoever may not manage them. */
  max: ComputedRef<number | undefined>
  /** `true` while the session or the webhooks are still being read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the webhooks were read without an error. */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the webhooks could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** Add a webhook. Resolves with its signing secret, which is never shown again. Asks for a recent sign-in. */
  add: (webhook: NewWebhookInput) => Promise<NewWebhookSecret>
  /** Change where a webhook leads, what it hears or its description. Asks for a recent sign-in. */
  update: (change: WebhookChange) => Promise<void>
  /** Give a webhook a new secret; the old one works beside it for `overlap`, `none` for one that leaked. Resolves with the secret, which is never shown again. Asks for a recent sign-in. */
  replaceSecret: (id: string, overlap: WebhookSecretOverlap) => Promise<NewWebhookSecret>
  /** Turn a webhook off. What still waited to go to it is given up. */
  turnOff: (id: string) => Promise<void>
  /** Turn a webhook on again, whatever it went off for. */
  turnOn: (id: string) => Promise<void>
  /** Remove a webhook, and the log of what was sent to it. */
  remove: (id: string) => Promise<void>
  /** Send a test event to a webhook, whatever it hears. Resolves with the delivery's id, for `useWebhookDeliveries`. */
  sendTest: (id: string) => Promise<string>
}

/**
 * The webhooks of the active workspace, for whoever manages them there
 * (`webhooks:manage`): which other systems hear what happens in the app.
 * The live list, and adding, changing, turning off, testing and removing
 * one. Needs the `webhooks` key of `defineBackend`, which names the events.
 * What was sent to one is `useWebhookDeliveries`.
 *
 * `add` and `replaceSecret` resolve with the signing secret once. Show it,
 * and keep it nowhere: the other system checks with it that a message comes
 * from your app. They and `update` need a recent sign-in, so run them
 * through `withReauthentication`, as `<WebhookSettings>` does.
 *
 * The list never throws: a failed read shows in `error`. The actions reject
 * on failure and mirror it into `error`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { webhooks, add } = useWebhooks()
 * const { withReauthentication } = useReauthentication()
 * const secret = ref('')
 *
 * async function addAccounting() {
 *   const added = await withReauthentication(() => add({ url: 'https://hooks.acme.com/panels', events: ['strip.finished'] }))
 *   secret.value = added.secret
 * }
 * </script>
 * ```
 */
export function useWebhooks(options: UseWebhooksOptions = {}): UseWebhooksReturn {
  const api = useBackendNamespace<UseWebhooksApi>('outgoing', 'useWebhooks', options.api)
  const { signedOut, authLoading } = useSessionGate()
  const list = useLiveQuery(api.listWebhookEndpoints, () => (signedOut.value ? 'skip' as const : {}))
  const actions = useActions({ signedOut: () => signedOut.value })
  const state = combineState({ reads: [list], session: { isLoading: authLoading }, actions })

  const call = deployed('useWebhooks()', 'webhooks')
  const addEndpoint = api.addWebhookEndpoint && useMutation(api.addWebhookEndpoint)
  const updateEndpoint = api.updateWebhookEndpoint && useMutation(api.updateWebhookEndpoint)
  const newSecret = api.replaceWebhookSecret && useMutation(api.replaceWebhookSecret)
  const setPaused = api.setWebhookPaused && useMutation(api.setWebhookPaused)
  const removeEndpoint = api.removeWebhookEndpoint && useMutation(api.removeWebhookEndpoint)
  const testEndpoint = api.testWebhookEndpoint && useMutation(api.testWebhookEndpoint)

  /** The page, `null` for whoever has none to read, `undefined` while it is read. */
  const page = computed(() => {
    if (authLoading.value) return undefined
    return signedOut.value || !api.listWebhookEndpoints ? null : list.data.value
  })
  const paused = (id: string, off: boolean) => actions.run(async () => {
    await call(setPaused, 'setWebhookPaused')({ id, paused: off })
  })

  return {
    webhooks: computed(() => (page.value === null ? [] : page.value?.endpoints)),
    events: computed(() => page.value?.events ?? []),
    canManage: computed(() => Boolean(page.value)),
    max: computed(() => page.value?.max),
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending: state.isPending,
    error: state.error,
    add: webhook => actions.run(async () => await call(addEndpoint, 'addWebhookEndpoint')({ ...webhook })),
    update: change => actions.run(async () => {
      await call(updateEndpoint, 'updateWebhookEndpoint')({ ...change })
    }),
    replaceSecret: (id, overlap) => actions.run(async () => await call(newSecret, 'replaceWebhookSecret')({ id, overlap })),
    turnOff: id => paused(id, true),
    turnOn: id => paused(id, false),
    remove: id => actions.run(async () => {
      await call(removeEndpoint, 'removeWebhookEndpoint')({ id })
    }),
    sendTest: id => actions.run(async () => (await call(testEndpoint, 'testWebhookEndpoint')({ id })).deliveryId),
  }
}
