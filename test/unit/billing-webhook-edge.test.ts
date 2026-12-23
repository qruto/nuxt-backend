import { Webhook } from 'standardwebhooks'
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { setupBilling } from '#hub/billing'
import type { SetupBillingConfig } from '../../src/convex/billing/types/setup'
import { WEBHOOK_BODY_LIMIT, type WebhookOutcome } from '../../src/convex/core/webhook-guard'
import { fakeCredential, signingSecret } from '../helpers/secrets'

// The `/billing/events` edge on Polar, end to end with nothing of the route
// mocked: `billing.webhookHandler` checks the body's size, verifies the
// Standard Webhooks signature under every secret of the rotation list,
// reads the event with the Polar adapter, and hands it to the pipeline's
// one mutation. The status table the route produces before that mutation
// is pinned here; what the mutation answers (applied, a duplicate, a read
// to make) is the route's own suite (test/convex-component/billing-route.test.ts)
// and the commerce suite's.
//
// The backend component is a stand-in: its functions are named references,
// the delivery log an in-memory table of what the route refused, and the
// pipeline's mutation answers every delivery applied.

// The outbox runner's handle, as a deployment that exports it makes one.
vi.mock('convex/server', async original => ({ ...await original<typeof import('convex/server')>(), createFunctionHandle: vi.fn(async () => 'function://runBillingEffects') }))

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

type Row = { service: string, deliveryId: string, outcome: WebhookOutcome, note?: string }
type Applied = { provider: string, deliveryId: string, type?: string, events: Array<Record<string, unknown>>, runEffects?: string }

/** An action ctx whose only state is the deliveries the route refused, and those it handed to the pipeline. */
function makeCtx() {
  const rows: Row[] = []
  const applied: Applied[] = []
  const runMutation = vi.fn(async (ref: unknown, args: unknown) => {
    if (String(ref) === 'webhooks.record') rows.push(args as Row)
    if (String(ref) === 'pipeline.applyDelivery') {
      applied.push(args as Applied)
      return { duplicate: false, claimed: true, refetch: [] }
    }
    return null
  })
  const runQuery = vi.fn(async () => null)
  return { ctx: { runQuery, runMutation } as unknown as Parameters<Billing['webhookHandler']>[0], rows, applied }
}

/** Sign the way Polar does: Standard Webhooks. */
function signedRequest(secret: string, body: string, id = 'msg_1', headers: Record<string, string> = {}): Request {
  const at = new Date()
  return new Request('https://site.test/billing/events', {
    method: 'POST',
    body,
    headers: {
      'webhook-id': id,
      'webhook-timestamp': String(Math.floor(at.getTime() / 1000)),
      'webhook-signature': new Webhook(secret).sign(id, at, body),
      ...headers,
    },
  })
}

/** The smallest delivery the Polar adapter reads: `customer.deleted` names only the customer. */
function customerDeleted(data: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'customer.deleted', timestamp: '2026-10-01T00:00:00Z', data: { id: 'cus_1', ...data } })
}

function billing(config: Omit<SetupBillingConfig, 'email'>) {
  // A token stands in for a configured deployment: nothing here reads the provider.
  return setupBilling(components, { email: { sendTemplate: async () => null }, accessToken: 'polar_oat_test', ...config })
}

const outcomes = (rows: Row[]) => rows.map(row => row.outcome)

let errors: Mock<typeof console.error>

beforeEach(() => {
  // Nothing on the route logs to the console: a refusal is the delivery log's.
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubEnv('BILLING_WEBHOOK_SECRET', undefined)
  vi.stubEnv('BILLING_ACCESS_TOKEN', undefined)
  vi.stubGlobal('fetch', async (input: string | URL) => {
    throw new Error(`unexpected fetch to ${String(input)}`)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('the outbox runner', () => {
  it('runs the effects and schedules its next run when a sweep throws, a few minutes later', async () => {
    const called: string[] = []
    const next: number[] = []
    const runMutation = vi.fn(async (ref: unknown, args: { at?: number }) => {
      called.push(String(ref))
      if (String(ref) === 'pipeline.sweepCheckouts') throw new Error('too many documents read')
      if (String(ref) === 'pipeline.leaseEffects') return { leaseUntil: 0, effects: [] }
      if (String(ref) === 'pipeline.scheduleEffectRunner') next.push(args.at!)
      return null
    })
    const runQuery = vi.fn(async (ref: unknown) => {
      called.push(String(ref))
      if (['pipeline.dueWakes', 'records.unmirroredUsage'].includes(String(ref))) return []
      // The checkout it could not sweep is due still.
      return String(ref) === 'pipeline.nextEffectAt' ? Date.now() - 1000 : null
    })
    const { runBillingEffects } = billing({}).api
    const run = (runBillingEffects as unknown as { _handler: (ctx: unknown, args: object) => Promise<null> })._handler

    await run({ runMutation, runQuery }, {})

    expect(called).toContain('pipeline.dueWakes')
    expect(called).toContain('pipeline.leaseEffects')
    expect(next).toHaveLength(1)
    expect(next[0]! - Date.now()).toBeGreaterThan(4 * 60 * 1000)
    expect(errors).toHaveBeenCalled()
  })
})

describe('signatures', () => {
  it('a Standard-Webhooks-signed delivery verifies, is read by the Polar adapter, and goes to the pipeline once', async () => {
    const secret = signingSecret()
    const { ctx, rows, applied } = makeCtx()

    const response = await billing({ webhookSecret: secret }).webhookHandler(ctx, signedRequest(secret, customerDeleted()))

    expect(response.status).toBe(200)
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({
      provider: 'polar',
      deliveryId: 'msg_1',
      type: 'customer.deleted',
      events: [expect.objectContaining({ type: 'customer.deleted', customerId: 'cus_1' })],
      runEffects: 'function://runBillingEffects',
    })
    expect(rows).toStrictEqual([])
    expect(errors).not.toHaveBeenCalled()
  })

  it('rotation: with `whsec_new,whsec_old`, a delivery signed with the old secret verifies', async () => {
    const newSecret = signingSecret()
    const oldSecret = signingSecret()
    const edge = billing({ webhookSecret: `${newSecret},${oldSecret}` })
    const { ctx, rows, applied } = makeCtx()

    const response = await edge.webhookHandler(ctx, signedRequest(oldSecret, customerDeleted(), 'msg_old'))

    expect(response.status).toBe(200)
    expect(applied.map(delivery => delivery.deliveryId)).toStrictEqual(['msg_old'])
    expect(errors).not.toHaveBeenCalled()

    const fresh = await edge.webhookHandler(ctx, signedRequest(newSecret, customerDeleted(), 'msg_new'))
    expect(fresh.status).toBe(200)
    expect(applied.map(delivery => delivery.deliveryId)).toStrictEqual(['msg_old', 'msg_new'])
    expect(rows).toStrictEqual([])
    expect(errors).not.toHaveBeenCalled()
  })

  it('a secret created before 2026-09-08, signed under Polar\'s earlier key reading → 403', async () => {
    const secret = fakeCredential('polar_whs_')
    const { ctx, rows, applied } = makeCtx()
    const body = customerDeleted()
    const at = new Date()
    const request = new Request('https://site.test/billing/events', {
      method: 'POST',
      body,
      headers: {
        'webhook-id': 'msg_legacy',
        'webhook-timestamp': String(Math.floor(at.getTime() / 1000)),
        'webhook-signature': new Webhook(new TextEncoder().encode(secret), { format: 'raw' }).sign('msg_legacy', at, body),
      },
    })

    const response = await billing({ webhookSecret: secret }).webhookHandler(ctx, request)

    expect(response.status).toBe(403)
    expect(applied).toStrictEqual([])
    expect(outcomes(rows)).toStrictEqual(['invalid_signature'])
  })

  it('a stale timestamp → 403, however right the signature', async () => {
    const secret = signingSecret()
    const { ctx, rows, applied } = makeCtx()
    const body = customerDeleted()
    const at = new Date(Date.now() - 10 * 60_000)
    const request = new Request('https://site.test/billing/events', {
      method: 'POST',
      body,
      headers: { 'webhook-id': 'msg_stale', 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': new Webhook(secret).sign('msg_stale', at, body) },
    })

    expect((await billing({ webhookSecret: secret }).webhookHandler(ctx, request)).status).toBe(403)
    expect(applied).toStrictEqual([])
    expect(outcomes(rows)).toStrictEqual(['invalid_signature'])
  })

  it('invalid signature → 403, logged invalid_signature, nothing applied', async () => {
    const { ctx, rows, applied } = makeCtx()

    const response = await billing({ webhookSecret: signingSecret() }).webhookHandler(ctx, signedRequest(signingSecret(), customerDeleted()))

    expect(response.status).toBe(403)
    expect(applied).toStrictEqual([])
    expect(outcomes(rows)).toStrictEqual(['invalid_signature'])
  })
})

describe('outcomes', () => {
  it('an authentic event of a type the package does not read goes to the pipeline as ignored, with nothing to apply', async () => {
    const secret = signingSecret()
    const { ctx, applied } = makeCtx()

    await billing({ webhookSecret: secret }).webhookHandler(ctx, signedRequest(secret, JSON.stringify({ type: 'mystery.event', data: { id: 'x_1' } })))

    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({ provider: 'polar', deliveryId: 'msg_1', type: 'ignored', events: [] })
  })

  it('no secret → 503, and nothing verified or applied', async () => {
    const { ctx, rows, applied } = makeCtx()

    const response = await billing({}).webhookHandler(ctx, signedRequest(signingSecret(), customerDeleted()))

    expect(response.status).toBe(503)
    expect(applied).toStrictEqual([])
    expect(outcomes(rows)).toStrictEqual(['missing_secret'])
  })

  it('no access token → 503, and nothing verified, logged or applied: nothing could be read back', async () => {
    const secret = signingSecret()
    const { ctx, rows, applied } = makeCtx()

    const response = await billing({ webhookSecret: secret, accessToken: undefined }).webhookHandler(ctx, signedRequest(secret, customerDeleted()))

    expect(response.status).toBe(503)
    expect(applied).toStrictEqual([])
    expect(rows).toStrictEqual([])
  })

  it('oversized body → 413 before anything verifies it', async () => {
    const secret = signingSecret()
    const { ctx, rows, applied } = makeCtx()

    const response = await billing({ webhookSecret: secret })
      .webhookHandler(ctx, signedRequest(secret, 'x'.repeat(WEBHOOK_BODY_LIMIT + 1)))

    expect(response.status).toBe(413)
    expect(applied).toStrictEqual([])
    expect(errors).not.toHaveBeenCalled()
    expect(outcomes(rows)).toStrictEqual(['oversized'])
  })

  it('a declared Content-Length over the cap → 413 with the body never read', async () => {
    const secret = signingSecret()
    const { ctx, rows } = makeCtx()
    const request = signedRequest(secret, customerDeleted(), 'msg_big', { 'content-length': String(WEBHOOK_BODY_LIMIT + 1) })

    const response = await billing({ webhookSecret: secret }).webhookHandler(ctx, request)

    expect(response.status).toBe(413)
    expect(request.bodyUsed).toBe(false)
    expect(outcomes(rows)).toStrictEqual(['oversized'])
  })

  it('counts the cap in bytes: a body under it in characters but over it in UTF-8 → 413', async () => {
    const secret = signingSecret()
    const { ctx, rows } = makeCtx()

    const response = await billing({ webhookSecret: secret })
      .webhookHandler(ctx, signedRequest(secret, '€'.repeat(Math.floor(WEBHOOK_BODY_LIMIT / 3) + 1)))

    expect(response.status).toBe(413)
    expect(errors).not.toHaveBeenCalled()
    expect(outcomes(rows)).toStrictEqual(['oversized'])
  })
})
