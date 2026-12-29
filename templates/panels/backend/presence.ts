import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import { backend } from './backend'

/** The most people a strip's room is read for: its workspace's members who opened the strip. */
const ROOM_MAX = 1_000

// A heartbeat lets people into a strip's room (the `presence` key of
// backend.ts) but never takes them out, so the mutations that take access
// away do: hiding a strip empties its room (the `admin` key), deleting one
// does too (strips.deleteStrip), and a member removed from a workspace leaves
// its strips' rooms (the `hooks` key).
//
// The rooms are found from the workspace's strips, some in each call, which
// schedules the next one: a list of the rooms the account was in would be as
// long as the account made it.
export const leaveWorkspace = internalMutation({
  args: { workspaceId: v.string(), userId: v.string(), cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, userId, cursor }): Promise<void> => {
    const strips = await ctx.db
      .query('strips')
      .withIndex('by_workspace', q => q.eq('workspaceId', workspaceId))
      .paginate({ numItems: 50, cursor: cursor ?? null })
    for (const strip of strips.page) {
      const roomId = `strip:${strip._id}`
      const people = await backend.presence.listRoom(ctx, roomId, false, ROOM_MAX)
      if (people.some(person => person.userId === userId)) await ctx.scheduler.runAfter(0, internal.presence.leaveRoom, { roomId, userId })
    }
    if (!strips.isDone) await ctx.scheduler.runAfter(0, internal.presence.leaveWorkspace, { workspaceId, userId, cursor: strips.continueCursor })
  },
})

// One person out of a room, or everyone. Each room is a transaction of its
// own, so one too full to empty at once holds up no other.
export const leaveRoom = internalMutation({
  args: { roomId: v.string(), userId: v.optional(v.string()) },
  handler: async (ctx, { roomId, userId }) => {
    if (userId === undefined) await backend.presence.removeRoom(ctx, roomId)
    else await backend.presence.removeRoomUser(ctx, roomId, userId)
  },
})
