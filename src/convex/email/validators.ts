import { v } from 'convex/values'

/** One address or a list — every recipient field of a transactional email. */
const vRecipient = v.union(v.string(), v.array(v.string()))

/**
 * The argument validators of a transactional send, shared verbatim by the
 * component's `email.send` and the app-side email domain wrapper: the app
 * validates what it forwards, the component validates what it receives, and
 * one definition keeps the two from drifting.
 */
export const sendArgs = {
  to: vRecipient,
  subject: v.optional(v.string()),
  html: v.optional(v.string()),
  text: v.optional(v.string()),
  from: v.optional(v.string()),
  cc: v.optional(vRecipient),
  bcc: v.optional(vRecipient),
  replyTo: v.optional(v.array(v.string())),
  headers: v.optional(v.array(v.object({ name: v.string(), value: v.string() }))),
  template: v.optional(v.object({
    id: v.string(),
    variables: v.optional(v.record(v.string(), v.union(v.string(), v.number()))),
  })),
  idempotencyKey: v.optional(v.string()),
}

/** One message of the dev inbox, read back from the provider's log of sent email. */
export const vSandboxMessage = v.object({
  from: v.string(),
  subject: v.string(),
  text: v.optional(v.string()),
  html: v.optional(v.string()),
  receivedAt: v.number(),
})

/** Why the provider suppressed an address; `dropped` when only a dropped send told of it. */
export const vSuppressionOrigin = v.union(v.literal('bounce'), v.literal('complaint'), v.literal('manual'), v.literal('dropped'))

/** One suppressed address, as the admin console lists it. */
export const vSuppression = v.object({
  email: v.string(),
  origin: vSuppressionOrigin,
  suppressedAt: v.number(),
})

/** One packaged email rendered with sample data, as the DevTools Email tab shows it. */
const vEmailPreview = v.object({
  key: v.string(),
  template: v.string(),
  variant: v.optional(v.string()),
  note: v.string(),
  locale: v.string(),
  to: v.string(),
  subject: v.string(),
  html: v.string(),
  text: v.string(),
})

/** What `previewEmails` answers: the languages, the one rendered, and every packaged email in it. */
export const vEmailPreviews = v.object({
  locales: v.array(v.string()),
  locale: v.string(),
  previews: v.array(vEmailPreview),
})

/** One topic as a person's preferences show it. */
const vTopicPreference = v.object({
  key: v.string(),
  name: v.string(),
  description: v.string(),
  subscribed: v.boolean(),
  pending: v.boolean(),
})

/** The caller's topics; `null` for a caller who has none to read (signed out). */
export const vEmailPreferences = v.union(v.array(vTopicPreference), v.null())

/** Where a person stands with a topic. */
export const vTopicState = v.union(v.literal('subscribed'), v.literal('unsubscribed'), v.literal('pending'))

/** What an unsubscribe or confirmation link opens; `null` for one that does not work. */
export const vEmailLink = v.union(v.object({
  kind: v.union(v.literal('unsubscribe'), v.literal('confirm')),
  topic: v.union(v.object({ key: v.string(), name: v.string(), description: v.string() }), v.null()),
  subscribed: v.boolean(),
}), v.null())

/** What `email sync` found and did, as `syncEmail` reports it to the CLI. */
export const vEmailSyncReport = v.object({
  dryRun: v.boolean(),
  key: v.union(v.literal('full'), v.literal('restricted'), v.literal('missing')),
  log: v.array(v.object({
    action: v.union(v.literal('created'), v.literal('updated'), v.literal('exists'), v.literal('would-create'), v.literal('would-update'), v.literal('drift')),
    kind: v.union(v.literal('topic'), v.literal('segment'), v.literal('property'), v.literal('template'), v.literal('automation'), v.literal('domain')),
    key: v.string(),
    id: v.optional(v.string()),
    note: v.optional(v.string()),
  })),
  ids: v.optional(v.array(v.object({ kind: v.union(v.literal('topic'), v.literal('segment')), key: v.string() }))),
  webhook: v.object({
    url: v.union(v.string(), v.null()),
    action: v.union(v.literal('created'), v.literal('updated'), v.literal('exists'), v.literal('would-create'), v.literal('would-update'), v.literal('skipped'), v.literal('missing')),
    missingEvents: v.array(v.string()),
    enabled: v.optional(v.boolean()),
    changed: v.optional(v.union(v.literal('enabled'), v.literal('would-enable'), v.literal('secret-rotated'), v.literal('would-rotate'), v.literal('secret-read'), v.literal('would-read-secret'))),
    secret: v.optional(v.string()),
  }),
  senders: v.array(v.object({
    variable: v.union(v.literal('EMAIL_FROM'), v.literal('EMAIL_MARKETING_FROM')),
    domain: v.string(),
    region: v.union(v.string(), v.null()),
    dmarc: v.union(v.string(), v.null()),
    status: v.optional(v.string()),
    dns: v.optional(v.union(
      v.object({ host: v.string(), links: v.array(v.string()) }),
      v.object({ records: v.array(v.object({ type: v.string(), name: v.string(), value: v.string(), priority: v.optional(v.number()) })) }),
    )),
  })),
  region: v.object({ expected: v.union(v.string(), v.null()), actual: v.union(v.string(), v.null()) }),
  topics: v.number(),
  postalAddress: v.boolean(),
  flows: v.object({ declared: v.array(v.string()), unsynced: v.array(v.string()), retired: v.optional(v.array(v.string())) }),
})
