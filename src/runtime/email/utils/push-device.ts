/**
 * The device side of web push: which push manager a browser subscribes
 * through, and the module's service worker for the browsers that need one.
 * The worker lives under a scope of its own, so it sits beside a service
 * worker the app already has at `/` and never controls a page.
 *
 * @internal
 */
import { StorageSerializers, until, useLocalStorage, type RemovableRef } from '@vueuse/core'
import type { FunctionReference } from 'convex/server'
import { nextTick, watch } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import { settledSessionKey } from '../../auth/utils/local-sign-out'
import { useApiNamespace } from '../../core/utils/namespace'
import { useAuthState } from '../../core/utils/session-gate'
import { PUSH_WORKER_SCOPE, PUSH_WORKER_URL } from '../../../convex/email/notifications/web-push'

export { PUSH_WORKER_SCOPE, PUSH_WORKER_URL } from '../../../convex/email/notifications/web-push'

/** How a browser takes push: Declarative Web Push (Safari 18.4 and later, no worker) or a service worker. */
export type PushDevice = 'declarative' | 'worker'

/** Safari's Declarative Web Push: a push manager on the window itself. */
function windowPushManager(): PushManager | null {
  return (window as Window & { pushManager?: PushManager }).pushManager ?? null
}

/** How this browser takes push; `null` where it takes none (or on the server). */
export function pushDevice(): PushDevice | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null
  if (windowPushManager()) return 'declarative'
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'worker'
  return null
}

/** A registration's worker once it is active: a push subscription needs one, and the worker controls no page, so `serviceWorker.ready` never says. */
function activated(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  const worker = registration.installing ?? registration.waiting
  if (registration.active || !worker) return Promise.resolve(registration)
  return new Promise((resolve) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated') resolve(registration)
    })
  })
}

/**
 * The module's own registration, matched by its exact scope: `getRegistration()`
 * answers the registration whose scope matches a URL longest, which is an app's
 * own worker at `/` while the push worker is not registered yet.
 */
async function ownRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  const scope = new URL(PUSH_WORKER_SCOPE, location.origin).href
  return (await navigator.serviceWorker.getRegistrations()).find(registration => registration.scope === scope)
}

/** A key as base64url, the form the deployment hands out. */
function base64url(key: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(key))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * This device's subscription under `publicKey`, made when there is none. One
 * made under another key (a rotated one) is dropped first: the push service
 * refuses every send to it.
 */
export async function subscriptionFor(manager: PushManager, publicKey: string): Promise<PushSubscription> {
  const existing = await manager.getSubscription()
  const key = existing?.options.applicationServerKey
  if (existing && key && base64url(key) === publicKey) return existing
  await existing?.unsubscribe()
  return manager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
}

/**
 * The push manager this device subscribes through: Safari's own, else the
 * module's worker's, registered first when `register` asks for it. `null`
 * when the worker is not registered and `register` is false.
 */
export async function devicePushManager(device: PushDevice, { register }: { register: boolean }): Promise<PushManager | null> {
  if (device === 'declarative') return windowPushManager()
  const existing = await ownRegistration()
  if (existing) return (await activated(existing)).pushManager
  if (!register) return null
  return (await activated(await navigator.serviceWorker.register(PUSH_WORKER_URL, { scope: PUSH_WORKER_SCOPE }))).pushManager
}

/** This device's push subscription, as the browser holds it; `null` when there is none. */
export async function deviceSubscription(): Promise<PushSubscription | null> {
  const device = pushDevice()
  const manager = device ? await devicePushManager(device, { register: false }) : null
  return await manager?.getSubscription() ?? null
}

/** A device as `subscribePush` takes it: the push service's address for it and its keys. */
export type PushTargetArgs = { endpoint: string, p256dh: string, auth: string }

/** A browser's push subscription, as the deployment keeps it. */
export function pushTarget(subscription: PushSubscription): PushTargetArgs {
  const { endpoint, keys } = subscription.toJSON()
  return { endpoint: endpoint!, p256dh: keys!.p256dh!, auth: keys!.auth! }
}

/** Where a browser keeps who turned push on in it (src/convex/auth/account/legal.ts lists it). */
export const PUSH_OWNER_KEY = 'nuxt-backend:push'

/** Who gets this device's push: the account, and the session the deployment knows the device by. */
export interface PushOwner {
  userId: string
  sessionId: string
}

/** Who gets this device's push, kept in the browser; `null` before anybody turned it on. */
export function usePushOwner(): RemovableRef<PushOwner | null> {
  return useLocalStorage<PushOwner | null>(PUSH_OWNER_KEY, null, { serializer: StorageSerializers.object, flush: 'sync' })
}

/** The Better Auth session, as `useSession()` holds it. */
interface SessionState {
  isPending: boolean
  data: unknown
}

/** The person signed in and their session, once settled; `null` signed out, and on an administrator's visit, which adds no device. */
function signedInOwner(state: SessionState): PushOwner | null {
  const { session, user } = (settledSessionKey(state) ? state.data : {}) as { session?: { id?: string, impersonatedBy?: string | null }, user?: { id?: string } }
  return session?.id && user?.id && !session.impersonatedBy ? { userId: user.id, sessionId: session.id } : null
}

/** What {@link watchPushOwner} follows and calls. */
export interface PushOwnerWatch {
  /** The Better Auth session. */
  session: () => SessionState
  /** Whether the live connection runs as that session. */
  connected: () => boolean
  /** Hand the device to the deployment, for the session signed in. */
  attach: (target: PushTargetArgs) => Promise<unknown>
}

/**
 * Keep this device's push with the person who turned it on. The deployment
 * sends to a device only while the session that added it lasts, so once
 * the same person signs in again, or a new session replaces theirs, the
 * device is handed over again. When somebody else signs in, the browser's
 * subscription is dropped: a shared computer shows them nothing of the
 * last person's, and they turn push on for themselves. A device that says
 * nothing of who turned it on goes to the person signed in.
 */
export function watchPushOwner({ session, connected, attach }: PushOwnerWatch): void {
  const owner = usePushOwner()
  const settle = async (): Promise<void> => {
    const person = signedInOwner(session())
    if (!person) return
    if (owner.value && owner.value.userId !== person.userId) {
      await (await deviceSubscription())?.unsubscribe()
      owner.value = null
      return
    }
    // The connection takes a new session up after this change: until then it still runs as the last one.
    await nextTick()
    if (!connected() || owner.value?.sessionId === person.sessionId || signedInOwner(session())?.sessionId !== person.sessionId) return
    const subscription = await deviceSubscription()
    if (!subscription) return
    await attach(pushTarget(subscription))
    owner.value = person
  }
  // A device that could not be handed over is on the next visit.
  watch([() => signedInOwner(session())?.sessionId, connected], () => void settle().catch(() => {}), { immediate: true })
}

/** What runs in the app's context, where its composables read it. */
type InApp = <T>(run: () => T) => T

/** The session's client. */
type LoadSession = () => Promise<{ useBetterAuth: () => { session: { value: SessionState } } }>

const loadSession: LoadSession = () => import('../../auth/utils/base-session')

/** Note the person signed in as the one who turned push on here, once `subscribePush` took the device. */
export async function claimDevicePush(owner: RemovableRef<PushOwner | null>, inApp: InApp, load: LoadSession = loadSession): Promise<void> {
  const { useBetterAuth } = await load()
  const { session } = inApp(() => useBetterAuth())
  await until(() => session.value.isPending).toBe(false)
  owner.value = signedInOwner(session.value)
}

let watching = false

/**
 * Start {@link watchPushOwner} once per page, on a device that holds a
 * push subscription: the session's client loads only there, so a page of
 * an app that never asked for push (a docs page) never fetches it.
 */
export async function watchDevicePush(inApp: InApp, load: LoadSession = loadSession): Promise<void> {
  if (watching || !pushDevice()) return
  // Claimed before the first await, so two callers at once start one watch.
  watching = true
  if (!(await deviceSubscription())) {
    watching = false
    return
  }
  const { useBetterAuth } = await load()
  inApp(() => {
    const { session } = useBetterAuth()
    const auth = useAuthState()
    const api = useApiNamespace<{ subscribePush?: FunctionReference<'mutation', 'public', PushTargetArgs, null> }>('notifications')
    if (!auth || !api?.subscribePush) return
    const attach = useMutation(api.subscribePush)
    watchPushOwner({ session: () => session.value, connected: () => auth.isAuthenticated.value, attach: target => attach(target) })
  })
}
