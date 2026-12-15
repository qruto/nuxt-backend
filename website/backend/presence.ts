import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { backend } from './backend'

// A heartbeat lets people into a strip's room (the `presence` key of
// backend.ts) but never takes them out, so the mutations that take access
// away do: hiding a strip empties its room (the `admin` key), and a member
// removed from a workspace leaves its strips' rooms (the `hooks` key).
export const leaveWorkspace = internalMutation({
  args: { workspaceId: v.string(), userId: v.string() },
  handler: async (ctx, { workspaceId, userId }) => {
    // The rooms the account was in, offline ones too, up to a thousand (the
    // component reads 104 by default).
    for (const { roomId } of await backend.presence.listUser(ctx, userId, false, 1_000)) {
      const id = roomId.startsWith('strip:') ? ctx.db.normalizeId('strips', roomId.slice('strip:'.length)) : null
      const strip = id ? await ctx.db.get(id) : null
      if (strip?.workspaceId === workspaceId) await backend.presence.removeRoomUser(ctx, roomId, userId)
    }
  },
})
