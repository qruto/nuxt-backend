import type { Doc } from './_generated/dataModel.js'
import type { MutationCtx, QueryCtx } from './_generated/server.js'

/**
 * The addresses an account moved away from. What was kept by an address
 * alone (a waitlist entry, a gift, a message sent before it signed up)
 * stays under the address it came with, so an export reads those too and
 * an erasure erases by them.
 */

/** The most former addresses of an account that are read, the newest first: far more than a person had. */
const FORMER_MAX = 20

/** An address the account moved away from, and when. */
export interface FormerAddress { email: string, until: number }

function rowsOf(ctx: QueryCtx, userId: string): Promise<Array<Doc<'accountAddresses'>>> {
  return ctx.db.query('accountAddresses').withIndex('userId', q => q.eq('userId', userId)).order('desc').take(FORMER_MAX)
}

/** Note the address an account moves away from; one it comes back to is its own again. */
export async function noteAddress(ctx: MutationCtx, userId: string, from: string, to: string): Promise<void> {
  for (const row of await rowsOf(ctx, userId)) {
    if (row.email === to || row.email === from) await ctx.db.delete('accountAddresses', row._id)
  }
  await ctx.db.insert('accountAddresses', { userId, email: from, until: Date.now() })
}

/** Every address the account moved away from. */
export async function formerAddresses(ctx: QueryCtx, userId: string): Promise<FormerAddress[]> {
  return (await rowsOf(ctx, userId)).map(({ email, until }) => ({ email, until }))
}

/** Those of them nobody else has: what another account holds, or held too, may be that person's. */
export async function ownAddresses(ctx: QueryCtx, userId: string): Promise<FormerAddress[]> {
  const own: FormerAddress[] = []
  for (const address of await formerAddresses(ctx, userId)) {
    const holder = await ctx.db.query('user').withIndex('email_name', q => q.eq('email', address.email)).first()
    const held = await ctx.db.query('accountAddresses').withIndex('email', q => q.eq('email', address.email)).take(2)
    if (!holder && held.every(row => row.userId === userId)) own.push(address)
  }
  return own
}
