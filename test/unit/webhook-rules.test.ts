import { describe, expect, it } from 'vitest'
import { Webhook } from 'standardwebhooks'
import { signingSecret } from '../helpers/secrets'
import { batchFor, healthAfter, nextTry, retryAfterOf, WEBHOOK_STRUGGLING_AFTER, WEBHOOK_TRIES } from '../../src/convex/webhooks/rules'
import { postWebhook, signedHeaders } from '../../src/convex/webhooks/send'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 31, 12)

describe('when a delivery is tried again', () => {
  it('waits longer each time, for ten tries', () => {
    const waits = Array.from({ length: WEBHOOK_TRIES }, (_, i) => nextTry(i + 1, NOW, 0, 0))
    expect(waits.at(-1)).toBeNull()
    expect(waits.slice(0, -1).map(at => at! - NOW)).toEqual([5_000, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 5 * HOUR, 10 * HOUR, 14 * HOUR, 20 * HOUR, 24 * HOUR])
  })

  it('spreads tries that failed together, by a tenth at most', () => {
    expect(nextTry(2, NOW, 0, 1)! - NOW).toBe(5.5 * MINUTE)
  })

  it('waits as long as the receiver asks, never less than it would have, and a day at most', () => {
    expect(nextTry(1, NOW, 2 * MINUTE, 0)! - NOW).toBe(2 * MINUTE)
    expect(nextTry(2, NOW, 1_000, 0)! - NOW).toBe(5 * MINUTE)
    expect(nextTry(1, NOW, 365 * DAY, 0)! - NOW).toBe(DAY)
  })

  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterOf('120', NOW)).toBe(2 * MINUTE)
    expect(retryAfterOf(new Date(NOW + HOUR).toUTCString(), NOW)).toBe(HOUR)
    expect(retryAfterOf(new Date(NOW - HOUR).toUTCString(), NOW)).toBe(0)
    for (const header of [null, '', 'soon', '-5', 'Infinity']) expect(retryAfterOf(header, NOW)).toBe(0)
  })
})

describe('how an address is doing', () => {
  it('counts failures in a row, and holds the address back once there are enough', () => {
    const some = healthAfter({ failures: 0 }, [{ result: 'status' }, { result: 'timeout' }], NOW)
    expect(some).toEqual({ failures: 2, failingSince: NOW, lastFailureAt: NOW })
    const many = healthAfter(some, Array.from({ length: WEBHOOK_STRUGGLING_AFTER }, () => ({ result: 'unreachable' as const })), NOW + HOUR)
    expect(many).toEqual({ failures: 7, failingSince: NOW, lastFailureAt: NOW + HOUR, holdUntil: NOW + HOUR + 10 * MINUTE })
    expect([batchFor(some.failures), batchFor(many.failures)]).toEqual([10, 1])
  })

  it('is well again after one that went through', () => {
    expect(healthAfter({ failures: 9, failingSince: NOW - DAY, lastFailureAt: NOW }, [{ result: 'status' }, { result: 'ok' }], NOW)).toEqual({ failures: 0 })
  })

  it('is not judged by failures days apart, or by a try cut short on this side', () => {
    const month = { failures: 4, failingSince: NOW - 30 * DAY, lastFailureAt: NOW - 28 * DAY }
    expect(healthAfter(month, [{ result: 'status' }], NOW)).toMatchObject({ failures: 1, failingSince: NOW })
    expect(healthAfter(month, [{ result: 'interrupted' }], NOW)).toEqual(month)
    expect(healthAfter(month, [], NOW)).toEqual(month)
  })

  it('is left alone for as long as it asks', () => {
    expect(healthAfter({ failures: 0 }, [{ result: 'status', retryAfterMs: HOUR }, { result: 'status', retryAfterMs: MINUTE }], NOW).holdUntil).toBe(NOW + HOUR)
    expect(healthAfter({ failures: 0 }, [{ result: 'ok', retryAfterMs: 365 * DAY }], NOW).holdUntil).toBe(NOW + DAY)
  })
})

describe('one request', () => {
  const secret = signingSecret()
  const request = { url: 'https://acme.com/in', id: 'msg_1', body: '{"type":"strip.finished"}', secrets: [secret] }

  it('is signed as the Standard Webhooks specification says', () => {
    // The example of the specification's reference library, its key without the prefix secret scanners look for.
    const headers = signedHeaders({ id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', body: '{"test": 2432232314}', secrets: ['MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'] }, 1614265330 * 1000)
    expect(headers).toMatchObject({ 'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek', 'webhook-timestamp': '1614265330', 'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=', 'content-type': 'application/json' })
  })

  it('verifies with either secret while one replaces the other', async () => {
    const old = signingSecret()
    const headers = signedHeaders({ ...request, secrets: [secret, old] }, Date.now())
    for (const key of [secret, old]) expect(new Webhook(key).verify(request.body, headers)).toEqual({ type: 'strip.finished' })
  })

  it.each<[Response, string]>([
    [new Response(null, { status: 204 }), 'ok'],
    [new Response('no', { status: 404 }), 'status'],
    [new Response(null, { status: 308, headers: { location: 'https://elsewhere.com' } }), 'redirect'],
    [new Response(null, { status: 410 }), 'gone'],
  ])('reads an answer by its status alone', async (response, result) => {
    const answer = await postWebhook(request, async () => response)
    expect(answer).toMatchObject({ result, status: response.status })
    expect(JSON.stringify(answer)).not.toContain('no"')
    expect(response.body?.locked ?? false).toBe(false)
  })

  it('never throws', async () => {
    const failing = (name: string) => () => Promise.reject(Object.assign(new Error('x'), { name }))
    expect(await postWebhook(request, failing('TimeoutError'))).toMatchObject({ result: 'timeout' })
    expect(await postWebhook(request, failing('TypeError'))).toMatchObject({ result: 'unreachable' })
  })
})
