import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { sendArgs } from '../../../email/validators.js'
import { vAnnouncementLink, vBroadcastDraft, vBroadcastState } from '../../../email/announcements/rules.js'
import { vResolvedCaps } from '../../../email/preferences/rules.js'
import { vFlowSettings } from '../../../email/lifecycle/flows.js'
import { vEventData } from '../../../email/notifications/rules.js'

/**
 * Email plumbing (see `email.ts`). The dev inbox keeps no table: it reads
 * the mail a test address received from the email provider's own log.
 */
export const emailTables = {
  /**
   * A secret email on its way out (`sendSecret` in `email.ts`): the message
   * waits here only until the provider answers, then the row is deleted, so
   * a code or a deletion link is never kept with the email records.
   */
  secretOutbox: defineTable({
    /** The message, as `send` takes it. */
    message: v.object(sendArgs),
    /** Delivery attempts so far. */
    attempts: v.number(),
    /** When the next attempt is due; the watchdog re-runs one long overdue. */
    nextAttemptAt: v.number(),
    /** The delivery chain that owns the row; a run of an older one stops. */
    generation: v.number(),
    /** When the secret stops working, at most SECRET_OUTBOX_TTL_MS after the send: nothing is sent after it. */
    expiresAt: v.number(),
    /** The caller's idempotency key, deduplicating a send while one waits. */
    idempotencyKey: v.optional(v.string()),
    /** The one address it goes to, lowercased, so an erasure finds it by its index. Unset for several, and on a row from before 0.2. */
    recipient: v.optional(v.string()),
  })
    .index('idempotencyKey', ['idempotencyKey'])
    .index('recipient', ['recipient']),
  /**
   * A send the person's quiet hours hold (`send` with `deliverAt`), until
   * their end: `sendHeld` runs by the row's id and deletes it, and an
   * erasure deletes it first, so the message never waits in a scheduled
   * function's arguments.
   */
  heldEmails: defineTable({
    /** The message, as `send` takes it. */
    message: v.object(sendArgs),
    /** The sender it goes from. */
    from: v.string(),
    /** Its first recipient, lower-cased: what an erasure finds it by. */
    email: v.string(),
    /** When it goes. */
    deliverAt: v.number(),
    /** The contact asked again as it goes: about the topic, or, with none (an invitation), whether it left all email. */
    hold: v.optional(v.object({ contactId: v.string(), topic: v.optional(v.object({ key: v.string(), subscribedByDefault: v.boolean() })) })),
  })
    .index('email', ['email']),
  /**
   * How long the email records are kept, as the app's `email.retention`
   * last sent it with an email. One row at most; absent, the
   * defaults hold. And the email sequences the app sends: the name of each
   * one's workflow, and when its finished runs are next removed.
   */
  emailSettings: defineTable({
    finalizedMs: v.optional(v.number()),
    abandonedMs: v.optional(v.number()),
    sequences: v.optional(v.array(v.object({ name: v.string(), sweepAt: v.number() }))),
  }),
}

/**
 * The email provider's suppression list, mirrored (see `suppressions.ts`):
 * an address the provider stopped delivering to after a hard bounce, a
 * complaint or by hand, recorded from its `suppression.added` and
 * `email.suppressed` events and marked lifted by `suppression.removed`.
 * The provider stays the source of truth; the copy lets a sign-in read one
 * index before a code is sent. A lifted row stays a little while, so an
 * older event arriving late cannot put the address back.
 */
export const suppressionTables = {
  suppressions: defineTable({
    /** The address, trimmed and lower case. */
    email: v.string(),
    /** Why the provider suppressed it: `bounce`, `complaint`, `manual`, or `dropped` when only a dropped send told us. */
    origin: v.union(v.literal('bounce'), v.literal('complaint'), v.literal('manual'), v.literal('dropped')),
    /** When the provider suppressed it, epoch ms. */
    suppressedAt: v.number(),
    /** When the provider lifted it; absent while it stands. */
    liftedAt: v.optional(v.number()),
    /** When the provider made the latest change this row follows: an older event changes nothing. */
    changedAt: v.number(),
  })
    .index('email', ['email'])
    // The admin list, newest first, standing ones only; and the prune of lifted ones.
    .index('liftedAt_suppressedAt', ['liftedAt', 'suppressedAt']),
}

/**
 * Notifications (see `notifications.ts`): one row per person an event
 * notified in the app. A row restates an event the audit trail holds: its
 * type, who acted, the workspace and the thing acted on, and the few flat
 * values the kind carries, never a name, an address or the words. The words
 * are labels, read in the person's language when the row is shown, and
 * names are read then too, so a renamed workspace shows its new name.
 * `channels` records the channels the notification went out on.
 * The maintenance pass deletes a read row 90 days after it was read and an
 * unread one 365 days after it was recorded.
 */
export const notificationTables = {
  notifications: defineTable({
    /** The recipient. */
    userId: v.string(),
    /** The event's type: a kind of the catalog, or the app's own under `app.`. */
    type: v.string(),
    /** The audit event it restates. */
    eventId: v.string(),
    actorId: v.optional(v.string()),
    /** An administrator acted, in a session they opened as `actorId`: the inbox names an administrator, never the account. */
    impersonated: v.optional(v.boolean()),
    entityId: v.optional(v.string()),
    targetId: v.optional(v.string()),
    /** Where it links, a path of the app; absent for a package kind, which links to a ready-made page by its type. */
    link: v.optional(v.string()),
    data: v.optional(vEventData),
    /** The channels it went out on: `app`, and later `email` and `push`. */
    channels: v.array(v.string()),
    /** When it was recorded, epoch ms. */
    at: v.number(),
    /** When the person read it; absent while unread. */
    readAt: v.optional(v.number()),
  })
    // The inbox, newest first.
    .index('userId_at', ['userId', 'at'])
    // The unread count and mark-all-read: an unread row has no `readAt`.
    .index('userId_readAt', ['userId', 'readAt'])
    // Retention: read rows by when they were read, unread ones by when they were recorded.
    .index('readAt_at', ['readAt', 'at'])
    // An erased account's name in rows that stay.
    .index('actorId', ['actorId'])
    // A deleted workspace's, in every inbox.
    .index('entityId', ['entityId'])
    // An event that records twice notifies once.
    .index('eventId_userId', ['eventId', 'userId'])
    // What the app forgets with the thing they point at: one kind about one target.
    .index('targetId_type', ['targetId', 'type']),
  /**
   * A person's choice of one channel for one kind of notification, where it
   * differs from the default: every channel the kind allows is on until the
   * person turns it off. Written by the profile's Email section
   * (`setNotificationChannel`); read in the transaction that notifies.
   */
  notificationChoices: defineTable({
    userId: v.string(),
    /** The kind: an event type of the catalog, or the app's own under `app.`. */
    type: v.string(),
    channel: v.union(v.literal('app'), v.literal('email'), v.literal('push')),
    enabled: v.boolean(),
    /** When the person chose it. */
    at: v.number(),
  })
    .index('userId_type_channel', ['userId', 'type', 'channel']),
  /**
   * A device a person allowed web push on: the push service's address for
   * it and the keys a message to it is encrypted with. A device belongs to
   * the account that subscribed it last, and gets push while the session it
   * was subscribed in lasts. Dropped with that session, or when the push
   * service says the device is gone (`404`, `410`), and erased with the
   * account.
   */
  pushSubscriptions: defineTable({
    userId: v.string(),
    /** The session it was subscribed in. Without one, nothing is sent to it until the browser subscribes it again. */
    sessionId: v.optional(v.string()),
    /** The push service's URL for the device: personal data. */
    endpoint: v.string(),
    /** The device's public key, base64url. */
    p256dh: v.string(),
    /** The device's authentication secret, base64url. */
    auth: v.string(),
    /** When it was subscribed, or subscribed again. */
    at: v.number(),
  })
    .index('endpoint', ['endpoint'])
    .index('sessionId', ['sessionId'])
    .index('userId', ['userId']),
}

/**
 * Email preferences (`defineBackend({ email: { topics, caps } })`): a copy of each
 * person's topic choices, kept beside the deployment so every send reads it
 * in its own transaction, and the few values the sending rules need. The
 * provider keeps the choices too; the two stay in step through its
 * `contact.topics.updated` and `contact.updated` webhooks and a job after
 * each change here.
 */
export const preferenceTables = {
  /** One per address that was sent mail under a topic, chose a topic, or has an account that did. */
  emailContacts: defineTable({
    /** The address, normalized. */
    email: v.string(),
    /** The account the address belongs to, once known. */
    userId: v.optional(v.string()),
    /** The last click in an email or activity in the app, epoch ms: the sunset rule reads it. */
    engagedAt: v.optional(v.number()),
    /** The person's time zone, from their browser at sign-in (`Europe/Dublin`): quiet hours read it. */
    timeZone: v.optional(v.string()),
    /** When non-transactional mail went to the address in the last 7 days: the weekly cap counts them. */
    recentSends: v.optional(v.array(v.number())),
    /** One-click unsubscribes in the current minute, for the per-token limit. */
    unsubscribeHits: v.optional(v.object({ windowStart: v.number(), count: v.number() })),
    /** Whether the provider's contact still has to be written. */
    pendingSync: v.optional(v.boolean()),
    /** How many changes the contact has had: a write that read an older count writes again. */
    syncVersion: v.optional(v.number()),
    /** The one scheduled write of the contact, while it waits or runs: a change meanwhile joins it. */
    syncJob: v.optional(v.id('_scheduled_functions')),
    /** Whether the provider's contact is unsubscribed from everything, as its `contact.updated` webhook last said. */
    providerUnsubscribed: v.optional(v.boolean()),
    /** When the person last left all email at once, epoch ms: no invitation goes to them, and a topic with no choice of theirs reads as left. */
    optedOutAt: v.optional(v.number()),
  })
    .index('email', ['email'])
    .index('userId', ['userId']),
  /** One per contact and topic it decided about: no row reads as the topic's default. */
  emailTopicChoices: defineTable({
    contactId: v.id('emailContacts'),
    /** The topic's key, as `defineBackend({ email: { topics } })` names it. */
    topic: v.string(),
    state: v.union(v.literal('subscribed'), v.literal('unsubscribed'), v.literal('pending')),
    /** How the choice was made: `profile`, `double-opt-in`, `soft-opt-in`, `unsubscribe-page`, `one-click` or `provider`. */
    source: v.string(),
    at: v.number(),
    /** A pending choice lapses at this time without its confirmation click. */
    pendingUntil: v.optional(v.number()),
    /** When the last double opt-in confirmation went out: the next waits a few minutes, however often the person asks. */
    askedAt: v.optional(v.number()),
  })
    .index('contactId_topic', ['contactId', 'topic']),
  /**
   * The id a contact had before an address change merged it onto another
   * row: the unsubscribe and confirmation links already sent carry it, and
   * resolve through it to the row the person is on now.
   */
  emailContactAliases: defineTable({
    formerId: v.string(),
    contactId: v.id('emailContacts'),
  })
    .index('formerId', ['formerId'])
    .index('contactId', ['contactId']),
  /** The provider's id of each object `email sync` made or found (a topic, the accounts' segment), so no provider id sits in the app's code. */
  emailProviderIds: defineTable({
    kind: v.union(v.literal('topic'), v.literal('segment')),
    /** The topic's key, or `accounts` for the segment. */
    key: v.string(),
    providerId: v.string(),
    /** For a topic: the version of its words the provider was given, a digest of its description. */
    version: v.optional(v.string()),
    syncedAt: v.number(),
  })
    .index('kind_key', ['kind', 'key'])
    .index('providerId', ['providerId']),
}

/**
 * Announcements (the email domain → the admin console's Announcements tab): the
 * notice every signed-in person sees until it expires or they dismiss it,
 * and the broadcast that may go with it, created once at the provider and
 * sent by its id.
 */
export const announcementTables = {
  announcements: defineTable({
    /** The notice's words, as the administrator wrote them. */
    message: v.string(),
    link: v.optional(vAnnouncementLink),
    /** When the notice goes away by itself, epoch ms. */
    expiresAt: v.number(),
    /** The administrator who published it. */
    publishedBy: v.string(),
    /** When an administrator took it down before it expired. */
    endedAt: v.optional(v.number()),
    /** The email that goes with it, to the people in a topic. */
    broadcast: v.optional(v.object({
      ...vBroadcastDraft.fields,
      state: vBroadcastState,
      /** When a `creating` claim was taken, so a crashed one is retried after a while. */
      claimedAt: v.optional(v.number()),
      /** The provider's id of the broadcast, kept once it is created: a retry sends this one. */
      providerId: v.optional(v.string()),
      /** When it goes out, epoch ms: a scheduled send, or the time it was sent. */
      sendAt: v.optional(v.number()),
      /** The administrator who sent it. */
      sentBy: v.optional(v.string()),
    })),
  })
    // The live ones, the soonest to expire first.
    .index('expiresAt', ['expiresAt']),
  /** One per person and announcement they dismissed. */
  announcementDismissals: defineTable({
    announcementId: v.id('announcements'),
    userId: v.string(),
  })
    .index('userId_announcementId', ['userId', 'announcementId'])
    .index('announcementId', ['announcementId']),
}

/**
 * Lifecycle email (`defineBackend({ email: { lifecycle } })`): the flows' settings as
 * `email sync` kept them, and each person's run of a flow, one row per
 * email step, checked against the sending rules when it is due.
 */
export const lifecycleTables = {
  lifecycleSettings: defineTable({
    flows: v.array(vFlowSettings),
    caps: vResolvedCaps,
    syncedAt: v.number(),
  }),
  lifecycleRuns: defineTable({
    userId: v.string(),
    /** The address when the run started; a step reads the account's address now. */
    email: v.string(),
    /** The flow's key (`winBack`). */
    flow: v.string(),
    /** The billing entity whose event started the run, for a flow a billing event starts: another workspace of the same owner leaves the run alone. Absent on a run started before it was kept. */
    entityId: v.optional(v.string()),
    /** Which of the flow's emails, from 0. */
    step: v.number(),
    /** When the step is due, epoch ms; a step the quiet hours hold, when they end. */
    dueAt: v.number(),
    /** `waiting` for its time; `held` by the quiet hours or the provider's rate limit, counted already; `sending` while its event waits in the queue; then `sent` (the provider took it), `skipped` or `stopped`. */
    state: v.union(v.literal('waiting'), v.literal('held'), v.literal('sending'), v.literal('sent'), v.literal('skipped'), v.literal('stopped')),
    /** Why it was skipped or stopped: a sending rule, the event that made it moot, `no_trial` for a trial cancelled or over, `flow_off` or `no_account`; `undeliverable`, or `unsent` for an event the provider did not take. */
    reason: v.optional(v.string()),
    /** When the provider's rate limit first put the step back: a day later it is given up. */
    limitedAt: v.optional(v.number()),
    /** What the flow's event carries to its automation: a win-back's cancellation `reason`. */
    data: v.optional(v.record(v.string(), v.string())),
    /** A flow sent at most once per person: its row stays, to say it was. */
    once: v.boolean(),
  })
    .index('state_dueAt', ['state', 'dueAt'])
    .index('userId_flow', ['userId', 'flow'])
    .index('once_state_dueAt', ['once', 'state', 'dueAt']),
}

/**
 * The contact form and inbound mail (see `inbound.ts`). A contact message is
 * stored before anything is sent, and kept 90 days; an inbound message is
 * what a receiving domain or the support inbox handed the deployment, kept
 * 90 days too; a reply address is the token a reply-by-email address carries,
 * with the person and the thread it names.
 */
export const inboundTables = {
  contactMessages: defineTable({
    /** A short random reference, written into the email the team receives so the support inbox's thread can be matched back. */
    ref: v.string(),
    /** The account that sent it, when it was signed in. */
    userId: v.optional(v.string()),
    name: v.optional(v.string()),
    /** The address to answer, lower-cased: the typed one, or the account's. */
    email: v.optional(v.string()),
    message: v.string(),
    locale: v.optional(v.string()),
    sentAt: v.number(),
    /** Where it went: `support` (a thread in the support inbox), `copy` (the contact mailbox), `kept` (the console alone), `held` (test mode or no key: not sent) or `failed` (the provider refused it). */
    delivery: v.union(v.literal('support'), v.literal('copy'), v.literal('kept'), v.literal('held'), v.literal('failed')),
    /** The email the provider queued for it. */
    emailId: v.optional(v.string()),
    /** The support inbox's thread and the email in it, once the inbox handed them back: what an administrator's reply answers. */
    threadId: v.optional(v.string()),
    inboxEmailId: v.optional(v.string()),
    /** When an administrator answered it from the Inbox tab, and who. */
    repliedAt: v.optional(v.number()),
    repliedBy: v.optional(v.string()),
    /** The provider's own words for a refusal, cut to 300 characters: for administrators. */
    error: v.optional(v.string()),
  })
    .index('ref', ['ref'])
    .index('sentAt', ['sentAt'])
    .index('userId_sentAt', ['userId', 'sentAt'])
    .index('email_sentAt', ['email', 'sentAt']),
  inboundMessages: defineTable({
    /** The provider's id for the received email. */
    emailId: v.string(),
    route: v.union(v.literal('reply'), v.literal('workspace'), v.literal('support')),
    /** The address it came to, lower-cased. */
    to: v.string(),
    /** The sender's address, lower-cased. */
    from: v.string(),
    fromName: v.optional(v.string()),
    /** What the provider's DMARC check of the sender answered (`pass`, `gray`…); absent when it gave no result, and on rows from before 0.8. */
    dmarc: v.optional(v.string()),
    /** Where an answer goes: the message's `Reply-To`, else its sender. Absent on rows from before 0.8. */
    replyTo: v.optional(v.array(v.string())),
    subject: v.string(),
    text: v.optional(v.string()),
    attachments: v.array(v.object({ name: v.string(), size: v.optional(v.number()) })),
    receivedAt: v.number(),
    /** The account the sender is (a reply: the reply address's owner; support: the account holding the address), when one is. */
    userId: v.optional(v.string()),
    /** A reply: the thread the reply address named. */
    thread: v.optional(v.string()),
    workspaceId: v.optional(v.string()),
    /** The support inbox's thread. */
    threadId: v.optional(v.string()),
    /** The inbox's email id: what a reply answers (support only). */
    inboxEmailId: v.optional(v.string()),
    /** When the app's hook finished with it. */
    handledAt: v.optional(v.number()),
    /** When an administrator answered it from the Inbox tab, and who. */
    repliedAt: v.optional(v.number()),
    repliedBy: v.optional(v.string()),
  })
    .index('emailId_to', ['emailId', 'to'])
    .index('receivedAt', ['receivedAt'])
    .index('userId_receivedAt', ['userId', 'receivedAt'])
    .index('from_receivedAt', ['from', 'receivedAt'])
    // A deleted workspace's mail.
    .index('workspaceId', ['workspaceId']),
  replyAddresses: defineTable({
    token: v.string(),
    userId: v.string(),
    thread: v.string(),
    /** When it was made, or last handed out for an email (to the day): maintenance prunes it a year after. */
    createdAt: v.number(),
  })
    .index('token', ['token'])
    .index('userId_thread', ['userId', 'thread'])
    .index('createdAt', ['createdAt']),
}
