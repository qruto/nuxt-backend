import type { AiEmbeddingModel, AiModel } from 'nuxt-backend/ai'

// The models of this app, answering in the deployment itself: no key, no
// network, and the AI SDK's own calls around them.

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const finishReason = { unified: 'stop', raw: 'stop' }
const parts = [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 'text' },
  { type: 'text-delta', id: 'text', delta: 'Hello ' },
  { type: 'text-delta', id: 'text', delta: 'back.' },
  { type: 'text-end', id: 'text' },
  { type: 'finish', finishReason, usage },
]

export const model = {
  specificationVersion: 'v4',
  provider: 'fixture',
  modelId: 'fixture',
  supportedUrls: {},
  doGenerate: async () => ({ content: [{ type: 'text', text: 'Hello back.' }], finishReason, usage, warnings: [] }),
  doStream: async () => ({
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part)
        controller.close()
      },
    }),
  }),
} as unknown as AiModel

/** Two directions: a text that names the office, and any other. */
export const DIMENSION = 128
export const embedding = {
  specificationVersion: 'v4',
  provider: 'fixture',
  modelId: 'fixture-embedding',
  maxEmbeddingsPerCall: 100,
  supportsParallelCalls: false,
  doEmbed: async ({ values }: { values: string[] }) => ({
    embeddings: values.map(value => Array.from({ length: DIMENSION }, (_, index) => index === (/office/i.test(value) ? 0 : 1) ? 1 : 0)),
    usage: { tokens: values.length },
    warnings: [],
  }),
} as unknown as AiEmbeddingModel
