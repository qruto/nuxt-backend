import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { experimental_generateVideo as generateVideo, generateSpeech, transcribe } from 'ai'
import { MockSpeechModelV4, MockTranscriptionModelV4, MockVideoModelV4 } from 'ai/test'
import { installTestDoubles, testDoubles } from '../../src/convex/ai/doubles'
import { classifyStepError } from '../../src/convex/ai/job-errors'
import { meteredSpeechModel, meteredTranscriptionModel, meteredVideoModel, type VideoModelObject } from '../../src/convex/ai/media'
import { type ModelCall, routingOf } from '../../src/convex/ai/models'
import { TEST_SPEECH_WAV, TEST_VIDEO_MP4 } from '../../src/convex/ai/test-models'

// ctx.video(), ctx.speech() and ctx.transcription() without a job around
// them: which gateway each id goes to, over the gateways' own provider
// packages and a stubbed fetch, and what each call leaves in the run's
// record. The job they run in is test/convex-component/media.test.ts.

const VIDEO = 'google/veo-3.1-fast'
const SPEECH = 'openai/gpt-4o-mini-tts'
const TRANSCRIPTION = 'openai/gpt-4o-mini-transcribe'
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const cost = { gateway: { cost: '0.25' } }
const answer = (modelId: string) => ({ warnings: [], response: { timestamp: new Date(0), modelId, headers: undefined } })

/** The requests a test's calls sent, each answered by `respond`. */
function stubFetch(respond: (url: string, body: string) => Response) {
  const sent: Array<{ url: string, headers: Headers, body: string }> = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    const body = typeof init.body === 'string' ? init.body : ''
    sent.push({ url: String(url), headers: new Headers(init.headers), body })
    return respond(String(url), body)
  })
  return sent
}

const doubles = testDoubles()
let calls: ModelCall[]

beforeEach(() => {
  calls = []
  vi.stubEnv('CONVEX_CLOUD_URL', '')
  vi.stubEnv('AI_GATEWAY_API_KEY', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  installTestDoubles({ video: doubles.video, speech: doubles.speech, transcription: doubles.transcription })
})

const routing = routingOf({})

describe('through the Vercel AI Gateway', () => {
  beforeEach(() => vi.stubEnv('AI_GATEWAY_API_KEY', 'k'))

  it('makes a video, waiting for it in one call, and records what it cost', async () => {
    const sent = stubFetch(() => new Response(`data: ${JSON.stringify({ type: 'result', videos: [{ type: 'base64', data: base64(TEST_VIDEO_MP4), mediaType: 'video/mp4' }], providerMetadata: cost })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
    const { video } = await generateVideo({ model: meteredVideoModel(VIDEO, calls, { routing }), prompt: 'A fox', aspectRatio: '16:9', duration: 4, maxRetries: 0 })
    expect(video.uint8Array).toEqual(TEST_VIDEO_MP4)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toMatch(/\/video-model$/)
    expect(sent[0]!.headers.get('authorization')).toBe('Bearer k')
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ prompt: 'A fox', aspectRatio: '16:9', duration: 4 })
    expect(calls).toEqual([{ model: VIDEO, kind: 'video', state: 'finished', usd: 0.25, usage: { model: VIDEO, input: 0, output: 0 }, uncounted: true, finishReason: 'stop' }])
  })

  it('speaks a text and writes down a recording, on a runtime without Buffer, as Convex\'s is', async () => {
    const audio = base64(TEST_SPEECH_WAV)
    // Gone until each request is sent: Node 24's own `Response` needs the global.
    const { Buffer: nodeBuffer } = globalThis
    void new Response()
    const sent = stubFetch((url) => {
      vi.stubGlobal('Buffer', nodeBuffer)
      return Response.json(url.endsWith('/speech-model') ? { audio, usage: { inputTokens: 5, outputTokens: 40 }, providerMetadata: cost } : { text: 'Once there was a fox.', providerMetadata: cost })
    })
    vi.stubGlobal('Buffer', undefined)
    const speech = await generateSpeech({ model: meteredSpeechModel(SPEECH, calls, { routing }), text: 'Once there was a fox.', voice: 'alloy', maxRetries: 0 })
    const recording = speech.audio.uint8Array
    vi.stubGlobal('Buffer', undefined)
    const written = await transcribe({ model: meteredTranscriptionModel(TRANSCRIPTION, calls, { routing }), audio: recording, maxRetries: 0 })
    expect(written.text).toBe('Once there was a fox.')
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ text: 'Once there was a fox.', voice: 'alloy' })
    expect(JSON.parse(sent[1]!.body)).toMatchObject({ audio, mediaType: 'audio/wav' })
    expect(calls).toEqual([
      expect.objectContaining({ model: SPEECH, kind: 'speech', state: 'finished', usd: 0.25, usage: { model: SPEECH, input: 5, output: 40 } }),
      expect.objectContaining({ model: TRANSCRIPTION, kind: 'transcription', state: 'finished', usd: 0.25 }),
    ])
    expect(calls[0]).not.toHaveProperty('uncounted')
  })

  it('pins the region the app asks for', async () => {
    const sent = stubFetch(() => Response.json({ audio: base64(TEST_SPEECH_WAV), providerMetadata: cost }))
    await generateSpeech({ model: meteredSpeechModel(SPEECH, calls, { routing: routingOf({ inferenceRegion: 'eu' }) }), text: 'Hi', maxRetries: 0 }).catch(() => undefined)
    expect(JSON.parse(sent[0]!.body).providerOptions).toMatchObject({ gateway: { inferenceRegion: { scope: 'zone', geoRegion: 'eu' } } })
  })
})

describe('through the Convex AI Gateway', () => {
  beforeEach(() => {
    vi.stubEnv('CONVEX_CLOUD_URL', 'https://happy-otter-123.convex.cloud')
    // The deployment's token, which only a Convex runtime answers: the package and the gateway's provider both ask it.
    vi.stubGlobal('Convex', { asyncSyscall: async () => JSON.stringify('deployment-jwt') })
  })

  it('makes a video, one a call, with the cost the gateway reports', async () => {
    const sent = stubFetch(() => Response.json({ data: [{ b64_json: base64(TEST_VIDEO_MP4), media_type: 'video/mp4' }], usage: { cost: 0.1 } }))
    const { videos } = await generateVideo({ model: meteredVideoModel(VIDEO, calls, { routing }), prompt: 'A fox', n: 2, maxRetries: 0 })
    expect(videos).toHaveLength(2)
    expect(sent.map(request => request.url)).toEqual([expect.stringMatching(/\/videos\/generations$/), expect.stringMatching(/\/videos\/generations$/)])
    expect(sent[0]!.headers.get('authorization')).toBe('Bearer deployment-jwt')
    expect(calls.map(call => call.usd)).toEqual([0.1, 0.1])
  })

  it('speaks a text, whose cost it does not report', async () => {
    stubFetch(() => new Response(TEST_SPEECH_WAV.slice(), { headers: { 'content-type': 'audio/mpeg' } }))
    const { audio } = await generateSpeech({ model: meteredSpeechModel(SPEECH, calls, { routing }), text: 'Hi', voice: 'alloy', maxRetries: 0 })
    expect(audio.uint8Array).toEqual(TEST_SPEECH_WAV)
    expect(calls).toEqual([expect.objectContaining({ state: 'finished', usd: undefined, uncounted: true })])
  })

  it('writes down a recording', async () => {
    const sent = stubFetch(() => Response.json({ text: 'Once there was a fox.', usage: { cost: 0.003 } }))
    const { text } = await transcribe({ model: meteredTranscriptionModel(TRANSCRIPTION, calls, { routing }), audio: TEST_SPEECH_WAV, maxRetries: 0 })
    expect(text).toBe('Once there was a fox.')
    expect(sent[0]!.url).toMatch(/\/audio\/transcriptions$/)
    expect(calls).toEqual([expect.objectContaining({ kind: 'transcription', state: 'finished', usd: 0.003 })])
  })
})

describe('where nothing answers an id', () => {
  it('refuses the call with what to set, and records it once', async () => {
    installTestDoubles({ video: undefined, speech: undefined, transcription: undefined })
    await expect(generateVideo({ model: meteredVideoModel(VIDEO, calls, { routing }), prompt: 'A fox', maxRetries: 0 })).rejects.toThrow('AI_GATEWAY_API_KEY')
    await expect(generateSpeech({ model: meteredSpeechModel(SPEECH, calls, { routing }), text: 'Hi', maxRetries: 0 })).rejects.toThrow('AI_GATEWAY_API_KEY')
    await expect(transcribe({ model: meteredTranscriptionModel(TRANSCRIPTION, calls, { routing }), audio: TEST_SPEECH_WAV, maxRetries: 0 })).rejects.toThrow('AI_GATEWAY_API_KEY')
    expect(calls.map(call => [call.kind, call.state])).toEqual([['video', 'refused'], ['speech', 'refused'], ['transcription', 'refused']])
  })
})

describe('an answer that holds nothing', () => {
  it.each([
    ['speech', () => generateSpeech({ model: meteredSpeechModel(new MockSpeechModelV4({ doGenerate: async () => ({ audio: new Uint8Array(), ...answer(SPEECH) }) }), calls, { routing }), text: 'Hi', maxRetries: 0 })],
    ['transcription', () => transcribe({ model: meteredTranscriptionModel(new MockTranscriptionModelV4({ doGenerate: async () => ({ text: null as never, segments: [], language: undefined, durationInSeconds: 1, ...answer(TRANSCRIPTION) }) }), calls, { routing }), audio: TEST_SPEECH_WAV, maxRetries: 0 })],
    ['video', () => generateVideo({ model: meteredVideoModel(new MockVideoModelV4({ doGenerate: async () => ({ videos: [], ...answer(VIDEO) }) }), calls, { routing }), prompt: 'A fox', maxRetries: 0 })],
  ])('is an empty one, tried once more: %s', async (kind, make) => {
    const error = await make().then(() => null, (thrown: unknown) => thrown)
    expect(calls).toEqual([expect.objectContaining({ kind, state: 'finished', finishReason: `no-${kind}` })])
    expect(classifyStepError(error, calls)).toEqual({ kind: 'empty' })
  })

  it('is a silent recording\'s transcript all the same', async () => {
    const silent = new MockTranscriptionModelV4({ doGenerate: async () => ({ text: '', segments: [], language: undefined, durationInSeconds: 1, ...answer(TRANSCRIPTION) }) })
    const { text } = await transcribe({ model: meteredTranscriptionModel(silent, calls, { routing }), audio: TEST_SPEECH_WAV, maxRetries: 0 })
    expect(text).toBe('')
    expect(calls).toEqual([expect.objectContaining({ state: 'finished', finishReason: 'stop' })])
  })

  it('is a refusal of the content when the provider\'s safety filter emptied it', async () => {
    const model = new MockVideoModelV4({ doGenerate: async () => ({ videos: [], providerMetadata: { google: { videos: [], raiFilteredReason: ['Blocked for safety.'] } }, ...answer(VIDEO) }) })
    const error = await generateVideo({ model: meteredVideoModel(model, calls, { routing }), prompt: 'A fox', maxRetries: 0 }).catch((thrown: unknown) => thrown)
    expect(calls).toEqual([expect.objectContaining({ finishReason: 'content-filter' })])
    expect(classifyStepError(error, calls)).toEqual({ kind: 'blocked' })
  })
})

describe('a provider that is asked after its video until it is ready', () => {
  type Status = Awaited<ReturnType<NonNullable<VideoModelObject['doStatus']>>>
  /** A model object of the app's own, with its operation's answers in order. */
  const provider = (...statuses: Array<Partial<Status> & { status: string }>) => ({
    specificationVersion: 'v4',
    provider: 'fal',
    modelId: 'fal-ai/veo3',
    maxVideosPerCall: 1,
    doStart: vi.fn(async () => ({ operation: { id: 'op_1' }, ...answer('fal-ai/veo3') })),
    doStatus: vi.fn(async () => ({ ...answer('fal-ai/veo3'), ...statuses.shift() })),
  }) as unknown as VideoModelObject
  const make = (model: VideoModelObject, signal?: AbortSignal) => generateVideo({ model: meteredVideoModel(model, calls, { routing, signal }), prompt: 'A fox', maxRetries: 0, poll: { intervalMs: 1, timeoutMs: 1000 } })

  it('is one call, finished with its last answer', async () => {
    const { video } = await make(provider({ status: 'pending' }, { status: 'completed', videos: [{ type: 'binary', data: TEST_VIDEO_MP4, mediaType: 'video/mp4' }], providerMetadata: cost }))
    expect(video.uint8Array).toEqual(TEST_VIDEO_MP4)
    expect(calls).toEqual([expect.objectContaining({ model: 'fal-ai/veo3', kind: 'video', state: 'finished', usd: 0.25, finishReason: 'stop' })])
  })

  it('fails with the provider\'s reason, a refused content as a block', async () => {
    const error = await make(provider({ status: 'error', error: 'Rejected by the safety system.' })).catch((thrown: unknown) => thrown)
    expect(calls).toEqual([expect.objectContaining({ state: 'failed', finishReason: 'content-filter' })])
    expect(classifyStepError(error, calls)).toEqual({ kind: 'blocked' })
  })

  it('stays open, its cost never reported, when the step\'s time runs out first', async () => {
    const deadline = new AbortController()
    const model = provider({ status: 'pending' })
    vi.mocked(model.doStatus!).mockImplementation(async ({ abortSignal }) => {
      deadline.abort(new Error('The step timed out after 180s.'))
      abortSignal!.throwIfAborted()
      throw new Error('unreachable')
    })
    await expect(make(model, deadline.signal)).rejects.toThrow('timed out')
    expect(calls).toEqual([expect.objectContaining({ state: 'open' })])
  })
})
