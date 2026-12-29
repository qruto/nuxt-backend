import { v } from 'convex/values'
import { query, type QueryCtx } from './_generated/server.js'

/**
 * The admin console's search over every account and every workspace. The
 * adapter's `contains` filter reads the newest few hundred rows and stops;
 * this finds an older row through an index: by how its address or name
 * begins, and by any whole word of it, the last one as far as it is typed.
 * A part from the middle of a word is in no index: only the adapter's own
 * pages reach it.
 */

/** The most rows one search reads through each index. */
const CANDIDATES = 200

/** The most words a text search takes. */
const WORDS_MAX = 16

/** The words of a search, as the text index splits them. */
const wordsOf = (term: string) => (term.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, WORDS_MAX).join(' ')

/** The end of the range of strings that begin with `term`. */
const after = (term: string) => `${term}\uFFFF`

async function usersNamed(ctx: QueryCtx, term: string, words: string) {
  return [
    ...await ctx.db.query('user').withIndex('email_name', q => q.gte('email', term).lt('email', after(term))).take(CANDIDATES),
    ...words ? await ctx.db.query('user').withSearchIndex('search_email', q => q.search('email', words)).take(CANDIDATES) : [],
  ].filter(row => row.email.includes(term))
}

async function workspacesNamed(ctx: QueryCtx, term: string, words: string) {
  return [
    ...await ctx.db.query('organization').withIndex('name', q => q.gte('name', term).lt('name', after(term))).take(CANDIDATES),
    ...words ? await ctx.db.query('organization').withSearchIndex('search_name', q => q.search('name', words)).take(CANDIDATES) : [],
  ].filter(row => row.name.includes(term))
}

/** The rows whose address (`user`) or name (`organization`) contains `term` and an index finds, newest first, at most `numItems`. */
export const search = query({
  args: { model: v.union(v.literal('user'), v.literal('organization')), term: v.string(), numItems: v.number() },
  returns: v.array(v.any()),
  handler: async (ctx, { model, term, numItems }) => {
    const found = await (model === 'user' ? usersNamed : workspacesNamed)(ctx, term, wordsOf(term))
    const rows = [...new Map(found.map(row => [row._id as string, row])).values()]
    return rows.sort((a, b) => b.createdAt - a.createdAt).slice(0, numItems)
  },
})
