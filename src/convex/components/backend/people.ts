import type { Doc } from './_generated/dataModel.js'
import type { QueryCtx } from './_generated/server.js'

// The account behind an id, as the modules that let one person bring in
// others read it.

/** The account an id names, or `null`. */
export async function accountOf(ctx: QueryCtx, userId: string): Promise<Doc<'user'> | null> {
  const id = ctx.db.normalizeId('user', userId)
  return id ? await ctx.db.get('user', id) : null
}

/** Whether an account is banned now: a ban that has lifted is none. */
export const isBanned = (user: Doc<'user'>, now: number): boolean =>
  user.banned === true && !(typeof user.banExpires === 'number' && user.banExpires <= now)
