/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import componentKit, { asUser, backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { setupStorage } from '#hub/storage'
import { exportedAccount } from '../helpers/account-export'
import { BUCKET_ENV_VALUES, fakeBucket } from '../helpers/bucket'
import { exifJpeg, jpegSegments } from '../helpers/images'

// Large files in a storage bucket: an upload over 8 MB goes to the bucket the
// deployment names, is checked there and served from there, while the app
// holds a storage id like any other. A small one stays in Convex storage.

// Files of 9 to 20 MB are hashed and copied for real, which takes a busy runner that measures coverage more than the default 5 seconds.
vi.setConfig({ testTimeout: 30_000 })

const DAY = 24 * 60 * 60 * 1000
const MB = 1024 * 1024
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'>, rateLimiter: unknown }
const storage = setupStorage(components as never, { maxSize: 6_000_000_000, accept: ['image/png', 'image/jpeg', 'video/*'], quota: { bytes: 40 * MB } })

async function caller(ctx: { auth: { getUserIdentity: () => Promise<{ subject: string, activeOrganizationId?: unknown } | null> } }) {
  const identity = (await ctx.auth.getUserIdentity())!
  return { userId: identity.subject, workspaceId: identity.activeOrganizationId as string }
}
const clips = {
  keep: mutationGeneric({ args: { fileId: v.id('_storage') }, handler: async (ctx, { fileId }) => (await storage.claim(ctx, fileId, await caller(ctx))).size }),
  release: mutationGeneric({ args: { fileId: v.string() }, handler: async (ctx, { fileId }) => storage.release(ctx, fileId) }),
  drop: mutationGeneric({ args: { fileId: v.string() }, handler: async (ctx, { fileId }) => storage.discard(ctx, fileId) }),
  link: queryGeneric({ args: { fileId: v.string(), ttl: v.optional(v.number()) }, handler: async (ctx, { fileId, ttl }) => storage.signedUrl(ctx, fileId, { ttl }) }),
  size: actionGeneric({ args: { fileId: v.string() }, handler: async (ctx, { fileId }) => (await storage.bytes(ctx, fileId))?.byteLength ?? null }),
}
const testing = {
  files: queryGeneric({ args: {}, handler: async ctx => ctx.db.query('files').collect() }),
  usage: queryGeneric({ args: {}, handler: async ctx => (await ctx.db.query('fileUsage').collect()).map(({ files, bytes }) => ({ files, bytes })) }),
  stored: queryGeneric({ args: {}, handler: async ctx => (await ctx.db.system.query('_storage').collect()).length }),
}
const backend = (componentsGeneric() as unknown as { backend: Record<string, Record<string, FunctionReference<'query' | 'mutation' | 'action', 'internal'>>> }).backend
const internals = <Kind extends 'query' | 'mutation' | 'action'>(module: string, name: string) => backend[module]![name] as unknown as FunctionReference<Kind, 'internal'>

const testApp = backendTest(defineSchema({ clips: defineTable({ fileId: v.string() }) }), {
  './_generated/api.js': () => Promise.resolve({}),
  './storage.js': () => Promise.resolve(storage.api),
  './clips.js': () => Promise.resolve(clips),
})
type App = ReturnType<typeof testApp>
type Person = Awaited<ReturnType<typeof asUser>>

function appUnderTest(): App {
  const t = testApp()
  t.registerComponent('backend', componentKit.schema, { ...componentKit.modules, './components/backend/testing.ts': () => Promise.resolve(testing) })
  return t
}

type Started = { uploadId: string, url: string, method: string, headers: Record<string, string> }
const ref = {
  start: makeFunctionReference<'mutation', { size: number, type?: string }, Started>('storage:startUpload'),
  finish: makeFunctionReference<'mutation', { uploadId: string, storageId?: string }, string>('storage:finishUpload'),
  getFileUrl: makeFunctionReference<'query', { storageId: string }, string | null>('storage:getFileUrl'),
  keep: makeFunctionReference<'mutation', { fileId: string }, number>('clips:keep'),
  release: makeFunctionReference<'mutation', { fileId: string }>('clips:release'),
  drop: makeFunctionReference<'mutation', { fileId: string }, boolean>('clips:drop'),
  link: makeFunctionReference<'query', { fileId: string, ttl?: number }, string | null>('clips:link'),
  size: makeFunctionReference<'action', { fileId: string }, number | null>('clips:size'),
}

/** A video of `size` bytes, its first ones an MP4's. */
function mp4(size = 9 * MB): Uint8Array {
  const bytes = new Uint8Array(size).fill(7)
  bytes.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6F, 0x6D, 0, 0, 2, 0, 0x69, 0x73, 0x6F, 0x6D, 0x6D, 0x70, 0x34, 0x32])
  return bytes
}

/** Send a file the way `useUpload` does, and answer its id. */
async function upload(person: Person, bytes: Uint8Array, type = 'video/mp4'): Promise<string> {
  const { uploadId, url, method, headers } = await person.mutation(ref.start, { size: bytes.byteLength, type })
  const response = await fetch(url, { method, headers, body: bytes as BodyInit })
  expect(response.status).toBe(200)
  return person.mutation(ref.finish, { uploadId })
}

const settled = (t: App) => t.finishAllScheduledFunctions(() => vi.runAllTimers())
/** Run what is due now, and leave what waits for later. */
const due = async (t: App) => {
  vi.advanceTimersByTime(1)
  await t.finishInProgressScheduledFunctions()
}
const files = (t: App) => t.query(internals<'query'>('testing', 'files'), {}) as Promise<Array<Record<string, unknown>>>
const usage = (t: App) => t.query(internals<'query'>('testing', 'usage'), {})
const stored = (t: App) => t.query(internals<'query'>('testing', 'stored'), {})
const refusal = async (call: Promise<unknown>) => getBackendError(await call.then(() => null, (error: unknown) => error))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 1, 12) })
  vi.stubEnv('AUTH_SECRET', 'test-secret-for-signed-file-urls-0123456789')
  vi.stubEnv('CONVEX_SITE_URL', 'https://happy-otter-123.convex.site')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('an upload over 8 MB', () => {
  test('goes to the bucket, is checked there, and is served from there to who may see it', async () => {
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const stranger = await asUser(t)
    const video = mp4(20 * MB)
    const fileId = await upload(author, video, 'text/html')
    expect(await author.mutation(ref.keep, { fileId })).toBe(video.byteLength)
    expect(await author.query(ref.getFileUrl, { storageId: fileId })).toBeNull()
    await settled(t)

    // One object is left, under a key no upload URL writes, with the type its bytes have.
    expect([...bucket.objects.keys()]).toEqual([`files/${fileId}`])
    const [object] = bucket.objects.values()
    expect(object!.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-disposition': 'inline' })
    expect(object!.bytes.byteLength).toBe(video.byteLength)
    const [record] = await files(t)
    expect(record).toMatchObject({ storageId: fileId, status: 'ready', contentType: 'video/mp4', size: video.byteLength })
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', video as BufferSource)).toString('hex')
    expect(record!.sha256).toBe(hash)
    expect(await usage(t)).toEqual([{ files: 1, bytes: video.byteLength }])

    const url = (await author.query(ref.getFileUrl, { storageId: fileId }))!
    expect(url).toContain(`${BUCKET_ENV_VALUES.STORAGE_ENDPOINT}/acme-files/files/`)
    expect((await fetch(url)).status).toBe(200)
    expect(await stranger.query(ref.getFileUrl, { storageId: fileId })).toBeNull()
  })

  test('has a signed URL that works for its ttl and then no more', async () => {
    fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const fileId = await upload(author, mp4())
    await author.mutation(ref.keep, { fileId })
    expect(await author.query(ref.link, { fileId })).toBeNull()
    await settled(t)
    const hour = 60 * 60 * 1000
    const url = (await author.query(ref.link, { fileId, ttl: hour }))!
    vi.setSystemTime(Date.now() + hour - 1000)
    expect((await fetch(url)).status).toBe(200)
    vi.setSystemTime(Date.now() + hour)
    expect((await fetch(url)).status).toBe(403)
  })

  test('takes no other size than it said, no second file, and no one else\'s', async () => {
    fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const stranger = await asUser(t)
    const { uploadId, url, method, headers } = await author.mutation(ref.start, { size: 9 * MB, type: 'video/mp4' })
    const send = (bytes: Uint8Array) => fetch(url, { method, headers, body: bytes as BodyInit })
    expect((await send(mp4(10 * MB))).status).toBe(403)
    expect((await send(mp4())).status).toBe(200)
    expect((await send(mp4())).status).toBe(412)
    expect(await refusal(stranger.mutation(ref.finish, { uploadId }))).toMatchObject({ data: { reason: 'upload_gone' } })
    const fileId = await author.mutation(ref.finish, { uploadId })
    expect(await author.mutation(ref.finish, { uploadId })).toBe(fileId)
    expect(await refusal(stranger.mutation(ref.keep, { fileId }))).toMatchObject({ data: { reason: 'upload_gone' } })
  })

  test('of a type the app does not keep is deleted with its count', async () => {
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const fileId = await upload(author, new TextEncoder().encode('<!doctype html>'.padEnd(9 * MB, ' ')))
    await author.mutation(ref.keep, { fileId })
    await settled(t)
    expect(bucket.objects.size).toBe(0)
    expect(await files(t)).toEqual([])
    expect(await usage(t)).toEqual([])
    expect(await stored(t)).toBe(0)
  })

  test('that never arrived is no file once it is checked', async () => {
    fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const { uploadId } = await author.mutation(ref.start, { size: 9 * MB })
    const fileId = await author.mutation(ref.finish, { uploadId })
    await author.mutation(ref.keep, { fileId })
    await settled(t)
    expect(await files(t)).toEqual([])
  })

  test('of an image is kept without its metadata', async () => {
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const small = exifJpeg({ orientation: 6 })
    // The picture's own data, made long: before the two bytes that end it.
    const photo = new Uint8Array(9 * MB)
    photo.set(small.subarray(0, -2))
    photo.set(small.subarray(-2), photo.length - 2)
    const fileId = await upload(author, photo, 'image/jpeg')
    await author.mutation(ref.keep, { fileId })
    await settled(t)
    const kept = bucket.objects.get(`files/${fileId}`)!
    expect(kept.headers['content-type']).toBe('image/jpeg')
    expect(jpegSegments(photo).length).toBeGreaterThan(jpegSegments(kept.bytes).length)
    expect(jpegSegments(kept.bytes)).toEqual(['E0', 'E1', 'E2', 'DB', 'DA'])
    expect(await usage(t)).toEqual([{ files: 1, bytes: kept.bytes.byteLength }])
  })

  test('is read whole by storage.bytes up to what a function can answer with', async () => {
    fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const stranger = await asUser(t)
    const fileId = await upload(author, mp4())
    expect(await author.action(ref.size, { fileId })).toBe(9 * MB)
    expect(await stranger.action(ref.size, { fileId })).toBeNull()
    const large = await upload(author, mp4(16 * MB))
    await expect(author.action(ref.size, { fileId: large })).rejects.toThrow('storage.signedUrl')
  })

  test('is refused before it is sent: over 5 GB, or an image too large to strip', async () => {
    fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    expect(await refusal(author.mutation(ref.start, { size: 5_500_000_000, type: 'video/mp4' }))).toMatchObject({ data: { reason: 'too_large' } })
    expect(await refusal(author.mutation(ref.start, { size: 21 * MB, type: 'image/jpeg' }))).toMatchObject({ data: { reason: 'too_large' } })
  })
})

describe('without a bucket, or with a small file', () => {
  test('the file goes to Convex storage', async () => {
    const t = appUnderTest()
    const author = await asUser(t)
    expect(await author.mutation(ref.start, { size: 9 * MB, type: 'video/mp4' })).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'video/mp4' } })
    fakeBucket()
    expect(await author.mutation(ref.start, { size: 8 * MB })).toMatchObject({ method: 'POST', headers: {} })
    expect(await author.mutation(ref.start, { size: 8 * MB + 1 })).toMatchObject({ method: 'PUT' })
  })
})

describe('a bucket that does not answer', () => {
  test('is asked again, and the upload is kept once it does', async () => {
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const fileId = await upload(author, mp4())
    bucket.down = true
    await author.mutation(ref.keep, { fileId })
    await due(t)
    expect(await files(t)).toMatchObject([{ status: 'checking' }])
    bucket.down = false
    await settled(t)
    expect(await files(t)).toMatchObject([{ status: 'ready' }])
  })

  test('is given up on with a line in the logs, for a check and for a delete', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const kept = await upload(author, mp4())
    await author.mutation(ref.keep, { fileId: kept })
    await settled(t)
    const unchecked = await upload(author, mp4())
    bucket.down = true
    await author.mutation(ref.keep, { fileId: unchecked })
    await author.mutation(ref.release, { fileId: kept })
    await settled(t)
    const lines = error.mock.calls.map(([line]) => String(line))
    expect(lines.some(line => line.includes('storage.check_failed'))).toBe(true)
    expect(lines.some(line => line.includes('storage.object_left') && line.includes(`files/${kept}`))).toBe(true)
  })
})

describe('a file in the bucket goes with its object', () => {
  test('when it is released, dropped before its claim, or released while it is checked', async () => {
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const released = await upload(author, mp4())
    await author.mutation(ref.keep, { fileId: released })
    await settled(t)
    await author.mutation(ref.release, { fileId: released })
    const dropped = await upload(author, mp4())
    expect(await author.mutation(ref.drop, { fileId: dropped })).toBe(true)
    const early = await upload(author, mp4())
    await author.mutation(ref.keep, { fileId: early })
    await author.mutation(ref.release, { fileId: early })
    await settled(t)
    expect(bucket.objects.size).toBe(0)
    expect(await stored(t)).toBe(0)
    expect(await usage(t)).toEqual([])
  })

  test('when nobody claims it: a day on, one whose upload was never finished included', async () => {
    const bucket = fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    await upload(author, mp4())
    const { url, method, headers } = await author.mutation(ref.start, { size: 9 * MB })
    await fetch(url, { method, headers, body: mp4() as BodyInit })
    expect(bucket.objects.size).toBe(2)
    vi.setSystemTime(Date.now() + DAY + 60_000)
    await t.mutation(internals<'mutation'>('maintenance', 'run'), {})
    await settled(t)
    expect(bucket.objects.size).toBe(0)
  })

  test('and is in its owner\'s export until then', async () => {
    fakeBucket()
    const t = appUnderTest()
    const author = await asUser(t)
    const fileId = await upload(author, mp4())
    await author.mutation(ref.keep, { fileId })
    await settled(t)
    const exported = JSON.stringify(await exportedAccount(t, components.backend, author.userId))
    expect(exported).toContain(`acme-files/files/${fileId}`)
  })
})
