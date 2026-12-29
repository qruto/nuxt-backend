import { type EmbeddingModel, type LanguageModel, simulateReadableStream } from 'ai'
import { env } from './_generated/server'
import { localDeploymentRefusal } from './tryLocal'

/**
 * The try kit (`pnpm try`) with no AI gateway key: models that write three
 * prepared captions and draw three prepared pictures, a second or two each,
 * so a strip still waits in line, shows its progress, charges its credits and
 * announces itself. The writers' room's helper and script answer word by word
 * over the same time, and its library finds a note by the words it shares
 * with the question. Everything around the call is the app's own.
 *
 * They answer in the place the package keeps for a test's models
 * (`nuxt-backend.testDoubles`), which a call reaches only once no gateway
 * can serve it: with a key on the deployment, the real models draw. They
 * answer on the kit's local deployment alone (`localDeploymentRefusal`);
 * anywhere else a model with no key is refused, as it is without this file.
 *
 * The site's own file, like personas.ts: Panels, the template, has no such
 * models. scripts/sync-panels.mjs adds the import to the site's jobs.ts, and
 * the writers' room's files import it themselves.
 */

type Model = Extract<LanguageModel, { specificationVersion: 'v4' }>
type Prompt = Parameters<Model['doGenerate']>[0]['prompt']
type Embedder = Extract<EmbeddingModel, { specificationVersion: 'v4' }>

/** The second and the third caption of every strip; the first is its idea. */
const CAPTIONS = ['Then it gets complicated.', 'It all works out in the end.']

/** The pictures, one per caption: the kit's fixture panels (scripts/try/fixtures), as base64 PNG. */
export const PICTURES = [
  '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',
]

/** How long a call takes, in milliseconds: long enough to watch the strip's progress. */
const CALL_MS = 2_000

/** What the messages of one role say, a text each. */
function textsOf(prompt: Prompt, role: Prompt[number]['role']): string[] {
  return prompt.filter(message => message.role === role).map(({ content }) =>
    typeof content === 'string' ? content : content.flatMap(part => 'text' in part ? [part.text] : []).join(' '))
}

/** The text a prompt ends with: what follows its first `: `, an idea or a caption (strips.ts and script.ts write their prompts that way). */
function subjectOf(prompt: Prompt): string {
  const text = textsOf(prompt, 'user').join(' ')
  return text.slice(text.indexOf(': ') + 2)
}

/** The script: a line for each panel, the first one the idea. */
const scriptOf = (idea: string): string => [idea, ...CAPTIONS].map((line, index) => `${index + 1}. ${line}`).join('\n')

/**
 * The helper's answer: a plan around the last message, on the closest note
 * when the library had any (the package quotes them in a message of their
 * own, the closest first).
 */
function planOf(prompt: Prompt): string {
  const said = textsOf(prompt, 'user')
  const note = said.map(text => /<passage index="1" title="([^"]*)">/.exec(text)?.[1]).find(title => title !== undefined)
  const wish = said.findLast(text => !text.includes('<library>'))?.trim().slice(0, 120) ?? ''
  return [
    note === undefined ? 'Here is a start.' : `Your note "${note}" fits here, so I kept to it.`,
    `Premise: ${wish.replace(/[.!?]+$/, '')}.`,
    `Characters: ${note === undefined ? 'one who wants it, and one who is in the way' : 'the ones your note describes'}.`,
    'Punchline: the last panel turns the first one upside down.',
    'What should the second panel show?',
  ].join(' ')
}

/** What a model says word by word: the script when it is asked for numbered lines (script.ts), else the helper's plan (helper.ts). */
const spokenOf = (prompt: Prompt): string => textsOf(prompt, 'system').some(text => text.includes('numbered')) ? scriptOf(subjectOf(prompt)) : planOf(prompt)

/** What a model answers whole: a picture for the one that draws, `safe` for the one that checks a text or a photo, the captions for the one that writes. */
function answerOf(id: string, prompt: Prompt): Awaited<ReturnType<Model['doGenerate']>>['content'] {
  if (id.includes('llama-guard')) return [{ type: 'text', text: 'safe' }]
  const subject = subjectOf(prompt)
  if (!id.includes('image')) return [{ type: 'text', text: [subject, ...CAPTIONS].join('\n') }]
  const picture = PICTURES[CAPTIONS.indexOf(subject) + 1]!
  return [{ type: 'file', mediaType: 'image/png', data: { type: 'data', data: Uint8Array.from(atob(picture), char => char.charCodeAt(0)) } }]
}

const FINISH = {
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
  // Nothing was spent, and the Costs tab says so.
  providerMetadata: { gateway: { cost: '0' } },
}

/** The prepared model for an id, or nothing anywhere but the kit's local deployment. */
export function preparedModel(id: string, vars: Readonly<Record<string, string | undefined>> = env): Model | undefined {
  if (localDeploymentRefusal(vars)) return undefined
  return {
    specificationVersion: 'v4',
    provider: 'pnpm-try',
    modelId: id,
    supportedUrls: { '*/*': [/.*/] },
    doGenerate: async ({ prompt }) => {
      await new Promise(done => setTimeout(done, CALL_MS))
      return { content: answerOf(id, prompt), ...FINISH, warnings: [] }
    },
    doStream: async ({ prompt }) => {
      const words = spokenOf(prompt).match(/\S+\s*/g) ?? []
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 'text' },
            ...words.map(delta => ({ type: 'text-delta' as const, id: 'text', delta })),
            { type: 'text-end', id: 'text' },
            { type: 'finish', ...FINISH },
          ],
          initialDelayInMs: 0,
          chunkDelayInMs: Math.round(CALL_MS / words.length),
        }),
      }
    },
  }
}

/**
 * A text's vector: each of its words adds to the place its first five
 * letters hash to, so texts that share words ("whale", "whales") point the
 * same way, and one text always the same one. Words of three letters and
 * fewer say little and are left out. Of unit length, as models answer.
 */
function vectorOf(text: string, dimension: number): number[] {
  const vector = Array.from({ length: dimension }, () => 0)
  // A little of one direction for every text, so one without a word that counts has a vector too.
  vector[0] = 0.1
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
    let hash = 2166136261
    for (const char of word.slice(0, 5)) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619)
    vector[(hash >>> 0) % dimension]! += 1
  }
  const length = Math.hypot(...vector)
  return vector.map(value => value / length)
}

/** The prepared embedding model for an id, at the store's dimension, or nothing anywhere but the kit's local deployment. */
export function preparedEmbedding(id: string, dimension: number, vars: Readonly<Record<string, string | undefined>> = env): Embedder | undefined {
  if (localDeploymentRefusal(vars)) return undefined
  return {
    specificationVersion: 'v4',
    provider: 'pnpm-try',
    modelId: id,
    maxEmbeddingsPerCall: 100,
    supportsParallelCalls: true,
    doEmbed: async ({ values }) => ({
      embeddings: values.map(value => vectorOf(value, dimension)),
      usage: { tokens: 0 },
      providerMetadata: FINISH.providerMetadata,
      warnings: [],
    }),
  }
}

const DOUBLES = Symbol.for('nuxt-backend.testDoubles')
const shared = globalThis as Record<symbol, unknown>
shared[DOUBLES] = { model: preparedModel, embedding: preparedEmbedding, ...shared[DOUBLES] as object | undefined }
