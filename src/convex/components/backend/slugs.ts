import { v } from 'convex/values'
import { backendError } from '../../core/errors.js'
import { slugify } from '../../core/slug.js'
import type { Doc } from './_generated/dataModel.js'
import { type MutationCtx, query, type QueryCtx } from './_generated/server.js'

/**
 * Whose a workspace slug is. A slug is a mail address too
 * (`<slug>@<the receiving domain>`), and mail keeps coming to an address
 * long after its workspace is renamed or deleted, so a slug is never handed
 * to another workspace: `workspaceSlugs` keeps the ones given up. It also
 * keeps the slugs 0.7 stored with capitals under their lower-case form, the
 * one mail is routed by.
 */

/** Whether a slug is the one a sign-in gives an account's personal workspace (`personal-<account id>`, or that and a suffix): it stays the account's. */
function isPersonal(ctx: QueryCtx, slug: string): boolean {
  const [prefix, id] = slug.split('-')
  return prefix === 'personal' && Boolean(id && ctx.db.normalizeId('user', id))
}

function reserved(ctx: QueryCtx, slug: string): Promise<Doc<'workspaceSlugs'> | null> {
  return ctx.db.query('workspaceSlugs').withIndex('slug', q => q.eq('slug', slug.toLowerCase())).first()
}

/** The workspace a slug leads to: the one that has it, else the one that had it and still exists. */
async function workspaceOf(ctx: QueryCtx, slug: string): Promise<Doc<'organization'> | null> {
  const live = await ctx.db.query('organization').withIndex('slug', q => q.eq('slug', slug.toLowerCase())).first()
  if (live) return live
  const id = (await reserved(ctx, slug))?.workspaceId
  return id ? await ctx.db.get('organization', id) : null
}

/** Whether a workspace, or one that is yet to be made, may take a slug. */
async function mayTake(ctx: QueryCtx, slug: string, workspaceId?: string): Promise<boolean> {
  const holder = await workspaceOf(ctx, slug)
  return holder ? holder._id === workspaceId : !await reserved(ctx, slug)
}

/**
 * Keep a slug for the workspace that has it or gives it up, or for nobody
 * once that one is gone. One two workspaces lay claim to leads to neither.
 * A personal workspace's names its account, whose it stays: nothing is kept.
 */
export async function reserveSlug(ctx: MutationCtx, slug: string, workspaceId?: Doc<'organization'>['_id']): Promise<void> {
  if (isPersonal(ctx, slug)) return
  const row = await reserved(ctx, slug)
  if (!row) await ctx.db.insert('workspaceSlugs', { slug: slug.toLowerCase(), ...(workspaceId ? { workspaceId } : {}) })
  else if (row.workspaceId !== workspaceId) await ctx.db.patch('workspaceSlugs', row._id, { workspaceId: undefined })
}

/** Refuse a slug that is another workspace's, in the transaction that would store it. */
export async function assertSlugFree(ctx: QueryCtx, slug: string, workspaceId?: string): Promise<void> {
  if (!isPersonal(ctx, slug) && !await mayTake(ctx, slug, workspaceId)) throw backendError('invalid_input', { field: 'slug' })
}

/**
 * The slug stored for what someone typed, in the one form slugs have
 * (`slugify`), or `null` when nothing of it is left or it is another
 * workspace's. A workspace's own slug comes back as it is, capitals from
 * 0.7 included.
 */
export const accept = query({
  args: { slug: v.string(), workspaceId: v.optional(v.string()) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { slug, workspaceId }) => {
    const id = workspaceId ? ctx.db.normalizeId('organization', workspaceId) : null
    if (id && (await ctx.db.get('organization', id))?.slug === slug) return slug
    const typed = slugify(slug)
    return typed && !isPersonal(ctx, typed) && await mayTake(ctx, typed, workspaceId) ? typed : null
  },
})

/** The workspace mail to a slug is for, with the slug it has now; `null` when there is none. */
export const resolve = query({
  args: { slug: v.string() },
  returns: v.union(v.object({ workspaceId: v.string(), slug: v.string() }), v.null()),
  handler: async (ctx, { slug }) => {
    const workspace = await workspaceOf(ctx, slug)
    return workspace && { workspaceId: workspace._id, slug: workspace.slug }
  },
})
