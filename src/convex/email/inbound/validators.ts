import { v } from 'convex/values'

// The return validators the Inbox tab's rows share: the component's rows
// (`components/backend/inbound.ts`) and the app's `getAdminInbox`, which
// names the account where the component has its id.

/** Where a contact message went. */
export const vContactDelivery = v.union(v.literal('support'), v.literal('copy'), v.literal('kept'), v.literal('held'), v.literal('failed'))

/** The fields of an Inbox row as the component lists it, in the order its generated types list them. */
export const inboxRowFields = {
  id: v.string(),
  kind: v.union(v.literal('contact'), v.literal('reply'), v.literal('workspace'), v.literal('support')),
  at: v.number(),
  from: v.union(v.string(), v.null()),
  name: v.union(v.string(), v.null()),
  verified: v.union(v.boolean(), v.null()),
  subject: v.union(v.string(), v.null()),
  text: v.string(),
  attachments: v.array(v.object({ name: v.string(), size: v.optional(v.number()) })),
  userId: v.union(v.string(), v.null()),
  delivery: v.union(vContactDelivery, v.null()),
  workspaceId: v.union(v.string(), v.null()),
  thread: v.union(v.string(), v.null()),
  threadId: v.union(v.string(), v.null()),
  canReply: v.boolean(),
  replyTo: v.union(v.array(v.string()), v.null()),
  repliedAt: v.union(v.number(), v.null()),
}

// The console names the account where the component has its id, and keeps the provider's thread id to itself.
const { userId: _userId, threadId: _threadId, ...consoleRowFields } = inboxRowFields

/** Everything the Inbox tab shows: the support address and the newest rows, each with its account. */
export const vInboxConsole = v.object({
  support: v.union(v.string(), v.null()),
  rows: v.array(v.object({
    ...consoleRowFields,
    account: v.union(v.object({ id: v.string(), name: v.string(), email: v.string() }), v.null()),
  })),
})

/** What `syncInbound` reports to `nuxt-backend email sync` and `doctor --fix`. */
export const vInboundSyncReport = v.object({
  support: v.union(v.string(), v.null()),
  inbox: v.union(v.literal('found'), v.literal('created'), v.literal('would-create'), v.null()),
  domain: v.union(v.object({ name: v.string(), status: v.string(), receiving: v.boolean() }), v.null()),
  webhook: v.object({
    state: v.union(v.literal('ok'), v.literal('updated'), v.literal('would-update'), v.literal('missing')),
    id: v.union(v.string(), v.null()),
    added: v.array(v.string()),
  }),
  todo: v.array(v.string()),
})
