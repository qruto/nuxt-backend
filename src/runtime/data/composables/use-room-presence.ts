import type { FunctionReference } from 'convex/server'
import { computed, effect, effectScope, getCurrentInstance, onScopeDispose, shallowRef, toValue, watch, type ComputedRef, type EffectScope, type MaybeRefOrGetter } from 'vue'
import { usePresence, type PresenceAPI } from 'nuxt-convex-module/presence/client'
import type { RoomMember } from '../../../convex/data/presence'
import { useAuthSession } from '../../auth/utils/auth-session'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { useBackendNamespace } from '../../core/utils/namespace'

/** The presence functions `defineBackend({ presence })` turns on. */
interface PresenceRefs {
  listRoomMembers: FunctionReference<'query', 'public', { roomToken: string }, RoomMember[]>
  sendHeartbeat: FunctionReference<'mutation', 'public', { roomId: string, userId: string, sessionId: string, interval: number }, { roomToken: string, sessionToken: string }>
  leaveRoom: FunctionReference<'mutation', 'public', { sessionToken: string }>
}

export interface UseRoomPresenceOptions {
  /** Milliseconds between heartbeats. Default 10000: someone who leaves without a word drops off after 2.5 of them. */
  interval?: MaybeRefOrGetter<number | undefined>
  /** Override the injected `api.presence` namespace. */
  api?: PresenceRefs
}

export interface UseRoomPresenceReturn {
  /** Everyone in the room, the signed-in person first, or `undefined` while it loads; empty where nothing is sent (signed out, visiting an account, no room named) and once the room can't be read. */
  members: ComputedRef<RoomMember[] | undefined>
  /** The others online now, for a face pile or "3 people here". */
  others: ComputedRef<RoomMember[]>
  /**
   * `true` once the room has answered. Ready at once, with nobody listed, where
   * nothing is sent: signed out once the session is known, an administrator
   * visiting the account, no room named, or the `presence` key is out of
   * `defineBackend`.
   */
  isReady: ComputedRef<boolean>
  /** Why the room's list can't be read, or `null`: `forbidden` `presence_room` once the person was taken out of it. */
  error: ComputedRef<BackendError | null>
}

/**
 * Who is here: keep the signed-in person in a room (a page, a document,
 * `workspace:<id>`) while the page is open and visible, and list who else
 * is there, live. The room is whatever string the app names;
 * `defineBackend({ presence: { canJoin } })` decides who may join it. Signed out, or
 * while an administrator visits the account, it sends nothing and lists nobody. Pairs with the base module's
 * `<FacePile :presence-state="members ?? []">`.
 *
 * Needs the `presence` key in `defineBackend` (`backend/backend.ts`), and
 * `@convex-dev/presence` mounted in `convex.config.ts` as `presence`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const route = useRoute()
 * const { others } = useRoomPresence(() => `doc:${route.params.id}`)
 * </script>
 *
 * <template>
 *   <p v-if="others.length">{{ others.map(person => person.name).join(', ') }} also here</p>
 * </template>
 * ```
 *
 * @experimental
 */
export function useRoomPresence(roomId: MaybeRefOrGetter<string>, options: UseRoomPresenceOptions = {}): UseRoomPresenceReturn {
  const auth = useAuthSession()
  const api = useBackendNamespace<PresenceRefs>('presence', 'useRoomPresence', options.api)
  // The base composable heartbeats from the moment it runs: it runs once
  // someone is signed in, in a scope of its own that ends with the account.
  const app = getCurrentInstance()?.appContext.app
  const read = shallowRef<{ members?: RoomMember[], error: BackendError | null }>({ error: null })
  let scope: EffectScope | undefined
  const stop = () => {
    scope?.stop()
    scope = undefined
    read.value = { error: null }
  }
  // Who joins: nobody signed out, and no administrator under the account they visit, whose heartbeats are refused.
  const self = computed(() => (auth.isImpersonating.value ? undefined : auth.user.value?.id))
  watch([self, () => Boolean(toValue(roomId))], ([userId, named]) => {
    stop()
    if (!userId || !named || !api.sendHeartbeat) return
    scope = effectScope()
    const start = () => scope!.run(() => {
      const list = usePresence({ list: api.listRoomMembers, heartbeat: api.sendHeartbeat, disconnect: api.leaveRoom } as unknown as PresenceAPI, roomId, userId, options.interval) as ComputedRef<RoomMember[] | undefined>
      // The base composable's list throws once its read is refused. A computed or a
      // watcher over it would throw as well, before it runs, when Vue asks whether the
      // list changed; an effect that runs on every change catches it.
      const follow = effect(() => {
        try {
          read.value = { members: list.value, error: null }
        }
        catch (cause) {
          read.value = { members: [], error: failureOf(cause) }
        }
      }, { scheduler: () => follow() })
    })
    if (app) app.runWithContext(start)
    else start()
  }, { immediate: true })
  onScopeDispose(stop)

  // Whether the room is joined for the current inputs, as the watch above decides.
  const joins = () => Boolean(self.value && toValue(roomId) && api.sendHeartbeat)
  // Nobody where nothing is sent, once the session is known; `undefined` while it loads.
  const members = computed(() => read.value.members ?? (joins() || auth.isLoading.value ? undefined : []))
  return {
    members,
    others: computed(() => (members.value ?? []).filter(person => person.online && person.userId !== self.value)),
    isReady: computed(() => (joins() ? members.value !== undefined && read.value.error === null : !auth.isLoading.value)),
    error: computed(() => read.value.error),
  }
}
