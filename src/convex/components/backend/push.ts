import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'

/**
 * Web push devices: the component's half of the notifications domain's push
 * channel. A row is one device a person allowed notifications on, as its
 * browser subscribed it: the push service's address for it and the keys a
 * message to it is encrypted with. A device belongs to the account that
 * subscribed it last, so a shared computer stops notifying the last person
 * once the next one subscribes it, and to the session it was subscribed
 * in: nothing is sent to it once that session has ended or expired,
 * whichever way, and its row goes with the session's
 * ({@link dropSessionDevices}). The browser subscribes it again when the
 * same person signs in. Every function trusts its caller, the
 * app, which decides who may call it.
 */

/** The most devices one person keeps: the oldest goes when one more subscribes. */
export const PUSH_DEVICES_MAX = 20

const vDevice = v.object({ id: v.string(), endpoint: v.string(), p256dh: v.string(), auth: v.string() })

async function devicesOf(ctx: QueryCtx, userId: string) {
  return ctx.db.query('pushSubscriptions').withIndex('userId', q => q.eq('userId', userId)).take(PUSH_DEVICES_MAX + 1)
}

/** Whether the session a device was subscribed in still stands, and is its account's. A device that names none is subscribed again on the person's next visit. */
async function isSignedIn(ctx: QueryCtx, { userId, sessionId }: Pick<Doc<'pushSubscriptions'>, 'userId' | 'sessionId'>): Promise<boolean> {
  const id = sessionId === undefined ? null : ctx.db.normalizeId('session', sessionId)
  const session = id && await ctx.db.get('session', id)
  return session !== null && session.userId === userId && session.expiresAt > Date.now()
}

/**
 * Keep a device for a person, for as long as the session it is subscribed
 * in: a new one, or one subscribed before (in another session or by another
 * account too) with its keys renewed. Their devices whose session is over
 * go, and past the most a person keeps, the oldest one. Whether the device
 * was kept: not in a session that is over.
 */
export const subscribe = mutation({
  args: { userId: v.string(), sessionId: v.string(), endpoint: v.string(), p256dh: v.string(), auth: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId, sessionId, endpoint, p256dh, auth }) => {
    if (!await isSignedIn(ctx, { userId, sessionId })) return false
    const at = Date.now()
    const existing = await ctx.db.query('pushSubscriptions').withIndex('endpoint', q => q.eq('endpoint', endpoint)).first()
    if (existing) await ctx.db.patch('pushSubscriptions', existing._id, { userId, sessionId, p256dh, auth, at })
    else await ctx.db.insert('pushSubscriptions', { userId, sessionId, endpoint, p256dh, auth, at })
    const devices: Array<Doc<'pushSubscriptions'>> = []
    for (const device of await devicesOf(ctx, userId)) {
      if (await isSignedIn(ctx, device)) devices.push(device)
      else await ctx.db.delete('pushSubscriptions', device._id)
    }
    if (devices.length > PUSH_DEVICES_MAX) {
      const oldest = devices.reduce((first, device) => (device.at < first.at ? device : first))
      await ctx.db.delete('pushSubscriptions', oldest._id)
    }
    return true
  },
})

/** Forget the devices a session subscribed, in the transaction that ends it. */
export async function dropSessionDevices(ctx: MutationCtx, sessionId: string): Promise<void> {
  const rows = await ctx.db.query('pushSubscriptions').withIndex('sessionId', q => q.eq('sessionId', sessionId)).take(PUSH_DEVICES_MAX + 1)
  for (const row of rows) await ctx.db.delete('pushSubscriptions', row._id)
}

/** Forget one of a person's devices, by its push address; another account's is left alone. Whether one went. */
export const unsubscribe = mutation({
  args: { userId: v.string(), endpoint: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId, endpoint }) => {
    const existing = await ctx.db.query('pushSubscriptions').withIndex('endpoint', q => q.eq('endpoint', endpoint)).first()
    if (!existing || existing.userId !== userId) return false
    await ctx.db.delete('pushSubscriptions', existing._id)
    return true
  },
})

/** Whether a push address is one of a person's devices: `usePushSubscription`'s `isSubscribed`. */
export const has = query({
  args: { userId: v.string(), endpoint: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId, endpoint }) => (await ctx.db.query('pushSubscriptions').withIndex('endpoint', q => q.eq('endpoint', endpoint)).first())?.userId === userId,
})

/** A person's devices, as a delivery sends to them: those whose session still stands. */
export const devices = query({
  args: { userId: v.string() },
  returns: v.array(vDevice),
  handler: async (ctx, { userId }) => {
    const rows = (await devicesOf(ctx, userId)).slice(0, PUSH_DEVICES_MAX)
    const signedIn = await Promise.all(rows.map(row => isSignedIn(ctx, row)))
    return rows.filter((_, at) => signedIn[at]).map(({ _id, endpoint, p256dh, auth }) => ({ id: _id as string, endpoint, p256dh, auth }))
  },
})

/** Drop a device its push service said is gone (`404`, `410`). */
export const drop = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = ctx.db.normalizeId('pushSubscriptions', id)
    if (row && await ctx.db.get('pushSubscriptions', row)) await ctx.db.delete('pushSubscriptions', row)
    return null
  },
})

/** An account's part of an erasure, one batch: its devices. Whether rows may be left. */
export async function erasePushSubscriptions(ctx: MutationCtx, userId: string | undefined, budget: number): Promise<boolean> {
  if (!userId) return false
  const rows = await ctx.db.query('pushSubscriptions').withIndex('userId', q => q.eq('userId', userId)).take(budget)
  for (const row of rows) await ctx.db.delete('pushSubscriptions', row._id)
  return rows.length >= budget
}
