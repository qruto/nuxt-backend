import { describe, expect, it } from 'vitest'
import { DEFAULT_RETRY_BEHAVIOR } from '@convex-dev/workpool'
import { contentFile, read } from '../helpers'

// The docs contract (shared.ts says what it holds) for data: the
// background-work defaults the docs state.

describe('the defaults the background-work pages state', () => {
  // The workpool page states the component's own defaults: an app imports
  // it directly, so a change upstream fails here until the page says the same.
  const workpool = read(contentFile('/docs/build/data/jobs/workpool'))
  const count = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

  it('states the parallelism and retry behaviour the workpool falls back to', () => {
    const parallelism = read('node_modules/@convex-dev/workpool/dist/component/shared.js').match(/DEFAULT_MAX_PARALLELISM = (\d+)/)?.[1]
    expect(parallelism, 'the component names its default parallelism').toBeDefined()
    expect(workpool).toContain(`| \`maxParallelism\` | \`${parallelism}\` |`)
    const { maxAttempts, initialBackoffMs, base } = DEFAULT_RETRY_BEHAVIOR
    expect(workpool).toContain(`| \`defaultRetryBehavior\` | \`{ maxAttempts: ${maxAttempts}, initialBackoffMs: ${initialBackoffMs}, base: ${base} }\` | How an action that asks for retries is retried: ${count[maxAttempts]} attempts in all, ${initialBackoffMs} ms before the second`)
  })
})
