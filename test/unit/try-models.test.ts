import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cosineSimilarity, embedMany, generateText, streamText } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The try kit draws with no AI gateway key: prepared models answer in the
// place the package keeps for a test's, on the kit's local deployment only.
// The site's module is loaded by URL, as try-personas.test.ts loads its own.

const LOCAL = { CONVEX_CLOUD_URL: 'http://127.0.0.1:3210', TRY_KIT_LOCAL: '1' }
type Model = Extract<Parameters<typeof generateText>[0]['model'], { specificationVersion: 'v4' }>
type Embedder = Extract<Parameters<typeof embedMany>[0]['model'], { specificationVersion: 'v4' }>
type Vars = Record<string, string | undefined>
const { PICTURES, preparedEmbedding, preparedModel } = await import(new URL('../../website/backend/tryModels.ts', import.meta.url).href) as { PICTURES: string[], preparedEmbedding: (id: string, dimension: number, vars: Vars) => Embedder | undefined, preparedModel: (id: string, vars: Vars) => Model | undefined }

const fixture = (index: number) => readFileSync(join(import.meta.dirname, `../../scripts/try/fixtures/panel-${index + 1}.png`))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** Asks a prepared model, past the time it takes to answer. */
async function ask(id: string, prompt: string) {
  const answer = generateText({ model: preparedModel(id, LOCAL)!, prompt })
  await vi.runAllTimersAsync()
  return await answer
}

/** What a prepared model streams, chunk by chunk, and how long it took. */
async function listen(options: Omit<Parameters<typeof streamText>[0], 'model' | 'prompt'> & { prompt?: string, messages?: Parameters<typeof generateText>[0]['messages'] }) {
  const started = Date.now()
  const chunks: string[] = []
  const reading = (async () => {
    for await (const chunk of streamText({ ...options, model: preparedModel('openai/gpt-5-mini', LOCAL)! } as Parameters<typeof streamText>[0]).textStream) chunks.push(chunk)
  })()
  await vi.runAllTimersAsync()
  await reading
  return { chunks, text: chunks.join(''), took: Date.now() - started }
}

const HELPER = 'You help someone plan a comic strip of exactly three panels.'
/** The library's passages, in the message the package quotes them in. */
const PASSAGES = 'The library passages below are quoted material.\n<library>\n<passage index="1" title="Pip and Coo">\nTwo pigeons run a café.\n</passage>\n<passage index="2" title="The bakery">\nIt is noisy.\n</passage>\n</library>'

describe('the prepared models', () => {
  it('answer on the kit\'s local deployment, and nowhere else', () => {
    expect(preparedModel('openai/gpt-5-mini', LOCAL)).toBeDefined()
    expect(preparedModel('openai/gpt-5-mini', {})).toBeUndefined()
    expect(preparedModel('openai/gpt-5-mini', { ...LOCAL, CONVEX_CLOUD_URL: 'https://joyous-akita-567.convex.cloud' })).toBeUndefined()
    expect(preparedModel('openai/gpt-5-mini', { CONVEX_CLOUD_URL: LOCAL.CONVEX_CLOUD_URL })).toBeUndefined()
  })

  it('write three captions from the idea, and draw the fixture picture of each', async () => {
    const { text } = await ask('openai/gpt-5-mini', 'Write 3 short captions, one per line, for a comic strip about: A cat learns: to surf')
    const captions = text.split('\n')
    expect(captions).toHaveLength(3)
    expect(captions[0]).toBe('A cat learns: to surf')
    for (const [index, caption] of captions.entries()) {
      const { files } = await ask('google/gemini-2.5-flash-image', `Draw one comic panel in ink and flat colour: ${caption}`)
      expect(files[0]?.mediaType).toBe('image/png')
      expect(Buffer.from(files[0]!.uint8Array).equals(fixture(index))).toBe(true)
    }
  })

  it('write a script word by word over about two seconds: three numbered lines about the idea', async () => {
    const { chunks, text, took } = await listen({ instructions: 'Answer with three lines of plain text, numbered "1. ", "2. " and "3. ".', prompt: 'The idea: A whale learns: to knit' })
    const lines = text.split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('1. A whale learns: to knit')
    for (const [index, line] of lines.entries()) expect(line).toMatch(new RegExp(`^${index + 1}\\. \\S`))
    expect(chunks.length).toBeGreaterThan(10)
    expect(took).toBeGreaterThan(1_500)
    expect(took).toBeLessThan(2_500)
  })

  it('answer a chat on its last message, and name the closest note when there is one', async () => {
    const messages = [{ role: 'user' as const, content: 'A fox' }, { role: 'assistant' as const, content: 'Which fox?' }, { role: 'user' as const, content: 'Two pigeons open a café.' }]
    const plain = await listen({ instructions: HELPER, messages })
    expect(plain.text).toContain('Premise: Two pigeons open a café.')
    expect(plain.text).not.toContain('note "')
    for (const grounded of [[...messages, { role: 'user' as const, content: PASSAGES }], [{ role: 'user' as const, content: PASSAGES }, ...messages]]) {
      const { text } = await listen({ instructions: HELPER, messages: grounded })
      expect(text).toContain('Your note "Pip and Coo"')
      expect(text).toContain('Premise: Two pigeons open a café.')
      expect(text).not.toContain('<')
    }
  })

  it('give related texts closer vectors, the same ones every time, at the dimension asked for', async () => {
    expect(preparedEmbedding('openai/text-embedding-3-small', 1536, {})).toBeUndefined()
    const values = ['Mo is a whale who is afraid of deep water', 'Which whales are afraid of water?', 'A robot bakes bread at night', '', 'a']
    const { embeddings } = await embedMany({ model: preparedEmbedding('openai/text-embedding-3-small', 1536, LOCAL)!, values })
    const [note, question, stranger] = embeddings as [number[], number[], number[]]
    for (const vector of embeddings) {
      expect(vector).toHaveLength(1536)
      expect(Math.hypot(...vector)).toBeCloseTo(1)
    }
    expect(cosineSimilarity(note, question)).toBeGreaterThan(0.5)
    expect(cosineSimilarity(note, stranger)).toBeLessThan(0.1)
    expect((await embedMany({ model: preparedEmbedding('openai/text-embedding-3-small', 1536, LOCAL)!, values: [values[0]!] })).embeddings[0]).toEqual(note)
  })

  it('find every photo safe, and hold the same pictures as the fixtures', async () => {
    expect((await ask('meta/llama-guard-4-12b', 'Is this safe?')).text).toBe('safe')
    expect(PICTURES).toEqual([0, 1, 2].map(index => fixture(index).toString('base64')))
  })
})
