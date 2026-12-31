import { createFunctionHandle, type FunctionReference, type GenericActionCtx, type GenericDataModel, type GenericMutationCtx, makeFunctionReference, paginationOptsValidator, type RegisteredAction, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import { identityOf } from '../../core/caller.js'
import { readEnv } from '../../core/delivery.js'
import { plainName } from '../helpers.js'
import { type EmailData, type EmailMessage, type EmailRenderContext, type EmailTemplateName, laidOut, type NotificationEmailData } from '../templates.js'
import { backendError } from '../../core/errors.js'
import { identitySessionId } from '../../auth/identity.js'
import { NOTIFICATION_DELIVERY_FUNCTION, whereExported } from '../../core/function-names.js'
import { logBackend } from '../../core/log.js'
import {
  declaredChannels,
  NOTIFICATION_KINDS,
  type NotificationChannel,
  type NotificationEmail,
  choosableChannels,
  isTransactional,
  listedKind,
  type NotificationEntity,
  notificationEntity,
  type NotificationFeatures,
  notificationKind,
  notificationLabelKey,
  type NotificationPlan,
  type NotificationType,
  notificationWordKeys,
  notifyKind,
  type NotifyEvent,
  type NotifyOptions,
  notifyProblem,
  planNotification,
  vScheduledDelivery,
} from './rules.js'
import { type BackendPaths, resolveBackendPaths } from '../../core/paths.js'
import { arePushKeys, isPushTarget, type PushKeys, type PushOutcome, type PushTarget, sendPush } from './web-push.js'
import { callerId, packagedBuilders, type PackagedRateLimiter } from '../../core/packaged.js'
import { vMarkedRead, vNotificationChannel, vNotificationKindChoice, vNotificationsPage, vPushConfig, vUnreadCount } from './validators.js'
import type { EmailPreferences } from '../preferences/index.js'

// The in-app inbox, for the app: the reads and writes the inbox calls, and
// the `notify` option that turns events of the app's own into notifications.
// The package's own kinds need nothing from here: the backend component
// notifies in the transaction that records them.

export type {
  NotificationChannel,
  NotificationEmail,
  NotificationEmailContext,
  NotificationEmailMessage,
  NotificationEntity,
  NotificationKind,
  NotificationPlan,
  NotificationType,
  NotifyEvent,
  NotifyOptions,
} from './rules.js'

/** Someone a notification names. `key`: one of the workspace's API keys, by its name. `agent`: an AI assistant someone connected, by its name. `administrator`: unnamed, to the account they acted on, and to everyone for what they did while acting as an account. `app`: nobody signed in. `erased`: an account since erased. */
export interface NotificationParty {
  kind: 'you' | 'user' | 'key' | 'agent' | 'administrator' | 'app' | 'erased'
  name: string | null
}

/** One notification as the inbox reads it: ids and values, never the words (they are labels). */
export interface NotificationEntry {
  id: string
  /** The event's type: a kind of the package's catalog, or one of your own under `app.`. */
  type: string
  /** When it was recorded, epoch ms. */
  at: number
  /** When it was read; `null` while unread. */
  readAt: number | null
  /** The channels it went out on. */
  channels: string[]
  /** Who did it. */
  actor: NotificationParty
  /** The workspace it happened in, by its name now. */
  workspace: { id: string, name: string | null } | null
  /**
   * Whose plan, credits or gift a billing, gift or referral kind is about:
   * `account` the reader's own (`billTo: 'user'`), `workspace` the one
   * `workspace` names. `null` for every other kind. The inbox words an
   * `account` one with the kind's `titleYours` and `bodyYours`.
   */
  entity: NotificationEntity | null
  /** The thing acted on. */
  targetId: string | null
  /** Where it links, for a kind of your own (`notify`'s `link`); `null` for a package kind, which links to a ready-made page by its type. */
  link: string | null
  /** The kind's own fields. */
  data: Record<string, string | number | boolean | string[]>
}

/** A page of notifications, newest first, as a paginated query answers. */
export interface NotificationPage {
  page: NotificationEntry[]
  isDone: boolean
  continueCursor: string
  pageStatus?: 'SplitRecommended' | 'SplitRequired' | null
  splitCursor?: string | null
}

/** The unread count: exact up to 99, then `more`. */
export interface UnreadCount {
  count: number
  more: boolean
}

/** What marking read answers: how many changed, and whether more unread ones remain (mark all works in batches). */
export interface MarkedRead {
  marked: number
  done: boolean
}

type PaginationArgs = typeof paginationOptsValidator.type

/** One kind of notification on the profile: each channel it allows, on or off for the person. */
export interface NotificationKindChoice {
  /** The kind: an event type of the package's catalog, or one of your own under `app.`. */
  type: string
  /** The channels the kind allows, in order, each with the person's choice (on until they turn it off). */
  channels: Array<{ channel: NotificationChannel, enabled: boolean }>
}

/** What `usePushSubscription` needs from the deployment: the public key a device subscribes with, `null` while push is off. */
export interface PushConfig {
  publicKey: string | null
}

/** One notification's email or push, as the component hands it to `runDelivery`. */
export type ScheduledDelivery = typeof vScheduledDelivery.type

/** The reads and writes `backend/backend.ts` deploys, behind `useNotifications` and `<NotificationInbox>`. */
export interface NotificationsApi {
  /** The caller's notifications, newest first, a page at a time: a paginated query. Refused for a caller who has none to read: signed out (`unauthenticated`), or an administrator acting as the account (`forbidden`). */
  listNotifications: RegisteredQuery<'public', { paginationOpts: PaginationArgs }, Promise<NotificationPage>>
  /** How many the caller has not read. */
  getUnreadCount: RegisteredQuery<'public', Record<string, never>, Promise<UnreadCount>>
  /** Mark the caller's notifications read: the `ids` named, or `all`. Another account's id changes nothing. */
  markNotificationsRead: RegisteredMutation<'public', { ids?: string[], all?: boolean }, Promise<MarkedRead>>
  /** The caller's channels, kind by kind: every kind that notifies them, and each channel it allows, on or off. `null` signed out, and for an administrator acting as the account. */
  getNotificationChannels: RegisteredQuery<'public', Record<string, never>, Promise<NotificationKindChoice[] | null>>
  /** Turn one channel of one kind on or off for the caller. Refused for a channel the kind does not allow (`invalid_input`). */
  setNotificationChannel: RegisteredMutation<'public', { type: string, channel: NotificationChannel, enabled: boolean }, Promise<null>>
  /** The public key a device subscribes to web push with: `publicKey` is `null` until `PUSH_PUBLIC_KEY` and `PUSH_PRIVATE_KEY` are set. */
  getPushConfig: RegisteredQuery<'public', Record<string, never>, Promise<PushConfig>>
  /** Keep this device for the caller's push notifications: the browser's subscription, as `PushSubscription.toJSON()` gives its endpoint and keys. */
  subscribePush: RegisteredMutation<'public', { endpoint: string, p256dh: string, auth: string }, Promise<null>>
  /** Stop push notifications on this device, by its endpoint. */
  unsubscribePush: RegisteredMutation<'public', { endpoint: string }, Promise<null>>
  /**
   * Internal: words, renders and sends one notification by email or push,
   * scheduled by the transaction that recorded its event. Re-export it under
   * this name: the backend schedules it by name.
   */
  runDelivery: RegisteredAction<'internal', ScheduledDelivery, Promise<null>>
}

/** What the inbox needs of the app's events domain: the plan for an event of the app's own. */
export interface Notifications {
  /**
   * What an event of your own becomes, by `notify`: the channels it may use
   * and where it links. The events domain asks it as each event
   * is recorded; `null` for an event `notify` does not name.
   */
  plan: (event: NotifyEvent) => NotificationPlan | null
  /**
   * The handle the component schedules a notification's email and push
   * through (`runDelivery`); `undefined` without an `email`
   * instance, when only the inbox delivers. The events domain passes it on.
   */
  deliver: () => Promise<string | undefined>
  /**
   * Delete the notifications of one kind of your own about one target,
   * every recipient's, read or not, in your mutation's transaction: call it
   * where you delete the thing they point at, so no inbox keeps a link to a
   * page that is gone. `kind` is a type `notify` names, `target` the
   * `targetId` the events were recorded with. The events stay on the audit
   * trail. One call deletes up to 200: `done` is `false` while more are
   * left, so call again, or from a scheduled function, until it is `true`.
   */
  forget: (ctx: NotificationsWriteCtx, notifications: { kind: string, target: string }) => Promise<ForgottenNotifications>
  /** The public reads and writes `backend/backend.ts` deploys. */
  api: NotificationsApi
}

/** Where `forget` runs: a mutation or an action of yours. */
export type NotificationsWriteCtx = Pick<GenericMutationCtx<GenericDataModel>, 'runMutation'>

/** What `forget` answers: how many notifications went, and whether none of that kind about that target are left. */
export interface ForgottenNotifications {
  deleted: number
  done: boolean
}

/** What the notifications need of the email domain: the layout and words, the templates, and the sending rules. */
export interface NotificationsEmail {
  compose: <Message extends EmailMessage | null>(build: (context: EmailRenderContext) => Message | Promise<Message>, options?: { locale?: string | null }) => Promise<Message>
  /** Render one of the package's emails, the app's override in effect: a notification's email is the `notification` template. */
  render: <Name extends EmailTemplateName>(name: Name, data: EmailData<Name>, options?: { locale?: string }) => Promise<EmailMessage>
  /** The transactional send, under no sending rule: a transactional kind's email goes through it. */
  send: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runMutation'>, message: EmailMessage) => Promise<string | null>
  /**
   * The sending rules the email instance holds: the weekly cap and the quiet hours.
   *
   * @internal
   */
  preferences: Pick<EmailPreferences, 'prepare' | 'caps'>
}

export interface SetupNotificationsOptions {
  /**
   * What each event of your own (a type under `app.`) becomes: the channels
   * it may use and where it links. A type without an entry stays a row on
   * the activity trail.
   *
   * @guarantee
   * - Runs: `link`, in the mutation or action that records the event (`audit.recordBackendEvent`), before its row is written; `email`, in the action that sends the email, scheduled by that transaction
   * - Delivery: once per event recorded; a notification is delivered in the transaction that records the event, and rolls back with it
   * - Order: `link` before the event is written, and before the `'event:recorded'` hook is scheduled; `email` after the person's choice of channels is read, and before the weekly cap and the quiet hours are
   * - When it throws: the throw is logged as `notifications.deliver_failed`; the notification goes out without a link, or its email as the one every kind shares. The event is recorded either way
   * - Idempotency: a read only: `link` can run again for a retried mutation, and an email can be written and then held back by the weekly cap
   */
  notify?: NotifyOptions
  /**
   * The email instance (the email domain), which email and push notifications
   * are worded and rendered with: your messages, your brand and layout,
   * and the weekly cap and quiet hours, which a transactional kind skips. Without it, notifications reach the
   * inbox alone. Re-export `runDelivery` with it.
   */
  email?: NotificationsEmail
  /** The paths the Nuxt module writes to `config.generated.ts`: a package kind's email links to its ready-made page there. */
  paths?: Partial<BackendPaths>
  /**
   * The package's kinds your app sends, for the channel list
   * (`getNotificationChannels`, `useEmailPreferences().channels`): only
   * these appear there, with your own kinds of `notify`, and only these
   * take a choice (`setNotificationChannel`). An app that never shares a
   * workspace leaves out the `workspace.` kinds. Left out, every kind
   * appears but those of a billing feature the deployment has never used:
   * gifts, plan passes, reverse trials and referrals. The list shapes the
   * choices only: a kind it leaves out still reaches the inbox if it happens.
   */
  kinds?: readonly NotificationType[]
  /** The backend's one rate limiter: each write of the inbox spends its `write` limit, keyed by the caller. */
  rateLimiter?: PackagedRateLimiter
}

/** The `backend` component as the inbox reads it. */
export interface NotificationsComponents {
  backend: unknown
}

/** A notification as the component reads it: the entry, before the billing entity is told from its workspace. */
type StoredEntry = Omit<NotificationEntry, 'entity'>

interface NotificationsRefs {
  notifications: {
    list: FunctionReference<'query', 'internal', { userId: string, paginationOpts: PaginationArgs }, Omit<NotificationPage, 'page'> & { page: StoredEntry[] }>
    unread: FunctionReference<'query', 'internal', { userId: string }, UnreadCount>
    markRead: FunctionReference<'mutation', 'internal', { userId: string, ids: string[] }, number>
    markAllRead: FunctionReference<'mutation', 'internal', { userId: string }, MarkedRead>
    forget: FunctionReference<'mutation', 'internal', { type: string, targetId: string }, ForgottenNotifications>
    listChoices: FunctionReference<'query', 'internal', { userId: string }, Array<{ type: string, channel: NotificationChannel, enabled: boolean }>>
    features: FunctionReference<'query', 'internal', Record<string, never>, NotificationFeatures>
    choose: FunctionReference<'mutation', 'internal', { userId: string, type: string, channel: NotificationChannel, enabled: boolean }, null>
    recipient: FunctionReference<'query', 'internal', { userId: string, type: string, channel: NotificationChannel, actorId?: string, impersonated?: boolean, entityId?: string }, Recipient | null>
  }
  push: {
    subscribe: FunctionReference<'mutation', 'internal', { userId: string, sessionId: string, endpoint: string, p256dh: string, auth: string }, boolean>
    unsubscribe: FunctionReference<'mutation', 'internal', { userId: string, endpoint: string }, boolean>
    devices: FunctionReference<'query', 'internal', { userId: string }, Array<{ id: string, endpoint: string, p256dh: string, auth: string }>>
    drop: FunctionReference<'mutation', 'internal', { id: string }, null>
  }
  preferences: {
    quietUntil: FunctionReference<'query', 'internal', { userId: string, quietHours: { start: number, end: number } | null }, number | null>
  }
  email: {
    send: FunctionReference<'mutation', 'internal', Record<string, unknown>, string | null>
  }
}

/** What a delivery runs with: an action. */
type DeliveryCtx = GenericActionCtx<GenericDataModel>

/** A notification as its reader gets it, and the context it was worded in. */
type WordedNotification = Pick<NotificationEmailData, 'actor' | 'workspace' | 'words' | 'link'> & { context: EmailRenderContext }

/** Who a delivery is for, as the component reads them when it is sent. */
interface Recipient {
  email: string | null
  locale: string | null
  wanted: boolean
  actor: NotificationParty
  workspace: string | null
}

/** The VAPID pair on the deployment, or `null` while push is off. */
function pushKeys(): PushKeys | null {
  const keys = { publicKey: readEnv('PUSH_PUBLIC_KEY')?.trim(), privateKey: readEnv('PUSH_PRIVATE_KEY')?.trim() }
  return arePushKeys(keys) ? keys : null
}

/** How many devices one push goes to at a time. */
const PUSH_CONCURRENCY = 4

/** How many times one device is tried while its push service is busy. */
const PUSH_ATTEMPTS = 5

/** The longest wait between two tries of a busy push service. */
const PUSH_RETRY_MAX_MS = 60 * 60 * 1000

/** The words of a party, when the event names none by name. */
const ACTOR_WORDS = { you: 'actorSomeone', user: 'actorSomeone', key: 'actorKey', agent: 'actorAgent', administrator: 'actorAdministrator', app: 'actorApp', erased: 'actorErased' } as const

/** The names of the keys an event is about, as its words show them: people typed them too. */
function keyNames({ label, labels }: Record<string, string | number | boolean | string[]>): Record<string, string> {
  const shown = (name: unknown): string => plainName(String(name), 60) ?? '…'
  return { ...(label === undefined ? {} : { label: shown(label) }), ...(Array.isArray(labels) ? { labels: labels.map(shown).join(', ') } : {}) }
}

/** Who did it and where, as an email or a push names them: names people typed, so without any link from them. */
function plainParties(t: EmailRenderContext['t'], recipient: Recipient): { actor: string, workspace?: string } {
  const workspace = plainName(recipient.workspace ?? undefined, 60)
  return {
    actor: plainName(recipient.actor.name ?? undefined, 40) ?? t(`notifications.${ACTOR_WORDS[recipient.actor.kind]}`),
    ...(workspace ? { workspace } : {}),
  }
}

/** A notification's words in a reader's language: its title and body, the kind's own (those for the reader's own account, when the billing entity is theirs) or the fallback. */
function notificationWords(t: EmailRenderContext['t'], type: string, parties: { actor: string, workspace?: string }, data: Record<string, string | number | boolean | string[]>, entity: NotificationEntity | null): { title: string, body?: string } {
  const params: Record<string, string | number> = {}
  for (const [name, value] of Object.entries(data)) params[name] = Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? String(value) : value
  params.actor = parties.actor
  params.workspace = parties.workspace ?? t('notifications.workspaceUnnamed')
  if (type.startsWith('api_key.')) Object.assign(params, keyNames(data))
  // An address goes by its description, or by its host, which is a link: an email and a push carry none somebody typed.
  if (type.startsWith('webhook.')) params.label = plainName(String(data.label), 60) ?? t('notifications.webhookUnnamed')
  // A package kind's words sit under `backend.notifications` (packaged); an app's own kind's under the same key of its messages.
  const key = type.startsWith('app.') ? `backend.notifications.${notificationLabelKey(type)}` : `notifications.${notificationLabelKey(type)}`
  const read = (part: 'title' | 'body') => {
    for (const name of notificationWordKeys(part, entity)) {
      const text = t(`${key}.${name}`, params)
      if (text !== `${key}.${name}`) return text
    }
    return null
  }
  const body = read('body')
  // One line: the title is the email's subject, and a field of the event may hold a line break.
  return { title: (read('title') ?? t('notifications.fallbackTitle')).replace(/\s+/g, ' ').trim(), ...(body ? { body } : {}) }
}

/** The most ids one call marks. */
const IDS_MAX = 200

/**
 * The in-app inbox: what the backend recorded about a person, live, with
 * the unread count and marking read, and the `notify` option that turns
 * your own events into notifications.
 *
 * Every event of the package that concerns a person (a role, a passkey, an
 * invitation, a payment, a gift, a bounce) reaches the inbox with nothing
 * set up. Your own kinds join through
 * `notify`.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   notifications: {
 *     notify: { 'app.strip_ready': { channels: ['app'], link: event => `/strips/${event.targetId}` } },
 *   },
 * })
 * ```
 */
export function setupNotifications(components: NotificationsComponents, options: SetupNotificationsOptions = {}): Notifications {
  const refs = components.backend as NotificationsRefs
  const notify = options.notify ?? {}
  const problem = notifyProblem(notify)
  if (problem) throw new TypeError(`[nuxt-backend] defineBackend({ notifications: { notify } }): ${problem}`)
  const unknownKind = options.kinds?.find(type => !notificationKind(type))
  if (unknownKind !== undefined) throw new TypeError(`[nuxt-backend] defineBackend({ notifications: { kinds } }): ${JSON.stringify(unknownKind)} is no kind of the package that notifies. List the package's kinds (\`billing.order_paid\`); your own kinds of \`notify\` are always on the list.`)
  const kinds = options.kinds ? new Set<string>(options.kinds) : null
  const fn = packagedBuilders({ components: components as never, rateLimiter: options.rateLimiter })

  // The inbox is the person's own, in person: an administrator acting as the account reads and marks nothing of it.
  const listNotifications = fn.query('listNotifications', {
    policy: { access: 'user', sensitive: true },
    args: { paginationOpts: paginationOptsValidator },
    returns: vNotificationsPage,
    handler: async (ctx, { paginationOpts }): Promise<NotificationPage> => {
      const result = await ctx.runQuery(refs.notifications.list, { userId: await callerId(ctx), paginationOpts })
      return { ...result, page: result.page.map(entry => ({ ...entry, entity: notificationEntity(entry.type, entry.workspace?.id) })) }
    },
  })

  const getUnreadCount = fn.query('getUnreadCount', {
    policy: { access: 'user', sensitive: true },
    args: {},
    returns: vUnreadCount,
    handler: async (ctx): Promise<UnreadCount> => {
      return ctx.runQuery(refs.notifications.unread, { userId: await callerId(ctx) })
    },
  })

  const markNotificationsRead = fn.mutation('markNotificationsRead', {
    policy: { access: 'user', sensitive: true },
    args: { ids: v.optional(v.array(v.string())), all: v.optional(v.boolean()) },
    returns: vMarkedRead,
    handler: async (ctx, { ids, all }): Promise<MarkedRead> => {
      const userId = await callerId(ctx)
      if (all) return ctx.runMutation(refs.notifications.markAllRead, { userId })
      if (!ids || ids.length === 0 || ids.length > IDS_MAX) {
        throw backendError('invalid_input', { field: 'ids', reason: `1 to ${IDS_MAX} ids, or all` }, `[nuxt-backend] markNotificationsRead: name 1 to ${IDS_MAX} ids, or pass all.`)
      }
      const marked = await ctx.runMutation(refs.notifications.markRead, { userId, ids })
      return { marked, done: true }
    },
  })

  // ── Channels, kind by kind ───────────────────────────────────────────

  /** The channels each kind may use, by the channel matrix, and the email the package sends itself for a new device: the package's kinds that notify (those `kinds` lists, when it does), then the app's own. */
  const allowed = new Map<string, NotificationChannel[]>([
    ...Object.keys(NOTIFICATION_KINDS).filter(type => listedKind(type, kinds, null)).map(type => [type, choosableChannels(type, declaredChannels(type))] as const),
    ...Object.entries(notify).map(([type, kind]) => [type, choosableChannels(type, kind.channels)] as const),
  ].filter(([, channels]) => channels.length > 0))

  // `null` signed out, and for an administrator acting as the account: the choices are the person's own.
  const getNotificationChannels = fn.query('getNotificationChannels', {
    policy: { access: 'user', sensitive: true },
    args: {},
    returns: v.union(v.array(vNotificationKindChoice), v.null()),
    handler: async (ctx): Promise<NotificationKindChoice[] | null> => {
      const userId = await callerId(ctx)
      const chosen = new Map((await ctx.runQuery(refs.notifications.listChoices, { userId })).map(row => [`${row.type} ${row.channel}`, row.enabled]))
      // Without `kinds`, a billing feature the deployment has never used (no gift bought, no referral) lists none of its kinds.
      const features = kinds ? null : await ctx.runQuery(refs.notifications.features, {})
      return [...allowed].filter(([type]) => listedKind(type, kinds, features)).map(([type, channels]) => ({ type, channels: channels.map(channel => ({ channel, enabled: chosen.get(`${type} ${channel}`) ?? true })) }))
    },
  })

  const setNotificationChannel = fn.mutation('setNotificationChannel', {
    policy: { access: 'user', sensitive: true },
    // Turning a channel off is a way out and spends no `write`; turning one on spends it.
    limit: ({ enabled }) => enabled,
    args: { type: v.string(), channel: vNotificationChannel, enabled: v.boolean() },
    returns: v.null(),
    handler: async (ctx, { type, channel, enabled }): Promise<null> => {
      const userId = await callerId(ctx)
      if (!allowed.get(type)?.includes(channel)) {
        throw backendError('invalid_input', { field: 'channel' }, `[nuxt-backend] setNotificationChannel: ${type} does not notify by ${channel}.`)
      }
      await ctx.runMutation(refs.notifications.choose, { userId, type, channel, enabled })
      return null
    },
  })

  // ── Web push devices ─────────────────────────────────────────────────

  const getPushConfig = fn.query('getPushConfig', {
    policy: { access: 'public' },
    args: {},
    returns: vPushConfig,
    handler: async (): Promise<PushConfig> => ({ publicKey: pushKeys()?.publicKey ?? null }),
  })

  const subscribePush = fn.mutation('subscribePush', {
    policy: { access: 'user', sensitive: true },
    args: { endpoint: v.string(), p256dh: v.string(), auth: v.string() },
    returns: v.null(),
    handler: async (ctx, target): Promise<null> => {
      const userId = await callerId(ctx)
      if (!pushKeys()) throw backendError('unavailable', { service: 'push', reason: 'not_configured' }, '[nuxt-backend] subscribePush: web push is off on this deployment: set PUSH_PUBLIC_KEY and PUSH_PRIVATE_KEY (npx nuxt-backend env push generates them).')
      if (!isPushTarget(target)) throw backendError('invalid_input', { field: 'endpoint' }, '[nuxt-backend] subscribePush: pass the browser\'s push subscription: an https endpoint and its p256dh and auth keys.')
      // The device gets push while this session lasts.
      const sessionId = identitySessionId(await identityOf(ctx))
      if (!sessionId || !await ctx.runMutation(refs.push.subscribe, { userId, sessionId, ...target })) throw backendError('unauthenticated', {}, '[nuxt-backend] subscribePush: this session is over. Sign in first.')
      return null
    },
  })

  const unsubscribePush = fn.mutation('unsubscribePush', {
    policy: { access: 'user', sensitive: true },
    // A way out: a drained `write` bucket never keeps a device receiving pushes.
    limit: false,
    args: { endpoint: v.string() },
    returns: v.null(),
    handler: async (ctx, { endpoint }): Promise<null> => {
      const userId = await callerId(ctx)
      await ctx.runMutation(refs.push.unsubscribe, { userId, endpoint: endpoint.slice(0, 1024) })
      return null
    },
  })

  // ── Delivery by email and push ───────────────────────────────────────

  const email = options.email
  const pages = resolveBackendPaths(options.paths)
  const self = makeFunctionReference<'action', ScheduledDelivery>(NOTIFICATION_DELIVERY_FUNCTION)

  /** Where a notification opens, as an absolute URL of the app. */
  const target = (type: string, link: string | null): string => {
    const site = (readEnv('SITE_URL') ?? '').replace(/\/$/, '')
    if (link) return `${site}${link}`
    const kind = notificationKind(type)
    const page = kind?.page === 'security' ? pages.security : kind?.page === 'settings' ? pages.settings : '/profile'
    return `${site}${page}`
  }

  /** One notification as its reader gets it, in their language: the names, the words and the link, with the context they were written in; `null` without an email instance to word it with. */
  const worded = async (delivery: ScheduledDelivery, recipient: Recipient): Promise<WordedNotification | null> => {
    if (!email) return null
    const { event } = delivery
    let notification: WordedNotification | null = null
    await email.compose((context) => {
      const parties = plainParties(context.t, recipient)
      const words = notificationWords(context.t, event.type, parties, event.data ?? {}, notificationEntity(event.type, event.entityId))
      notification = { ...parties, words, link: context.link(target(event.type, delivery.link)), context }
      return null
    }, { locale: recipient.locale })
    return notification
  }

  /** The email of one notification: its kind's own (`notify`'s `email`), else the `notification` template, the app's override in effect; `null` for none. */
  const emailOf = async (ctx: DeliveryCtx, template: NotificationEmail | undefined, notification: NotificationEmailData, context: EmailRenderContext): Promise<EmailMessage | null> => {
    const byDefault = (data: NotificationEmailData) => email!.render('notification', data, { locale: context.locale })
    if (!template) return byDefault(notification)
    try {
      const own = await template(notification, { ...context, ctx, byDefault })
      return own && laidOut({ ...own, to: notification.email }, context)
    }
    catch (error) {
      logBackend('warn', 'notifications.deliver_failed', `The email of a ${notification.event.type} notification could not be written; the one every kind shares goes out instead.`, error)
      return byDefault(notification)
    }
  }

  const deliverEmail = async (ctx: DeliveryCtx, delivery: ScheduledDelivery, recipient: Recipient) => {
    if (!email || !recipient.email) return
    const written = await worded(delivery, recipient)
    if (!written) return
    const { context, ...notification } = written
    const { impersonated, actorId, data, ...event } = delivery.event
    const message = await emailOf(ctx, notifyKind(notify, event.type)?.email, {
      userId: delivery.userId,
      email: recipient.email,
      // An administrator acting as the account is not the account: it is left out.
      event: { ...event, ...(actorId && !impersonated ? { actorId } : {}), data: data ?? {} },
      ...notification,
    }, context)
    if (!message) return
    // A transactional kind goes at once, as a transactional email does: no cap, no quiet hours.
    if (isTransactional(notify, delivery.event.type)) {
      await email.send(ctx, message)
      return
    }
    // The weekly cap and the quiet hours, as for every non-transactional email; never the sunset rule.
    const prepared = await email.preferences.prepare(ctx, message, undefined, async () => ({ unsubscribe: '' }), { sunset: false })
    if (prepared) await ctx.runMutation(refs.email.send, { ...prepared })
  }

  /** Send one device its push, and act on what its push service answers. The wait before another try, in milliseconds, when it was busy; else `undefined`. */
  const pushTo = async (ctx: DeliveryCtx, event: ScheduledDelivery['event'], device: PushTarget & { id: string }, send: (device: PushTarget) => Promise<PushOutcome>): Promise<number | undefined> => {
    const outcome = await send(device)
    switch (outcome.kind) {
      case 'gone':
        await ctx.runMutation(refs.push.drop, { id: device.id })
        logBackend('info', 'notifications.push_device_gone', `A device's push service said it is gone: it was dropped (${event.type} ${event.id}).`)
        return undefined
      case 'too-large':
        logBackend('warn', 'notifications.push_too_large', `A ${event.type} push was too large for its push service and was dropped (${event.id}).`)
        return undefined
      case 'refused':
        logBackend('error', 'notifications.push_refused', `A push service refused a ${event.type} push with ${outcome.status} (${event.id}): PUSH_PUBLIC_KEY and PUSH_PRIVATE_KEY may not be one pair, or not the pair the device subscribed with.`)
        return undefined
      default:
        return outcome.kind === 'retry' ? outcome.retryAfterMs : undefined
    }
  }

  /** Send every device its push, a few at a time. The devices whose push service was busy, and the longest wait one asks for. */
  const pushToAll = async (ctx: DeliveryCtx, event: ScheduledDelivery['event'], devices: Array<PushTarget & { id: string }>, send: (device: PushTarget) => Promise<PushOutcome>): Promise<{ busy: string[], wait: number }> => {
    const busy: string[] = []
    let wait = 0
    for (let start = 0; start < devices.length; start += PUSH_CONCURRENCY) {
      await Promise.all(devices.slice(start, start + PUSH_CONCURRENCY).map(async (device) => {
        const asked = await pushTo(ctx, event, device, send)
        if (asked === undefined) return
        busy.push(device.id)
        wait = Math.max(wait, asked)
      }))
    }
    return { busy, wait }
  }

  /** The quiet hours hold a push to their end, on the person's own clock; a transactional kind's goes at once. Whether this one waits. */
  const heldByQuietHours = async (ctx: DeliveryCtx, delivery: ScheduledDelivery): Promise<boolean> => {
    if (delivery.attempt !== undefined || isTransactional(notify, delivery.event.type)) return false
    const until = await ctx.runQuery(refs.preferences.quietUntil, { userId: delivery.userId, quietHours: email?.preferences.caps.quietHours ?? null })
    if (until === null || until <= Date.now()) return false
    await ctx.scheduler.runAt(until, self, { ...delivery, attempt: 1 })
    return true
  }

  const deliverPush = async (ctx: DeliveryCtx, delivery: ScheduledDelivery, recipient: Recipient) => {
    const keys = pushKeys()
    if (!keys || await heldByQuietHours(ctx, delivery)) return
    const notification = await worded(delivery, recipient)
    if (!notification) return
    const { words, link, context } = notification
    const subject = readEnv('SITE_URL') ?? 'https://localhost'
    const only = delivery.deviceIds
    const devices = (await ctx.runQuery(refs.push.devices, { userId: delivery.userId })).filter(device => !only || only.includes(device.id))
    const attempt = delivery.attempt ?? 1
    const message = { ...words, navigate: link, lang: context.locale }
    const send = (device: PushTarget) => sendPush(device, message, keys, subject, { fallbackRetryMs: Math.min(60_000 * 2 ** (attempt - 1), PUSH_RETRY_MAX_MS) })
    const { busy, wait } = await pushToAll(ctx, delivery.event, devices, send)
    if (busy.length === 0) return
    // Tried again together once every wait is over: one job a try, however many devices are busy.
    if (attempt < PUSH_ATTEMPTS) await ctx.scheduler.runAfter(Math.min(wait, PUSH_RETRY_MAX_MS), self, { ...delivery, attempt: attempt + 1, deviceIds: busy })
    else logBackend('warn', 'notifications.push_failed', `A ${delivery.event.type} push was not delivered to ${busy.length} device(s): their push service stayed busy (${delivery.event.id}).`)
  }

  const runDelivery = fn.action('runDelivery', {
    policy: { access: 'internal' },
    args: vScheduledDelivery.fields,
    returns: v.null(),
    handler: async (ctx, delivery): Promise<null> => {
      const { event } = delivery
      const recipient = await ctx.runQuery(refs.notifications.recipient, {
        userId: delivery.userId,
        type: event.type,
        channel: delivery.channel,
        ...(event.actorId ? { actorId: event.actorId } : {}),
        ...(event.impersonated ? { impersonated: true } : {}),
        ...(event.entityId ? { entityId: event.entityId } : {}),
      })
      // An account erased meanwhile, or a channel turned off since, gets nothing.
      if (!recipient || !recipient.wanted) return null
      try {
        if (delivery.channel === 'email') await deliverEmail(ctx, delivery, recipient)
        else await deliverPush(ctx, delivery, recipient)
      }
      catch (error) {
        logBackend('warn', 'notifications.deliver_failed', `A ${delivery.channel} notification for ${event.type} ${event.id} was not delivered; the event is recorded.`, error)
      }
      return null
    },
  })

  // A handle names the function, so one per isolate does.
  let handle: Promise<string> | undefined
  const deliver = async (): Promise<string | undefined> => {
    if (!email) return undefined
    try {
      return await (handle ??= createFunctionHandle(self))
    }
    catch (error) {
      handle = undefined
      logBackend('warn', 'notifications.deliver_failed', `No handle for runDelivery: ${whereExported(NOTIFICATION_DELIVERY_FUNCTION)}. Notifications reach the inbox alone.`, error)
      return undefined
    }
  }

  const forget: Notifications['forget'] = async (ctx, { kind, target }) => {
    if (!Object.hasOwn(notify, kind)) throw new TypeError(`[nuxt-backend] notifications.forget: ${JSON.stringify(kind)} is no kind defineBackend({ notifications: { notify } }) names.`)
    if (typeof target !== 'string' || target === '') throw new TypeError('[nuxt-backend] notifications.forget: `target` is the targetId the events were recorded with.')
    return ctx.runMutation(refs.notifications.forget, { type: kind, targetId: target })
  }

  return {
    plan: event => planNotification(notify, event),
    deliver,
    forget,
    api: { listNotifications, getUnreadCount, markNotificationsRead, getNotificationChannels, setNotificationChannel, getPushConfig, subscribePush, unsubscribePush, runDelivery } as unknown as NotificationsApi,
  }
}
