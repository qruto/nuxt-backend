import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { reportError } from '#hub/monitoring'
import { Webhook } from 'standardwebhooks'
import { setupEmail, type EmailComponents } from '#hub/email'
import type { Email, EmailWebhookEvent } from 'nuxt-backend/email'
import { fakeCredential, signingSecret } from '../helpers/secrets'
import { verifiedWebhookId, verifyWebhookSignature } from '../../src/convex/core/webhook-signatures'
import {
  handleWebhookDelivery,
  parseSecretList,
  parseWebhookJson,
  type WebhookDelivery,
  type WebhookLogRefs,
  type WebhookOutcome,
  type WebhookService,
  WEBHOOK_BODY_LIMIT,
} from '../../src/convex/core/webhook-guard'

// The error reports the edge sends, counted.
vi.mock('#hub/monitoring', async original => ({
  ...await original<typeof import('#hub/monitoring')>(),
  reportError: vi.fn(async () => false),
}))

// Pins the fail-closed status table documented in webhook-guard.ts:
//
// | condition                     | status | outcome           |
// | secret env missing/empty      | 503    | missing_secret    |
// | body over the cap             | 413    | oversized         |
// | invalid/stale signature       | 403    | invalid_signature |
// | redelivery of a settled claim | 200    | duplicate         |
// | redelivery while it runs      | 409    | duplicate         |
// | authentic, type unknown       | 202    | unknown_type      |
// | handler threw                 | 500    | handler_error     |
// | signature check failed to run | 500    | unverified        |
// | success                       | 200    | ok                |
//
// The edge owns the 503 / 413 rows before a route runs, and turns the
// verdict of a route's signature check and claim into the rest. The routes on
// it are exercised through `setupEmail`'s `/email/events` handler with the
// component call faked.

const refs = {
  record: 'ref:webhooks.record',
  settle: 'ref:webhooks.settle',
  listRecent: 'ref:webhooks.listRecent',
} as unknown as WebhookLogRefs

type RunCall = (ref: unknown, args: unknown) => Promise<unknown>
type Ctx = {
  runQuery: Mock<RunCall>
  runMutation: Mock<RunCall>
  runAction: Mock<RunCall>
}

function makeCtx(): Ctx {
  return {
    runQuery: vi.fn<RunCall>(async () => null),
    runMutation: vi.fn<RunCall>(async () => null),
    runAction: vi.fn<RunCall>(),
  }
}

/** The fake is structurally what the route needs; only the nominal generic signatures differ. */
type HandlerCtx = Parameters<Email['webhookHandler']>[0]
const asCtx = (ctx: Ctx) => ctx as unknown as HandlerCtx

type LogArgs = { service: string, deliveryId: string, outcome: WebhookOutcome, type?: string, note?: string, lease?: number }

/** Every row written to the delivery log by `record`, in order. */
function recorded(ctx: Ctx) {
  return ctx.runMutation.mock.calls.filter(([ref]) => ref === refs.record).map(([, args]) => args as LogArgs)
}

/** Every claim settled, in order. */
function settled(ctx: Ctx) {
  return ctx.runMutation.mock.calls.filter(([ref]) => ref === refs.settle).map(([, args]) => args as LogArgs)
}

let serviceCounter = 0
/** A fresh service name per test — the missing-secret warning is deduped per service for the process lifetime. */
function service() {
  serviceCounter += 1
  return `svc-${serviceCounter}`
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(reportError).mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('parseSecretList', () => {
  it('accepts a comma-separated rotation list, trimming blanks', () => {
    expect(parseSecretList(undefined)).toStrictEqual([])
    expect(parseSecretList('')).toStrictEqual([])
    expect(parseSecretList(' , ')).toStrictEqual([])
    expect(parseSecretList('whsec_new, whsec_old,,')).toStrictEqual(['whsec_new', 'whsec_old'])
  })
})

/** A POST carrying `body`, with any extra headers. */
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://site.test/events', { method: 'POST', body, headers })

/** The lease the claims of these tests hold. */
const LEASE = 1_700_000_900_000

/** A route's verdict for a delivery it verified and claimed as `d1`, its type read from the body it verified. */
const claimed = async (body: string) => ({ outcome: 'claimed' as const, deliveryId: 'd1', lease: LEASE, ...parseWebhookJson(body) })

/**
 * A delivery to the edge for a throwaway service, verified and claimed by
 * `verify` (by default: claimed as `d1`) and run by `run` (by default: ok).
 * `body` is shorthand for a request carrying it.
 */
function delivery({ body = '{"type":"order.paid"}', ...overrides }: Partial<WebhookDelivery<Ctx>> & { body?: string } = {}): WebhookDelivery<Ctx> {
  return {
    service: service() as WebhookService,
    claimedId: 'h1',
    request: post(body),
    secretsConfigured: true,
    verify: vi.fn(claimed),
    run: vi.fn(async () => 'ok' as const),
    ...overrides,
  }
}

/** Every deployment-log line the edge wrote at `warn`. */
const warnings = () => (console.warn as Mock<typeof console.warn>).mock.calls.map(([message]) => String(message))

describe('parseWebhookJson', () => {
  it('reads the event type and the payload, and never throws', () => {
    expect(parseWebhookJson('{"type":"order.paid","data":{"id":"o1"}}')).toStrictEqual({ type: 'order.paid', payload: { type: 'order.paid', data: { id: 'o1' } } })
    expect(parseWebhookJson('{"data":{}}')).toStrictEqual({ payload: { data: {} } })
    expect(parseWebhookJson('{"type":7}')).toStrictEqual({ payload: { type: 7 } })
    expect(parseWebhookJson('null')).toStrictEqual({ payload: null })
    expect(parseWebhookJson('not json')).toStrictEqual({ payload: 'not json' })
  })
})

describe('handleWebhookDelivery — the rows the edge owns', () => {
  it('missing secret → 503 + missing_secret, without the body cap or the route', async () => {
    const ctx = makeCtx()
    const input = delivery({ secretsConfigured: false, body: 'x'.repeat(WEBHOOK_BODY_LIMIT + 1) })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(503)
    expect(await response.text()).toBe('Webhook secret not configured')
    expect(recorded(ctx)).toStrictEqual([{ service: input.service, deliveryId: 'h1', type: undefined, outcome: 'missing_secret', note: undefined }])
    expect(input.verify).not.toHaveBeenCalled()
  })

  it('warns about the unconfigured secret once per service, naming the route', async () => {
    const name = service() as WebhookService
    await handleWebhookDelivery(makeCtx(), refs, delivery({ service: name, secretsConfigured: false }))
    await handleWebhookDelivery(makeCtx(), refs, delivery({ service: name, secretsConfigured: false }))

    const explained = warnings().filter(message => message.includes('webhook.secret_missing'))
    expect(explained).toHaveLength(1)
    expect(explained[0]).toContain(`/${name}/events`)
    expect(explained[0]).toContain('503')
  })

  it('oversized body → 413 + oversized; a body exactly at the cap reaches the route', async () => {
    const ctx = makeCtx()
    const over = delivery({ body: 'x'.repeat(WEBHOOK_BODY_LIMIT + 1) })

    const response = await handleWebhookDelivery(ctx, refs, over)
    expect(response.status).toBe(413)
    expect(await response.text()).toBe('Payload too large')
    expect(recorded(ctx).map(row => row.outcome)).toStrictEqual(['oversized'])
    expect(over.verify).not.toHaveBeenCalled()

    const atCap = delivery({ body: 'x'.repeat(WEBHOOK_BODY_LIMIT) })
    expect((await handleWebhookDelivery(makeCtx(), refs, atCap)).status).toBe(200)
    expect(atCap.verify).toHaveBeenCalledOnce()
  })

  it('a declared Content-Length over the cap → 413 before a byte of the body is read', async () => {
    const ctx = makeCtx()
    const request = post('{"type":"order.paid"}', { 'content-length': String(WEBHOOK_BODY_LIMIT + 1) })
    const input = delivery({ request })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(413)
    expect(request.bodyUsed).toBe(false)
    expect(recorded(ctx).map(row => row.outcome)).toStrictEqual(['oversized'])
    expect(input.verify).not.toHaveBeenCalled()
  })

  it('a chunked body with no Content-Length stops being read at the cap', async () => {
    const chunk = new Uint8Array(64 * 1024)
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      // Endless: only a read that stops at the cap ever settles.
      pull(controller) {
        pulled++
        controller.enqueue(chunk)
      },
    })
    const request = new Request('https://site.test/email/events', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
    const input = delivery({ request })

    const response = await handleWebhookDelivery(makeCtx(), refs, input)

    expect(response.status).toBe(413)
    expect(pulled * chunk.byteLength).toBeLessThanOrEqual(WEBHOOK_BODY_LIMIT + 2 * chunk.byteLength)
    expect(input.verify).not.toHaveBeenCalled()
  })

  it('caps the body in bytes, not characters', async () => {
    // Two bytes a character in UTF-8: half the cap in characters, just over it in bytes.
    const wide = 'é'.repeat(WEBHOOK_BODY_LIMIT / 2 + 1)
    const over = delivery({ body: wide })
    expect((await handleWebhookDelivery(makeCtx(), refs, over)).status).toBe(413)
    expect(over.verify).not.toHaveBeenCalled()

    const atCap = delivery({ body: 'é'.repeat(WEBHOOK_BODY_LIMIT / 2) })
    expect((await handleWebhookDelivery(makeCtx(), refs, atCap)).status).toBe(200)
    expect(atCap.verify).toHaveBeenCalledWith('é'.repeat(WEBHOOK_BODY_LIMIT / 2))
  })

  // S6, S7: the edge reads nothing of a delivery, the log included, before
  // the route verified it, so an id is never taken off an unverified header.
  it('hands the route the raw body, reads no log row before it verifies, and keys the claim by the signed id', async () => {
    const ctx = makeCtx()
    const body = '{"type":"order.paid","data":{}}'
    const input = delivery({ body })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(200)
    expect(input.verify).toHaveBeenCalledWith(body)
    expect(ctx.runQuery).not.toHaveBeenCalled()
    expect(input.run).toHaveBeenCalledWith({ deliveryId: 'd1', type: 'order.paid', payload: { type: 'order.paid', data: {} } })
    expect(recorded(ctx)).toStrictEqual([])
    expect(settled(ctx)).toStrictEqual([{ service: input.service, deliveryId: 'd1', lease: LEASE, type: 'order.paid', outcome: 'ok', note: undefined }])
  })

  it('a redelivery of a settled claim → 200 + duplicate under the signed id, running nothing', async () => {
    const ctx = makeCtx()
    const input = delivery({ verify: async () => ({ outcome: 'duplicate', deliveryId: 'd1' }) })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('Already processed')
    expect(recorded(ctx).map(row => [row.outcome, row.deliveryId, row.note])).toStrictEqual([['duplicate', 'd1', undefined]])
    expect(input.run).not.toHaveBeenCalled()
  })

  it('a redelivery while its claim runs → 409, so the provider tries again later, running nothing', async () => {
    const ctx = makeCtx()
    const input = delivery({ verify: async () => ({ outcome: 'duplicate', deliveryId: 'd1', inFlight: true }) })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(409)
    expect(recorded(ctx).map(row => [row.outcome, row.deliveryId, row.note])).toStrictEqual([['duplicate', 'd1', 'in_flight']])
    expect(input.run).not.toHaveBeenCalled()
  })

  it('a delivery whose headers name no id is refused under a synthetic id', async () => {
    const ctx = makeCtx()

    await handleWebhookDelivery(ctx, refs, delivery({ claimedId: null, verify: async () => ({ outcome: 'invalid_signature' }) }))

    expect(recorded(ctx)[0]!.deliveryId).toMatch(/^none:\d+$/)
  })

  // S9: a note is a code, never the error's message.
  it('a handler throw gives up the claim as handler_error with the type and a code, rethrown so the provider retries', async () => {
    const ctx = makeCtx()
    const input = delivery({ run: async () => {
      throw new Error('boom at db.users/jd7x: secret sk_live_1')
    } })

    await expect(handleWebhookDelivery(ctx, refs, input)).rejects.toThrow('boom')
    expect(settled(ctx).map(row => [row.outcome, row.deliveryId, row.type, row.note])).toStrictEqual([['handler_error', 'd1', 'order.paid', 'handler_threw']])
    expect(JSON.stringify(ctx.runMutation.mock.calls)).not.toContain('boom')
  })

  // Anyone can send a request whose check fails to run: it costs a tally, never a row of its own or an error report.
  it('a signature check that throws → tallied as unverified by its code, no type, no report, rethrown', async () => {
    const ctx = makeCtx()
    const input = delivery({ verify: async () => {
      throw new Error('component unavailable at 10.0.0.7')
    } })

    await expect(handleWebhookDelivery(ctx, refs, input)).rejects.toThrow('component unavailable')
    expect(recorded(ctx).map(row => [row.outcome, row.type, row.note])).toStrictEqual([['unverified', undefined, 'verify_threw']])
    expect(settled(ctx)).toStrictEqual([])
    expect(reportError).not.toHaveBeenCalled()
    expect(JSON.stringify(ctx.runMutation.mock.calls)).not.toContain('10.0.0.7')
  })

  it('a handler_error verdict is logged by its code: unverified, a tally thrown without a report; claimed, its claim given up and reported', async () => {
    const thrown = makeCtx()
    await expect(handleWebhookDelivery(thrown, refs, delivery({ verify: async () => ({ outcome: 'handler_error', note: 'verify_threw' }) })))
      .rejects.toThrow('verify_threw')
    expect(recorded(thrown).map(row => [row.outcome, row.type, row.note])).toStrictEqual([['unverified', undefined, 'verify_threw']])
    expect(reportError).not.toHaveBeenCalled()

    const answered = makeCtx()
    const response = await handleWebhookDelivery(answered, refs, delivery({
      verify: async () => ({ outcome: 'handler_error', note: 'tracking_failed', deliveryId: 'd1', lease: LEASE, type: 'email.bounced', response: new Response(null, { status: 500 }) }),
    }))
    expect(response.status).toBe(500)
    expect(recorded(answered)).toStrictEqual([])
    expect(settled(answered).map(row => [row.outcome, row.deliveryId, row.lease, row.type, row.note])).toStrictEqual([['handler_error', 'd1', LEASE, 'email.bounced', 'tracking_failed']])
    expect(reportError).toHaveBeenCalledOnce()
  })

  // A claim is settled only by the lease it answered: a verdict that holds none settles nothing.
  it('settles nothing for a claim it holds no lease of', async () => {
    const ctx = makeCtx()
    const input = delivery({ verify: async body => ({ outcome: 'claimed', deliveryId: 'd1', ...parseWebhookJson(body) }) })

    expect((await handleWebhookDelivery(ctx, refs, input)).status).toBe(200)
    expect(settled(ctx)).toStrictEqual([])
  })

  it('an unknown type → 202 + unknown_type, after the onUnknownEvent hook saw the payload', async () => {
    const ctx = makeCtx()
    const onUnknownEvent = vi.fn(async () => {})
    const input = delivery({ body: '{"type":"brand.new"}', run: async () => 'unknown_type', onUnknownEvent })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(202)
    expect(onUnknownEvent).toHaveBeenCalledWith(ctx, { type: 'brand.new', payload: { type: 'brand.new' } })
    expect(settled(ctx).map(row => [row.outcome, row.type])).toStrictEqual([['unknown_type', 'brand.new']])
  })

  it('a throwing onUnknownEvent → handler_error with the type, rethrown so the provider retries', async () => {
    const ctx = makeCtx()
    const input = delivery({
      body: '{"type":"brand.new"}',
      run: async () => 'unknown_type',
      onUnknownEvent: async () => {
        throw new Error('hook failed')
      },
    })

    await expect(handleWebhookDelivery(ctx, refs, input)).rejects.toThrow('hook failed')
    expect(settled(ctx).map(row => [row.outcome, row.type, row.note])).toStrictEqual([['handler_error', 'brand.new', 'handler_threw']])
  })

  it('an invalid signature → 403 + invalid_signature, with no type from the unverified body', async () => {
    const ctx = makeCtx()
    const input = delivery({ verify: async () => ({ outcome: 'invalid_signature' }) })

    const response = await handleWebhookDelivery(ctx, refs, input)

    expect(response.status).toBe(403)
    expect(await response.text()).toBe('Invalid signature')
    expect(recorded(ctx).map(row => [row.outcome, row.deliveryId, row.type])).toStrictEqual([['invalid_signature', 'h1', undefined]])
    expect(input.run).not.toHaveBeenCalled()
  })

  it('never fails a delivery over its log row', async () => {
    const ctx = makeCtx()
    ctx.runMutation.mockRejectedValueOnce(new Error('log table unavailable'))
    const input = delivery()

    expect((await handleWebhookDelivery(ctx, refs, input)).status).toBe(200)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(input.service), expect.any(Error))
  })
})

describe('the webhook.rejected line', () => {
  const rejected = () => warnings().filter(message => message.includes('webhook.rejected'))
  const line = (name: string, refusal: string) =>
    `[nuxt-backend] webhook.rejected: /${name}/events refused a delivery: ${refusal}. Further refusals like it are counted in the delivery log, not repeated here.`

  it('is written once per isolate for each route and outcome, naming both and the status', async () => {
    const name = service() as WebhookService
    const other = service() as WebhookService
    const oversized = () => delivery({ service: name, body: 'x'.repeat(WEBHOOK_BODY_LIMIT + 1) })
    const forged = (route: WebhookService) => delivery({ service: route, verify: async () => ({ outcome: 'invalid_signature' }) })
    const unforwarded = () => delivery({ service: name, verify: async () => ({ outcome: 'missing_secret', note: 'component_secret_missing' }) })

    for (const input of [oversized(), oversized(), forged(name), forged(name), forged(other), unforwarded(), unforwarded()]) {
      const ctx = makeCtx()
      await handleWebhookDelivery(ctx, refs, input)
      // The delivery log still counts every one.
      expect(recorded(ctx)).toHaveLength(1)
    }

    expect(rejected()).toStrictEqual([
      line(name, 'oversized (413)'),
      line(name, 'invalid_signature (403)'),
      line(other, 'invalid_signature (403)'),
      line(name, 'missing_secret (503)'),
    ])
  })

  it('leaves a missing app secret to webhook.secret_missing, the one line that explains it', async () => {
    const name = service() as WebhookService
    await handleWebhookDelivery(makeCtx(), refs, delivery({ service: name, secretsConfigured: false }))

    expect(rejected()).toStrictEqual([])
    expect(warnings().filter(message => message.includes('webhook.secret_missing'))).toHaveLength(1)
  })

  it('is not written for a delivery the route accepted, deduped or failed on', async () => {
    const name = service() as WebhookService
    await handleWebhookDelivery(makeCtx(), refs, delivery({ service: name }))
    await handleWebhookDelivery(makeCtx(), refs, delivery({ service: name, verify: async () => ({ outcome: 'duplicate', deliveryId: 'd1' }) }))
    await handleWebhookDelivery(makeCtx(), refs, delivery({ service: name, run: async () => 'unknown_type' }))
    await expect(handleWebhookDelivery(makeCtx(), refs, delivery({ service: name, run: async () => {
      throw new Error('boom')
    } }))).rejects.toThrow()

    expect(rejected()).toStrictEqual([])
  })
})

describe('/email/events on the edge — what its route decides', () => {
  const components = { backend: { email: {
    send: 'ref:email.send',
    status: 'ref:email.status',
    get: 'ref:email.get',
    cancel: 'ref:email.cancel',
    handleWebhook: 'ref:email.handleWebhook',
  }, webhooks: refs } } as unknown as EmailComponents

  const request = (body: string, headers: Record<string, string> = { 'svix-id': 'msg_1' }) =>
    new Request('https://site.test/email/events', { method: 'POST', body, headers })

  beforeEach(() => {
    process.env.EMAIL_WEBHOOK_SECRET = 'whsec_test'
  })

  afterEach(() => {
    delete process.env.EMAIL_WEBHOOK_SECRET
  })

  it('invalid signature (component answered 403) → 403 + invalid_signature', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 403, body: 'Invalid signature' })

    const response = await setupEmail(components).webhookHandler(asCtx(ctx), request('{}'))

    expect(response.status).toBe(403)
    expect(await response.text()).toBe('Invalid signature')
    expect(recorded(ctx)).toStrictEqual([{ service: 'email', deliveryId: 'msg_1', type: undefined, outcome: 'invalid_signature', note: undefined }])
  })

  // Before 0.7 the edge looked the header's id up first and answered a
  // forged request naming a processed id `200 Already processed`.
  it('a forged delivery naming a processed id is refused 403: no id is read before the component verified it', async () => {
    const ctx = makeCtx()
    ctx.runQuery.mockResolvedValue({ outcome: 'ok', receivedAt: 1 })
    ctx.runAction.mockResolvedValue({ status: 403, body: 'Invalid signature' })

    const response = await setupEmail(components).webhookHandler(asCtx(ctx), request('{"type":"email.bounced"}'))

    expect(response.status).toBe(403)
    expect(ctx.runQuery).not.toHaveBeenCalled()
    expect(ctx.runAction).toHaveBeenCalledWith('ref:email.handleWebhook', { body: '{"type":"email.bounced"}', headers: { 'svix-id': 'msg_1' } })
  })

  it('authentic, unknown type → 202 + unknown_type, via the onUnknownEvent hook', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'mystery.event', deliveryId: 'msg_1', lease: LEASE })
    const onUnknownEvent = vi.fn(async () => {})

    const response = await setupEmail(components, { onUnknownEvent }).webhookHandler(asCtx(ctx), request('{"type":"mystery.event"}'))

    expect(response.status).toBe(202)
    expect(await response.text()).toBe('Accepted (unknown event type)')
    expect(onUnknownEvent).toHaveBeenCalledWith(ctx, { type: 'mystery.event', payload: { type: 'mystery.event' } })
    expect(settled(ctx).map(row => [row.outcome, row.type])).toStrictEqual([['unknown_type', 'mystery.event']])
  })

  it('handler throw → rethrown (the HTTP action runtime answers 500 so the provider retries) + its claim given up', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'email.bounced', deliveryId: 'msg_1', lease: LEASE })
    const events = {
      'email.bounced': async () => {
        throw new Error('boom')
      },
    }

    await expect(setupEmail(components, { events }).webhookHandler(asCtx(ctx), request('{"type":"email.bounced","data":{}}')))
      .rejects.toThrow('boom')

    expect(settled(ctx)).toStrictEqual([{ service: 'email', deliveryId: 'msg_1', lease: LEASE, type: 'email.bounced', outcome: 'handler_error', note: 'handler_threw' }])
  })

  it('a signature check that fails to run → 500, tallied as unverified by its code, with no type from the unverified body and no report', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockRejectedValue(new Error('component unavailable'))

    await expect(setupEmail(components).webhookHandler(asCtx(ctx), request('{"type":"email.bounced","data":{}}')))
      .rejects.toThrow('verify_threw')

    expect(recorded(ctx)).toStrictEqual([{ service: 'email', deliveryId: 'msg_1', type: undefined, outcome: 'unverified', note: 'verify_threw' }])
    expect(reportError).not.toHaveBeenCalled()
  })

  // Any other header (a name like `_x`, or a thousand of them) could fail the component's argument validation before it verified anything.
  it('hands the component only the signature headers', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 403, body: 'Invalid signature' })
    const many = Object.fromEntries(Array.from({ length: 1100 }, (_, index) => [`x-extra-${index}`, 'v']))
    const headers = { ...many, '_x': '1', '$x': '1', 'svix-id': 'msg_1', 'svix-timestamp': '1', 'svix-signature': 'v1,s', 'webhook-id': 'w', 'webhook-timestamp': '2', 'webhook-signature': 'v1,t' }

    await setupEmail(components).webhookHandler(asCtx(ctx), request('{}', headers))

    expect(ctx.runAction).toHaveBeenCalledWith('ref:email.handleWebhook', { body: '{}', headers: {
      'svix-id': 'msg_1', 'svix-timestamp': '1', 'svix-signature': 'v1,s', 'webhook-id': 'w', 'webhook-timestamp': '2', 'webhook-signature': 'v1,t',
    } })
  })

  // A 2xx past the signature without the signed id handled nothing: passed on, the provider would never send the event again.
  it('a component answer past the signature without a delivery id → 500, so the provider retries', async () => {
    for (const status of [200, 202]) {
      const ctx = makeCtx()
      ctx.runAction.mockResolvedValue({ status, body: 'OK' })

      const response = await setupEmail(components).webhookHandler(asCtx(ctx), request('{"type":"email.delivered"}'))

      expect(response.status).toBe(500)
      expect(recorded(ctx).map(row => [row.outcome, row.note])).toStrictEqual([['unverified', 'component_refused']])
      expect(settled(ctx)).toStrictEqual([])
    }
  })

  it('a throwing onUnknownEvent → rethrown + handler_error with the verified type', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'mystery.event', deliveryId: 'msg_1', lease: LEASE })
    const onUnknownEvent = vi.fn(async () => {
      throw new Error('hook failed')
    })

    await expect(setupEmail(components, { onUnknownEvent }).webhookHandler(asCtx(ctx), request('{"type":"mystery.event"}')))
      .rejects.toThrow('hook failed')

    expect(settled(ctx).map(row => [row.outcome, row.type, row.note])).toStrictEqual([['handler_error', 'mystery.event', 'handler_threw']])
  })

  // The app has the secret, but `app.use(backend, { env })` never gave it to
  // the component: nothing was verified, so it is counted, not logged.
  it('a 503 from the component itself (no secret on its side) → passed through + missing_secret', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 503, body: 'Webhook secret not configured' })

    const response = await setupEmail(components).webhookHandler(asCtx(ctx), request('{}'))

    expect(response.status).toBe(503)
    expect(recorded(ctx).map(row => [row.outcome, row.note])).toStrictEqual([['missing_secret', 'component_secret_missing']])
  })

  it('a claim settled already → 200, and one still running → 409, neither running a handler', async () => {
    const delivered = vi.fn(async () => {})
    const route = setupEmail(components, { events: { 'email.delivered': delivered } })
    const done = makeCtx()
    done.runAction.mockResolvedValue({ status: 200, body: 'Already processed', type: 'email.delivered', deliveryId: 'msg_1' })
    const running = makeCtx()
    running.runAction.mockResolvedValue({ status: 409, body: 'Delivery in progress', type: 'email.delivered', deliveryId: 'msg_1' })

    expect((await route.webhookHandler(asCtx(done), request('{"type":"email.delivered"}'))).status).toBe(200)
    expect((await route.webhookHandler(asCtx(running), request('{"type":"email.delivered"}'))).status).toBe(409)

    expect(delivered).not.toHaveBeenCalled()
    expect(recorded(done).map(row => [row.outcome, row.note])).toStrictEqual([['duplicate', undefined]])
    expect(recorded(running).map(row => [row.outcome, row.note])).toStrictEqual([['duplicate', 'in_flight']])
  })

  it('a status update the component could not make → 500, its claim given up as tracking_failed, no handler run', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 500, body: '', type: 'email.delivered', deliveryId: 'msg_1', lease: LEASE })
    const delivered = vi.fn(async () => {})

    const response = await setupEmail(components, { events: { 'email.delivered': delivered } }).webhookHandler(asCtx(ctx), request('{"type":"email.delivered"}'))

    expect(response.status).toBe(500)
    expect(delivered).not.toHaveBeenCalled()
    expect(settled(ctx).map(row => [row.outcome, row.deliveryId, row.lease, row.note])).toStrictEqual([['handler_error', 'msg_1', LEASE, 'tracking_failed']])
  })

  it('missing secret → 503 and oversized → 413 before the component is ever invoked', async () => {
    delete process.env.EMAIL_WEBHOOK_SECRET
    const missing = makeCtx()
    expect((await setupEmail(components).webhookHandler(asCtx(missing), request('{}'))).status).toBe(503)
    expect(recorded(missing).map(row => row.outcome)).toStrictEqual(['missing_secret'])

    process.env.EMAIL_WEBHOOK_SECRET = 'whsec_test'
    const oversized = makeCtx()
    expect((await setupEmail(components).webhookHandler(asCtx(oversized), request('x'.repeat(WEBHOOK_BODY_LIMIT + 1)))).status).toBe(413)
    expect(recorded(oversized).map(row => row.outcome)).toStrictEqual(['oversized'])

    const declared = makeCtx()
    const unread = request('{}', { 'svix-id': 'msg_2', 'content-length': String(WEBHOOK_BODY_LIMIT + 1) })
    expect((await setupEmail(components).webhookHandler(asCtx(declared), unread)).status).toBe(413)
    expect(unread.bodyUsed).toBe(false)

    expect(missing.runAction).not.toHaveBeenCalled()
    expect(oversized.runAction).not.toHaveBeenCalled()
    expect(declared.runAction).not.toHaveBeenCalled()
  })

  it('success → the typed handler runs with the parsed event and the claim is settled ok', async () => {
    const ctx = makeCtx()
    ctx.runAction.mockResolvedValue({ status: 202, body: '', type: 'email.delivered', deliveryId: 'msg_1', lease: LEASE })
    const delivered = vi.fn(async (_ctx: unknown, _event: EmailWebhookEvent<'email.delivered'>) => {})

    const response = await setupEmail(components, { events: { 'email.delivered': delivered } })
      .webhookHandler(asCtx(ctx), request('{"type":"email.delivered","data":{"email_id":"re_1"}}'))

    expect(response.status).toBe(200)
    expect(delivered).toHaveBeenCalledWith(ctx, { type: 'email.delivered', data: { email_id: 're_1' } })
    expect(settled(ctx).map(row => [row.outcome, row.type])).toStrictEqual([['ok', 'email.delivered']])
  })
})

describe('verifyWebhookSignature, the one verifier', () => {
  const secret = signingSecret(32)
  const body = JSON.stringify({ type: 'order.paid', data: { id: 'ord_1' } })
  const id = 'msg_1'
  const at = new Date()
  const headersFor = (signature: string, prefix = 'webhook') => new Headers({ [`${prefix}-id`]: id, [`${prefix}-timestamp`]: String(Math.floor(at.getTime() / 1000)), [`${prefix}-signature`]: signature })

  it('verifies a Standard Webhooks signature under the webhook-* or the svix-* headers', () => {
    const standard = new Webhook(secret).sign(id, at, body)
    expect(verifyWebhookSignature([secret], body, headersFor(standard))).toBe(true)
    expect(verifyWebhookSignature([secret], body, headersFor(standard, 'svix'))).toBe(true)
  })

  it('refuses Polar\'s earlier key reading: a secret created before 2026-09-08, read as its UTF-8 bytes', () => {
    const legacySecret = fakeCredential('polar_whs_')
    const legacy = new Webhook(new TextEncoder().encode(legacySecret), { format: 'raw' }).sign(id, at, body)
    expect(verifyWebhookSignature([legacySecret], body, headersFor(legacy))).toBe(false)
  })

  it('refuses a bogus signature, missing headers, a stale timestamp and an empty accept-list', () => {
    const standard = new Webhook(secret).sign(id, at, body)
    expect(verifyWebhookSignature([secret], body, headersFor('v1,bogus'))).toBe(false)
    expect(verifyWebhookSignature([secret], body, new Headers())).toBe(false)
    expect(verifyWebhookSignature([], body, headersFor(standard))).toBe(false)
    const stale = new Date(at.getTime() - 10 * 60_000)
    const staleHeaders = new Headers({ 'webhook-id': id, 'webhook-timestamp': String(Math.floor(stale.getTime() / 1000)), 'webhook-signature': new Webhook(secret).sign(id, stale, body) })
    expect(verifyWebhookSignature([secret], body, staleHeaders)).toBe(false)
  })

  it('tries every accepted secret of a rotation, a secret no reading can use included', () => {
    const rotated = signingSecret(32)
    const standard = new Webhook(rotated).sign(id, at, body)
    expect(verifyWebhookSignature(['plain-old-secret', secret, rotated], body, headersFor(standard))).toBe(true)
  })

  // S7: the id a delivery is claimed by is the one the signature covers.
  it('answers the id of the header family it verified, and none for a delivery that does not verify', () => {
    const standard = new Webhook(secret).sign(id, at, body)
    expect(verifiedWebhookId([secret], body, headersFor(standard, 'svix'))).toBe(id)
    expect(verifiedWebhookId([secret], body, headersFor(standard))).toBe(id)
    expect(verifiedWebhookId([secret], `${body} `, headersFor(standard))).toBeNull()
    // An id moved to another delivery breaks the signature that covered it.
    const moved = new Headers({ 'webhook-id': 'msg_other', 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': standard })
    expect(verifiedWebhookId([secret], body, moved)).toBeNull()
  })
})
