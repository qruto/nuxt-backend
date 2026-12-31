import { type FunctionHandle, paginationOptsValidator } from 'convex/server'
import { type ObjectType, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel.js'
import { internal } from './_generated/api.js'
import { action, type ActionCtx, internalMutation, mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { releaseReservation, renewHold } from './billing.js'
import { AI_STREAM_RETENTION_MS } from '../../ai/stream-retention.js'
import { vAiDocument, vAiRequest, vAiStreamStatus } from './schema.js'
import { fileOwnerOf, fileSha256, keepGenerated, startGenerated, takeGenerated } from './storage.js'

/**
 * Metered streams (see `aiTables` in `schema.ts`): `start` makes the
 * request and its stream after reserving credits, the HTTP dispatcher loads
 * the request by stream id, claims it, saves the text as it is written and
 * finishes both. Nothing looks for streams left behind: each request has a
 * timer of its own, which ends the one it is armed for and is cancelled
 * with it.
 * Public component functions — reachable only through the parent app, never
 * by browser clients (the `email.send` pattern).
 */

/** The longest a stream's run can take: an action's 30 minutes, and one more. Past it, its writer is dead. */
const RUN_MS = 31 * 60 * 1000

/** The most pieces one stream's text is kept in: all of them fit one read, at the 1,000 characters a piece holds at most. */
const TEXT_PIECES = 4000

/** Pieces deleted in one transaction. */
const TEXT_BATCH = 500

/** Make a request with its stream, and answer the stream's id. `expireAfter` ends one nobody opened by then, in ms; without it, it waits. Its text goes `keepFor` ms from now, 30 days when it says nothing. */
export const createRequest = mutation({
  args: vAiRequest.omit('streamId', 'status', 'createdAt', 'timer', 'deleteAt').extend({ expireAfter: v.optional(v.number()), keepFor: v.optional(v.number()) }),
  returns: v.id('aiStreams'),
  handler: async (ctx, { expireAfter, keepFor = AI_STREAM_RETENTION_MS, ...request }) => {
    const streamId = await ctx.db.insert('aiStreams', { status: 'pending' })
    const timer = expireAfter === undefined ? undefined : await ctx.scheduler.runAfter(expireAfter, internal.ai.expireRequest, { streamId })
    await ctx.db.insert('aiRequests', { ...request, streamId, status: 'reserved', createdAt: Date.now(), deleteAt: Date.now() + keepFor, timer })
    return streamId
  },
})

export const getByStream = query({
  args: { streamId: v.string() },
  returns: v.union(vAiRequest, v.null()),
  handler: async (ctx, { streamId }) => {
    const row = await requestOf(ctx, streamId)
    if (!row) return null
    const { _id, _creationTime, ...request } = row
    return request
  },
})

/** A request by its stream id, or `null`. */
function requestOf(ctx: QueryCtx, streamId: string) {
  return ctx.db.query('aiRequests').withIndex('streamId', q => q.eq('streamId', streamId)).unique()
}

/** A stream by the id a page holds, or `null` for one that was deleted, or that this component never made. */
async function streamOf(ctx: QueryCtx, streamId: string): Promise<Doc<'aiStreams'> | null> {
  const id = ctx.db.normalizeId('aiStreams', streamId)
  return id ? await ctx.db.get('aiStreams', id) : null
}

/** A stream's pieces, in the order they were written. */
function piecesOf(ctx: QueryCtx, streamId: Id<'aiStreams'>) {
  return ctx.db.query('aiStreamText').withIndex('streamId_order', q => q.eq('streamId', streamId))
}

/** Whether a request may still be opened, or runs. */
const isOpen = ({ status }: Doc<'aiRequests'>) => status === 'reserved' || status === 'streaming'

/** What a request keeps once it is over: whose stream it was. */
const over = (status: 'settled' | 'released') => ({ status, args: '' })

/** Move a request and its stream on, and let go of the timer that waited for it. */
async function advance(ctx: MutationCtx, row: Doc<'aiRequests'>, request: Partial<Doc<'aiRequests'>>, status: Doc<'aiStreams'>['status']): Promise<void> {
  if (row.timer) await ctx.scheduler.cancel(row.timer)
  await ctx.db.patch('aiRequests', row._id, { timer: undefined, ...request })
  const stream = await streamOf(ctx, row.streamId)
  if (stream) await ctx.db.patch('aiStreams', stream._id, { status })
}

/** End a request nobody will finish: its credits go back, and its stream reads `timeout`. */
async function expire(ctx: MutationCtx, row: Doc<'aiRequests'>): Promise<void> {
  await releaseReservation(ctx, row.entityId, row.externalId)
  await advance(ctx, row, over('released'), 'timeout')
}

/**
 * Delete a request's stream with it: its row now, so nothing is read or
 * written under its id any more, and its text in the background, a batch
 * at a time.
 */
export async function dropStream(ctx: MutationCtx, row: Doc<'aiRequests'>): Promise<undefined> {
  const stream = await streamOf(ctx, row.streamId)
  if (!stream) return
  await ctx.db.delete('aiStreams', stream._id)
  await ctx.scheduler.runAfter(0, internal.ai.dropText, { streamId: stream._id })
}

/** Delete one batch of a removed stream's text, and schedule the next while any is left. */
export const dropText = internalMutation({
  args: { streamId: v.id('aiStreams') },
  returns: v.null(),
  handler: async (ctx, { streamId }) => {
    const pieces = await piecesOf(ctx, streamId).take(TEXT_BATCH)
    for (const piece of pieces) await ctx.db.delete('aiStreamText', piece._id)
    if (pieces.length === TEXT_BATCH) await ctx.scheduler.runAfter(0, internal.ai.dropText, { streamId })
    return null
  },
})

/**
 * Save one piece of a stream's text. Its writer numbers them, being the one
 * run that claimed the stream. Refused once the stream ended or its account
 * was erased, which stops a run nobody reads any more.
 */
export const appendText = mutation({
  args: { streamId: v.string(), order: v.number(), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { streamId, order, text }) => {
    const stream = await streamOf(ctx, streamId)
    if (stream?.status !== 'streaming') throw new Error('[nuxt-backend] ai.stream: the stream ended before its text did: it was deleted, or its time ran out.')
    if (order >= TEXT_PIECES) throw new Error(`[nuxt-backend] ai.stream: a stream's text is kept in at most ${TEXT_PIECES} pieces, and this one is longer.`)
    await ctx.db.insert('aiStreamText', { streamId: stream._id, order, text })
    return null
  },
})

/**
 * A stream's text so far, and where it is. One that is gone (its account
 * erased, its text past its retention, kept by a release before 0.8) reads
 * as failed, so a saved link to it breaks no page.
 */
export const readStream = query({
  args: { streamId: v.string() },
  returns: v.object({ text: v.string(), status: vAiStreamStatus }),
  handler: async (ctx, { streamId }) => {
    const stream = await streamOf(ctx, streamId)
    if (!stream) return { text: '', status: 'error' as const }
    const pieces = await piecesOf(ctx, stream._id).take(TEXT_PIECES)
    return { text: pieces.map(piece => piece.text).join(''), status: stream.status }
  },
})

/**
 * Claim a reserved request for the one dispatch that runs its model:
 * `claimed` for the first, `taken` for every other (one transaction, so two
 * dispatches of the same stream id cannot both win and both run the model
 * on one charge). The credits it holds are held for the whole run from here;
 * when they went back already, the request is `expired`, and nothing runs.
 * A run that dies says nothing, so the timer armed here ends its stream.
 */
export const claimRequest = mutation({
  args: { streamId: v.string() },
  returns: v.union(v.literal('claimed'), v.literal('taken'), v.literal('expired')),
  handler: async (ctx, { streamId }) => {
    const row = await requestOf(ctx, streamId)
    if (row?.status !== 'reserved') return 'taken'
    if (row.meterId !== undefined && !await renewHold(ctx, row.entityId, row.externalId)) {
      await expire(ctx, row)
      return 'expired'
    }
    const timer = await ctx.scheduler.runAfter(RUN_MS, internal.ai.expireRequest, { streamId })
    await advance(ctx, row, { status: 'streaming', timer }, 'streaming')
    return 'claimed'
  },
})

/** What a request's timer runs: end a request nobody opened, or one whose writer died. */
export const expireRequest = internalMutation({
  args: { streamId: v.string() },
  returns: v.null(),
  handler: async (ctx, { streamId }) => {
    const row = await requestOf(ctx, streamId)
    // The timer is this very run: there is nothing to cancel.
    if (row && isOpen(row)) await expire(ctx, { ...row, timer: undefined })
    return null
  },
})

/** Finish a request and its stream: what became of its credits, and of its text. A no-op once it is over. */
export const finishRequest = mutation({
  args: { streamId: v.string(), credits: v.union(v.literal('settled'), v.literal('released')), text: v.union(v.literal('done'), v.literal('error')) },
  returns: v.null(),
  handler: async (ctx, { streamId, credits, text }) => {
    const row = await requestOf(ctx, streamId)
    if (row && isOpen(row)) await advance(ctx, row, over(credits), text)
    return null
  },
})

/**
 * Prune request plumbing older than `beforeMs` (rows are not a ledger), with the streams.
 *
 * Reset plumbing for tests and dev deployments, reachable as
 * `components.backend.ai.clear`.
 */
export const clear = mutation({
  args: { beforeMs: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { beforeMs }) => {
    const cutoff = beforeMs ?? Date.now()
    for await (const row of ctx.db.query('aiRequests')) {
      if (row.createdAt >= cutoff) continue
      await dropStream(ctx, row)
      await ctx.db.delete('aiRequests', row._id)
    }
    return null
  },
})

// Chat threads and knowledge documents (`ai.chat`, `ai.knowledge`): the
// thread and the passages live in the app's Agent and RAG components; these
// rows say who owns them, and carry the handles an erasure and an export
// reach them by. Public component functions, reachable only through the
// parent app.

const vThreadRow = v.object({
  threadId: v.string(),
  chat: v.string(),
  owner: v.string(),
  userId: v.string(),
  title: v.string(),
  updatedAt: v.number(),
  remove: v.string(),
  read: v.string(),
})

/** A thread's owner row, by the thread's id. */
function threadRow(ctx: QueryCtx, threadId: string) {
  return ctx.db.query('aiThreads').withIndex('threadId', q => q.eq('threadId', threadId)).unique()
}

/** Record a new thread's owner. */
export const createThread = mutation({
  args: { threadId: v.string(), chat: v.string(), owner: v.string(), userId: v.string(), title: v.string(), remove: v.string(), read: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert('aiThreads', { ...args, updatedAt: Date.now() })
    return null
  },
})

/** One thread's owner row, or `null`. */
export const getThread = query({
  args: { threadId: v.string() },
  returns: v.union(vThreadRow, v.null()),
  handler: async (ctx, { threadId }) => {
    const row = await threadRow(ctx, threadId)
    if (!row) return null
    const { _id, _creationTime, ...thread } = row
    return thread
  },
})

/** A mutation that writes one thread's owner row, by the thread's id; a no-op for a thread with none. */
function threadWrite(write: (ctx: MutationCtx, row: Doc<'aiThreads'>) => Promise<void>) {
  return mutation({
    args: { threadId: v.string() },
    returns: v.null(),
    handler: async (ctx, { threadId }) => {
      const row = await threadRow(ctx, threadId)
      if (row) await write(ctx, row)
      return null
    },
  })
}

/** Mark a thread changed now: a message was sent or a reply finished. */
export const touchThread = threadWrite(async (ctx, row) => ctx.db.patch('aiThreads', row._id, { updatedAt: Date.now() }))

/** A person's threads of one chat and owner, the most recently changed first. */
export const listThreads = query({
  args: { chat: v.string(), owner: v.string(), userId: v.string(), limit: v.number() },
  returns: v.array(v.object({ threadId: v.string(), title: v.string(), updatedAt: v.number() })),
  handler: async (ctx, { chat, owner, userId, limit }) => {
    const rows = await ctx.db.query('aiThreads')
      .withIndex('userId_chat_owner_updatedAt', q => q.eq('userId', userId).eq('chat', chat).eq('owner', owner))
      .order('desc')
      .take(Math.min(Math.max(1, Math.floor(limit)), 200))
    return rows.map(row => ({ threadId: row.threadId, title: row.title, updatedAt: row.updatedAt }))
  },
})

/** Forget a thread's owner row (its messages go through the Agent component). */
export const deleteThread = threadWrite(async (ctx, row) => ctx.db.delete('aiThreads', row._id))

const vDocumentRow = vAiDocument.extend({ id: v.string() })

function documentView(row: { _id: string, _creationTime: number } & Record<string, unknown>) {
  const { _id, _creationTime, ...document } = row
  return { id: _id, ...document } as never
}

/** Record a document waiting for its embeddings, and return its id. */
export const createDocument = mutation({
  args: vAiDocument.omit('status', 'entryId', 'createdAt'),
  returns: v.string(),
  handler: async (ctx, args) => ctx.db.insert('aiDocuments', { ...args, status: 'pending', createdAt: Date.now() }),
})

/** One document, or `null`. */
export const getDocument = query({
  args: { documentId: v.string() },
  returns: v.union(vDocumentRow, v.null()),
  handler: async (ctx, { documentId }) => {
    const id = ctx.db.normalizeId('aiDocuments', documentId)
    const row = id ? await ctx.db.get('aiDocuments', id) : null
    return row ? documentView(row) : null
  },
})

/** Who added the documents a key holds, each once: whose a new one under it replaces. */
export const keyAuthors = query({
  args: { store: v.string(), owner: v.string(), key: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, { store, owner, key }) => {
    const rows = await ctx.db.query('aiDocuments').withIndex('store_owner_key', q => q.eq('store', store).eq('owner', owner).eq('key', key)).take(100)
    return [...new Set(rows.map(row => row.addedBy))]
  },
})

/**
 * The store's older documents under a ready document's key go, and their
 * passages with them, deleted in the background: the RAG component knows
 * nothing of the key. Returns their ids.
 */
async function replaceOlder(ctx: MutationCtx, row: Doc<'aiDocuments'>, entryId: string | undefined): Promise<string[]> {
  const replaced: string[] = []
  const same = await ctx.db.query('aiDocuments').withIndex('store_owner_key', q => q.eq('store', row.store).eq('owner', row.owner).eq('key', row.key)).take(100)
  for (const older of same) {
    if (older._id === row._id || older.createdAt > row.createdAt) continue
    if (older.entryId && older.entryId !== entryId) await ctx.scheduler.runAfter(0, older.remove as FunctionHandle<'mutation', { entryId: string, startOrder: number }>, { entryId: older.entryId, startOrder: 0 })
    await ctx.db.delete('aiDocuments', older._id)
    replaced.push(older._id)
  }
  return replaced
}

/**
 * A document's embedding finished: `ready` with its entry, or `failed`.
 * A ready document added under a key replaces the store's older documents
 * with that key, passages and all, and returns their ids. A document
 * deleted meanwhile answers `null`.
 */
export const settleDocument = mutation({
  args: { documentId: v.string(), status: v.union(v.literal('ready'), v.literal('failed')), entryId: v.optional(v.string()) },
  returns: v.union(v.object({ replaced: v.array(v.string()) }), v.null()),
  handler: async (ctx, { documentId, status, entryId }) => {
    const id = ctx.db.normalizeId('aiDocuments', documentId)
    const row = id ? await ctx.db.get('aiDocuments', id) : null
    if (!row || row.status !== 'pending') return null
    await ctx.db.patch('aiDocuments', row._id, { status, ...(entryId ? { entryId } : {}) })
    return { replaced: status === 'ready' && row.key !== undefined ? await replaceOlder(ctx, row, entryId) : [] }
  },
})

/** A store's documents of one owner, the newest first, paginated. */
export const listDocuments = query({
  args: { store: v.string(), owner: v.string(), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(vDocumentRow), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { store, owner, paginationOpts }) => {
    const result = await ctx.db.query('aiDocuments')
      .withIndex('store_owner_createdAt', q => q.eq('store', store).eq('owner', owner))
      .order('desc')
      .paginate(paginationOpts)
    return { page: result.page.map(documentView), isDone: result.isDone, continueCursor: result.continueCursor }
  },
})

/** Forget a document's row (its passages go through the RAG component). */
export const deleteDocument = mutation({
  args: { documentId: v.string() },
  returns: v.null(),
  handler: async (ctx, { documentId }) => {
    const id = ctx.db.normalizeId('aiDocuments', documentId)
    if (id && await ctx.db.get('aiDocuments', id)) await ctx.db.delete('aiDocuments', id)
    return null
  },
})

// ── Provenance ──────────────────────────────────────────────────────────────

/** The IPTC digital source types a generated file is recorded with. */
const vSourceType = v.union(v.literal('trainedAlgorithmicMedia'), v.literal('compositeWithTrainedAlgorithmicMedia'))

/** The most inputs one record names: ids of the app's own rows and files. */
const MAX_INPUTS = 50

/** What made a generated file, beside where it is kept: `storeImage`'s arguments, its bytes aside. */
const vImageRecord = {
  contentType: v.optional(v.string()),
  jobId: v.optional(v.string()),
  owner: v.optional(v.string()),
  userId: v.optional(v.string()),
  models: v.array(v.string()),
  inputs: v.array(v.string()),
  sourceType: vSourceType,
  manifest: v.optional(v.string()),
}

const vImageBytes = { bytes: v.bytes(), ...vImageRecord }

/** Store an image's bytes, and answer what its owner record is written with. */
async function storeBytes(storage: { store: (blob: Blob) => Promise<Id<'_storage'>> }, bytes: ArrayBuffer, record: ObjectType<typeof vImageRecord>) {
  const contentType = record.contentType ?? 'application/octet-stream'
  const storageId = await storage.store(new Blob([bytes], { type: contentType }))
  return { ...record, contentType, storageId, size: bytes.byteLength, sha256: await fileSha256(bytes) }
}

/**
 * Keep a generated image (`ctx.storeImage`), or a video or an audio file
 * (`ctx.storeMedia`), and record what made it: an
 * action, so the bytes go straight to the component's storage and only the
 * storage id reaches the mutation that writes the owner record (a large
 * image never meets a mutation's argument limit after the model was paid).
 * The owner record makes the quota count the image, an export list it, an
 * erasure of its owner delete it and the orphan sweep keep it, as an upload
 * kept through `storage.claim` is. A job's image is the job's owner's, read
 * from the job itself; any other names its billing entity (`owner`) and the
 * member who ran it (`userId`). An entity that is a workspace keeps it for
 * its members. An image whose job, or whose owner, was erased meanwhile is
 * refused. Stored bytes the record could not be written for are deleted
 * again. Answers the image's id in the component's storage.
 */
export const storeGeneratedImage = action({
  args: vImageBytes,
  returns: v.id('_storage'),
  handler: async (ctx, { bytes, ...record }): Promise<Id<'_storage'>> => {
    return await recordStored(ctx, await storeBytes(ctx.storage, bytes, record))
  },
})

/** Write a stored file's records, or delete its bytes when they are refused: one in the bucket goes with its upload, which the maintenance sweeps. */
async function recordStored(ctx: ActionCtx, stored: ObjectType<typeof vRecordImage>): Promise<Id<'_storage'>> {
  try {
    return await ctx.runMutation(internal.ai.recordImage, stored)
  }
  catch (error) {
    if (stored.storageId) await ctx.storage.delete(stored.storageId)
    throw error
  }
}

/** Where a generated file too large for a function's argument is sent, before `keepGeneratedUpload`: the storage bucket when there is one, which `uploadId` then names, else storage. */
export const generatedUpload = mutation({
  args: { size: v.number(), contentType: v.string() },
  returns: v.object({ url: v.string(), method: v.union(v.literal('POST'), v.literal('PUT')), headers: v.record(v.string(), v.string()), uploadId: v.optional(v.id('uploads')) }),
  handler: startGenerated,
})

/**
 * Keep a small image the caller already holds, from inside a mutation, with
 * the owner record and provenance `storeGeneratedImage` writes: a seed's
 * fixture images. A model's output goes through `storeGeneratedImage`
 * (`ctx.storeImage` does), so its bytes are never a mutation's argument.
 */
export const storeImage = mutation({
  args: vImageBytes,
  returns: v.id('_storage'),
  handler: async (ctx, { bytes, ...record }): Promise<Id<'_storage'>> => recordImageRow(ctx, await storeBytes(ctx.storage, bytes, record)),
})

/** A stored file by its storage id, or the upload that sent it to the bucket. */
const vRecordImage = { ...vImageRecord, storageId: v.optional(v.id('_storage')), uploadId: v.optional(v.string()), size: v.number(), sha256: v.string() }

/** Keep a generated file sent where `generatedUpload` said, as `storeGeneratedImage` keeps the bytes it is handed. */
export const keepGeneratedUpload = action({
  args: vRecordImage,
  returns: v.id('_storage'),
  handler: async (ctx, stored): Promise<Id<'_storage'>> => await recordStored(ctx, { ...stored, contentType: stored.contentType ?? 'application/octet-stream' }),
})

/** The owner record and provenance of a file `storeGeneratedImage` or `keepGeneratedUpload` has in storage, in one transaction. */
export const recordImage = internalMutation({
  args: vRecordImage,
  returns: v.id('_storage'),
  handler: async (ctx, args) => recordImageRow(ctx, args),
})

/**
 * Write a stored file's owner record and its provenance row. Refused when
 * the job it names is gone, or its owner is being erased: nobody would own
 * the file, so no later erasure would find it.
 */
async function recordImageRow(ctx: MutationCtx, args: ObjectType<typeof vRecordImage>): Promise<Id<'_storage'>> {
  const { storageId: stored, uploadId, size, sha256, contentType, jobId, owner, userId, inputs, ...record } = args
  const id = jobId ? ctx.db.normalizeId('jobs', jobId) : null
  const job = id ? await ctx.db.get('jobs', id) : null
  if (jobId && !job) throw new Error(`[nuxt-backend] The job ${jobId} was erased while its step ran, so the file it made is not kept.`)
  const entity = job?.owner ?? owner ?? 'app'
  if (await ctx.db.query('billingDeletions').withIndex('entityId', q => q.eq('entityId', entity)).first()) throw new Error('[nuxt-backend] The owner was erased while the file was made, so it is not kept.')
  const kept = stored ? { storageId: stored } : uploadId ? await takeGenerated(ctx, uploadId) : null
  if (!kept) throw new Error('[nuxt-backend] The generated file\'s upload is gone, so it is not kept.')
  const { storageId } = kept
  await keepGenerated(ctx, {
    ...kept,
    size,
    sha256,
    contentType: contentType ?? 'application/octet-stream',
    owner: await fileOwnerOf(ctx, entity, job ? job.userId : userId),
    holder: entity,
  })
  await ctx.db.insert('aiProvenance', {
    ...record,
    storageId,
    ...(jobId ? { jobId } : {}),
    owner: entity,
    inputs: [...new Set(inputs)].slice(0, MAX_INPUTS),
    createdAt: Date.now(),
  })
  return storageId
}

const vProvenance = v.object({ models: v.array(v.string()), finishedAt: v.number(), inputs: v.array(v.string()) })

/** What made a stored file, as `ai.provenanceOf` reads it, or `null` when nothing recorded it. */
export const getProvenance = query({
  args: { storageId: v.string() },
  returns: v.union(vProvenance, v.null()),
  handler: async (ctx, { storageId }) => {
    const row = await ctx.db.query('aiProvenance').withIndex('storageId', q => q.eq('storageId', storageId)).order('desc').first()
    return row ? { models: row.models, finishedAt: row.createdAt, inputs: row.inputs } : null
  },
})

/** The inputs every file a job stored names, once each: the job's provenance. */
export const jobProvenanceInputs = query({
  args: { jobId: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, { jobId }) => {
    const rows = await ctx.db.query('aiProvenance').withIndex('jobId', q => q.eq('jobId', jobId)).take(100)
    return [...new Set(rows.flatMap(row => row.inputs))].slice(0, MAX_INPUTS)
  },
})
