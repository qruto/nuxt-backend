/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import component from 'nuxt-backend/test'
import { api } from '#hub/component-api'
import schema from '#hub/component-schema'

// Where `ai.stream` keeps a stream: its request, its status and its text,
// in the backend component. What is held here: the text is saved a piece at
// a time and read back whole; only the run that opened the stream writes to
// it; and a stream nobody finishes ends by the one timer that waits for it,
// so no cron looks for any. How the route drives it is in ai-chat.test.ts.

const MINUTE = 60 * 1000
const request = { name: 'story', entityId: 'org_1', userId: 'user_1', args: '{"prompt":"A private question"}', cost: 0, externalId: 'stream-1' }

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  t = convexTest(schema, component.modules)
})

afterEach(() => vi.useRealTimers())

const start = (options: { expireAfter?: number, keepFor?: number } = {}) => t.mutation(api.ai.createRequest, { ...request, ...options })
const open = (streamId: string) => t.mutation(api.ai.claimRequest, { streamId })
const append = (streamId: string, order: number, text: string) => t.mutation(api.ai.appendText, { streamId, order, text })
const read = (streamId: string) => t.query(api.ai.readStream, { streamId })
const finish = (streamId: string) => t.mutation(api.ai.finishRequest, { streamId, credits: 'settled', text: 'done' })
const pieces = () => t.run(ctx => ctx.db.query('aiStreamText').collect())
/** The functions still waiting to run: what a stream leaves behind it. */
const waiting = async () => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => job.state.kind === 'pending').map(job => job.name)
const pass = async (ms: number) => {
  vi.advanceTimersByTime(ms)
  await t.finishInProgressScheduledFunctions()
}

describe('a stream\'s text', () => {
  test('goes when the app says, counted from its start, and after 30 days when it says nothing', async () => {
    const now = Date.now()
    await start({ keepFor: 7 * 24 * 60 * MINUTE })
    await start()
    const deleteAt = await t.run(async ctx => (await ctx.db.query('aiRequests').collect()).map(row => row.deleteAt! - now))
    expect(deleteAt.map(ms => ms / (24 * 60 * MINUTE))).toEqual([7, 30])
  })

  test('is saved a piece at a time, and read back in the order it was written', async () => {
    const streamId = await start()
    expect(await read(streamId)).toEqual({ text: '', status: 'pending' })
    expect(await open(streamId)).toBe('claimed')
    expect(await read(streamId)).toEqual({ text: '', status: 'streaming' })
    for (const [order, text] of ['A whale ', 'learns ', 'to knit.'].entries()) await append(streamId, order, text)
    expect(await read(streamId)).toEqual({ text: 'A whale learns to knit.', status: 'streaming' })
    // One small document each, and none of them the request, which a page that follows the text never reads.
    expect((await pieces()).map(piece => piece.text)).toEqual(['A whale ', 'learns ', 'to knit.'])

    await finish(streamId)
    expect(await read(streamId)).toEqual({ text: 'A whale learns to knit.', status: 'done' })
    expect(await t.query(api.ai.getByStream, { streamId })).toMatchObject({ status: 'settled', args: '' })
    // A finish that comes twice changes nothing.
    await t.mutation(api.ai.finishRequest, { streamId, credits: 'released', text: 'error' })
    expect(await read(streamId)).toMatchObject({ status: 'done' })
  })

  test('takes nothing before the stream is opened, or once it ended', async () => {
    const streamId = await start()
    await expect(append(streamId, 0, 'early')).rejects.toThrow('the stream ended before its text did')
    await open(streamId)
    await append(streamId, 0, 'A whale')
    await finish(streamId)
    await expect(append(streamId, 1, ' late')).rejects.toThrow('the stream ended before its text did')
    expect(await read(streamId)).toEqual({ text: 'A whale', status: 'done' })
  })

  test('is never read in part: a stream longer than one read takes fails as it is written', async () => {
    const streamId = await start()
    await open(streamId)
    await append(streamId, 3_999, 'the last piece')
    await expect(append(streamId, 4_000, 'one more')).rejects.toThrow('at most 4000 pieces')
  })

  test('reads as failed for an id that names no stream: one from before 0.8, another table\'s, or none at all', async () => {
    const streamId = await start()
    const requestId = await t.run(async ctx => (await ctx.db.query('aiRequests').first())!._id)
    for (const id of ['kg2old0.7streamid', requestId, '']) expect(await read(id)).toEqual({ text: '', status: 'error' })
    expect(await read(streamId)).toMatchObject({ status: 'pending' })
  })

  test('goes with the stream, a batch at a time', async () => {
    const streamId = await start()
    const other = await start()
    await t.run(async (ctx) => {
      for (let order = 0; order < 1_200; order++) await ctx.db.insert('aiStreamText', { streamId, order, text: 'x' })
      await ctx.db.insert('aiStreamText', { streamId: other, order: 0, text: 'kept' })
    })
    await t.run(async ctx => ctx.db.patch('aiRequests', (await ctx.db.query('aiRequests').first())!._id, { createdAt: Date.now() - MINUTE }))
    await t.mutation(api.ai.clear, { beforeMs: Date.now() })
    // Gone for its readers at once, whatever is left to delete.
    expect(await read(streamId)).toEqual({ text: '', status: 'error' })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect((await pieces()).map(piece => piece.text)).toEqual(['kept'])
    const batches = (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => job.name.includes('dropText'))
    expect(batches).toHaveLength(3)
  })
})

describe('a stream nobody finishes', () => {
  test('ends as out of time when nobody opened it, after the wait it was made with, and can\'t be opened then', async () => {
    const streamId = await start({ expireAfter: 5 * MINUTE })
    const patient = await start()
    await pass(5 * MINUTE - 1)
    expect(await read(streamId)).toMatchObject({ status: 'pending' })
    await pass(1)
    expect(await read(streamId)).toEqual({ text: '', status: 'timeout' })
    expect(await t.query(api.ai.getByStream, { streamId })).toMatchObject({ status: 'released', args: '' })
    expect(await open(streamId)).toBe('taken')
    // One made without a wait (`streamTimeout: false`) still opens.
    expect(await open(patient)).toBe('claimed')
  })

  test('ends as out of time when its writer died, once no run could still be writing, and keeps what was written', async () => {
    const streamId = await start({ expireAfter: 5 * MINUTE })
    await pass(4 * MINUTE)
    await open(streamId)
    await append(streamId, 0, 'A whale lea')
    // An action runs for up to 30 minutes: until then the writer may only be slow.
    await pass(30 * MINUTE)
    await append(streamId, 1, 'rns')
    expect(await read(streamId)).toEqual({ text: 'A whale learns', status: 'streaming' })
    await pass(MINUTE)
    expect(await read(streamId)).toEqual({ text: 'A whale learns', status: 'timeout' })
    expect(await t.query(api.ai.getByStream, { streamId })).toMatchObject({ status: 'released', args: '' })
  })

  test('is waited for by one timer of its own, which goes with it: an ended stream leaves nothing to run', async () => {
    const streamId = await start({ expireAfter: 5 * MINUTE })
    expect(await waiting()).toEqual([expect.stringContaining('expireRequest')])
    await open(streamId)
    expect(await waiting()).toEqual([expect.stringContaining('expireRequest')])
    await finish(streamId)
    expect(await waiting()).toEqual([])
  })
})
