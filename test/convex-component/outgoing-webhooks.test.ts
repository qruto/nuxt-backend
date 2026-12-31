/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { Webhook } from 'standardwebhooks'
import workpool from '@convex-dev/workpool/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { getBackendError } from '#hub/errors'
import { WEBHOOK_BODY_MAX, WEBHOOK_ENDPOINTS_MAX, WEBHOOK_LOG_RETENTION_MS, WEBHOOK_TRIES } from '../../src/convex/webhooks/rules'

// Outgoing webhooks, as the backend component runs them: a workspace's
// addresses, an event to each that listens, the tries until it is received,
// the log and sending again. Customers' servers and the DNS resolver are the
// stubbed `fetch`. The component runs as the root app, as in
// maintenance.test.ts.

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A request a customer's server got. */
interface Received { url: string, id: string, headers: Record<string, string>, body: string, at: number }

let t: ReturnType<typeof convexTest>
let received: Received[]
/** How each host answers: a status, a response, or an error to throw. */
let answers: Record<string, (request: Received) => Response | number | Error>
/** The addresses each host resolves to; a public one unless said. */
let dns: Record<string, string[]>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.UTC(2026, 11, 31, 12) })
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  received = []
  answers = {}
  dns = {}
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.hostname === 'cloudflare-dns.com') {
      const type = url.searchParams.get('type')
      const found = (dns[url.searchParams.get('name')!] ?? ['8.8.8.8']).filter(ip => ip.includes(':') === (type === 'AAAA'))
      return Response.json({ Status: 0, Answer: found.map(data => ({ type: type === 'A' ? 1 : 28, data })) })
    }
    const headers = init!.headers as Record<string, string>
    const request = { url: String(input), id: headers['webhook-id']!, headers, body: String(init!.body), at: Date.now() }
    received.push(request)
    const answer = answers[url.hostname]?.(request) ?? 204
    if (answer instanceof Error) throw answer
    return typeof answer === 'number' ? new Response(null, { status: answer }) : answer
  }))
  t = convexTest(schema, component.modules)
  workpool.register(t, 'outgoingPool')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Let time pass in steps, with everything that comes due in it. */
async function pass(ms: number, step = Math.max(200, ms / 40)): Promise<void> {
  for (let gone = 0; gone < ms; gone += step) {
    vi.advanceTimersByTime(step)
    await t.finishInProgressScheduledFunctions()
  }
}

const add = (url: string, fields: { workspaceId?: string, events?: string[], description?: string } = {}) =>
  t.mutation(api.outgoing.addEndpoint, { workspaceId: 'w1', events: [], url, ...fields })
const send = (type = 'strip.finished', fields: { workspaceId?: string, body?: string, key?: string } = {}) =>
  t.mutation(api.outgoing.send, { workspaceId: 'w1', type, body: JSON.stringify({ type, data: { id: 's1' } }), ...fields })
const log = async (endpointId: string, status?: 'pending' | 'delivered' | 'failed') =>
  (await t.query(api.outgoing.listDeliveries, { workspaceId: 'w1', endpointId, ...(status ? { status } : {}), paginationOpts: { numItems: 50, cursor: null } })).page
const refusal = async (call: Promise<unknown>) => call.then(() => null, error => getBackendError(error)?.data ?? error)

describe('sending', () => {
  test('an event goes to every address that listens to it, signed with the secret that address was given', async () => {
    const all = await add('https://all.acme.com/in')
    const some = await add('https://some.acme.com/in', { events: ['strip.finished'] })
    await add('https://other.acme.com/in', { events: ['strip.deleted'] })
    await add('https://elsewhere.com/in', { workspaceId: 'w2' })

    const { eventId, deliveries } = await send()
    expect(deliveries).toBe(2)
    await pass(2 * SECOND)

    expect(received.map(request => request.url).sort()).toEqual(['https://all.acme.com/in', 'https://some.acme.com/in'])
    for (const request of received) {
      const { secret } = request.url.includes('all') ? all : some
      expect(request.id).toBe(eventId)
      expect(new Webhook(secret).verify(request.body, request.headers)).toEqual({ type: 'strip.finished', data: { id: 's1' } })
    }
    expect(await log(all.endpoint.id)).toMatchObject([{ eventId, type: 'strip.finished', status: 'delivered', attempts: [{ result: 'ok', status: 204 }] }])
  })

  test('nothing is kept when nobody listens', async () => {
    await add('https://other.acme.com/in', { events: ['strip.deleted'] })
    expect(await send()).toEqual({ eventId: null, deliveries: 0 })
    expect(await t.run(ctx => ctx.db.query('outgoingEvents').collect())).toEqual([])
  })

  test('one key sends an event once, within its workspace', async () => {
    await add('https://a.acme.com/in')
    await add('https://b.acme.com/in', { workspaceId: 'w2' })
    const first = await send('strip.finished', { key: 's1' })
    expect(await send('strip.finished', { key: 's1' })).toEqual(first)
    expect((await send('strip.finished', { key: 's1', workspaceId: 'w2' })).eventId).not.toBe(first.eventId)
    await pass(2 * SECOND)
    expect(received).toHaveLength(2)
  })

  test('a body over the cap is refused, in bytes', async () => {
    expect(await refusal(send('strip.finished', { body: 'я'.repeat(WEBHOOK_BODY_MAX / 2 + 1) }))).toMatchObject({ field: 'data', reason: 'too_large' })
  })

  test('a backlog goes out in rounds, and one slow address holds up no other', async () => {
    const { endpoint } = await add('https://busy.acme.com/in')
    for (let i = 0; i < 25; i++) await send()
    await pass(10 * SECOND)
    expect(received).toHaveLength(25)
    expect(await log(endpoint.id, 'pending')).toEqual([])
    expect(await t.run(ctx => ctx.db.query('outgoingLines').first())).toMatchObject({ taken: [], failures: 0 })
  })
})

describe('trying again', () => {
  test('a failed delivery is tried ten times over about three days, with the same id and body and a new signature, then given up', async () => {
    const { endpoint } = await add('https://down.acme.com/in')
    answers['down.acme.com'] = () => 500
    await send()
    await pass(5 * DAY, 5 * MINUTE)
    expect(received).toHaveLength(WEBHOOK_TRIES)
    expect(new Set(received.map(request => `${request.id} ${request.body}`)).size).toBe(1)
    expect(new Set(received.map(request => request.headers['webhook-signature'])).size).toBe(WEBHOOK_TRIES)
    const span = received.at(-1)!.at - received[0]!.at
    expect(span).toBeGreaterThan(3 * DAY)
    expect(span).toBeLessThan(3.6 * DAY)
    const [delivery] = await log(endpoint.id)
    expect(delivery).toMatchObject({ status: 'failed' })
    expect(delivery!.nextTryAt).toBeUndefined()
    expect(delivery!.attempts).toHaveLength(WEBHOOK_TRIES)
  })

  test('it goes through once the address is back', async () => {
    const { endpoint } = await add('https://down.acme.com/in')
    let calls = 0
    answers['down.acme.com'] = () => (++calls === 1 ? new Error('connection refused') : 200)
    await send()
    await pass(MINUTE, SECOND)
    expect(await log(endpoint.id)).toMatchObject([{ status: 'delivered', attempts: [{ result: 'unreachable' }, { result: 'ok', status: 200 }] }])
    expect(received[1]!.at - received[0]!.at).toBeGreaterThanOrEqual(5 * SECOND)
  })

  test('a receiver that asks for a pause gets one', async () => {
    await add('https://slow.acme.com/in')
    answers['slow.acme.com'] = () => (received.length === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '120' } }) : 200)
    await send()
    await pass(MINUTE, SECOND)
    await send()
    await pass(30 * SECOND, SECOND)
    expect(received).toHaveLength(1)
    await pass(MINUTE, SECOND)
    expect(received).toHaveLength(3)
  })

  test('an address that fails again and again is only tried now and then, and catches up when it is back', async () => {
    const { endpoint } = await add('https://down.acme.com/in')
    let up = false
    answers['down.acme.com'] = () => (up ? 200 : 503)
    for (let i = 0; i < 30; i++) await send()
    await pass(9 * MINUTE, 5 * SECOND)
    expect(received).toHaveLength(10)
    await pass(20 * MINUTE, 5 * SECOND)
    expect(received).toHaveLength(12)
    up = true
    await pass(15 * MINUTE, 5 * SECOND)
    expect(await log(endpoint.id, 'delivered')).toHaveLength(30)
  })

  test('a redirect is a failure, and is not followed', async () => {
    const { endpoint } = await add('https://moved.acme.com/in')
    answers['moved.acme.com'] = () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })
    await send()
    await pass(2 * SECOND)
    expect(received.map(request => request.url)).toEqual(['https://moved.acme.com/in'])
    expect(await log(endpoint.id)).toMatchObject([{ status: 'pending', attempts: [{ result: 'redirect', status: 302 }] }])
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.redirect === 'manual')).toBe(true)
  })

  test('a round that never comes back counts as a try, and the rest goes on', async () => {
    const { endpoint } = await add('https://a.acme.com/in')
    await send()
    const [delivery] = await log(endpoint.id)
    await t.run(async (ctx) => {
      const line = await ctx.db.query('outgoingLines').first()
      await ctx.db.patch('outgoingLines', line!._id, { queuedAt: Date.now(), taken: [delivery!.id as never] })
    })
    await t.mutation(internal.outgoing.settled, { workId: 'x' as never, context: { endpointId: endpoint.id as never }, result: { kind: 'failed', error: 'timed out' } })
    expect(await log(endpoint.id)).toMatchObject([{ status: 'pending', attempts: [{ result: 'interrupted' }] }])
    await pass(10 * SECOND, SECOND)
    expect(await log(endpoint.id)).toMatchObject([{ status: 'delivered' }])
  })
})

describe('where it may go', () => {
  test.each([
    ['http://acme.com/in', 'not_https'],
    ['https://127.0.0.1/in', 'private_host'],
    ['https://metadata.google.internal/', 'private_host'],
    ['https://user:pass@acme.com/', 'credentials'],
    ['nowhere', 'malformed'],
  ])('%s is refused when it is added, and when an address changes to it', async (url, reason) => {
    expect(await refusal(add(url))).toMatchObject({ field: 'url', reason })
    const { endpoint } = await add('https://a.acme.com/in')
    expect(await refusal(t.mutation(api.outgoing.updateEndpoint, { workspaceId: 'w1', endpointId: endpoint.id, url }))).toMatchObject({ field: 'url', reason })
  })

  test('a host that leads into a private network gets no request', async () => {
    const { endpoint } = await add('https://sneaky.acme.com/in')
    dns['sneaky.acme.com'] = ['8.8.8.8', '10.0.0.8']
    await send()
    await pass(2 * SECOND)
    expect(received).toEqual([])
    expect(await log(endpoint.id)).toMatchObject([{ status: 'pending', attempts: [{ result: 'refused_address' }] }])
  })

  test('this machine is let through only by a development deployment that runs on it', async () => {
    expect(await refusal(add('http://localhost:3000/in'))).toMatchObject({ reason: 'not_https' })
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    vi.stubEnv('CONVEX_CLOUD_URL', 'https://happy-otter-1.convex.cloud')
    expect(await refusal(add('http://localhost:3000/in'))).toMatchObject({ reason: 'not_https' })
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')
    await add('http://localhost:3000/in')
    await send()
    await pass(2 * SECOND)
    expect(received.map(request => request.url)).toEqual(['http://localhost:3000/in'])
  })
})

describe('an address', () => {
  test('is read back without its secret, and only by its own workspace', async () => {
    const { endpoint, secret } = await add('https://a.acme.com/in', { events: ['strip.finished', 'strip.finished'], description: `  ${'x'.repeat(300)} ` })
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/)
    expect(endpoint).toMatchObject({ url: 'https://a.acme.com/in', events: ['strip.finished'] })
    expect(endpoint.description!.length).toBeLessThanOrEqual(200)
    const listed = await t.query(api.outgoing.listEndpoints, { workspaceId: 'w1' })
    expect(listed).toEqual([endpoint])
    expect(JSON.stringify(listed)).not.toContain('whsec_')

    const { eventId } = await send()
    const [delivery] = await log(endpoint.id)
    expect(eventId).toBe(delivery!.eventId)
    const other = { workspaceId: 'w2', endpointId: endpoint.id }
    for (const call of [
      t.mutation(api.outgoing.updateEndpoint, { ...other, paused: true }),
      t.mutation(api.outgoing.removeEndpoint, other),
      t.mutation(api.outgoing.rotateSecret, { ...other, overlapMs: 0 }),
      t.mutation(api.outgoing.sendTest, { ...other, body: '{}' }),
      t.mutation(api.outgoing.replayFailed, { ...other, since: 0 }),
    ]) expect(await refusal(call)).toMatchObject({ field: 'endpointId', reason: 'unknown' })
    // A log of an address that is not there, or no longer, is empty: a page may read it once more as the address goes.
    expect(await t.query(api.outgoing.listDeliveries, { ...other, paginationOpts: { numItems: 5, cursor: null } })).toMatchObject({ page: [], isDone: true })
    expect(await refusal(t.mutation(api.outgoing.replay, { workspaceId: 'w2', deliveryId: delivery!.id }))).toMatchObject({ field: 'deliveryId', reason: 'unknown' })
    expect(await t.query(api.outgoing.getDelivery, { workspaceId: 'w2', deliveryId: delivery!.id })).toBeNull()
    expect(await t.query(api.outgoing.getDelivery, { workspaceId: 'w1', deliveryId: delivery!.id })).toMatchObject({ body: '{"type":"strip.finished","data":{"id":"s1"}}' })
    expect(await t.query(api.outgoing.getDelivery, { workspaceId: 'w1', deliveryId: 'nonsense' })).toBeNull()
  })

  test('there are twenty of them at most', async () => {
    for (let i = 0; i < WEBHOOK_ENDPOINTS_MAX; i++) await add(`https://h${i}.acme.com/in`)
    expect(await refusal(add('https://more.acme.com/in'))).toMatchObject({ field: 'url', reason: 'too_many_webhooks' })
    await add('https://more.acme.com/in', { workspaceId: 'w2' })
  })

  test('a new secret signs beside the old one until its time is over, or at once alone', async () => {
    const { endpoint, secret: old } = await add('https://a.acme.com/in')
    const verifies = (secret: string) => {
      const { body, headers } = received.at(-1)!
      try {
        return Boolean(new Webhook(secret).verify(body, headers))
      }
      catch {
        return false
      }
    }
    const { secret: next } = await t.mutation(api.outgoing.rotateSecret, { workspaceId: 'w1', endpointId: endpoint.id, overlapMs: DAY })
    await send()
    await pass(2 * SECOND)
    expect([verifies(old), verifies(next)]).toEqual([true, true])
    vi.advanceTimersByTime(DAY)
    await send()
    await pass(2 * SECOND)
    expect([verifies(old), verifies(next)]).toEqual([false, true])
    const { secret: last } = await t.mutation(api.outgoing.rotateSecret, { workspaceId: 'w1', endpointId: endpoint.id, overlapMs: 0 })
    await send()
    await pass(2 * SECOND)
    expect([verifies(next), verifies(last)]).toEqual([false, true])
  })

  test('paused, it gets nothing and what waited is given up; on again, it gets what comes next and can ask for the rest', async () => {
    const { endpoint } = await add('https://a.acme.com/in')
    const at = { workspaceId: 'w1', endpointId: endpoint.id }
    answers['a.acme.com'] = () => 500
    await send()
    await pass(2 * SECOND)
    expect(await t.mutation(api.outgoing.updateEndpoint, { ...at, paused: true })).toMatchObject({ off: 'paused' })
    await pass(2 * SECOND)
    expect(await log(endpoint.id)).toMatchObject([{ status: 'failed' }])
    expect(await send()).toEqual({ eventId: null, deliveries: 0 })
    for (const call of [t.mutation(api.outgoing.sendTest, { ...at, body: '{}' }), t.mutation(api.outgoing.replayFailed, { ...at, since: 0 })]) {
      expect(await refusal(call)).toMatchObject({ reason: 'webhook_off' })
    }
    answers['a.acme.com'] = () => 200
    expect((await t.mutation(api.outgoing.updateEndpoint, { ...at, paused: false })).off).toBeUndefined()
    await t.mutation(api.outgoing.replayFailed, { ...at, since: 0 })
    await pass(2 * SECOND)
    expect(await log(endpoint.id)).toMatchObject([{ status: 'delivered' }])
  })

  test('a copy of production\'s data sends its addresses nothing on a dev deployment, until one is turned on there', async () => {
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    const { endpoint } = await add('https://a.acme.com/in')
    const at = { workspaceId: 'w1', endpointId: endpoint.id }
    answers['a.acme.com'] = () => 500
    await send()
    await pass(2 * SECOND)
    const [waiting] = await log(endpoint.id, 'pending')
    received = []

    // The same rows, on the deployment a backup was tried on: the next try of what waited comes due there too.
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    answers['a.acme.com'] = () => 200
    expect(await t.query(api.outgoing.listEndpoints, { workspaceId: 'w1' })).toMatchObject([{ off: 'copied' }])
    expect(await send()).toEqual({ eventId: null, deliveries: 0 })
    for (const call of [
      t.mutation(api.outgoing.sendTest, { ...at, body: '{}' }),
      t.mutation(api.outgoing.replay, { workspaceId: 'w1', deliveryId: waiting!.id }),
      t.mutation(api.outgoing.replayFailed, { ...at, since: 0 }),
    ]) expect(await refusal(call)).toMatchObject({ reason: 'webhook_off' })
    await t.mutation(internal.outgoing.wake, { endpointIds: [endpoint.id as never] })
    await pass(HOUR)
    expect(received).toEqual([])

    // Back on production nothing was lost, and an address given on the dev deployment is its own.
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    await t.mutation(internal.outgoing.wake, { endpointIds: [endpoint.id as never] })
    await pass(2 * SECOND)
    expect(received).toMatchObject([{ url: 'https://a.acme.com/in', id: waiting!.eventId }])

    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    // A form saved with the address as it was gives this deployment nothing to call.
    expect(await t.mutation(api.outgoing.updateEndpoint, { ...at, url: 'https://a.acme.com/in', description: 'Ours' })).toMatchObject({ off: 'copied', description: 'Ours' })
    expect((await t.mutation(api.outgoing.updateEndpoint, { ...at, paused: false })).off).toBeUndefined()
    await send()
    await pass(2 * SECOND)
    expect(received).toHaveLength(2)
  })

  test('one that answers 410 is turned off at once', async () => {
    const { endpoint } = await add('https://gone.acme.com/in')
    answers['gone.acme.com'] = () => 410
    await send()
    await pass(5 * SECOND)
    expect(await t.query(api.outgoing.listEndpoints, { workspaceId: 'w1' })).toMatchObject([{ off: 'gone' }])
    expect(await log(endpoint.id)).toMatchObject([{ status: 'failed', attempts: [{ result: 'gone', status: 410 }] }])
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toMatch(/webhook\.endpoint_off/)
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).not.toContain('acme.com')
  })

  test('that went off by itself is on again at another URL, and one somebody turned off is not', async () => {
    const { endpoint } = await add('https://gone.acme.com/in')
    const at = { workspaceId: 'w1', endpointId: endpoint.id }
    answers['gone.acme.com'] = () => 410
    await send()
    await pass(5 * SECOND)
    expect(await t.mutation(api.outgoing.updateEndpoint, { ...at, url: 'https://gone.acme.com/in' })).toMatchObject({ off: 'gone' })
    expect((await t.mutation(api.outgoing.updateEndpoint, { ...at, url: 'https://new.acme.com/in' })).off).toBeUndefined()
    await send()
    await pass(2 * SECOND)
    expect(received.at(-1)).toMatchObject({ url: 'https://new.acme.com/in' })
    await t.mutation(api.outgoing.updateEndpoint, { ...at, paused: true })
    expect(await t.mutation(api.outgoing.updateEndpoint, { ...at, url: 'https://newer.acme.com/in' })).toMatchObject({ off: 'paused' })
  })

  test('says since when it received nothing, once that is no blip', async () => {
    const { endpoint } = await add('https://down.acme.com/in')
    answers['down.acme.com'] = () => 500
    const start = Date.now()
    const failingSince = async () => (await t.query(api.outgoing.listEndpoints, { workspaceId: 'w1' }))[0]!.failingSince
    await send()
    await pass(2 * SECOND)
    expect(await log(endpoint.id)).toMatchObject([{ attempts: [{ result: 'status', status: 500 }] }])
    expect(await failingSince()).toBeUndefined()
    await pass(4 * HOUR, 30 * SECOND)
    expect(await failingSince()).toBeGreaterThanOrEqual(start)
    expect(await failingSince()).toBeLessThan(start + 5 * SECOND)
    answers['down.acme.com'] = () => 200
    await pass(DAY, 10 * MINUTE)
    expect(await failingSince()).toBeUndefined()
  })

  test('one that received nothing for five days is turned off, and what waits for it is given up', async () => {
    const { endpoint } = await add('https://down.acme.com/in')
    answers['down.acme.com'] = () => 500
    for (let day = 0; day < 6; day++) {
      await send()
      await pass(DAY, 10 * MINUTE)
    }
    expect(await t.query(api.outgoing.listEndpoints, { workspaceId: 'w1' })).toMatchObject([{ off: 'failing' }])
    expect(await log(endpoint.id, 'pending')).toEqual([])
  })

  test('changing its server lets it off what the old one failed', async () => {
    const { endpoint } = await add('https://down.acme.com/in')
    answers['down.acme.com'] = () => 500
    for (let i = 0; i < 6; i++) await send()
    await pass(30 * SECOND, SECOND)
    expect(await log(endpoint.id, 'pending')).toHaveLength(6)
    await t.mutation(api.outgoing.updateEndpoint, { workspaceId: 'w1', endpointId: endpoint.id, url: 'https://new.acme.com/in', description: null, events: ['strip.finished'] })
    // Held back, they would go one every ten minutes: an hour for all of them.
    await pass(8 * MINUTE, SECOND)
    expect(await log(endpoint.id, 'delivered')).toHaveLength(6)
  })

  test('removed, it takes its log with it, also while a request is out', async () => {
    const { endpoint } = await add('https://a.acme.com/in')
    await send()
    await t.mutation(api.outgoing.removeEndpoint, { workspaceId: 'w1', endpointId: endpoint.id })
    await t.mutation(internal.outgoing.settled, { workId: 'x' as never, context: { endpointId: endpoint.id as never }, result: { kind: 'success', returnValue: [] } })
    await pass(5 * SECOND)
    expect(received).toEqual([])
    expect(await t.run(async ctx => [await ctx.db.query('outgoingDeliveries').collect(), await ctx.db.query('outgoingLines').collect(), await ctx.db.query('outgoingEndpoints').collect()])).toEqual([[], [], []])
  })
})

describe('sending again', () => {
  test('a delivery is sent again under the same id, and starts its tries over', async () => {
    const { endpoint } = await add('https://a.acme.com/in')
    await send()
    await pass(2 * SECOND)
    const [delivery] = await log(endpoint.id)
    answers['a.acme.com'] = () => 500
    await t.mutation(api.outgoing.replay, { workspaceId: 'w1', deliveryId: delivery!.id })
    await pass(2 * SECOND)
    expect(received.map(request => request.id)).toEqual([delivery!.eventId, delivery!.eventId])
    const [again] = await log(endpoint.id)
    expect(again).toMatchObject({ id: delivery!.id, status: 'pending', attempts: [{ result: 'ok' }, { result: 'status', status: 500 }] })
    expect(again!.nextTryAt! - Date.now()).toBeLessThan(10 * SECOND)
  })

  test('everything that failed since a time is sent again, and nothing before it', async () => {
    const { endpoint } = await add('https://a.acme.com/in')
    const failed = async () => t.run(async (ctx) => {
      for (const row of await ctx.db.query('outgoingDeliveries').collect()) await ctx.db.patch('outgoingDeliveries', row._id, { status: 'failed', nextTryAt: undefined })
    })
    answers['a.acme.com'] = () => 500
    await send()
    await pass(2 * SECOND)
    vi.advanceTimersByTime(HOUR)
    const since = Date.now()
    await send()
    await send()
    await failed()
    received = []
    answers['a.acme.com'] = () => 200
    vi.advanceTimersByTime(SECOND)
    await t.mutation(api.outgoing.replayFailed, { workspaceId: 'w1', endpointId: endpoint.id, since })
    await pass(3 * SECOND)
    expect(received).toHaveLength(2)
    expect((await log(endpoint.id)).map(row => row.status)).toEqual(['delivered', 'delivered', 'failed'])
  })

  test('the test event goes to one address, whatever it listens to', async () => {
    const { endpoint } = await add('https://a.acme.com/in', { events: ['strip.deleted'] })
    await add('https://b.acme.com/in')
    const { deliveryId } = await t.mutation(api.outgoing.sendTest, { workspaceId: 'w1', endpointId: endpoint.id, body: '{"type":"webhook.test"}' })
    await pass(2 * SECOND)
    expect(received.map(request => request.url)).toEqual(['https://a.acme.com/in'])
    expect(await t.query(api.outgoing.getDelivery, { workspaceId: 'w1', deliveryId })).toMatchObject({ type: 'webhook.test', status: 'delivered' })
  })
})

describe('what is kept', () => {
  test('an event and its deliveries go after 30 days', async () => {
    const { endpoint } = await add('https://a.acme.com/in')
    await send()
    await pass(2 * SECOND)
    vi.advanceTimersByTime(WEBHOOK_LOG_RETENTION_MS - MINUTE)
    await send()
    await t.mutation(internal.maintenance.batch, { task: 'outgoingEvents', startedAt: Date.now() + 2 * MINUTE })
    expect(await log(endpoint.id)).toHaveLength(1)
    expect(await t.run(ctx => ctx.db.query('outgoingEvents').collect())).toHaveLength(1)
  })

  test('a workspace that is deleted takes its addresses, its log and its events with it', async () => {
    await add('https://a.acme.com/in')
    await add('https://b.acme.com/in', { workspaceId: 'w2' })
    await send()
    await send('strip.finished', { workspaceId: 'w2' })
    await t.mutation(api.account.forget, { workspaceId: 'w1' })
    await pass(MINUTE, 500)
    const left = await t.run(async ctx => ({
      endpoints: (await ctx.db.query('outgoingEndpoints').collect()).map(row => row.workspaceId),
      events: (await ctx.db.query('outgoingEvents').collect()).map(row => row.workspaceId),
      deliveries: (await ctx.db.query('outgoingDeliveries').collect()).length,
      lines: (await ctx.db.query('outgoingLines').collect()).length,
    }))
    expect(left).toEqual({ endpoints: ['w2'], events: ['w2'], deliveries: 1, lines: 1 })
  })
})

describe('after a backup was put back', () => {
  test('a delivery that waited goes out, whether its look or its round is not in the copy', async () => {
    const waiting = await add('https://waiting.acme.com/in')
    const out = await add('https://out.acme.com/in')
    await send()
    // As a copy holds them: the rows, and nothing of what was scheduled or in the pool.
    const ago = Date.now() - 2 * MINUTE
    await t.run(async (ctx) => {
      for (const { _id } of await ctx.db.system.query('_scheduled_functions').collect()) await ctx.scheduler.cancel(_id)
      for (const line of await ctx.db.query('outgoingLines').collect()) {
        await ctx.db.patch(line._id, line.endpointId === waiting.endpoint.id ? { wakeAt: Date.now() + DAY, queuedAt: undefined } : { queuedAt: ago })
      }
    })
    await t.mutation(internal.outgoing.resume, { notice: 'function://here', cursor: null })
    await pass(MINUTE)
    expect(received.map(({ url }) => url)).toEqual(['https://waiting.acme.com/in'])
    await pass(HOUR)
    await pass(MINUTE)
    expect(received.map(({ url }) => url)).toEqual(['https://waiting.acme.com/in', 'https://out.acme.com/in'])
    expect(await log(out.endpoint.id, 'delivered')).toHaveLength(1)
  })
})
