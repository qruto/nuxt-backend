import type { MeteredModel } from './config.js'
import { installTestDoubles } from './doubles.js'
import type { SpeechModelObject, TranscriptionModelObject, VideoModelObject } from './media.js'

// The model every `provider/model` id gets under `nuxt-backend/test`: a mock
// from the AI SDK's own test entry (`ai/test`) that repeats the prompt and
// reports a fixed cost in the shape the AI Gateway reports it, so a test of a
// metered action settles through the path a live call does, with no key and
// no network. A safety classifier's id (Llama Guard, a safeguard model) gets
// a classifier instead, so `ai.requireSafe` passes or refuses on purpose,
// from a marker in the text or in an image's bytes, and
// an image model's id (`google/gemini-2.5-flash-image`, `openai/gpt-image-1`)
// answers with a PNG beside the text, so a step that stores the image runs.
// `ctx.video()`, `ctx.speech()` and `ctx.transcription()` answer with a tiny
// MP4, a short silence and a sentence.
// Development and production never load it: it is installed by
// `backendTest` and by nothing else.

/** What a call through the mock costs, in US dollars. */
export const TEST_MODEL_USD = 0.001

/** The AI SDK and its test entry, when they are installed: an app that never names a model has neither. */
const sdk = await Promise.all([import('ai'), import('ai/test')]).then(([ai, test]) => ({ simulateReadableStream: ai.simulateReadableStream, MockLanguageModelV4: test.MockLanguageModelV4, MockEmbeddingModelV4: test.MockEmbeddingModelV4, MockImageModelV4: test.MockImageModelV4, MockVideoModelV4: test.MockVideoModelV4, MockSpeechModelV4: test.MockSpeechModelV4, MockTranscriptionModelV4: test.MockTranscriptionModelV4 }), () => null)

/** The text of the last user message of a prompt: what the mock repeats. */
function lastUserText(prompt: Parameters<MeteredModel['doGenerate']>[0]['prompt']): string {
  const user = [...prompt].reverse().find(message => message.role === 'user')
  const content = user?.content as unknown
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.flatMap(part => part && typeof part === 'object' && 'text' in part ? [String(part.text)] : []).join(' ') : ''
}

/** What text carries for the mock safety classifier to flag it: `unsafe` and `S1`. Anything else is `safe`. */
export const TEST_UNSAFE_MARKER = '[[unsafe]]'

/** The markers the mock classifier reads: `[[unsafe]]`, or `[[unsafe:S7]]` with its codes (`fixtures.unsafe('S7')`). */
const CLASSIFIER_MARKER = /\[\[unsafe(?::(S\d{1,2}(?:,S\d{1,2})*))?\]\]/

/** Bytes as text, so a marker inside an image is found. */
export const latin1 = (bytes: Uint8Array): string => {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return text
}

/** The bytes of a file part of a prompt, as text: raw bytes, or base64. A file by URL is not read. */
function fileText(part: { data?: unknown }): string {
  const data = (part.data && typeof part.data === 'object' && 'type' in part.data ? (part.data as { type: string, data?: unknown }).type === 'data' ? (part.data as { data?: unknown }).data : undefined : part.data)
  if (data instanceof Uint8Array) return latin1(data)
  if (typeof data !== 'string') return ''
  try {
    return latin1(Uint8Array.from(atob(data), char => char.charCodeAt(0)))
  }
  catch {
    return data
  }
}

/** What the last user message of a prompt holds for the classifier: its text, and its images' bytes as text. */
function lastUserContent(prompt: Parameters<MeteredModel['doGenerate']>[0]['prompt']): string {
  const user = [...prompt].reverse().find(message => message.role === 'user')
  const content = user?.content as unknown
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    if (!part || typeof part !== 'object') return ''
    if ('text' in part) return String(part.text)
    return (part as { type?: unknown }).type === 'file' || (part as { type?: unknown }).type === 'image' ? fileText(part as { data?: unknown }) : ''
  }).join(' ')
}

/** How the mock classifier answers, as Llama Guard does: `safe`, or `unsafe` and the codes a marker asks for (`S1` for `[[unsafe]]`). */
function classifierAnswer(content: string): string {
  const marker = CLASSIFIER_MARKER.exec(content)
  if (!marker) return 'safe'
  return `unsafe\n${marker[1] ?? 'S1'}`
}

/** Whether an id names a safety classifier: Llama Guard, or a policy-following safeguard model. */
const isClassifier = (modelId: string): boolean => /llama-guard|safeguard/i.test(modelId)

/** Whether an id names a model that draws: its name says image (Gemini's and OpenAI's image models, Imagen), DALL·E or FLUX. */
const isImageModel = (modelId: string): boolean => /image|dall-e|flux/i.test(modelId)

/**
 * The picture the mock image model answers with: a valid 64 × 64 PNG, the
 * same bytes every time, so a test can store it, sniff its type, sign it and
 * have it checked (Azure takes no image under 50 px a side).
 */
export const TEST_IMAGE_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsGtkNJPbwQi+hcEKLNXzWgQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQELgs3Y7FpecoMbgAAAABJRU5ErkJggg=='), char => char.charCodeAt(0))

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
}

/**
 * The mock for a model id: it answers with the prompt it was given, and a
 * fixed cost. A safety classifier's id answers as Llama Guard does: `safe`,
 * or `unsafe` and `S1` for content that carries {@link TEST_UNSAFE_MARKER},
 * or the codes `fixtures.unsafe('S7')` names, in its text or an image's
 * bytes. An image model's id adds {@link TEST_IMAGE_PNG} as a generated file.
 */
export function testModel(modelId: string): MeteredModel {
  if (!sdk) throw new Error('[nuxt-backend/test] A model call under test needs the AI SDK: install it with `pnpm add ai`.')
  const answer = isClassifier(modelId)
    ? (prompt: Parameters<MeteredModel['doGenerate']>[0]['prompt']) => classifierAnswer(lastUserContent(prompt))
    : (prompt: Parameters<MeteredModel['doGenerate']>[0]['prompt']) => `Test reply to: ${lastUserText(prompt) || 'an empty prompt'}`
  const providerMetadata = { gateway: { cost: String(TEST_MODEL_USD) } }
  const finishReason = { unified: 'stop', raw: 'stop' } as const
  const files = isImageModel(modelId) ? [{ type: 'file' as const, mediaType: 'image/png', data: { type: 'data' as const, data: TEST_IMAGE_PNG } }] : []
  return new sdk.MockLanguageModelV4({
    provider: 'test',
    modelId,
    doGenerate: async ({ prompt }) => ({ content: [...files, { type: 'text', text: answer(prompt) }], finishReason, usage, providerMetadata, warnings: [] }),
    doStream: async ({ prompt }) => ({
      stream: sdk.simulateReadableStream({
        chunks: [
          { type: 'stream-start', warnings: [] },
          ...files,
          { type: 'text-start', id: 'text' },
          ...(answer(prompt).match(/\S+\s*/g) ?? []).map(delta => ({ type: 'text-delta' as const, id: 'text', delta })),
          { type: 'text-end', id: 'text' },
          { type: 'finish', finishReason, usage, providerMetadata },
        ],
        initialDelayInMs: null,
        chunkDelayInMs: null,
      }),
    }),
  }) as unknown as MeteredModel
}

/** What embedding one text through the mock costs, in US dollars. */
const TEST_EMBEDDING_USD = 0.00001

/**
 * The same text's vector, every time: each word lands in a bucket by its
 * hash, so texts that share words point the same way and a test's search
 * finds the document it added. Unit length, as embedding models answer.
 */
function testEmbedding(text: string, dimension: number): number[] {
  const vector = Array.from({ length: dimension }, () => 0)
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let hash = 2166136261
    for (const char of word) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619)
    vector[(hash >>> 0) % dimension]! += 1
  }
  const length = Math.hypot(...vector)
  // A text with no words points one fixed way.
  if (length === 0) vector[0] = 1
  return length === 0 ? vector : vector.map(value => value / length)
}

/** The mock embedding model for an id: {@link testEmbedding}'s vectors, at the store's dimension, with a fixed cost. */
export function testEmbeddingModel(modelId: string, dimension = 1536) {
  if (!sdk) throw new Error('[nuxt-backend/test] An embedding under test needs the AI SDK: install it with `pnpm add ai`.')
  return new sdk.MockEmbeddingModelV4({
    provider: 'test',
    modelId,
    doEmbed: async ({ values }) => ({
      embeddings: values.map(value => testEmbedding(value, dimension)),
      usage: { tokens: values.reduce((sum, value) => sum + value.split(/\s+/).length, 0) },
      providerMetadata: { gateway: { cost: String(TEST_EMBEDDING_USD * values.length) } },
      warnings: [],
    }),
  })
}

/** What one image through the mock image model costs, in US dollars. */
const TEST_IMAGE_USD = 0.04

/**
 * The mock image model for an id (`ctx.image()`): {@link TEST_IMAGE_PNG} for
 * each image asked for, with its tokens and a fixed cost per image.
 */
function testImageModel(modelId: string) {
  if (!sdk) throw new Error('[nuxt-backend/test] An image model under test needs the AI SDK: install it with `pnpm add ai`.')
  return new sdk.MockImageModelV4({
    provider: 'test',
    modelId,
    maxImagesPerCall: 1,
    doGenerate: async ({ n }) => ({
      images: Array.from({ length: n }, () => TEST_IMAGE_PNG),
      warnings: [],
      usage: { inputTokens: 10, outputTokens: 100 * n, totalTokens: 10 + 100 * n },
      providerMetadata: { gateway: { images: [], cost: String(TEST_IMAGE_USD * n) } },
      response: { timestamp: new Date(0), modelId, headers: undefined },
    }),
  })
}

/** What a call through the mock video model costs, in US dollars. */
const TEST_VIDEO_USD = 0.5

/** What a call through the mock speech and transcription models costs, in US dollars. */
const TEST_AUDIO_USD = 0.002

/** The video the mock answers with: an MP4's header and an empty body, the same bytes every time, so a test can store it and have its type read. */
export const TEST_VIDEO_MP4 = Uint8Array.from(atob('AAAAGGZ0eXBpc29tAAACAGlzb21tcDQyAAAACG1kYXQ='), char => char.charCodeAt(0))

/** The speech the mock answers with: 0.01 s of silence as a valid WAV, 8 bits at 8 kHz. */
export const TEST_SPEECH_WAV = Uint8Array.from([...atob('UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAAA=')].map(char => char.charCodeAt(0)).concat(Array.from({ length: 80 }, () => 128)))

/** What the mock transcription model hears in any recording. */
export const TEST_TRANSCRIPT = 'Test transcript'

/** What each of these mocks answers beside what it made. */
const mockAnswer = (modelId: string, usd: number) => ({
  warnings: [],
  providerMetadata: { gateway: { cost: String(usd) } },
  response: { timestamp: new Date(0), modelId, headers: undefined },
})

/** The mock video model for an id (`ctx.video()`): {@link TEST_VIDEO_MP4} for each video asked for, at a fixed cost. */
function testVideoModel(modelId: string): VideoModelObject {
  return new sdk!.MockVideoModelV4({
    provider: 'test',
    modelId,
    doGenerate: async ({ n }) => ({ videos: Array.from({ length: n }, () => ({ type: 'binary' as const, data: TEST_VIDEO_MP4, mediaType: 'video/mp4' })), ...mockAnswer(modelId, TEST_VIDEO_USD * n) }),
  })
}

/** The mock text-to-speech model for an id (`ctx.speech()`): {@link TEST_SPEECH_WAV}, whatever the text. */
function testSpeechModel(modelId: string): SpeechModelObject {
  return new sdk!.MockSpeechModelV4({ provider: 'test', modelId, doGenerate: async () => ({ audio: TEST_SPEECH_WAV, ...mockAnswer(modelId, TEST_AUDIO_USD) }) })
}

/** The mock speech-to-text model for an id (`ctx.transcription()`): {@link TEST_TRANSCRIPT}, whatever the recording. */
function testTranscriptionModel(modelId: string): TranscriptionModelObject {
  return new sdk!.MockTranscriptionModelV4({
    provider: 'test',
    modelId,
    doGenerate: async () => ({ text: TEST_TRANSCRIPT, segments: [], language: 'en', durationInSeconds: 1, ...mockAnswer(modelId, TEST_AUDIO_USD) }),
  })
}

/**
 * Answer every `provider/model` id with {@link testModel} where no key or
 * gateway does, in this process (`./doubles.ts`).
 */
export function installTestModels(): void {
  if (!sdk) return
  installTestDoubles({ model: testModel, embedding: testEmbeddingModel, image: testImageModel, video: testVideoModel, speech: testSpeechModel, transcription: testTranscriptionModel })
}
