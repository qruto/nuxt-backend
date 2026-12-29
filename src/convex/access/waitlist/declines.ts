import type { FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import { keyedHash } from '../../core/secrets.js'
import { waitlistEmail } from './rules.js'

// A declined person may leave the list or have their data erased, and the
// administrator's decision outlives the entry: its reason and its time,
// under a keyed hash of the address. The rows are the component's
// (`waitlistDeclines`); the hash is made here, where the auth secret is.

/** The component functions that keep a decline and lift it. */
export interface DeclineRefs {
  waitlist: {
    declinedOf: FunctionReference<'query', 'internal', { id?: string, email?: string, userId?: string }, Array<{ id: string, email: string }>>
    keepDeclines: FunctionReference<'mutation', 'internal', { declines: Array<{ id: string, keys: string[] }> }, null>
    liftDeclines: FunctionReference<'mutation', 'internal', { keys: string[] }, null>
  }
}

type DeclineCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation'>

/** What a decline of the address is kept under: its keyed hash under each live secret, current first. */
export const declineKeys = (secrets: readonly string[], address: string): Promise<string[]> =>
  Promise.all(secrets.map(secret => keyedHash(secret, `waitlist-decline:${waitlistEmail(address)}`)))

/** Keep the decision about each declined entry a person's request is about to remove: called before it goes. */
export async function keepDeclinesOf(ctx: DeclineCtx, refs: DeclineRefs, secrets: () => readonly string[], person: { id?: string, email?: string, userId?: string }): Promise<void> {
  const entries = await ctx.runQuery(refs.waitlist.declinedOf, person)
  if (entries.length === 0) return
  const live = secrets()
  await ctx.runMutation(refs.waitlist.keepDeclines, { declines: await Promise.all(entries.map(async ({ id, email }) => ({ id, keys: await declineKeys(live, email) }))) })
}

/** Forget the declines kept about these addresses, whichever live secret they are under. */
export async function liftDeclinesOf(ctx: Pick<DeclineCtx, 'runMutation'>, refs: DeclineRefs, secrets: () => readonly string[], addresses: readonly string[]): Promise<void> {
  if (addresses.length === 0) return
  const live = secrets()
  await ctx.runMutation(refs.waitlist.liftDeclines, { keys: (await Promise.all(addresses.map(address => declineKeys(live, address)))).flat() })
}
