import { backendError, HOUR } from 'nuxt-backend/server'
import { generateText, type LanguageModel } from 'ai'
import { v } from 'convex/values'
import { api, components, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, internalQuery, type MutationCtx, query, type QueryCtx } from './_generated/server'
import { cannedIdea, cannedPanels, isDemo } from './demo'
import { admin, backend, member } from './backend'
import { jobs } from './jobs'
import { isMember } from './members'
import schema from './schema'

const { ai, events, notifications, storage } = backend

const PANELS = 3

/** What drawing a strip costs, in credits from the `credits` meter. */
const DRAW_COST = 30

// The strip functions. Each reads and writes only the caller's workspace:
// `member` functions run for a signed-in member, and `ctx.workspace` is
// the caller's active workspace, read fresh on every call. Each says what it
// answers (`returns`): the page reads its type from there, and Convex
// checks every answer against it.

/** A strip as the pages read it: the stored fields, and each panel with its image's URL. */
const stripView = v.object({
  ...schema.tables.strips.validator.fields,
  _id: v.id('strips'),
  _creationTime: v.number(),
  panels: v.array(v.object({ imageId: v.string(), caption: v.string(), url: v.union(v.string(), v.null()) })),
  // Whether the reader may delete it (strips.remove): the page shows the button by it.
  canDelete: v.boolean(),
})

export const list = member.query({
  args: {},
  returns: v.array(stripView),
  handler: async (ctx) => {
    const strips = await ctx.db
      .query('strips')
      .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
      .order('desc')
      .take(50)
    return await withPanels(ctx, strips.filter(strip => !strip.hidden))
  },
})

// One strip and what drawing it costs (`null`: not yet). The id is what the
// address says, so any text may come: one that is no strip's reads as none.
export const get = member.query({
  args: { id: v.string() },
  returns: v.union(v.object({ ...stripView.fields, cost: v.union(v.number(), v.null()) }), v.null()),
  handler: async (ctx, { id }) => {
    const known = ctx.db.normalizeId('strips', id)
    const strip = known && await ctx.db.get('strips', known)
    if (strip?.workspaceId !== ctx.workspace.id || strip.hidden) return null
    const [shown] = await withPanels(ctx, [strip])
    return { ...shown!, cost: await costOf(ctx, strip) }
  },
})

// The strips whose idea has the words typed, best match first, as you type:
// the page reads it with `useSearch`. The index is searched within the
// caller's workspace, so no one finds another workspace's strip.
export const find = member.query({
  args: { query: v.string() },
  returns: v.array(stripView),
  handler: async (ctx, { query }) => {
    const strips = await ctx.db
      .query('strips')
      .withSearchIndex('search_idea', q => q.search('idea', query).eq('workspaceId', ctx.workspace.id).eq('hidden', undefined))
      .take(50)
    return await withPanels(ctx, strips)
  },
})

/**
 * What drawing the strip costs, as its button says: on the demo a canned
 * idea is a free copy once its panels are in the cache, and `null` (no
 * button) before; everywhere else a strip costs a job's credits.
 */
async function costOf(ctx: QueryCtx, strip: Doc<'strips'>): Promise<number | null> {
  if (!isDemo() || strip.ideaId === undefined) return DRAW_COST
  return (await cannedPanels(ctx, strip.ideaId)) ? 0 : null
}

/** A strip of the caller's workspace that may still change: another workspace's is `forbidden`, and so is one an administrator hid. */
function ownStrip(strip: Doc<'strips'> | null, workspaceId: string): Doc<'strips'> {
  if (strip?.workspaceId !== workspaceId) throw backendError('forbidden', { reason: 'other_workspace' })
  if (strip.hidden) throw backendError('forbidden', { reason: 'hidden' })
  return strip
}

/** The caller's workspace's strip while it is a draft: once queued, it keeps the photo it is drawn from. */
function ownDraft(row: Doc<'strips'> | null, workspaceId: string): Doc<'strips'> {
  const strip = ownStrip(row, workspaceId)
  if (strip.status !== 'draft') throw backendError('invalid_input', { field: 'id', reason: 'already_generated' })
  return strip
}

/**
 * The panels with their images' URLs. The images are in the package's
 * storage, and `storage.fileUrl` is the app's own read: it reads any file,
 * so call it once the query decided who may see the strip, as every query
 * here does. A canned strip's images are the app's, never the reader's.
 */
async function withUrls(ctx: QueryCtx, strip: Doc<'strips'>) {
  if (strip.status !== 'ready') return []
  return await Promise.all(strip.panels.map(async panel => ({ ...panel, url: await storage.fileUrl(ctx, panel.imageId) })))
}

/** What a `member` function knows of its caller. */
type Caller = { user: { id: string }, workspace: { role: string } }

/** The strips a page shows, each with its panels' URLs. */
async function withPanels(ctx: QueryCtx & Caller, strips: Doc<'strips'>[]) {
  return await Promise.all(strips.map(async strip => ({
    ...strip,
    canDelete: canDelete(ctx, strip),
    panels: await withUrls(ctx, strip),
  })))
}

/** Whether the caller may delete a strip of their workspace: its author may, and so may the workspace's owners and administrators. */
function canDelete({ user, workspace }: Caller, strip: Doc<'strips'>): boolean {
  return strip.authorId === user.id || workspace.role.split(',').some(role => role === 'owner' || role === 'admin')
}

// A strip starts from an idea of the author's own, or from one of the
// canned ideas (demo.ts) by its id. On the public demo, anyone may sign up
// and the model calls are real, so an idea of one's own asks for a session
// signed in with a passkey: `forbidden`, reason `passkey_required`.
export const create = member.mutation({
  args: { idea: v.optional(v.string()), ideaId: v.optional(v.string()) },
  returns: v.id('strips'),
  handler: async (ctx, { idea, ideaId }) => {
    if ((idea === undefined) === (ideaId === undefined)) throw backendError('invalid_input', { field: 'idea', reason: 'idea_or_ideaId' })
    let text: string
    if (ideaId !== undefined) {
      const canned = cannedIdea(ideaId)
      if (!canned) throw backendError('invalid_input', { field: 'ideaId', reason: 'unknown_idea' })
      text = canned.idea
    }
    else {
      if (isDemo() && ctx.user.signInMethod !== 'passkey') throw backendError('forbidden', { reason: 'passkey_required' })
      text = idea!.trim()
      if (text.length < 3 || text.length > 200) throw backendError('invalid_input', { field: 'idea', reason: 'idea_length' })
    }
    const id = await ctx.db.insert('strips', {
      workspaceId: ctx.workspace.id,
      authorId: ctx.user.id,
      authorEmail: ctx.user.email,
      idea: text,
      ...(ideaId === undefined ? {} : { ideaId }),
      status: 'draft',
      panels: [],
    })
    // Ticks the first task of the checklist (activation.ts).
    await events.recordBackendEvent(ctx, { type: 'app.strip_started', subjectId: ctx.user.id, entityId: ctx.workspace.id, targetId: id })
    return id
  },
})

// What attachPhoto checks before the safety classifier reads anything, so
// a check is never paid for a photo that could not be kept: the strip is
// the caller's and still a draft, and the photo a new upload, not a file kept already (a
// strip's photo, a panel).
export const checkPhoto = internalQuery({
  args: { id: v.id('strips'), photoId: v.string(), workspaceId: v.string() },
  handler: async (ctx, { id, photoId, workspaceId }) => {
    ownDraft(await ctx.db.get('strips', id), workspaceId)
    if (await storage.fileUrl(ctx, photoId)) throw backendError('invalid_input', { field: 'file', reason: 'upload_claimed' })
  },
})

// A photo is unclaimed until this keeps it: claiming checks the file and the
// quota, and ties the file to its owner, so an export or an erasure finds it.
// The photo it replaces goes first, so a full quota has room for the new one;
// a refused claim rolls the whole mutation back, and the strip keeps the old.
export const keepPhoto = internalMutation({
  args: { id: v.id('strips'), photoId: v.string(), userId: v.string(), workspaceId: v.string() },
  handler: async (ctx, { id, photoId, userId, workspaceId }) => {
    const strip = ownDraft(await ctx.db.get('strips', id), workspaceId)
    if (strip.photoId) await storage.release(ctx, strip.photoId)
    await storage.claim(ctx, photoId, { userId, workspaceId })
    await ctx.db.patch('strips', id, { photoId })
  },
})

// What the page calls with a new upload: checkPhoto, then the safety
// classifier, then keepPhoto, as one call. Another workspace's strip, or a
// file kept already, is refused before the classifier reads the photo. A
// photo the classifier flags is refused with `invalid_input`, reason
// `content_blocked`, and never claimed. When the upload itself is refused,
// by the classifier or the claim (`invalid_input`: its type or size;
// `quota_exceeded`), acceptUpload deletes it at once rather than leaving it
// for the daily sweep of unclaimed files. Any other failure (another
// workspace's strip, a provider down) says nothing about the file, so it
// stays for a retry. The app pays for each check, so each takes a turn from
// the `ai` rate limit: 30 a minute for one person.
export const attachPhoto = member.action({
  limit: 'ai',
  args: { id: v.id('strips'), photoId: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, photoId }) => {
    await storage.acceptUpload(ctx, photoId, {
      check: () => ctx.runQuery(internal.strips.checkPhoto, { id, photoId, workspaceId: ctx.workspace.id }),
      safety: ai,
      about: { subject: id },
      keep: () => ctx.runMutation(internal.strips.keepPhoto, {
        id,
        photoId,
        userId: ctx.user.id,
        workspaceId: ctx.workspace.id,
      }),
    })
  },
})

// The job that draws a strip: DRAW_COST credits from the `credits` meter, held
// while it waits, charged when it starts, refunded if it fails. The handler
// only orders the steps: reads and model calls happen inside them, so a
// replay after a restart makes the same calls in the same order.
export const draw = jobs.define({
  meter: 'credits',
  cost: DRAW_COST,
  args: { stripId: v.id('strips') },
  handler: async (job, { stripId }) => {
    const captions = await job.run(internal.strips.writeCaptions, { stripId })
    for (const [index, caption] of captions.entries()) {
      const last = index === captions.length - 1
      await job.run(internal.strips.drawPanel, { stripId, caption, index, last })
      await job.progress({ done: index + 1, total: captions.length, label: `${index + 1} of ${captions.length} panels drawn` })
    }
  },
})

/** The captions a model writes for an idea, one per panel. The demo's seed job (demo.ts) asks the same. */
export async function captionsFor(model: LanguageModel, idea: string): Promise<string[]> {
  const { text } = await generateText({
    model,
    prompt: `Write ${PANELS} short captions, one per line, for a comic strip about: ${idea}`,
  })
  const captions = text.split('\n').map(line => line.trim()).filter(Boolean).slice(0, PANELS)
  // No caption, no panel to draw: the job fails, its credits are refunded,
  // and the strip offers to try again (strips.retry).
  if (captions.length === 0) throw new Error('The model wrote no captions')
  return captions
}

/** One panel drawn for a caption, from the strip's photo when it has one. */
export async function panelFor(model: LanguageModel, caption: string, photo: string | null) {
  const { files } = await generateText({
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `Draw one comic panel in ink and flat colour: ${caption}` },
        ...(photo ? [{ type: 'file' as const, mediaType: 'image', data: new URL(photo) }] : []),
      ],
    }],
  })
  const image = files.find(file => file.mediaType.startsWith('image/'))
  if (!image) throw new Error('The model returned no image')
  return image
}

// A step takes a turn from its model's limit before it runs, and
// `ctx.model()` returns that model through the AI gateway. An administrator
// can put a failed job back in line after the strip let go of it
// (strips.retry): that job stops here, and its credits are refunded.
export const writeCaptions = jobs.step({
  model: 'openai/gpt-5-mini',
  args: { stripId: v.id('strips') },
  handler: async (ctx, { stripId }) => {
    const strip: Doc<'strips'> = await ctx.runQuery(internal.strips.read, { id: stripId })
    if (strip.jobId !== ctx.job.id) throw new Error('The strip is no longer this job\'s')
    return captionsFor(ctx.model(), strip.idea)
  },
})

export const drawPanel = jobs.step({
  model: 'google/gemini-2.5-flash-image',
  args: { stripId: v.id('strips'), caption: v.string(), index: v.number(), last: v.boolean() },
  handler: async (ctx, { stripId, caption, index, last }) => {
    const strip: Doc<'strips'> = await ctx.runQuery(internal.strips.read, { id: stripId })
    // The photo is in the package's storage: its URL, read by the app itself.
    const photo = strip.photoId ? await storage.fileUrl(ctx, strip.photoId) : null
    const image = await panelFor(ctx.model(), caption, photo)
    // Saves the file with its content credentials in the package's storage,
    // as the workspace's (the job's owner), and records the strip it came
    // from on the job's provenance.
    const imageId = await ctx.storeImage(image, { inputs: [stripId] })
    await ctx.runMutation(internal.strips.savePanel, { stripId, jobId: ctx.job.id, imageId, caption, index, last })
  },
})

export const read = internalQuery({
  args: { id: v.id('strips') },
  handler: async (ctx, { id }) => {
    const strip = await ctx.db.get('strips', id)
    if (!strip) throw new Error('The strip is gone')
    return strip
  },
})

// A finished strip tells its author: the backend event recorded here
// becomes a notification (the `notifications` key of backend.ts), in the inbox, by email and as
// a push, on each channel the author left on. Its link goes through routes.ts.
async function announceReady(ctx: MutationCtx, strip: Doc<'strips'>) {
  await events.recordBackendEvent(ctx, {
    type: 'app.strip_ready',
    subjectId: strip.authorId,
    entityId: strip.workspaceId,
    targetId: strip._id,
  })
}

// Saves a panel in its place. The last one makes the strip ready, however
// many captions the model wrote, and announces it. A step can run twice (a
// retry after a restart), so a panel already in its place is kept and the
// new image dropped: one panel, and one announcement.
export const savePanel = internalMutation({
  args: { stripId: v.id('strips'), jobId: v.string(), imageId: v.string(), caption: v.string(), index: v.number(), last: v.boolean() },
  handler: async (ctx, { stripId, jobId, imageId, caption, index, last }) => {
    const strip = await ctx.db.get('strips', stripId)
    // Deleted while it drew (the demo's nightly reset), drawn by a job the
    // strip let go of (strips.retry), a panel saved already, or one that
    // came after its job was stopped: this image is no panel of the strip's.
    if (strip?.jobId !== jobId || strip.status !== 'queued' || index !== strip.panels.length) {
      await storage.release(ctx, imageId)
      return
    }
    await ctx.db.patch('strips', stripId, { panels: [...strip.panels, { imageId, caption }], status: last ? 'ready' : 'queued' })
    if (last) await announceReady(ctx, strip)
  },
})

// Puts the job in line. Before it does, `jobs.enqueue` checks what every
// metered call checks: a signed-in member, the `pause_ai` switch off, room
// in the `ai` rate limit and enough credits. A refusal rolls the whole
// mutation back. On the demo a canned idea is copied from the cache
// instead: no job, no model call and no credits, and until the seed job
// drew it, nothing at all (`not_ready`, reason `idea_not_drawn`). The copy
// is the cache's panels, so a photo on the strip plays no part in it. It is
// ready as the button is pressed and costs nothing, so it is announced only
// to an author who heard of no strip before: a free button never sends email
// after email.
export const generate = member.mutation({
  args: { id: v.id('strips') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const strip = ownDraft(await ctx.db.get('strips', id), ctx.workspace.id)
    if (isDemo() && strip.ideaId !== undefined) {
      const canned = await cannedPanels(ctx, strip.ideaId)
      if (!canned) throw backendError('not_ready', { reason: 'idea_not_drawn' })
      await ctx.db.patch('strips', id, { panels: canned, cached: true, status: 'ready' })
      // Read from the activity, which keeps it when the strip is deleted.
      const [ready] = await ctx.runQuery(components.backend.audit.firstEvents, { userId: strip.authorId, tasks: [{ key: 'ready', kind: 'app.strip_ready', scope: 'person' }] })
      if (!ready?.at) await announceReady(ctx, strip)
      return
    }
    const { jobId } = await jobs.enqueue(ctx, internal.strips.draw, { stripId: id })
    await ctx.db.patch('strips', id, { jobId, status: 'queued' })
  },
})

// A job that failed or was canceled leaves its strip queued: this lets the
// strip go back to a draft, to be drawn again. The package refunded a
// failed job's credits, and gave back a canceled job's hold. The panels the
// job drew before it stopped went when it ended (dropPanels). A job the queue no longer keeps (it
// deletes a finished one after 30 days) stopped long ago. While the job
// still runs, or once it is done, there is nothing to retry
// (`invalid_input`, reason `not_stopped`).
export const retry = member.mutation({
  args: { id: v.id('strips') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const strip = ownStrip(await ctx.db.get('strips', id), ctx.workspace.id)
    if (strip.status !== 'queued') throw backendError('invalid_input', { field: 'id', reason: 'not_stopped' })
    const job = strip.jobId ? await ctx.runQuery(api.jobs.getJob, { jobId: strip.jobId }) : null
    if (job && job.status !== 'failed' && job.status !== 'canceled') throw backendError('invalid_input', { field: 'id', reason: 'not_stopped' })
    for (const panel of strip.panels) await storage.release(ctx, panel.imageId)
    await ctx.db.patch('strips', id, { status: 'draft', panels: [], jobId: undefined })
  },
})

// What a job that failed or was canceled leaves (the `'job:ended'` hook of
// backend.ts): the panels it drew are deleted. The strip stays queued, with
// the job that says why it stopped, until its author tries again.
export const dropPanels = internalMutation({
  args: { stripId: v.id('strips'), jobId: v.string() },
  handler: async (ctx, { stripId, jobId }) => {
    const strip = await ctx.db.get('strips', stripId)
    if (strip?.jobId !== jobId || strip.status !== 'queued') return
    for (const panel of strip.panels) await storage.release(ctx, panel.imageId)
    await ctx.db.patch('strips', stripId, { panels: [] })
  },
})

// The public page's read: a strip by its share link's token. It runs without
// a signed-in user, and returns only what the page shows, with the id a report
// names, and whether the reader is the author, who has nothing to report. A
// strip is its workspace's, so the link reads nothing once its author is no
// longer a member. Its images' addresses end by themselves, within three
// hours, so whoever kept one loses it soon after the link is turned off or the
// strip hidden; the page, while it is open and may read the strip, gets new
// ones.
export const shared = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const link = await storage.resolveShareLink(ctx, 'strips', token)
    const id = link && ctx.db.normalizeId('strips', link.id)
    const strip = id ? await ctx.db.get('strips', id) : null
    if (!strip || strip.status !== 'ready' || strip.hidden) return null
    if (!await isMember(ctx, strip.workspaceId, strip.authorId)) return null
    const panels = strip.panels.map(async ({ caption, imageId }) => ({ caption, url: await storage.signedUrl(ctx, imageId, { ttl: 2 * HOUR }) }))
    const reader = await ctx.auth.getUserIdentity()
    return { id: strip._id, idea: strip.idea, mine: reader?.subject === strip.authorId, panels: await Promise.all(panels) }
  },
})

// A strip as an administrator reviews it: the Reports tab links to the
// strip's own page, and whoever decides is rarely in its workspace. A hidden
// strip reads too, because an appeal comes after the strip was hidden.
export const review = admin.query({
  args: { id: v.string() },
  returns: v.union(v.object({ idea: v.string(), hidden: v.boolean(), photoUrl: v.union(v.string(), v.null()), panels: stripView.fields.panels }), v.null()),
  handler: async (ctx, { id }) => {
    const known = ctx.db.normalizeId('strips', id)
    const strip = known && await ctx.db.get('strips', known)
    if (!strip) return null
    return {
      idea: strip.idea,
      hidden: strip.hidden === true,
      photoUrl: strip.photoId ? await storage.fileUrl(ctx, strip.photoId) : null,
      panels: await withUrls(ctx, strip),
    }
  },
})

/**
 * Delete a strip with what hangs off it, in the caller's transaction: its
 * photo, its panels (unless they are the demo cache's), its share link, and
 * the strip-ready notifications that link to it. Its room empties right
 * after, on its own (presence.ts). Deleting one strip (`remove`), an
 * account's erasure, a deleted workspace and the demo's nightly reset
 * (demo.ts) all run it.
 */
export async function deleteStrip(ctx: MutationCtx, strip: Doc<'strips'>) {
  await storage.release(ctx, strip.photoId)
  if (!strip.cached) {
    for (const panel of strip.panels) await storage.release(ctx, panel.imageId)
  }
  await storage.revokeShareLink(ctx, 'strips', strip._id)
  // A strip notifies its author alone: one call, of up to 200, forgets it.
  await notifications.forget(ctx, { kind: 'app.strip_ready', target: strip._id })
  await ctx.scheduler.runAfter(0, internal.presence.leaveRoom, { roomId: `strip:${strip._id}` })
}

// Deletes a strip for good, and its files stop counting against the
// workspace's storage. A strip that waits in line or draws is refused
// (`invalid_input`, reason `still_drawing`): its page cancels the job first.
// A reported one is kept until an administrator decides (`forbidden`, reason
// `reported`), and so is a hidden one (reason `hidden`), since its author may
// appeal and the strip may be shown again.
export const remove = member.mutation({
  args: { id: v.id('strips') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const strip = ownStrip(await ctx.db.get('strips', id), ctx.workspace.id)
    if (!canDelete(ctx, strip)) throw backendError('forbidden', { reason: 'not_yours' })
    const job = strip.jobId ? await jobs.get(ctx, strip.jobId) : null
    if (job?.status === 'queued' || job?.status === 'running') throw backendError('invalid_input', { field: 'id', reason: 'still_drawing' })
    if (await ctx.runQuery(components.backend.reports.isReported, { subject: { table: 'strips', id } })) throw backendError('forbidden', { reason: 'reported' })
    await deleteStrip(ctx, strip)
    await ctx.db.delete('strips', id)
  },
})

// An account's strips join its export and its erasure (the `account` key of backend.ts): the
// export lists what each strip holds, and the erasure deletes the strips
// the account started, with their photos, panels, share links and
// notifications (deleteStrip). Deleted, not anonymised: the idea is the
// author's own words and the panels were drawn from their photo, so a
// strip without its author would still be theirs.
export const exportFor = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const strips = await ctx.db.query('strips').withIndex('by_author', q => q.eq('authorId', userId)).take(1000)
    return strips.map(strip => ({
      id: strip._id,
      createdAt: new Date(strip._creationTime).toISOString(),
      workspaceId: strip.workspaceId,
      idea: strip.idea,
      status: strip.status,
      photoId: strip.photoId ?? null,
      panels: strip.panels,
    }))
  },
})

export const forgetFor = internalMutation({
  args: { userId: v.optional(v.string()), email: v.optional(v.string()) },
  handler: async (ctx, { userId }) => {
    // A strip has an author's account: an address alone started none.
    if (userId === undefined) return { done: true }
    const strips = await ctx.db.query('strips').withIndex('by_author', q => q.eq('authorId', userId)).take(50)
    for (const strip of strips) {
      await deleteStrip(ctx, strip)
      await ctx.db.delete('strips', strip._id)
    }
    return { done: strips.length < 50 }
  },
})

// A deleted workspace's strips go with it (the `'workspace:deleted'` hook of
// backend.ts): some in each call, which schedules the next one while any are
// left.
export const eraseFor = internalMutation({
  args: { workspaceId: v.string() },
  handler: async (ctx, { workspaceId }): Promise<void> => {
    const strips = await ctx.db.query('strips').withIndex('by_workspace', q => q.eq('workspaceId', workspaceId)).take(50)
    for (const strip of strips) {
      await deleteStrip(ctx, strip)
      await ctx.db.delete('strips', strip._id)
    }
    if (strips.length === 50) await ctx.scheduler.runAfter(0, internal.strips.eraseFor, { workspaceId })
  },
})
