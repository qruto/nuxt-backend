import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { vWebhookAttempt, vWebhookDeliveryStatus, vWebhookOff } from '../../../webhooks/rules.js'

/**
 * Outgoing webhooks (see `outgoing.ts`): the addresses a workspace gave,
 * the events sent to them, and each event's delivery to each address, which
 * is the log a customer reads.
 */
export const outgoingTables = {
  outgoingEndpoints: defineTable({
    workspaceId: v.string(),
    url: v.string(),
    /** The events it listens to; empty for every event. */
    events: v.array(v.string()),
    description: v.optional(v.string()),
    /** Set while nothing is sent to it, with why. */
    off: v.optional(vWebhookOff),
    /** Given on production. Any other deployment that holds it has a copy of production's data, and sends it nothing. */
    live: v.optional(v.literal(true)),
    /** The app's function that tells the workspace when the address goes off by itself, by its handle. */
    notice: v.optional(v.string()),
    /** Signs every request. Readable by whoever reads this table, as a signature needs the secret itself. */
    secret: v.string(),
    /** The secret it replaced, which signs beside it until `until`. */
    previousSecret: v.optional(v.object({ secret: v.string(), until: v.number() })),
  })
    .index('workspaceId', ['workspaceId']),
  /**
   * How sending to one address goes. A row of its own: every round of
   * deliveries writes it, and `send`, which reads the addresses, must not
   * run into those writes.
   */
  outgoingLines: defineTable({
    endpointId: v.id('outgoingEndpoints'),
    /** When the round now in the pool was put there; absent while none is. */
    queuedAt: v.optional(v.number()),
    /** The deliveries that round took: what to settle when it never answers. */
    taken: v.array(v.id('outgoingDeliveries')),
    /** When the next look at the line is scheduled. */
    wakeAt: v.optional(v.number()),
    /** Nothing goes out before this: the address asked for a pause, or fails too often. */
    holdUntil: v.optional(v.number()),
    /** Failed tries in a row, over all its deliveries. */
    failures: v.number(),
    /** Since when nothing was received, and the latest failure of that run. */
    failingSince: v.optional(v.number()),
    lastFailureAt: v.optional(v.number()),
  })
    .index('endpointId', ['endpointId']),
  outgoingEvents: defineTable({
    workspaceId: v.string(),
    type: v.string(),
    /** The exact text signed and sent, on every try. */
    body: v.string(),
    /** The app's own key for it: a second `send` with the same one answers this event. */
    key: v.optional(v.string()),
    /** How many addresses it went to. */
    deliveries: v.number(),
  })
    .index('workspaceId_key', ['workspaceId', 'key']),
  outgoingDeliveries: defineTable({
    endpointId: v.id('outgoingEndpoints'),
    eventId: v.id('outgoingEvents'),
    type: v.string(),
    status: vWebhookDeliveryStatus,
    /** Tries since it was sent, or sent again. */
    tries: v.number(),
    /** When it is tried next, while it is `pending`. */
    nextTryAt: v.optional(v.number()),
    /** Its latest tries, oldest first, those from before a replay included. */
    attempts: v.array(vWebhookAttempt),
  })
    .index('endpointId', ['endpointId'])
    .index('endpointId_status', ['endpointId', 'status'])
    // What is due, first come first.
    .index('endpointId_status_nextTryAt', ['endpointId', 'status', 'nextTryAt'])
    .index('eventId', ['eventId']),
}
