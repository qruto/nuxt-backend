import { describe, expect, it } from 'vitest'
import { clip } from '../../src/convex/core/text'
import { plainName } from '../../src/convex/email/helpers'
import { contactEmail, replyRecipients } from '../../src/convex/email/inbound/rules'
import { upstreamErrorOf } from '../../src/convex/ai/job-errors'

// A text cut to a length never ends in half an emoji: the platform refuses a
// string that is not valid Unicode, so the write that keeps it would fail.

/** Whether every surrogate of `text` stands in a pair. */
const valid = (text: string): boolean => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

describe('clip', () => {
  it('cuts to the length, one shorter where that would split a pair', () => {
    expect(clip('abc', 3)).toBe('abc')
    expect(clip('abcd', 3)).toBe('abc')
    expect(clip('ab🦊', 3)).toBe('ab')
    expect(clip('a🦊b', 3)).toBe('a🦊')
    expect(clip('🦊', 1)).toBe('')
  })

  it('keeps a name, a sender and an error whole at their limits', () => {
    expect(plainName(`${'a'.repeat(59)}🦊`, 60)).toBe('a'.repeat(59))
    const { subject } = contactEmail({ name: `${'a'.repeat(59)}🦊`, body: 'Hello team.', ref: 'aaaaaaaaaaaa' })
    expect(valid(subject)).toBe(true)
    expect(replyRecipients([`${'a'.repeat(253)}🦊`], 'mo@example.com').every(valid)).toBe(true)
    expect(valid(upstreamErrorOf({ responseBody: JSON.stringify({ error: `${'a'.repeat(499)}🦊` }) })!)).toBe(true)
  })
})
