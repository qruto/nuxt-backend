import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { streamText } from '../../src/convex/ai/stream-text'

// How a stream's text is saved while it is written: in pieces, a few a
// second, in the order the handler wrote them. A handler that calls
// `append` without waiting for it gets the same text.

/** A writer over a database that takes 20 ms a piece, and what it saved. */
function writer() {
  const saved: { order: number, text: string }[] = []
  const ctx = {
    runMutation: async (_: unknown, { order, text }: { order: number, text: string }) => {
      await new Promise(resolve => setTimeout(resolve, 20))
      saved.push({ order, text })
    },
  }
  return { saved, text: streamText(ctx as never, {} as never, 'stream-1') }
}

beforeEach(() => vi.useFakeTimers())

afterEach(() => vi.useRealTimers())

test('text a handler does not wait for is saved whole and in order, before the stream ends', async () => {
  const { saved, text } = writer()
  const long = 'a'.repeat(1000) + 'b'.repeat(1000) + 'c'.repeat(500)
  void text.append(long)
  void text.append('d')
  vi.advanceTimersByTime(5)
  void text.append('e'.repeat(1200))
  const end = text.save()
  await vi.runAllTimersAsync()
  await end
  expect(saved.map(piece => piece.order)).toEqual(saved.map((_, index) => index))
  expect(saved.map(piece => piece.text).join('')).toBe(`${long}d${'e'.repeat(1200)}`)
  expect(saved.every(piece => piece.text.length <= 1000)).toBe(true)
})

test('tokens are saved together, twice a second, whether or not the handler waits', async () => {
  for (const waits of [true, false]) {
    const { saved, text } = writer()
    for (let token = 0; token < 100; token++) {
      const appended = text.append('word ')
      await vi.advanceTimersByTimeAsync(20)
      if (waits) await appended
    }
    const end = text.save()
    await vi.runAllTimersAsync()
    await end
    expect(saved.map(piece => piece.text).join('')).toBe('word '.repeat(100))
    // Two seconds of tokens: the first at once, one each half second, and the rest at the end.
    expect(saved.length).toBeLessThanOrEqual(6)
  }
})

test('a save that fails in an append nobody waits for reaches the handler\'s last save, and nothing else', async () => {
  vi.useRealTimers()
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    const text = streamText({ runMutation: () => Promise.reject(new Error('the stream ended')) } as never, {} as never, 'stream-1')
    void text.append('one')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(unhandled).not.toHaveBeenCalled()
    await expect(text.save()).rejects.toThrow('the stream ended')
  }
  finally {
    process.off('unhandledRejection', unhandled)
  }
})

test('a save that fails stops the run: nothing after it is saved', async () => {
  const runMutation = vi.fn(() => Promise.reject(new Error('the stream ended')))
  const text = streamText({ runMutation } as never, {} as never, 'stream-1')
  await expect(text.append('one')).rejects.toThrow('the stream ended')
  await expect(text.save()).rejects.toThrow('the stream ended')
  expect(runMutation).toHaveBeenCalledTimes(1)
})
