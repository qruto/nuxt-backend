/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { experimental_generateVideo as generateVideo, generateSpeech, transcribe } from 'ai'
import componentKit, { asUser, backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { defineJobQueue, setupAi } from '#hub/ai'
import { setupRateLimiter } from '#hub/rate-limit'
import { setupStorage } from '#hub/storage'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { TEST_SPEECH_WAV, TEST_TRANSCRIPT, TEST_VIDEO_MP4 } from '../../src/convex/ai/test-models'
import { withoutJobSweep } from '../helpers/job-sweep'
import { exportedAccount } from '../helpers/account-export'
import { fakeBucket } from '../helpers/bucket'
import { mediaWriterOf } from '../../src/convex/ai/provenance/media-formats'
import { generateProvenanceCredentials } from '../../src/provenance-keys'

// A job that makes a clip with a voice, the way an app writes one: a step
// for the video (ctx.video()), one for the speech (ctx.speech()) and one
// that writes down what the speech says (ctx.transcription()), each with the
// AI SDK's own call. ctx.storeMedia keeps the two files as the job's
// owner's, with a record of what made them. A file over a function's
// argument limit goes through an upload URL.

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'>, rateLimiter: never, workflow: never }
const billing = {
  requireEntity: async (ctx: { auth: { getUserIdentity: () => Promise<Record<string, unknown> | null> } }) => {
    const identity = (await ctx.auth.getUserIdentity())!
    return { kind: 'workspace', id: identity.activeOrganizationId as string, email: identity.email as string }
  },
  recordEvent: async () => {},
} as unknown as Billing

const rateLimiter = setupRateLimiter(components as never)
/** The app's `ai.provenance`: off, until a test turns it on. */
const aiConfig: { billing: Billing, rateLimiter: typeof rateLimiter, provenance?: { name: string } } = { billing, rateLimiter }
const ai = setupAi(components as never, aiConfig)
const jobs = defineJobQueue(components as never, { ai })
const storage = setupStorage(components as never)

const appSchema = defineSchema({
  clips: defineTable({ files: v.array(v.string()), transcript: v.optional(v.string()) }),
})

type StepRef = FunctionReference<'action', 'internal'>
const save = makeFunctionReference<'mutation'>('clips:save')

const film = jobs.step({
  model: 'google/veo-3.1-fast',
  timeout: 4 * 60_000,
  args: { clipId: v.id('clips') },
  handler: async (ctx, { clipId }) => {
    const { video } = await generateVideo({ model: ctx.video(), prompt: 'A fox learns to fly', ...ctx.callSettings })
    const storageId = await ctx.storeMedia(video, { inputs: [clipId] })
    await ctx.runMutation(save, { clipId, storageId })
  },
})

const narrate = jobs.step({
  model: 'openai/gpt-4o-mini-tts',
  args: { clipId: v.id('clips') },
  handler: async (ctx, { clipId }) => {
    const { audio } = await generateSpeech({ model: ctx.speech(), text: 'Once there was a fox.', voice: 'alloy', ...ctx.callSettings })
    const storageId = await ctx.storeMedia(audio, { inputs: [clipId] })
    await ctx.runMutation(save, { clipId, storageId })
  },
})

const caption = jobs.step({
  args: { clipId: v.id('clips') },
  handler: async (ctx, { clipId }) => {
    const { text } = await transcribe({ model: ctx.transcription('openai/gpt-4o-mini-transcribe'), audio: TEST_SPEECH_WAV, ...ctx.callSettings })
    await ctx.runMutation(save, { clipId, transcript: text })
  },
})

/** What `keep` hands ctx.storeMedia: set by a test. */
let file: unknown
let inputs: unknown

const keep = jobs.step({
  model: 'google/veo-3.1-fast',
  args: { clipId: v.id('clips') },
  handler: async (ctx, { clipId }) => {
    const storageId = await ctx.storeMedia(file as never, inputs === undefined ? undefined : { inputs: inputs as never })
    await ctx.runMutation(save, { clipId, storageId })
  },
})

/** A step that names no model and asks for one. */
const unnamed = jobs.step({
  args: { clipId: v.id('clips') },
  handler: async (ctx) => {
    ctx.speech()
  },
})

const run = jobs.define({
  meter: false,
  args: { clipId: v.id('clips'), steps: v.array(v.string()) },
  handler: async (job, { clipId, steps }) => {
    for (const step of steps) await job.run(makeFunctionReference<'action'>(`clips:${step}`) as unknown as StepRef, { clipId })
  },
})

const create = mutationGeneric({
  args: { steps: v.array(v.string()) },
  handler: async (ctx, { steps }) => {
    const clipId = await ctx.db.insert('clips', { files: [] })
    const { jobId } = await jobs.enqueue(ctx, makeFunctionReference<'mutation'>('clips:run') as never, { clipId, steps })
    return { clipId, jobId }
  },
})
const saveClip = mutationGeneric({
  args: { clipId: v.id('clips'), storageId: v.optional(v.string()), transcript: v.optional(v.string()) },
  handler: async (ctx, { clipId, storageId, transcript }) => {
    const clip = (await ctx.db.get(clipId))!
    await ctx.db.patch(clipId, { files: storageId ? [...clip.files, storageId] : clip.files, ...(transcript ? { transcript } : {}) })
  },
})
const get = queryGeneric({ args: { id: v.id('clips') }, handler: async (ctx, { id }) => ctx.db.get(id) })
const provenanceOf = queryGeneric({ args: { storageId: v.string() }, handler: async (ctx, { storageId }) => ai.provenanceOf(ctx, storageId) })

const testing = {
  read: actionGeneric({
    args: { id: v.string() },
    handler: async (ctx, { id }) => {
      const blob = await ctx.storage.get(id as never)
      return blob ? { type: blob.type, size: blob.size, bytes: await blob.arrayBuffer() } : null
    },
  }),
  /** What the deployment's upload URL does with a file sent to it. */
  upload: actionGeneric({ args: { bytes: v.bytes(), type: v.string() }, handler: async (ctx, { bytes, type }) => ctx.storage.store(new Blob([bytes], { type })) }),
  record: queryGeneric({ args: { id: v.string() }, handler: async (ctx, { id }) => (await ctx.db.query('files').collect()).find(row => row.storageId === id) ?? null }),
  files: queryGeneric({ args: {}, handler: async ctx => ({ records: (await ctx.db.query('files').collect()).length, stored: (await ctx.db.system.query('_storage').collect()).length }) }),
}

const testApp = backendTest(appSchema, {
  './_generated/api.js': () => Promise.resolve({}),
  './jobs.js': () => Promise.resolve(jobs),
  './clips.js': () => Promise.resolve({ film, narrate, caption, keep, unnamed, run, create, save: saveClip, get, provenanceOf }),
  './storage.js': () => Promise.resolve(storage.api),
})
type App = ReturnType<typeof testApp>

type Ref<Kind extends 'query' | 'mutation' | 'action'> = FunctionReference<Kind, 'internal'>
const backend = (componentsGeneric() as unknown as { backend: Record<string, Record<string, unknown>> }).backend
const internals = <Kind extends 'query' | 'mutation' | 'action'>(module: string, name: string) => backend[module]![name] as Ref<Kind>

function appUnderTest(): App {
  const t = testApp()
  t.registerComponent('backend', componentKit.schema, { ...componentKit.modules, './components/backend/testing.ts': () => Promise.resolve(testing) })
  return t
}

const ref = {
  create: makeFunctionReference<'mutation', { steps: string[] }, { clipId: string, jobId: string }>('clips:create'),
  get: makeFunctionReference<'query', { id: string }, { files: string[], transcript?: string } | null>('clips:get'),
  getJob: makeFunctionReference<'query', { jobId: string }, Record<string, unknown> | null>('jobs:getJob'),
  provenanceOf: makeFunctionReference<'query', { storageId: string }, Record<string, unknown> | null>('clips:provenanceOf'),
  getFileUrl: makeFunctionReference<'query', { storageId: string }, string | null>('storage:getFileUrl'),
}

/** Run a job of these steps for a new person, and answer what is left of it. */
async function made(t: App, ...steps: string[]) {
  const person = await asUser(t)
  const { clipId, jobId } = await person.mutation(ref.create, { steps })
  await withoutJobSweep(() => t.finishAllScheduledFunctions(vi.runAllTimers, 500))
  const clip = (await t.query(ref.get, { id: clipId }))!
  const job = (await person.query(ref.getJob, { jobId }))!
  const row = await t.query(internals<'query'>('jobs', 'get'), { jobId }) as Record<string, unknown>
  return { person, clipId, jobId, clip, job, row }
}

const stored = (t: App, id: string) => t.action(internals<'action'>('testing', 'read'), { id }) as Promise<{ type: string, size: number, bytes: ArrayBuffer }>
const record = (t: App, id: string) => t.query(internals<'query'>('testing', 'record'), { id }) as Promise<Record<string, unknown>>
const files = (t: App) => t.query(internals<'query'>('testing', 'files'), {}) as Promise<{ records: number, stored: number }>

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  file = undefined
  inputs = undefined
  delete aiConfig.provenance
})

describe('a job that makes a clip', () => {
  test('films, narrates and transcribes through the gateway route, and counts what each call cost', async () => {
    const t = appUnderTest()
    const { clip, job, row } = await made(t, 'film', 'narrate', 'caption')
    expect(job).toMatchObject({ status: 'done' })
    expect(clip.files).toHaveLength(2)
    expect(clip.transcript).toBe(TEST_TRANSCRIPT)
    // $0.50 for the video, $0.002 for the speech and for the transcript each.
    expect(row.usage).toMatchObject({ usd: expect.closeTo(0.504, 6) })
  })

  test('keeps both files as the owner\'s, under the type their bytes say, with what made them', async () => {
    const t = appUnderTest()
    const { person, clip, clipId } = await made(t, 'film', 'narrate')
    const [video, speech] = clip.files as [string, string]
    expect(await stored(t, video)).toMatchObject({ type: 'video/mp4', size: TEST_VIDEO_MP4.length })
    expect(await stored(t, speech)).toMatchObject({ type: 'audio/wav', size: TEST_SPEECH_WAV.length })
    expect(await record(t, video)).toMatchObject({ workspaceId: person.workspaceId, holder: person.workspaceId, contentType: 'video/mp4', status: 'ready' })
    expect(await t.query(ref.provenanceOf, { storageId: video })).toEqual({ models: ['google/veo-3.1-fast'], finishedAt: expect.any(Number), inputs: [clipId] })
    expect(await t.query(ref.provenanceOf, { storageId: speech })).toMatchObject({ models: ['openai/gpt-4o-mini-tts'] })
    // The owner opens it, a stranger does not, and an export lists it.
    expect(await person.query(ref.getFileUrl, { storageId: video })).toMatch(/^https:/)
    expect(await (await asUser(t, { email: 'eve@example.com' })).query(ref.getFileUrl, { storageId: video })).toBeNull()
    const exported = await exportedAccount(t, backend as never, person.userId) as { files: Array<{ storageId: string }> }
    expect(exported.files.map(row => row.storageId).sort()).toEqual([video, speech].sort())
  })
})

describe('with provenance on', () => {
  const sign = () => {
    const { privateKey, certificate } = generateProvenanceCredentials('Panels')
    vi.stubEnv('PROVENANCE_PRIVATE_KEY', privateKey)
    vi.stubEnv('PROVENANCE_CERTIFICATE', certificate)
  }
  const logged = () => vi.mocked(console.warn).mock.calls.flat().join(' ')
  const bytesOf = async (t: App, id: string) => new Uint8Array((await stored(t, id)).bytes)

  beforeEach(() => {
    aiConfig.provenance = { name: 'Panels' }
  })

  test('the video and the speech say inside that a model made them, signed, each naming its own model', async () => {
    sign()
    const t = appUnderTest()
    const { clip, job } = await made(t, 'film', 'narrate')
    expect(job).toMatchObject({ status: 'done', provenance: { models: ['google/veo-3.1-fast', 'openai/gpt-4o-mini-tts'] } })
    for (const [i, model] of ['google/veo-3.1-fast', 'openai/gpt-4o-mini-tts'].entries()) {
      const bytes = await bytesOf(t, clip.files[i]!)
      expect(mediaWriterOf(bytes)!.hasManifest(bytes)).toBe(true)
      expect(Buffer.from(bytes).toString('latin1')).toContain(model)
      expect(Buffer.from(bytes).toString('latin1')).toContain('digitalsourcetype/trainedAlgorithmicMedia')
    }
    expect(await record(t, clip.files[0]!)).toMatchObject({ size: (await bytesOf(t, clip.files[0]!)).length })
  })

  test('a file that takes no mark, or is too large to rewrite, is kept as it is, and the log says so', async () => {
    sign()
    const t = appUnderTest()
    file = { uint8Array: Uint8Array.from([0x4F, 0x67, 0x67, 0x53, 0, 2, 0, 0]), mediaType: 'audio/ogg' }
    expect(await stored(t, (await made(t, 'keep')).clip.files[0]!)).toMatchObject({ size: 8 })
    expect(logged()).toContain('A generated audio/ogg was stored without content credentials')
    const large = new Uint8Array(13 * 1024 * 1024)
    large.set(TEST_VIDEO_MP4)
    file = large
    const sent = vi.fn(async (_url: string, init: { body: Uint8Array }) => Response.json({ storageId: await t.action(internals<'action'>('testing', 'upload'), { bytes: init.body.slice(0, 100).buffer, type: 'video/mp4' }) }))
    vi.stubGlobal('fetch', sent)
    await made(t, 'keep')
    expect(sent.mock.calls[0]![1].body).toHaveLength(large.length)
    expect(logged()).toContain('over 12 MB was stored without content credentials')
  })

  test('a file that breaks off is kept as it came: the model was paid for', async () => {
    sign()
    const t = appUnderTest()
    file = Uint8Array.from([...TEST_VIDEO_MP4.subarray(0, 24), 0, 0, 1, 0, 0x6D, 0x64, 0x61, 0x74])
    const { clip } = await made(t, 'keep')
    expect(await stored(t, clip.files[0]!)).toMatchObject({ size: 32, type: 'video/mp4' })
    expect(logged()).toContain('A generated video could not be signed')
  })

  test('without a key the file carries the source type alone', async () => {
    const t = appUnderTest()
    const bytes = await bytesOf(t, (await made(t, 'film')).clip.files[0]!)
    expect(mediaWriterOf(bytes)!.hasManifest(bytes)).toBe(false)
    expect(Buffer.from(bytes).toString('latin1')).toContain('trainedAlgorithmicMedia')
  })
})

describe('the file ctx.storeMedia takes', () => {
  test('is kept under the type the model named when its bytes say none, and under none when it named no audio or video', async () => {
    const t = appUnderTest()
    const pcm = Uint8Array.from([0, 1, 0, 2, 0, 1])
    file = { uint8Array: pcm, mediaType: 'audio/pcm' }
    expect(await stored(t, (await made(t, 'keep')).clip.files[0]!)).toMatchObject({ type: 'audio/pcm' })
    file = new Blob([pcm], { type: 'text/html' })
    expect(await stored(t, (await made(t, 'keep')).clip.files[0]!)).toMatchObject({ type: 'application/octet-stream' })
    file = pcm
    expect(await stored(t, (await made(t, 'keep')).clip.files[0]!)).toMatchObject({ type: 'application/octet-stream' })
  })

  test('is never a page or an image, whatever type it names', async () => {
    const t = appUnderTest()
    file = { uint8Array: new TextEncoder().encode('<script>alert(1)</script>'), mediaType: 'video/mp4' }
    const { clip, job, row } = await made(t, 'keep')
    expect(job).toMatchObject({ status: 'failed' })
    expect(row.lastError).toContain('ctx.storeMedia keeps video and audio, and this file is text/html')
    expect(clip.files).toEqual([])
    expect(await files(t)).toEqual({ records: 0, stored: 0 })
  })

  test('comes with inputs that are ids', async () => {
    const t = appUnderTest()
    file = TEST_VIDEO_MP4
    inputs = 'strip_1'
    expect((await made(t, 'keep')).row.lastError).toContain('ctx.storeMedia: `inputs` is a list')
    inputs = undefined
    file = 'a url'
    expect((await made(t, 'keep')).row.lastError).toContain('ctx.storeMedia takes the file the AI SDK returned')
  })
})

describe('a file over a function\'s argument limit', () => {
  /** A 9 MiB video, and the deployment's upload URL standing in for the platform's. */
  const large = new Uint8Array(9 * 1024 * 1024)
  large.set(TEST_VIDEO_MP4)

  const uploads = (t: App, answer?: () => Response) => {
    const fetch = vi.fn(async (_url: string, init: { body: Uint8Array, headers: Record<string, string> }) => answer?.()
      ?? Response.json({ storageId: await t.action(internals<'action'>('testing', 'upload'), { bytes: init.body.slice().buffer, type: init.headers['Content-Type']! }) }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  test('is sent to the storage bucket when the deployment names one', async () => {
    const t = appUnderTest()
    file = { uint8Array: large, mediaType: 'video/mp4' }
    const bucket = fakeBucket()
    const { clip } = await made(t, 'keep')
    const [[key, object]] = [...bucket.objects] as [[string, { bytes: Uint8Array, headers: Record<string, string> }]]
    expect(key).toMatch(/^files\//)
    expect(object.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-disposition': 'inline' })
    expect(object.bytes.byteLength).toBe(large.length)
    const record = await t.query(internals<'query'>('testing', 'record'), { id: clip.files[0]! })
    expect(record).toMatchObject({ objectKey: key, status: 'ready', contentType: 'video/mp4', size: large.length })
  })

  test('is sent to an upload URL of the component, and kept like any other', async () => {
    const t = appUnderTest()
    file = { uint8Array: large, mediaType: 'video/mp4' }
    const fetch = uploads(t)
    const { clip, person } = await made(t, 'keep')
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0]![0]).toContain('/api/storage/upload')
    expect(await stored(t, clip.files[0]!)).toMatchObject({ type: 'video/mp4', size: large.length })
    expect(await record(t, clip.files[0]!)).toMatchObject({ holder: person.workspaceId, size: large.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
  })

  test('is tried again when the storage does not answer', async () => {
    const t = appUnderTest()
    file = large
    let calls = 0
    const upload = uploads(t)
    const answering = upload.getMockImplementation()!
    upload.mockImplementation(async (url, init) => ++calls === 1 ? new Response(null, { status: 503 }) : await answering(url, init))
    const { clip, job } = await made(t, 'keep')
    expect(job).toMatchObject({ status: 'done' })
    expect(upload).toHaveBeenCalledTimes(2)
    expect(clip.files).toHaveLength(1)
  })

  test('is deleted when its owner was erased while it was sent', async () => {
    const t = appUnderTest()
    const storageId = await t.action(internals<'action'>('testing', 'upload'), { bytes: TEST_VIDEO_MP4.slice().buffer, type: 'video/mp4' }) as string
    await expect(t.action(internals<'action'>('ai', 'keepGeneratedUpload'), {
      storageId, size: TEST_VIDEO_MP4.length, sha256: 'a'.repeat(64), jobId: 'gone', models: [], inputs: [], sourceType: 'trainedAlgorithmicMedia',
    })).rejects.toThrow('was erased while its step ran')
    expect(await files(t)).toEqual({ records: 0, stored: 0 })
  })
})

test('a step that names no model says which one it lacks', async () => {
  const t = appUnderTest()
  expect((await made(t, 'unnamed')).row.lastError).toContain('ctx.speech(): no speech model to call')
})
