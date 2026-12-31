import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { setupBilling } from '#hub/billing'
import { POLAR_API_VERSION } from '../../src/convex/billing/providers/polar/version'
import { markRateLimited, providerRateLimit, retryAfterMs } from '../../src/convex/billing/rate-limit'

// `billing resync` against a provider that answers 429: the sweep reads its
// entities in turn, one a second at most, waits as long as the provider's
// `Retry-After` asks, gives up on an entity only after its tries (logged by
// id), and the last run logs the tally. Polar's API is a stubbed `fetch`:
// each entity's read is the list of its customer's subscriptions, answered
// as the test says, then its orders, none. The backend component is a
// stand-in whose functions are named references; the clock is faked, so
// the waits are measured rather than slept.

/** A component function reference: its path under `components.backend`, named by its string form. */
function refAt(path: string[]): unknown {
  const name = path.join('.')
  return new Proxy({}, {
    get: (_target, key) => {
      if (key === Symbol.toPrimitive || key === 'toString') return () => name
      // Never a thenable: a reference is no promise.
      if (key === 'then' || typeof key === 'symbol') return undefined
      return refAt([...path, key])
    },
  })
}

const components = { backend: refAt([]) } as never

const billing: Billing = setupBilling(components, { email: { sendTemplate: async () => null }, accessToken: 'oat_test' } as never)
const handler = (billing.api.resyncEntitlements as unknown as { _handler: (ctx: unknown, args: unknown) => Promise<unknown> })._handler

/** The provider's answers, per entity: each read takes the next, the last repeats. */
let answers: Record<string, Array<'ok' | number | 'error' | 'limited'>>
/** The entities whose customer the provider does not know: its lists are empty for them, and the customer a 404. */
let strangers: Set<string>
/** When each entity was asked, on the fake clock. */
let asked: Array<{ id: string, at: number }>

const POLAR = 'https://sandbox-api.polar.sh/v1/'

/** A `429` as Polar answers it, with `Retry-After` in seconds when given. */
const tooMany = (seconds?: number) => new Response(JSON.stringify({ error: 'TooManyRequests' }), { status: 429, headers: { 'content-type': 'application/json', ...(seconds === undefined ? {} : { 'retry-after': String(seconds) }) } })

beforeEach(() => {
  vi.useFakeTimers()
  answers = {}
  asked = []
  strangers = new Set()
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(String(input))
    // The customer's paid orders, read back after its subscriptions: none.
    if (url.href.startsWith(POLAR) && url.pathname === '/v1/orders/') return new Response(JSON.stringify({ items: [], pagination: { total_count: 0, max_page: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    const customer = /^\/v1\/customers\/cus_(\w+)$/.exec(url.pathname)?.[1]
    if (url.href.startsWith(POLAR) && customer) return new Response(JSON.stringify(strangers.has(customer) ? { error: 'ResourceNotFound' } : { id: `cus_${customer}` }), { status: strangers.has(customer) ? 404 : 200, headers: { 'content-type': 'application/json', 'polar-version': POLAR_API_VERSION } })
    if (!url.href.startsWith(POLAR) || url.pathname !== '/v1/subscriptions/') throw new Error(`unexpected fetch to ${url.href}`)
    // The customer is the entity's, as `records.customerOf` answers below.
    const entityId = url.searchParams.get('customer_id')!.replace(/^cus_/, '')
    asked.push({ id: entityId, at: Date.now() })
    const queue = answers[entityId] ?? ['ok']
    const answer = queue.length > 1 ? queue.shift()! : queue[0]!
    if (answer === 'ok') return new Response(JSON.stringify({ items: [], pagination: { total_count: 0, max_page: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (answer === 'error') return new Response(JSON.stringify({ error: 'InternalServerError' }), { status: 500, headers: { 'content-type': 'application/json' } })
    return tooMany(answer === 'limited' ? undefined : answer)
  })
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A run's context: the entities' page, each entity the provider's customer `cus_<id>`, and nothing else stored. */
const ctx = (page: { page: Array<{ _id: string }>, isDone: boolean, continueCursor: string } = { page: [], isDone: true, continueCursor: '' }, unlinked: readonly string[] = []) => ({
  runQuery: vi.fn(async (ref: unknown, args?: unknown) => {
    const name = String(ref)
    if (name === 'adapter.findMany') return page
    if (name === 'records.linkedCustomers') return page.page.map(({ _id }) => `cus_${_id}`)
    if (name === 'account.isDeleting') return false
    const { entityId } = (args ?? {}) as { entityId?: string }
    if (name === 'records.customerOf') return unlinked.includes(entityId!) ? null : `cus_${entityId}`
    // No address to look a customer up by either.
    if (name === 'records.entityContact') return null
    return name === 'billing.getByUser' ? null : []
  }),
  runMutation: vi.fn(async () => null),
  runAction: vi.fn(),
  scheduler: { runAfter: vi.fn(async () => null) },
  auth: { getUserIdentity: vi.fn(async () => null) },
})

/** Run the handler to its end, the fake clock advanced through every wait. */
async function run(context: ReturnType<typeof ctx>, args: object): Promise<unknown> {
  const done = handler(context, args)
  await vi.runAllTimersAsync()
  return await done
}

const ZERO = { synced: 0, unlinked: 0, gone: 0, unknown: 0, failed: 0, failedIds: [] }
const logged = (level: 'info' | 'warn', code: string) => vi.mocked(console[level]).mock.calls.map(([line]) => String(line)).filter(line => line.includes(code))

describe('the sweep', () => {
  it('starts by counting the first page and handing it to the paced runs, reading no entity itself', async () => {
    const start = ctx({ page: [{ _id: 'a' }, { _id: 'b' }], isDone: false, continueCursor: 'c1' })
    await expect(run(start, {})).resolves.toEqual({ queued: 2, more: true })
    expect(asked).toEqual([])
    expect(start.scheduler.runAfter).toHaveBeenCalledWith(0, expect.anything(), { pending: ['a', 'b'], cursor: 'c1', last: false, tally: ZERO })
  })

  it('stops before it reads anything, when the provider knows none of the linked customers', async () => {
    strangers = new Set(['a', 'b'])
    const start = ctx({ page: [{ _id: 'a' }, { _id: 'b' }], isDone: true, continueCursor: '' })
    await expect(run(start, {})).resolves.toBe('another_account')
    expect(start.scheduler.runAfter).not.toHaveBeenCalled()
    // One it knows, and the key is of the right account.
    strangers = new Set(['a'])
    await expect(run(start, {})).resolves.toEqual({ queued: 2, more: false })
  })

  it('leaves an entity whose customer the provider does not know as it was, logs it by id, and counts it in the closing line', async () => {
    strangers = new Set(['b'])
    const page = ctx()
    await run(page, { pending: ['a', 'b'], last: true, tally: ZERO })
    expect(logged('warn', 'billing.resync_unknown')).toEqual([expect.stringContaining('does not know the customer billing entity b is linked to, so its records were left as they were')])
    expect(logged('warn', 'billing.resync_done')[0]).toContain('1 read again, 1 left as they were (the provider does not know their customer), 0 left to an erasure')
  })

  it('reads one entity a second at most', async () => {
    await run(ctx(), { pending: ['a', 'b', 'c'], last: true, tally: ZERO })
    const gaps = asked.slice(1).map((entry, index) => entry.at - asked[index]!.at)
    expect(gaps).toEqual([1000, 1000])
  })

  it('waits as long as the provider\'s Retry-After asks, then reads the entity again', async () => {
    answers.a = [3, 'ok']
    await run(ctx(), { pending: ['a'], last: true, tally: ZERO })
    expect(asked.map(entry => entry.id)).toEqual(['a', 'a'])
    expect(asked[1]!.at - asked[0]!.at).toBe(3000)
    expect(logged('info', 'billing.resync_done')[0]).toContain('1 read again, 0 left to an erasure, 0 given up on.')
  })

  it('counts the entities with no customer at the provider, whose plans it could not read, in the closing line', async () => {
    await run(ctx(undefined, ['b', 'c']), { pending: ['a', 'b', 'c'], last: true, tally: ZERO })
    expect(asked.map(entry => entry.id)).toEqual(['a'])
    expect(logged('info', 'billing.resync_done')[0]).toContain('3 read again (2 with no customer at the provider, so no subscription to read), 0 left to an erasure')
  })

  it('backs off on a 429 that names no wait, from two seconds', async () => {
    answers.a = ['limited', 'limited', 'ok']
    await run(ctx(), { pending: ['a'], last: true, tally: ZERO })
    expect(asked.slice(1).map((entry, index) => entry.at - asked[index]!.at)).toEqual([2000, 4000])
  })

  it('gives up on an entity the rate limit keeps refusing after eight tries, logs it by id, and counts it in the closing line', async () => {
    answers.b = [1]
    await run(ctx(), { pending: ['a', 'b'], last: true, tally: ZERO })
    expect(asked.filter(entry => entry.id === 'b')).toHaveLength(8)
    expect(logged('warn', 'billing.resync_failed')).toEqual([expect.stringContaining('Billing entity b\'s entitlements were not read again after 8 tries (the provider\'s rate limit)')])
    const [done] = logged('info', 'billing.resync_done')
    expect(done).toContain('1 read again, 0 left to an erasure, 1 given up on. Given up on: b;')
  })

  it('gives up on another refusal after three tries', async () => {
    answers.a = ['error']
    await run(ctx(), { pending: ['a'], last: true, tally: ZERO })
    expect(asked).toHaveLength(3)
    expect(logged('warn', 'billing.resync_failed')[0]).toContain('after 3 tries (the provider refused it)')
  })

  it('hands the next page on with the tally, and logs nothing until the last', async () => {
    answers.b = [1]
    const page = ctx()
    await run(page, { pending: ['a', 'b'], cursor: 'c2', last: false, tally: { synced: 4, unlinked: 0, gone: 1, unknown: 0, failed: 0, failedIds: [] } })
    expect(page.scheduler.runAfter).toHaveBeenCalledWith(0, expect.anything(), { cursor: 'c2', tally: { synced: 5, unlinked: 0, gone: 1, unknown: 0, failed: 1, failedIds: ['b'] } })
    expect(logged('info', 'billing.resync_done')).toEqual([])
    // The next run reads that page itself.
    const next = ctx({ page: [{ _id: 'c' }], isDone: true, continueCursor: '' })
    await run(next, { cursor: 'c2', tally: { synced: 5, unlinked: 0, gone: 1, unknown: 0, failed: 1, failedIds: ['b'] } })
    expect(next.runQuery.mock.calls.find(([ref]) => String(ref) === 'adapter.findMany')?.[1]).toMatchObject({ paginationOpts: { cursor: 'c2', numItems: 100 } })
    expect(logged('info', 'billing.resync_done')[0]).toContain('6 read again, 1 left to an erasure, 1 given up on. Given up on: b;')
  })
})

describe('waits that would outlast a run', () => {
  // The provider asks for two minutes each time: three tries fit a run's
  // four minutes, and the wait after the third would end past them.
  it('hands the entity on to the next run, after the wait, with the tries it spent, instead of waiting past the run', async () => {
    answers.a = [120]
    const started = Date.now()
    const page = ctx()
    await expect(run(page, { pending: ['a', 'b'], cursor: 'c3', last: true, tally: ZERO })).resolves.toEqual({ queued: 2, more: true })
    expect(asked.map(entry => entry.id)).toEqual(['a', 'a', 'a'])
    expect(Date.now() - started).toBeLessThanOrEqual(4 * 60_000)
    expect(page.scheduler.runAfter).toHaveBeenCalledWith(120_000, expect.anything(), { pending: ['a', 'b'], cursor: 'c3', last: true, tally: ZERO, tried: 3 })
    expect(logged('warn', 'billing.resync_failed')).toEqual([])
    expect(logged('info', 'billing.resync_done')).toEqual([])
  })

  it('counts the tries a run before spent, so an entity the rate limit keeps refusing still gives up at eight', async () => {
    answers.a = [120]
    await run(ctx(), { pending: ['a'], last: true, tally: ZERO, tried: 6 })
    expect(asked).toHaveLength(2)
    expect(logged('warn', 'billing.resync_failed')[0]).toContain('after 8 tries (the provider\'s rate limit)')
    expect(logged('info', 'billing.resync_done')[0]).toContain('0 read again, 0 left to an erasure, 1 given up on.')
  })

  it('gives up on one entity by id before its waits would outlast the action', async () => {
    answers.a = [120]
    const started = Date.now()
    await expect(run(ctx(), { entityId: 'a' })).resolves.toBe('failed')
    expect(Date.now() - started).toBeLessThanOrEqual(5 * 60_000)
    expect(asked).toHaveLength(3)
    expect(logged('warn', 'billing.resync_failed')[0]).toContain('after 3 tries (the provider\'s rate limit, and its next wait would outlast the run)')
  })
})

describe('one entity by id', () => {
  it('answers failed once its tries are spent, and synced after a wait', async () => {
    answers.a = [2]
    await expect(run(ctx(), { entityId: 'a' })).resolves.toBe('failed')
    answers.b = [2, 'ok']
    await expect(run(ctx(), { entityId: 'b' })).resolves.toBe('synced')
  })
})

describe('the provider\'s rate limit', () => {
  it('reads Retry-After as seconds or a date, capped at two minutes', () => {
    expect(retryAfterMs('5')).toBe(5000)
    expect(retryAfterMs('900')).toBe(120_000)
    // An HTTP date names whole seconds.
    const now = Date.UTC(2026, 10, 9, 12, 0, 0)
    expect(retryAfterMs(new Date(now + 10_000).toUTCString(), now)).toBe(10_000)
    expect(retryAfterMs('soon')).toBeNull()
    expect(retryAfterMs(null)).toBeNull()
  })

  it('rides on the package\'s refusal, never in the data a caller sees', () => {
    const refusal = markRateLimited(new Error('unavailable'), { statusCode: 429, headers: new Headers({ 'retry-after': '4' }) })
    expect(providerRateLimit(refusal)).toEqual({ waitMs: 4000 })
    expect(Object.keys(refusal)).toEqual([])
    expect(JSON.stringify(refusal)).toBe('{}')
    expect(providerRateLimit(markRateLimited(new Error('other'), { statusCode: 500 }))).toBeUndefined()
  })
})
