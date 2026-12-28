import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateText } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The try kit draws with no AI gateway key: prepared models answer in the
// place the package keeps for a test's, on the kit's local deployment only.
// The site's module is loaded by URL, as try-personas.test.ts loads its own.

const LOCAL = { CONVEX_CLOUD_URL: 'http://127.0.0.1:3210', TRY_KIT_LOCAL: '1' }
type Model = Extract<Parameters<typeof generateText>[0]['model'], { specificationVersion: 'v4' }>
const { PICTURES, preparedModel } = await import(new URL('../../website/backend/tryModels.ts', import.meta.url).href) as { PICTURES: string[], preparedModel: (id: string, vars: Record<string, string | undefined>) => Model | undefined }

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

  it('find every photo safe, and hold the same pictures as the fixtures', async () => {
    expect((await ask('meta/llama-guard-4-12b', 'Is this safe?')).text).toBe('safe')
    expect(PICTURES).toEqual([0, 1, 2].map(index => fixture(index).toString('base64')))
  })
})
