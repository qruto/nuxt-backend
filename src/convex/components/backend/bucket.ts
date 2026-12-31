import { v } from 'convex/values'
import { sha256 as sha256Stream } from '@noble/hashes/sha2.js'
import { internal } from './_generated/api.js'
import type { Id } from './_generated/dataModel.js'
import { env, internalAction, type MutationCtx } from './_generated/server.js'
import { logBackend } from '../../core/log.js'
import { toHex } from '../../core/tokens.js'
import { type Bucket, bucketOf, copyObject, deleteObject, putObject, readPart, STRIPPED_IMAGE_MAX } from '../../data/bucket.js'
import { isAcceptedType, sniffContentType, STRIPPABLE_TYPES, stripImageMetadata } from '../../data/files.js'

/**
 * The bucket's half of the files: what a mutation cannot do itself, since it
 * makes no requests. `check` is a claimed upload's check, for one that went
 * to the bucket; `remove` deletes an object once its record is gone. Both
 * try again by themselves when the bucket does not answer.
 *
 * An upload lands under `uploads/`, where only its own URL writes, and is
 * kept under `files/`, where nothing but these functions does.
 */

/** Where an upload lands. */
export const uploadKey = (uploadId: Id<'uploads'>): string => `uploads/${uploadId}`

/** Where a kept file is, by the id of its stand-in in storage, or of the upload a generated file was sent with. */
export const fileKey = (id: Id<'_storage'> | Id<'uploads'>): string => `files/${id}`

/** How much of a file is in memory at once. */
const PART_BYTES = 8 * 1024 * 1024

const MINUTE = 60 * 1000

/** When the next attempt runs after one the bucket did not answer: over about seven hours, within the day an unchecked upload is kept. */
const RETRY_MS = [MINUTE / 2, 5 * MINUTE, 30 * MINUTE, 6 * 60 * MINUTE] as const

/** When an upload's object is deleted once more: its URL still wrote for an hour, and a slow upload may have ended later. */
const LATE_UPLOAD_MS = 24 * 60 * MINUTE

/** The bucket, for an action that has an object in it. */
function bucket(): Bucket {
  const named = bucketOf(env)
  if (!named) throw new Error('[nuxt-backend] A file is in the storage bucket, and the deployment names none: set STORAGE_ENDPOINT, STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID and STORAGE_SECRET_ACCESS_KEY again.')
  return named
}

/** Delete an object after the transaction: now, and an upload's once more when no request can still be writing it. */
export async function removeObject(ctx: MutationCtx, key: string): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.bucket.remove, { key })
  if (key.startsWith('uploads/')) await ctx.scheduler.runAfter(LATE_UPLOAD_MS, internal.bucket.remove, { key })
}

/** Delete an object, again later when the bucket does not answer. */
export const remove = internalAction({
  args: { key: v.string(), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { key, attempt = 0 }) => {
    try {
      await deleteObject(bucket(), key)
    }
    catch (error) {
      const delay = RETRY_MS[attempt]
      if (delay !== undefined) await ctx.scheduler.runAfter(delay, internal.bucket.remove, { key, attempt: attempt + 1 })
      else logBackend('error', 'storage.object_left', `A deleted file is still in the storage bucket, under ${key}. Delete it by hand.`, error)
    }
    return null
  },
})

/** What a check found, as `storage.finishCheck` records it; `null` for a file that is refused. */
interface Checked { contentType: string, size: number, sha256: string, uploaded: string }

/** An upload in the bucket, and what its check looks for. */
interface Upload { key: string, target: string, size: number, accept: string[], strip: boolean }

/** Read an image whole, and keep it: stripped, or copied as it is. */
async function keepImage(from: Bucket, { key, target, strip }: Upload, contentType: string, first: { bytes: Uint8Array, size: number, etag: string }): Promise<Checked | null> {
  const bytes = new Uint8Array(first.size)
  let read = 0
  for (let part: { bytes: Uint8Array } | null = first; ; part = await readPart(from, key, { start: read, length: PART_BYTES, etag: first.etag })) {
    if (!part?.bytes.byteLength) return null
    bytes.set(part.bytes, read)
    read += part.bytes.byteLength
    if (read >= first.size) break
  }
  let stripped: Uint8Array
  try {
    stripped = stripImageMetadata(bytes, contentType)
  }
  catch {
    // A container the stripper cannot walk is no image of the type it claims.
    if (strip) return null
    stripped = bytes
  }
  const kept = strip ? stripped : bytes
  if (strip) await putObject(from, target, kept, contentType)
  else if (!await copyObject(from, key, target, { etag: first.etag, contentType })) return null
  return { contentType, size: kept.byteLength, sha256: toHex(sha256Stream(stripped)), uploaded: toHex(sha256Stream(bytes)) }
}

/** Read any other file a part at a time, for its hash, and copy it inside the bucket. */
async function keepLarge(from: Bucket, { key, target }: Upload, contentType: string, first: { bytes: Uint8Array, size: number, etag: string }): Promise<Checked | null> {
  const hash = sha256Stream.create().update(first.bytes)
  for (let read = first.bytes.byteLength; read < first.size;) {
    const part = await readPart(from, key, { start: read, length: PART_BYTES, etag: first.etag })
    if (!part?.bytes.byteLength) return null
    hash.update(part.bytes)
    read += part.bytes.byteLength
  }
  if (!await copyObject(from, key, target, { etag: first.etag, contentType })) return null
  const sha256 = toHex(hash.digest())
  return { contentType, size: first.size, sha256, uploaded: sha256 }
}

/** Check an upload in the bucket and keep it under its own key; `null` for one that is gone, larger than it said, or of a type the app does not keep. */
async function keepUpload(from: Bucket, upload: Upload): Promise<Checked | null> {
  const first = await readPart(from, upload.key, { start: 0, length: PART_BYTES })
  if (!first || first.size > upload.size) return null
  const contentType = sniffContentType(first.bytes)
  if (!isAcceptedType(contentType, upload.accept, { strip: upload.strip })) return null
  if (!STRIPPABLE_TYPES.has(contentType)) return keepLarge(from, upload, contentType, first)
  if (first.size <= STRIPPED_IMAGE_MAX) return keepImage(from, upload, contentType, first)
  return upload.strip ? null : keepLarge(from, upload, contentType, first)
}

/**
 * Check a claimed upload in the bucket, as `storage.check` checks one in
 * storage: its type read from its bytes, an image's metadata stripped, its
 * hash taken. What passes is kept under a key of its own with the type it
 * was found to have, whatever its uploader said. A bucket that does not
 * answer is asked again; after the last attempt the maintenance deletes the
 * file, a day on.
 */
export const check = internalAction({
  args: { storageId: v.id('_storage'), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { storageId, attempt = 0 }) => {
    const pending = await ctx.runQuery(internal.storage.pendingCheck, { storageId })
    if (!pending?.objectKey) return null
    const target = fileKey(storageId)
    try {
      const checked = await keepUpload(bucket(), { ...pending.check, key: pending.objectKey, size: pending.size, target })
      await ctx.runMutation(internal.storage.finishCheck, { storageId, outcome: checked ? { ...checked, objectKey: target } : { refused: true } })
    }
    catch (error) {
      const delay = RETRY_MS[attempt]
      if (delay !== undefined) await ctx.scheduler.runAfter(delay, internal.bucket.check, { storageId, attempt: attempt + 1 })
      else logBackend('error', 'storage.check_failed', 'An upload in the storage bucket could not be checked, so it is not kept: the maintenance deletes it a day after its claim.', error)
    }
    return null
  },
})
