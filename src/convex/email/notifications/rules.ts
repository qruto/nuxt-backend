// What becomes a notification: the policy of every kind of the event
// catalog, the channel matrix, the contract a delivery channel keeps, and
// the checks on an app's own `notify` option. Runtime-neutral (no Vue, no
// Convex runtime), so the component that delivers, the app that declares
// its own kinds, the inbox that words them and the docs that list them read
// one table. test/unit/notifications-catalog.test.ts holds every kind of
// the catalog that may notify in the app to a row here, and every billing
// kind to the app alone.

import type { GenericActionCtx, GenericDataModel } from 'convex/server'
import { v } from 'convex/values'
import { logBackend } from '../../core/log.js'
import type { OwnPermission } from '../../core/roles.js'
import type { EmailMessage, EmailRenderContext, NotificationEmailData } from '../templates.js'
import { BACKEND_EVENTS, type BackendEventType, type EventChannel, IN_APP_ONLY_AREAS, isBackendEventType } from '../../events/catalog.js'

/**
 * The channels a notification may take. `app` is the inbox; `email` and
 * `push` arrive with the preferences, behind `ChannelGate` and
 * `ChannelHandler`.
 */
export type NotificationChannel = 'app' | 'email' | 'push'

/** Every channel, in the order a notification goes out on them. */
export const NOTIFICATION_CHANNELS = ['app', 'email', 'push'] as const satisfies readonly NotificationChannel[]

/**
 * Who a kind notifies:
 * - `subject`: the account the event is about;
 * - `inviter`: whoever sent the invitation the event's `targetId` names, or made the invite link it names, while
 *   they are still a member, else whoever manages the members of the workspace it joined;
 * - `entity`: whoever manages the billing of the workspace the event names
 *   (`entityId`), or what the kind's `permission` says instead, else the
 *   account it is about. A billing entity is a workspace, or an account
 *   billed on its own.
 */
export type NotificationAudience = 'subject' | 'inviter' | 'entity'

/** The ready-made page a notification links to, resolved by `pages.<key>` in the app's config. */
export type NotificationDestination = 'profile' | 'security' | 'settings'

/**
 * The feature a kind comes from, which an app may never use:
 * - `gifts`: a gift someone bought (a credit pack, or a plan as a pass);
 * - `passes`: a plan pass, gifted, a reverse trial's or a referral reward's;
 * - `trialPasses`: a reverse trial (a catalog plan's `trial: { pass: true }`);
 * - `referrals`: the referral program (the referrals domain).
 * - `agents`: AI assistants people connect (the agents domain).
 */
export type NotificationFeature = 'gifts' | 'passes' | 'trialPasses' | 'referrals' | 'agents'

/** Which of those features a deployment has used, as the channel list reads them. */
export type NotificationFeatures = Record<NotificationFeature, boolean>

/** What one kind of the package's catalog does as a notification. */
export interface NotificationKind {
  audience: NotificationAudience
  /** What a role must hold for its members to hear of it, for the audience `entity`. Default `billing:manage`. */
  permission?: OwnPermission
  /** Where it links: the page the person manages what the event is about on. */
  page: NotificationDestination
  /** Nobody hears of what they did themselves (a role they changed, a plan they switched). */
  skipSelf?: true
  /** News about the account's own safety or money: its email and push skip the weekly cap and the quiet hours (`NotifyKind.transactional`). */
  transactional?: true
  /** The feature that records it: the channel list leaves the kind out while the deployment has never used it. */
  feature?: NotificationFeature
}

/** The kinds of the catalog that declare the `in-app` channel. */
type InAppKind = { [K in BackendEventType]: 'in-app' extends (typeof BACKEND_EVENTS)[K]['channels'][number] ? K : never }[BackendEventType]

const SUBJECT_SECURITY = { audience: 'subject', page: 'security', transactional: true } as const
const BILLING_ENTITY = { audience: 'entity', page: 'settings' } as const
/** A key opens the workspace to a program: whoever manages the keys hears of one, whoever made it, themselves included. */
const WORKSPACE_KEY = { audience: 'entity', permission: 'api-keys:manage', page: 'settings', transactional: true } as const

/** What happens in the workspace goes to another system, or stops to: whoever manages its webhooks hears of it, themselves included. */
const WORKSPACE_WEBHOOK = { audience: 'entity', permission: 'webhooks:manage', page: 'settings', transactional: true } as const

/**
 * The package's kinds that notify in the app, by event type. A kind of the
 * catalog that declares `in-app` has a row here, and a later unit that adds
 * one (a new-device alert, a payment past due, a plan pass ending) adds its
 * row with it: the catalog test fails until it does.
 */
export const NOTIFICATION_KINDS = {
  'auth.passkey_added': SUBJECT_SECURITY,
  'auth.passkey_removed': SUBJECT_SECURITY,
  'auth.passkey_only_changed': SUBJECT_SECURITY,
  'auth.two_factor_changed': SUBJECT_SECURITY,
  'auth.email_changed': SUBJECT_SECURITY,
  'auth.new_device': SUBJECT_SECURITY,
  'agent.connected': { ...SUBJECT_SECURITY, feature: 'agents' },
  'agent.token_reused': { ...SUBJECT_SECURITY, feature: 'agents' },
  'workspace.invitation_accepted': { audience: 'inviter', page: 'settings', skipSelf: true },
  'workspace.transferred': { audience: 'subject', page: 'settings', transactional: true },
  'workspace.member_removed': { audience: 'subject', page: 'settings', skipSelf: true },
  'workspace.member_role_changed': { audience: 'subject', page: 'settings', skipSelf: true },
  'api_key.created': WORKSPACE_KEY,
  'api_key.replaced': WORKSPACE_KEY,
  'api_key.revoked': WORKSPACE_KEY,
  'api_key.ending': WORKSPACE_KEY,
  'api_key.maker_left': WORKSPACE_KEY,
  'webhook.added': WORKSPACE_WEBHOOK,
  'webhook.moved': WORKSPACE_WEBHOOK,
  'webhook.off': WORKSPACE_WEBHOOK,
  'admin.role_changed': { audience: 'subject', page: 'profile' },
  'billing.plan_changed': { ...BILLING_ENTITY, skipSelf: true },
  'billing.subscription_created': BILLING_ENTITY,
  'billing.subscription_canceled': BILLING_ENTITY,
  'billing.subscription_revoked': BILLING_ENTITY,
  'billing.extra_subscription_ended': { ...BILLING_ENTITY, transactional: true },
  'billing.subscription_past_due': { ...BILLING_ENTITY, transactional: true },
  'billing.order_paid': { ...BILLING_ENTITY, transactional: true },
  'billing.order_refunded': { ...BILLING_ENTITY, transactional: true },
  'billing.order_disputed': { ...BILLING_ENTITY, transactional: true },
  'billing.dispute_won': { ...BILLING_ENTITY, transactional: true },
  'billing.dispute_lost': { ...BILLING_ENTITY, transactional: true },
  'billing.credits_low': BILLING_ENTITY,
  'billing.credits_exhausted': BILLING_ENTITY,
  'billing.save_offer_accepted': { ...BILLING_ENTITY, skipSelf: true },
  'billing.contract_withdrawn': { ...BILLING_ENTITY, skipSelf: true },
  'billing.trial_pass_started': { ...BILLING_ENTITY, feature: 'trialPasses' },
  'gift.purchased': { ...BILLING_ENTITY, feature: 'gifts' },
  'gift.claimed': { ...BILLING_ENTITY, feature: 'gifts' },
  'gift.pass_started': { ...BILLING_ENTITY, feature: 'gifts' },
  'gift.pass_ending': { ...BILLING_ENTITY, feature: 'passes' },
  'gift.pass_ended': { ...BILLING_ENTITY, feature: 'passes' },
  'gift.refunded': { ...BILLING_ENTITY, feature: 'gifts' },
  'referral.claimed': { ...BILLING_ENTITY, feature: 'referrals' },
  'referral.rewarded': { ...BILLING_ENTITY, feature: 'referrals' },
  'email.bounced': { audience: 'subject', page: 'profile' },
} as const satisfies Record<InAppKind, NotificationKind>

/** A kind of the package's catalog that notifies, by its event type (`billing.order_paid`). */
export type NotificationType = keyof typeof NOTIFICATION_KINDS

/** The policy of a package kind, or `undefined` for any other type. */
export function notificationKind(type: string): NotificationKind | undefined {
  return Object.hasOwn(NOTIFICATION_KINDS, type) ? NOTIFICATION_KINDS[type as NotificationType] : undefined
}

/**
 * Whose plan, credits or gift a billing kind is about: `account` the
 * reader's own (`billTo: 'user'`, where the person is the billing entity),
 * `workspace` one they manage.
 */
export type NotificationEntity = 'account' | 'workspace'

/**
 * The billing entity a notification is about, from its row: a kind told to
 * a billing entity (audience `entity`) names the workspace when the entity
 * is one, and none when it is the account itself, which billing records as
 * the event's subject instead. `null` for every other kind.
 */
export function notificationEntity(type: string, workspaceId: string | null | undefined): NotificationEntity | null {
  if (notificationKind(type)?.audience !== 'entity') return null
  return workspaceId ? 'workspace' : 'account'
}

/**
 * The label keys of one part of a kind's words, in the order they are
 * tried: for the person's own account, the words written for it
 * (`titleYours`, `bodyYours`) before the ones about a workspace, which a
 * part with no workspace in it keeps for both.
 */
export function notificationWordKeys(part: 'title' | 'body', entity: NotificationEntity | null): string[] {
  return entity === 'account' ? [`${part}Yours`, part] : [part]
}

/**
 * Whether a kind is on the channel list: an app's own always is; a package
 * kind when the app's `kinds` lists it, or, without that list, unless it
 * comes from a billing feature the deployment has never used
 * ({@link NotificationKind.feature}).
 */
export function listedKind(type: string, kinds: ReadonlySet<string> | null, features: NotificationFeatures | null): boolean {
  const kind = notificationKind(type)
  if (!kind) return true
  if (kinds) return kinds.has(type)
  return !kind.feature || !features || features[kind.feature]
}

/** The most people one event notifies: whoever manages a workspace's billing, up to this many. */
export const NOTIFICATION_RECIPIENTS_MAX = 25

/** A read notification is deleted this long after it was read. */
export const NOTIFICATION_READ_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

/** An unread notification is deleted this long after it was recorded. */
export const NOTIFICATION_UNREAD_RETENTION_MS = 365 * 24 * 60 * 60 * 1000

/** The most notifications a page holds. */
export const NOTIFICATION_PAGE_MAX = 50

/** The unread count the inbox shows exactly; above it, "99+". */
export const UNREAD_COUNT_MAX = 99

/**
 * The kinds whose email the package sends itself, from where the event
 * happens, with details a notice cannot carry (a new device's place and
 * time): the email channel leaves them out, so a person gets one email.
 */
const OWN_EMAIL_KINDS: readonly string[] = ['auth.new_device']

/** The channels a package kind declares, by the names notifications use. */
const CHANNEL_OF: Record<EventChannel, NotificationChannel> = { 'in-app': 'app', 'email': 'email' }

/** The channels an event type declares: the catalog's for a package kind, none for any other. */
export function declaredChannels(type: string): NotificationChannel[] {
  return isBackendEventType(type) ? BACKEND_EVENTS[type].channels.map(channel => CHANNEL_OF[channel]) : []
}

/**
 * The channel matrix: what a kind may use, whatever it declares. The inbox
 * takes every kind that declares it; email and push only a kind no
 * provider already tells the person about, so a billing, gift, referral or
 * email-bounce kind stays in the app. A kind whose email the package sends
 * itself ({@link OWN_EMAIL_KINDS}) takes no second one here.
 */
export function notificationChannels(type: string, declared: readonly NotificationChannel[]): NotificationChannel[] {
  const area = type.slice(0, type.indexOf('.'))
  const inAppOnly = IN_APP_ONLY_AREAS.includes(area)
  return NOTIFICATION_CHANNELS.filter(channel => declared.includes(channel) && (channel === 'app' || (!inAppOnly && !(channel === 'email' && OWN_EMAIL_KINDS.includes(type)))))
}

/**
 * The channels a person may turn on or off for a kind: the ones it is
 * delivered on ({@link notificationChannels}), and the email the package
 * sends itself for a kind of {@link OWN_EMAIL_KINDS} that declares one, which
 * the sender asks the same choice of before it goes.
 */
export function choosableChannels(type: string, declared: readonly NotificationChannel[]): NotificationChannel[] {
  const delivered = notificationChannels(type, declared)
  const ownEmail = OWN_EMAIL_KINDS.includes(type) && declared.includes('email')
  return NOTIFICATION_CHANNELS.filter(channel => delivered.includes(channel) || (ownEmail && channel === 'email'))
}

/** An event as a `notify` entry's `link` reads it: the row as recorded, before it has an id. */
export interface NotifyEvent {
  /** The event's type, under `app.`. */
  readonly type: string
  /** Who acted; absent for the app itself. */
  readonly actorId?: string
  /** The administrator behind an impersonated session. */
  readonly impersonatorId?: string
  /** The account it is about, who is notified. */
  readonly subjectId?: string
  /** The workspace it happened in. */
  readonly entityId?: string
  /** The thing acted on. */
  readonly targetId?: string
  /** The event's own flat values. */
  readonly data?: Readonly<Record<string, string | number | boolean | string[]>>
}

/** The email of one kind, as you write it: the message without its `to`, which is always the person notified. */
export type NotificationEmailMessage = Omit<EmailMessage, 'to'>

/** What a kind's `email` is written with, beside the notification itself. */
export interface NotificationEmailContext extends EmailRenderContext {
  /**
   * The Convex action the email is sent from: read what it shows with
   * `ctx.runQuery(internal.…)`, as it is at this moment.
   */
  ctx: GenericActionCtx<GenericDataModel>
  /** The email every kind shares, from the same data: `{ ...await byDefault(notification), subject }` changes only its subject. */
  byDefault: (notification: NotificationEmailData) => Promise<NotificationEmailMessage>
}

/**
 * The email of one kind: a function of the notification and what to write it
 * with, which answers the message, or `null` for none. Type one you keep in a
 * file of its own with it:
 * `export const stripReady: NotificationEmail = async ({ event, link }, { ctx }) => …`.
 */
export type NotificationEmail = (notification: NotificationEmailData, context: NotificationEmailContext) => NotificationEmailMessage | null | Promise<NotificationEmailMessage | null>

/** What one event of an app's own becomes. */
export interface NotifyKind {
  /** The channels it may use: `app` the inbox, `email` and `push` where the kind allows them. Narrowed by the channel matrix and by each person's choices. */
  channels: readonly NotificationChannel[]
  /** Where the notification links, from the event; a path of the app. Left out, it links nowhere. */
  link?: (event: NotifyEvent) => string | null | undefined
  /**
   * The email of this kind, in place of the one every kind shares: the
   * strip's picture, the text of a reply. Give it `blocks` to keep your
   * layout and brand. It is a template like the others, with `ctx` beside
   * them to read your tables, and the package fills in the address. Answer
   * `null` for no email, when what it is about is gone. When it throws, the
   * shared email goes out instead.
   *
   * @example
   * ```ts [backend/backend.ts]
   * 'app.strip_ready': {
   *   channels: ['app', 'email'],
   *   link: event => `/strips/${event.targetId}`,
   *   email: async ({ event, link }, { ctx }) => {
   *     const strip = await ctx.runQuery(internal.strips.forEmail, { id: event.targetId! })
   *     return strip && {
   *       subject: `${strip.title} is ready`,
   *       blocks: [
   *         { image: { src: strip.coverUrl, alt: strip.title } },
   *         { heading: strip.title },
   *         { button: { label: 'Read it', url: link } },
   *       ],
   *     }
   *   },
   * },
   * ```
   */
  email?: NotificationEmail
  /**
   * News the person is waiting for (a print they ordered is ready, a job of
   * theirs failed): its email and push skip the weekly cap and the quiet
   * hours, and its email does not count toward the cap, as a transactional
   * email does not. The person's choice of channels still holds, and so
   * does the email provider's suppression list. Leave it off for anything a person
   * could read tomorrow.
   */
  transactional?: boolean
}

/** The events of an app's own that notify: each type under `app.`, with what it becomes. */
export type NotifyOptions = Readonly<Record<`app.${string}`, NotifyKind>>

/** The `notify` entry of an app's own kind, or `undefined` for any other type. */
export function notifyKind(notify: NotifyOptions, type: string): NotifyKind | undefined {
  return Object.hasOwn(notify, type) ? notify[type as `app.${string}`] : undefined
}

/** What the component is told to do with an event of an app's own. */
export interface NotificationPlan {
  channels: NotificationChannel[]
  link?: string
}

/**
 * Whether a kind's email and push skip the weekly cap and the quiet hours:
 * a package kind by its row ({@link NOTIFICATION_KINDS}), one of the app's
 * own by its `notify` entry.
 */
export function isTransactional(notify: NotifyOptions, type: string): boolean {
  const kind = notificationKind(type)
  if (kind) return kind.transactional === true
  return notifyKind(notify, type)?.transactional === true
}

/** The longest link a notification keeps. */
const NOTIFICATION_LINK_MAX = 512

/** A link the inbox may follow: a path of the app, never an address of another site. */
export function isAppPath(link: string): boolean {
  return link.length <= NOTIFICATION_LINK_MAX && link.startsWith('/') && !link.startsWith('//') && !link.includes('\\') && ![...link].some(character => character.charCodeAt(0) < 32)
}

/**
 * The label key of a kind's words: the type without its `app.` prefix, so
 * `app.strip_shared` reads `strip_shared` and a package kind its own type.
 */
export function notificationLabelKey(type: string): string {
  return type.startsWith('app.') ? type.slice('app.'.length) : type
}

/**
 * What is wrong with an app's `notify` option, or `null`: a type that is
 * not one of the app's own, a channel that does not exist, a kind with
 * none, or words that would sit where a package kind's do.
 */
export function notifyProblem(notify: NotifyOptions): string | null {
  const packageKeys = new Set(Object.keys(BACKEND_EVENTS).map(notificationLabelKey))
  for (const [type, kind] of Object.entries(notify)) {
    const problem = typeProblem(type, packageKeys) ?? kindProblem(kind)
    if (problem) return `${type}: ${problem}`
  }
  return null
}

/** What is wrong with a `notify` key, or `null`. */
function typeProblem(type: string, packageKeys: ReadonlySet<string>): string | null {
  if (!/^app(?:\.[a-z][a-z0-9_]*)+$/.test(type)) return `a notify key is one of your own event types, under \`app.\` (\`app.strip_shared\`).`
  if (type.length > 128) return 'at most 128 characters.'
  if (packageKeys.has(notificationLabelKey(type))) return `its words (\`${notificationLabelKey(type)}\`) would replace a package kind's. Name it otherwise.`
  return null
}

/** What is wrong with what a kind becomes, or `null`. */
function kindProblem(kind: NotifyKind): string | null {
  if (kind.channels.length === 0 || kind.channels.some(channel => !NOTIFICATION_CHANNELS.includes(channel))) {
    return `channels are ${NOTIFICATION_CHANNELS.map(channel => `\`${channel}\``).join(', ')}, and a kind uses at least one.`
  }
  if (kind.email !== undefined && typeof kind.email !== 'function') return '`email` is a function that writes the kind\'s email.'
  if (kind.email && !kind.channels.includes('email')) return 'it has an `email` and doesn\'t go by email. Add `email` to its channels.'
  if (kind.transactional !== undefined && typeof kind.transactional !== 'boolean') return '`transactional` is true or false.'
  return null
}

/**
 * What an event of an app's own becomes, or `null` for none: an entry of
 * `notify` for its type, an account it is about, and a channel the matrix
 * leaves. The link is read from the event here, once, where it happened.
 */
export function planNotification(notify: NotifyOptions, event: NotifyEvent): NotificationPlan | null {
  const kind = notifyKind(notify, event.type)
  if (!kind || !event.subjectId) return null
  const channels = notificationChannels(event.type, kind.channels)
  if (channels.length === 0) return null
  let link: string | null | undefined
  try {
    link = kind.link?.(event)
  }
  catch (error) {
    logBackend('warn', 'notifications.deliver_failed', `The link of a ${event.type} notification could not be made; it goes out without one.`, error)
  }
  return { channels, ...(link && isAppPath(link) ? { link } : {}) }
}

/** One notification's delivery: who it is for, the event behind it and where it links. */
export interface Delivery {
  userId: string
  event: NotifyEvent & { id: string, at: number }
  link: string | null
}

/**
 * The person's own choices and limits for one channel of one kind: `false`
 * skips it. Notifications ships the answer yes; the preferences replace it
 * with each person's channel choices, the weekly cap and the quiet hours.
 * The inbox never waits for a cap or quiet hours: only an explicit choice
 * turns it off.
 */
export type ChannelGate<Ctx> = (ctx: Ctx, userId: string, type: string, channel: NotificationChannel) => Promise<boolean>

/**
 * What a channel does to deliver one notification: the inbox writes its row
 * in the transaction that recorded the event, and email and push, once
 * they exist, enqueue their send there. It resolves `true` when the
 * notification was delivered (or enqueued), and never throws what would
 * roll the event back: the caller logs a failure and goes on.
 */
export interface ChannelHandler<Ctx> {
  deliver(ctx: Ctx, delivery: Delivery): Promise<boolean>
}

/** The flat values an event carries: strings, numbers, booleans and lists of strings. */
export const vEventData = v.record(v.string(), v.union(v.string(), v.number(), v.boolean(), v.array(v.string())))

/**
 * What the component hands the app's `runDelivery` for one channel
 * of one notification: ids and the kind's few values, never an address or
 * words, which the app reads and writes as it sends. `attempt` and
 * `deviceIds` are a push retried on the devices whose push service was
 * busy.
 */
export const vScheduledDelivery = v.object({
  userId: v.string(),
  channel: v.union(v.literal('email'), v.literal('push')),
  event: v.object({
    id: v.string(),
    type: v.string(),
    at: v.number(),
    actorId: v.optional(v.string()),
    impersonated: v.optional(v.boolean()),
    entityId: v.optional(v.string()),
    targetId: v.optional(v.string()),
    data: v.optional(vEventData),
  }),
  link: v.union(v.string(), v.null()),
  attempt: v.optional(v.number()),
  deviceIds: v.optional(v.array(v.string())),
})
