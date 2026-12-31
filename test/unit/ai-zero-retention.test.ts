import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { embed, generateImage, generateSpeech, generateText } from 'ai'
import { meteredEmbeddingModel } from '../../src/convex/ai/embeddings'
import { meteredImageModel } from '../../src/convex/ai/images'
import { meteredSpeechModel } from '../../src/convex/ai/media'
import { createModeration } from '../../src/convex/ai/moderation'
import { type ModelCall, meteredModel, routeModel, routingOf } from '../../src/convex/ai/models'
import { TEST_SPEECH_WAV } from '../../src/convex/ai/test-models'

// `ai.zeroDataRetention`: what each gateway is asked, over the gateways' own
// provider packages and a stubbed fetch. The Convex AI Gateway takes `zdr`
// for text and embeddings and rejects it for media, which therefore goes
// through the Vercel AI Gateway or is refused.

const TEXT = 'openai/gpt-5-mini'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const kept = routingOf({ zeroDataRetention: true })

let calls: ModelCall[]
let sent: Array<{ url: string, body: Record<string, unknown> }>

/** Answer every request, to either gateway, in the shape its path asks for. */
function answers(url: string): Response {
  if (url.endsWith('/chat/completions')) return Response.json({ choices: [{ index: 0, message: { role: 'assistant', content: 'safe' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
  if (url.endsWith('/embeddings')) return Response.json({ data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 1 } })
  if (url.endsWith('/image-model')) return Response.json({ images: [PNG], warnings: [] })
  if (url.endsWith('/speech-model')) return Response.json({ audio: Buffer.from(TEST_SPEECH_WAV).toString('base64') })
  return Response.json({ content: [{ type: 'text', text: 'safe' }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] })
}

beforeEach(() => {
  calls = []
  sent = []
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://happy-otter-123.convex.cloud')
  vi.stubEnv('AI_GATEWAY_API_KEY', 'k')
  // The deployment's token, which only a Convex runtime answers.
  vi.stubGlobal('Convex', { asyncSyscall: async () => JSON.stringify('deployment-jwt') })
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)) })
    return answers(String(url))
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const text = (routing = kept, providerOptions = {}) => generateText({ model: meteredModel(routeModel(TEXT, undefined, routing), calls, routing), prompt: 'Hi', maxRetries: 0, providerOptions })

describe('ai.zeroDataRetention', () => {
  it('asks the Convex AI Gateway for endpoints that keep nothing, for text and embeddings', async () => {
    await text()
    await embed({ model: await meteredEmbeddingModel('openai/text-embedding-3-small', calls, { routing: kept }), value: 'Hi', maxRetries: 0 })
    expect(sent.map(({ url }) => new URL(url).host)).toEqual(['ai-gateway.convex.dev', 'ai-gateway.convex.dev'])
    expect(sent.map(({ body }) => body.provider)).toEqual([{ zdr: true }, { zdr: true }])
  })

  it('asks the Vercel AI Gateway the same, and lets no call lift it', async () => {
    await text(routingOf({ gateway: 'vercel', zeroDataRetention: true }), { gateway: { zeroDataRetention: false, tags: ['hi'] } })
    expect(sent[0]!.body.providerOptions).toEqual({ gateway: { zeroDataRetention: true, tags: ['hi'] } })
  })

  it('goes with a pinned region', async () => {
    await text(routingOf({ inferenceRegion: 'eu', zeroDataRetention: true }))
    expect(sent[0]!.body.providerOptions).toEqual({ gateway: { zeroDataRetention: true, inferenceRegion: { scope: 'zone', geoRegion: 'eu' } } })
  })

  it('takes media past the Convex AI Gateway, which has no such setting for it', async () => {
    await generateImage({ model: meteredImageModel('openai/gpt-image-2', calls, { routing: kept }), prompt: 'A fox', maxRetries: 0 })
    await generateSpeech({ model: meteredSpeechModel('openai/gpt-4o-mini-tts', calls, { routing: kept }), text: 'Hi', maxRetries: 0 })
    expect(sent.map(({ url }) => url)).toEqual([expect.stringMatching(/\/image-model$/), expect.stringMatching(/\/speech-model$/)])
    expect(sent.map(({ body }) => body.providerOptions)).toEqual([{ gateway: { zeroDataRetention: true } }, { gateway: { zeroDataRetention: true } }])
  })

  it('refuses media, before any request, where the Vercel AI Gateway is not in the order or has no key', async () => {
    const convex = routingOf({ gateway: 'convex', zeroDataRetention: true })
    const speak = (routing: typeof kept) => generateSpeech({ model: meteredSpeechModel('openai/gpt-4o-mini-tts', calls, { routing }), text: 'Hi', maxRetries: 0 })
    await expect(speak(convex)).rejects.toThrow(/takes no zeroDataRetention.*names no 'vercel'/)
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    await expect(speak(kept)).rejects.toThrow(/goes through the Vercel AI Gateway.*AI_GATEWAY_API_KEY is not set/)
    expect(sent).toEqual([])
  })

  it('covers the safety classifier', async () => {
    const { moderate } = createModeration({ routing: kept }, undefined, vi.fn(async () => {}))
    expect(await moderate({ auth: { getUserIdentity: async () => null } } as never, { text: 'A fox' })).toMatchObject({ flagged: false })
    expect(sent.map(({ body }) => body.provider)).toEqual([{ zdr: true }])
  })

  it('asks nothing of a gateway without the setting, and refuses one that is no boolean', async () => {
    await text(routingOf({}))
    expect(sent[0]!.body).not.toHaveProperty('provider')
    expect(routingOf({ zeroDataRetention: false })).toEqual({ gateways: ['convex', 'vercel'] })
    expect(() => routingOf({ zeroDataRetention: 'yes' as never })).toThrow(/use true or false, not "yes"/)
  })
})
